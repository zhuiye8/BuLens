import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CandidateAuditResult } from "./audit.js";
import {
  applyProfilePatch,
  computeProfileHash,
  mergeCategoryConstraintPatch,
  validateDistillPatch,
  type ProfileStore,
} from "./profile.js";
import {
  CandidateAuditInputSchema,
  CheckoutItemInputSchema,
  MissionOutcomeSchema,
  MissionPatchSchema,
  MissionSchema,
  ProfilePatchSchema,
  ProfileProposalSchema,
  ProposalSourceSchema,
  WalletSnapshotSchema,
  type CandidateAuditInput,
  type CategoryConstraintPatch,
  type CheckoutItemInput,
  type Mission,
  type MissionOutcome,
  type MissionPatch,
  type MissionStatus,
  type Platform,
  type ProfileDiffEntry,
  type ProfilePatch,
  type ProfileProposal,
  type ProposalSource,
  type ShoppingProfile,
  type WalletSnapshot,
} from "./types.js";

export const MAX_PENDING_PROPOSALS_PER_MEMBER = 5;
export const CURRENT_SCHEMA_VERSION = 2;

const ALLOWED_MISSION_TRANSITIONS: Record<MissionStatus, readonly MissionStatus[]> = {
  active: ["active", "completed", "archived"],
  completed: ["completed", "archived"],
  archived: ["archived", "active"],
};

const VERDICT_RANK: Record<string, number> = {
  PASS: 0,
  WARN: 1,
  BLOCK: 2,
};

export class StaleProposalError extends Error {
  readonly code = "STALE_BASE_HASH";
  readonly proposalId: string;
  readonly memberId: string;
  readonly expectedHash: string;
  readonly actualHash: string;
  readonly reDiff: ProfileDiffEntry[];

  constructor(params: {
    proposalId: string;
    memberId: string;
    expectedHash: string;
    actualHash: string;
    reDiff: ProfileDiffEntry[];
  }) {
    super(
      `STALE_BASE_HASH: Profile "${params.memberId}" changed since proposal "${params.proposalId}" was created (expected ${params.expectedHash.slice(0, 12)}, got ${params.actualHash.slice(0, 12)}). Re-propose against the latest profile.`,
    );
    this.name = "StaleProposalError";
    this.proposalId = params.proposalId;
    this.memberId = params.memberId;
    this.expectedHash = params.expectedHash;
    this.actualHash = params.actualHash;
    this.reDiff = params.reDiff;
  }
}

export interface LedgerCandidateRecord {
  id: string;
  missionId?: string;
  compareGroup: string;
  category: string;
  platform: Platform;
  title: string;
  shopName: string;
  url?: string;
  netPriceCents: number;
  trustTier: string;
  verdict: string;
  score: number;
  input: CandidateAuditInput;
  audit: CandidateAuditResult;
  updatedAt: string;
}

export interface CompareGroupSummary {
  compareGroup: string;
  count: number;
  passCount: number;
  bestNetPriceCents: number;
}

export interface CreateProfileProposalInput {
  memberId: string;
  currentProfile: ShoppingProfile;
  patch: ProfilePatch;
  unset?: string[];
  source?: ProposalSource;
  missionId?: string;
}

function mergeCategoryRuleMap(
  existing: Record<string, CategoryConstraintPatch>,
  patch?: Record<string, CategoryConstraintPatch>,
): Record<string, CategoryConstraintPatch> {
  if (!patch) return existing;
  const out: Record<string, CategoryConstraintPatch> = { ...existing };
  for (const [key, rulePatch] of Object.entries(patch)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    out[key] = mergeCategoryConstraintPatch(
      out[key] as Record<string, unknown> | undefined,
      rulePatch,
    ) as CategoryConstraintPatch;
  }
  return out;
}

export class ShoppingLedger {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    try {
      if (dbPath !== ":memory:") {
        this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;");
      }
      this.initSchema();
    } catch (err) {
      try {
        this.db.close();
      } catch {
        // ignore close failure while propagating init error
      }
      throw err;
    }
  }

  getSchemaVersion(): number {
    const row = this.db.prepare("PRAGMA user_version").get() as
      | { user_version: number }
      | undefined;
    return Number(row?.user_version ?? 0);
  }

  private withImmediateTransaction<T>(fn: () => T): T {
    let started = false;
    try {
      this.db.exec("BEGIN IMMEDIATE");
      started = true;
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      if (started) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // ignore secondary rollback failure
        }
      }
      throw err;
    }
  }

  private initSchema(): void {
    // Base v0 tables (idempotent for fresh DBs)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS wallet_snapshots (
        platform TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        synced_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cart_snapshots (
        platform TEXT PRIMARY KEY,
        items_json TEXT NOT NULL,
        synced_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS candidates (
        id TEXT PRIMARY KEY,
        compare_group TEXT NOT NULL,
        category TEXT NOT NULL,
        platform TEXT NOT NULL,
        title TEXT NOT NULL,
        shop_name TEXT NOT NULL,
        url TEXT,
        net_price_cents INTEGER NOT NULL,
        trust_tier TEXT NOT NULL,
        verdict TEXT NOT NULL,
        score INTEGER NOT NULL,
        input_json TEXT NOT NULL,
        audit_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_candidates_group
        ON candidates (compare_group, score DESC, net_price_cents ASC);
    `);

    const initialVersion = this.getSchemaVersion();
    if (initialVersion > CURRENT_SCHEMA_VERSION) {
      throw new Error(
        `UNSUPPORTED_SCHEMA_VERSION: Ledger schema v${initialVersion} is newer than supported v${CURRENT_SCHEMA_VERSION}.`,
      );
    }
    if (initialVersion < CURRENT_SCHEMA_VERSION) {
      this.runMigrations();
    }
  }

  private runMigrations(): void {
    this.withImmediateTransaction(() => {
      // Re-read user_version inside BEGIN IMMEDIATE to prevent concurrent migration races
      const version = this.getSchemaVersion();
      if (version > CURRENT_SCHEMA_VERSION) {
        throw new Error(
          `UNSUPPORTED_SCHEMA_VERSION: Ledger schema v${version} is newer than supported v${CURRENT_SCHEMA_VERSION}.`,
        );
      }

      if (version < 1) {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS missions (
            id TEXT PRIMARY KEY,
            member_id TEXT NOT NULL,
            title TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('active', 'completed', 'archived')),
            payload_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          CREATE INDEX IF NOT EXISTS idx_missions_status_updated
            ON missions (status, updated_at DESC);

          CREATE TABLE IF NOT EXISTS profile_proposals (
            id TEXT PRIMARY KEY,
            member_id TEXT NOT NULL,
            patch_json TEXT NOT NULL,
            unset_json TEXT NOT NULL,
            diff_json TEXT NOT NULL,
            base_hash TEXT NOT NULL,
            source TEXT NOT NULL CHECK (source IN ('chat', 'mission')),
            mission_id TEXT,
            status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'rejected')),
            created_at TEXT NOT NULL,
            resolved_at TEXT
          );

          CREATE INDEX IF NOT EXISTS idx_proposals_member_status
            ON profile_proposals (member_id, status, created_at DESC);
        `);

        const columns = this.db.prepare("PRAGMA table_info(candidates)").all() as Array<{
          name: string;
        }>;
        const hasMissionId = columns.some((c) => c.name === "mission_id");
        if (!hasMissionId) {
          this.db.exec("ALTER TABLE candidates ADD COLUMN mission_id TEXT;");
        }

        this.db.exec(`
          CREATE INDEX IF NOT EXISTS idx_candidates_mission_group
            ON candidates (mission_id, compare_group);

          PRAGMA user_version = 1;
        `);
      }

      if (version < 2) {
        this.db.exec(`
          CREATE INDEX IF NOT EXISTS idx_missions_member_status
            ON missions (member_id, status, updated_at DESC);

          CREATE INDEX IF NOT EXISTS idx_proposals_status_created
            ON profile_proposals (status, created_at DESC);

          PRAGMA user_version = 2;
        `);
      }
    });
  }

  // --- L3 Live Cart & Wallet Snapshots ---

  saveCartSnapshot(platform: Platform, items: CheckoutItemInput[]): CheckoutItemInput[] {
    const validated = items.map((it) => CheckoutItemInputSchema.parse(it));
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO cart_snapshots (platform, items_json, synced_at)
      VALUES (?, ?, ?)
      ON CONFLICT(platform) DO UPDATE SET
        items_json = excluded.items_json,
        synced_at = excluded.synced_at
    `);
    stmt.run(platform, JSON.stringify(validated), now);
    return validated;
  }

  getLatestCart(platform: Platform): CheckoutItemInput[] {
    const stmt = this.db.prepare(`SELECT items_json FROM cart_snapshots WHERE platform = ?`);
    const row = stmt.get(platform) as { items_json: string } | undefined;
    if (!row) return [];
    const parsed = JSON.parse(row.items_json) as unknown[];
    return parsed.map((it) => CheckoutItemInputSchema.parse(it));
  }

  saveWalletSnapshot(snapshot: WalletSnapshot): WalletSnapshot {
    const validated = WalletSnapshotSchema.parse(snapshot);
    const stmt = this.db.prepare(`
      INSERT INTO wallet_snapshots (platform, payload_json, synced_at)
      VALUES (?, ?, ?)
      ON CONFLICT(platform) DO UPDATE SET
        payload_json = excluded.payload_json,
        synced_at = excluded.synced_at
    `);
    stmt.run(validated.platform, JSON.stringify(validated), validated.syncedAt);
    return validated;
  }

  getLatestWallet(platform: Platform): WalletSnapshot | null {
    const stmt = this.db.prepare(
      `SELECT payload_json FROM wallet_snapshots WHERE platform = ?`,
    );
    const row = stmt.get(platform) as { payload_json: string } | undefined;
    if (!row) return null;
    return WalletSnapshotSchema.parse(JSON.parse(row.payload_json));
  }

  listWallets(): WalletSnapshot[] {
    const stmt = this.db.prepare(
      `SELECT payload_json FROM wallet_snapshots ORDER BY platform ASC`,
    );
    const rows = stmt.all() as Array<{ payload_json: string }>;
    return rows.map((r) => WalletSnapshotSchema.parse(JSON.parse(r.payload_json)));
  }

  // --- L2 Mission Memory CRUD ---

  upsertMission(patch: MissionPatch): Mission {
    const validPatch = MissionPatchSchema.parse(patch);
    const now = new Date().toISOString();

    const existing = validPatch.id ? this.getMission(validPatch.id) : null;
    if (existing) {
      if (existing.status !== "active") {
        throw new Error(
          `MISSION_IMMUTABLE: Mission "${existing.id}" is "${existing.status}" and cannot be edited. Only status transitions are allowed.`,
        );
      }

      const merged = MissionSchema.parse({
        ...existing,
        memberId: validPatch.memberId ?? existing.memberId,
        title: validPatch.title ?? existing.title,
        scenario: validPatch.scenario ?? existing.scenario,
        anchors: validPatch.anchors ?? existing.anchors,
        budget:
          validPatch.budget !== undefined
            ? { ...(existing.budget ?? {}), ...validPatch.budget }
            : existing.budget,
        categoryRules: mergeCategoryRuleMap(existing.categoryRules, validPatch.categoryRules),
        research: validPatch.research ?? existing.research,
        outcome: validPatch.outcome ?? existing.outcome,
        createdAt: existing.createdAt,
        updatedAt: now,
      });

      this.db
        .prepare(
          `UPDATE missions
           SET member_id = ?, title = ?, status = ?, payload_json = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(merged.memberId, merged.title, merged.status, JSON.stringify(merged), now, merged.id);
      return merged;
    }

    if (!validPatch.title) {
      throw new Error("MISSION_TITLE_REQUIRED: Creating a new mission requires a non-empty title.");
    }

    const id =
      validPatch.id ?? `m_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    const created = MissionSchema.parse({
      id,
      memberId: validPatch.memberId ?? "me",
      title: validPatch.title,
      status: "active",
      scenario: validPatch.scenario ?? "",
      anchors: validPatch.anchors ?? [],
      budget: validPatch.budget,
      categoryRules: mergeCategoryRuleMap({}, validPatch.categoryRules),
      research: validPatch.research,
      outcome: validPatch.outcome,
      createdAt: now,
      updatedAt: now,
    });

    this.db
      .prepare(
        `INSERT INTO missions (id, member_id, title, status, payload_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        created.id,
        created.memberId,
        created.title,
        created.status,
        JSON.stringify(created),
        now,
        now,
      );
    return created;
  }

  getMission(id: string): Mission | null {
    const row = this.db.prepare(`SELECT * FROM missions WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return this.mapMissionRow(row);
  }

  listMissions(filter?: { status?: MissionStatus; memberId?: string }): Mission[] {
    const clauses: string[] = [];
    const args: string[] = [];
    if (filter?.status) {
      clauses.push("status = ?");
      args.push(filter.status);
    }
    if (filter?.memberId) {
      clauses.push("member_id = ?");
      args.push(filter.memberId);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const stmt = this.db.prepare(`
      SELECT * FROM missions
      ${whereSql}
      ORDER BY
        CASE status WHEN 'active' THEN 0 WHEN 'completed' THEN 1 ELSE 2 END ASC,
        updated_at DESC
    `);
    const rows = stmt.all(...args) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapMissionRow(r));
  }

  setMissionStatus(id: string, status: MissionStatus): Mission {
    const existing = this.getMission(id);
    if (!existing) {
      throw new Error(`MISSION_NOT_FOUND: Mission "${id}" does not exist.`);
    }
    const allowed = ALLOWED_MISSION_TRANSITIONS[existing.status];
    if (!allowed.includes(status)) {
      throw new Error(
        `INVALID_MISSION_TRANSITION: Cannot transition mission "${id}" from "${existing.status}" to "${status}".`,
      );
    }
    const now = new Date().toISOString();
    const updated = MissionSchema.parse({
      ...existing,
      status,
      updatedAt: now,
    });
    this.db
      .prepare(`UPDATE missions SET status = ?, payload_json = ?, updated_at = ? WHERE id = ?`)
      .run(status, JSON.stringify(updated), now, id);
    return updated;
  }

  closeMission(
    id: string,
    status: "completed" | "archived",
    outcome?: MissionOutcome,
  ): Mission {
    const existing = this.getMission(id);
    if (!existing) {
      throw new Error(`MISSION_NOT_FOUND: Mission "${id}" does not exist.`);
    }
    const allowed = ALLOWED_MISSION_TRANSITIONS[existing.status];
    if (!allowed.includes(status)) {
      throw new Error(
        `INVALID_MISSION_TRANSITION: Cannot close mission "${id}" from "${existing.status}" to "${status}".`,
      );
    }
    if (existing.status !== "active" && outcome !== undefined) {
      throw new Error(
        `MISSION_IMMUTABLE: Mission "${id}" is already "${existing.status}"; outcome cannot be modified.`,
      );
    }
    const validatedOutcome =
      outcome !== undefined ? MissionOutcomeSchema.parse(outcome) : existing.outcome;
    const now = new Date().toISOString();
    const updated = MissionSchema.parse({
      ...existing,
      status,
      outcome: validatedOutcome,
      updatedAt: now,
    });
    this.db
      .prepare(`UPDATE missions SET status = ?, payload_json = ?, updated_at = ? WHERE id = ?`)
      .run(status, JSON.stringify(updated), now, id);
    return updated;
  }

  // --- Candidates (Mission-Scoped with Legacy Unfiled Support) ---

  upsertCandidate(
    input: CandidateAuditInput,
    audit: CandidateAuditResult,
    missionId?: string,
  ): LedgerCandidateRecord {
    const validatedInput = CandidateAuditInputSchema.parse(input);
    const targetMissionId = missionId ?? validatedInput.missionId ?? undefined;

    return this.withImmediateTransaction(() => {
      if (targetMissionId) {
        const mission = this.getMission(targetMissionId);
        if (mission && mission.status !== "active") {
          throw new Error(
            `MISSION_IMMUTABLE: Cannot save candidate "${validatedInput.id}" into "${mission.status}" mission "${targetMissionId}".`,
          );
        }
      }

      const existingRow = this.db
        .prepare(`SELECT mission_id FROM candidates WHERE id = ?`)
        .get(validatedInput.id) as { mission_id: string | null } | undefined;

      if (existingRow && existingRow.mission_id !== null) {
        const existingMid = existingRow.mission_id;
        if (existingMid !== (targetMissionId ?? null)) {
          const prefix = (targetMissionId ?? "unfiled").slice(0, 12);
          throw new Error(
            `CANDIDATE_ID_IN_OTHER_MISSION: Candidate "${validatedInput.id}" already belongs to mission "${existingMid}". Use a mission-prefixed id such as "${prefix}_${validatedInput.id}".`,
          );
        }
      }

      const storedInput: CandidateAuditInput = targetMissionId
        ? { ...validatedInput, missionId: targetMissionId }
        : validatedInput;
      const now = new Date().toISOString();
      const stmt = this.db.prepare(`
        INSERT INTO candidates (
          id, mission_id, compare_group, category, platform, title, shop_name, url,
          net_price_cents, trust_tier, verdict, score, input_json, audit_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          mission_id = excluded.mission_id,
          compare_group = excluded.compare_group,
          category = excluded.category,
          platform = excluded.platform,
          title = excluded.title,
          shop_name = excluded.shop_name,
          url = excluded.url,
          net_price_cents = excluded.net_price_cents,
          trust_tier = excluded.trust_tier,
          verdict = excluded.verdict,
          score = excluded.score,
          input_json = excluded.input_json,
          audit_json = excluded.audit_json,
          updated_at = excluded.updated_at
      `);

      stmt.run(
        storedInput.id,
        targetMissionId ?? null,
        storedInput.compareGroup,
        storedInput.category,
        storedInput.platform,
        storedInput.title,
        storedInput.shopName,
        storedInput.url ?? null,
        storedInput.netPriceCents,
        audit.trustTier,
        audit.verdict,
        audit.score,
        JSON.stringify(storedInput),
        JSON.stringify(audit),
        now,
      );

      return {
        id: storedInput.id,
        missionId: targetMissionId,
        compareGroup: storedInput.compareGroup,
        category: storedInput.category,
        platform: storedInput.platform,
        title: storedInput.title,
        shopName: storedInput.shopName,
        url: storedInput.url,
        netPriceCents: storedInput.netPriceCents,
        trustTier: audit.trustTier,
        verdict: audit.verdict,
        score: audit.score,
        input: storedInput,
        audit,
        updatedAt: now,
      };
    });
  }

  /** Alias for `upsertCandidate` matching mission-scoped ledger terminology. */
  saveCandidate(
    input: CandidateAuditInput,
    audit: CandidateAuditResult,
    missionId?: string,
  ): LedgerCandidateRecord {
    return this.upsertCandidate(input, audit, missionId);
  }

  /**
   * Lists candidates in a compareGroup, optionally scoped by `missionId`:
   * - `missionId === undefined`: all rows across missions & unfiled (backward-compatible).
   * - `missionId === null`: only legacy/unfiled rows (`mission_id IS NULL`).
   * - `typeof missionId === "string"`: only rows belonging to that mission.
   *
   * Ordering: `verdict` (PASS > WARN > BLOCK) > `score` DESC > unitPrice (same basisUnit) ASC > `netPriceCents` ASC.
   */
  listCompareGroup(compareGroup: string, missionId?: string | null): LedgerCandidateRecord[] {
    let rows: Array<Record<string, unknown>>;
    if (missionId === undefined) {
      rows = this.db
        .prepare(`SELECT * FROM candidates WHERE compare_group = ?`)
        .all(compareGroup) as Array<Record<string, unknown>>;
    } else if (missionId === null) {
      rows = this.db
        .prepare(`SELECT * FROM candidates WHERE compare_group = ? AND mission_id IS NULL`)
        .all(compareGroup) as Array<Record<string, unknown>>;
    } else {
      rows = this.db
        .prepare(`SELECT * FROM candidates WHERE compare_group = ? AND mission_id = ?`)
        .all(compareGroup, missionId) as Array<Record<string, unknown>>;
    }

    const records = rows.map((r) => this.mapRow(r));
    // Strict weak ordering (total, transitive):
    // verdict (PASS > WARN > BLOCK) > score DESC > hasUnitPrice (with unitPrice first) > basisUnit ASC > unitPriceCents ASC > netPriceCents ASC > id ASC
    records.sort((a, b) => {
      const va = VERDICT_RANK[a.verdict] ?? 2;
      const vb = VERDICT_RANK[b.verdict] ?? 2;
      if (va !== vb) return va - vb;
      if (b.score !== a.score) return b.score - a.score;
      const ua = a.audit.unitPrice;
      const ub = b.audit.unitPrice;
      const hasA = ua !== undefined ? 0 : 1;
      const hasB = ub !== undefined ? 0 : 1;
      if (hasA !== hasB) return hasA - hasB;
      if (ua && ub) {
        if (ua.basisUnit !== ub.basisUnit) {
          return ua.basisUnit < ub.basisUnit ? -1 : 1;
        }
        if (ua.unitPriceCents !== ub.unitPriceCents) {
          return ua.unitPriceCents - ub.unitPriceCents;
        }
      }
      if (a.netPriceCents !== b.netPriceCents) {
        return a.netPriceCents - b.netPriceCents;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    return records;
  }

  listCompareGroups(missionId?: string | null): CompareGroupSummary[] {
    const whereSql =
      missionId === undefined
        ? ""
        : missionId === null
          ? "WHERE mission_id IS NULL"
          : "WHERE mission_id = ?";
    const args = typeof missionId === "string" ? [missionId] : [];
    const rows = this.db
      .prepare(
        `SELECT
          compare_group,
          COUNT(*) as count,
          SUM(CASE WHEN verdict = 'PASS' THEN 1 ELSE 0 END) as pass_count,
          MIN(net_price_cents) as best_net_price_cents
        FROM candidates
        ${whereSql}
        GROUP BY compare_group
        ORDER BY compare_group ASC`,
      )
      .all(...args) as Array<{
      compare_group: string;
      count: number;
      pass_count: number;
      best_net_price_cents: number;
    }>;

    return rows.map((r) => ({
      compareGroup: r.compare_group,
      count: Number(r.count),
      passCount: Number(r.pass_count),
      bestNetPriceCents: Number(r.best_net_price_cents),
    }));
  }

  listAllGroups(missionId?: string | null): CompareGroupSummary[] {
    return this.listCompareGroups(missionId);
  }

  deleteCandidate(id: string): boolean {
    const stmt = this.db.prepare(`DELETE FROM candidates WHERE id = ?`);
    const info = stmt.run(id);
    return Number(info.changes) > 0;
  }

  // --- L1 Profile Update Proposals ---

  createProfileProposal(params: CreateProfileProposalInput): ProfileProposal {
    if (params.memberId !== params.currentProfile.id) {
      throw new Error(
        `MEMBER_ID_MISMATCH: Proposal memberId "${params.memberId}" does not match currentProfile.id "${params.currentProfile.id}".`,
      );
    }

    const source = ProposalSourceSchema.parse(params.source ?? "chat");
    const validPatch = ProfilePatchSchema.parse(params.patch);
    const unset = params.unset ?? [];

    if (source === "mission") {
      const distillCheck = validateDistillPatch(validPatch, unset);
      if (!distillCheck.ok) {
        throw new Error(`DISTILL_WHITELIST_VIOLATION: ${distillCheck.reason}`);
      }
    }

    // Validate patch & unset whitelist and compute exact diff without mutating YAML
    const { diff } = applyProfilePatch(params.currentProfile, validPatch, unset);
    if (diff.length === 0) {
      throw new Error(
        "EMPTY_PROPOSAL_DIFF: Proposed patch and unset paths produce no changes to the current profile.",
      );
    }

    const baseHash = computeProfileHash(params.currentProfile);
    const now = new Date().toISOString();
    const id = `prop_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;

    const proposal = ProfileProposalSchema.parse({
      id,
      memberId: params.memberId,
      patch: validPatch,
      unset,
      diff,
      baseHash,
      source,
      missionId: params.missionId,
      status: "pending",
      createdAt: now,
    });

    this.withImmediateTransaction(() => {
      const pendingRow = this.db
        .prepare(
          `SELECT COUNT(*) as cnt FROM profile_proposals WHERE member_id = ? AND status = 'pending'`,
        )
        .get(params.memberId) as { cnt: number } | undefined;
      const pendingCount = Number(pendingRow?.cnt ?? 0);
      if (pendingCount >= MAX_PENDING_PROPOSALS_PER_MEMBER) {
        throw new Error(
          `PROPOSAL_CAP_REACHED: Member "${params.memberId}" already has ${MAX_PENDING_PROPOSALS_PER_MEMBER} pending proposals. Resolve existing proposals before creating more.`,
        );
      }

      this.db
        .prepare(
          `INSERT INTO profile_proposals (
            id, member_id, patch_json, unset_json, diff_json,
            base_hash, source, mission_id, status, created_at, resolved_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          proposal.id,
          proposal.memberId,
          JSON.stringify(proposal.patch),
          JSON.stringify(proposal.unset),
          JSON.stringify(proposal.diff),
          proposal.baseHash,
          proposal.source,
          proposal.missionId ?? null,
          proposal.status,
          proposal.createdAt,
        );
    });

    return proposal;
  }

  /** Rejects all pending proposals for a member (e.g. when deleting a member profile). Returns count rejected. */
  rejectMemberPendingProposals(memberId: string): number {
    const now = new Date().toISOString();
    const info = this.db
      .prepare(
        `UPDATE profile_proposals
         SET status = 'rejected', resolved_at = ?
         WHERE member_id = ? AND status = 'pending'`,
      )
      .run(now, memberId);
    return Number(info.changes);
  }

  getProposal(id: string): ProfileProposal | null {
    const row = this.db
      .prepare(`SELECT * FROM profile_proposals WHERE id = ?`)
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.mapProposalRow(row);
  }

  listPendingProposals(memberId?: string): ProfileProposal[] {
    const rows = memberId
      ? (this.db
          .prepare(
            `SELECT * FROM profile_proposals
             WHERE member_id = ? AND status = 'pending'
             ORDER BY created_at DESC`,
          )
          .all(memberId) as Array<Record<string, unknown>>)
      : (this.db
          .prepare(
            `SELECT * FROM profile_proposals
             WHERE status = 'pending'
             ORDER BY created_at DESC`,
          )
          .all() as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapProposalRow(r));
  }

  resolveProposal(
    id: string,
    decision: "accept" | "reject",
    profileStore: Pick<ProfileStore, "getProfile" | "saveProfile">,
  ): {
    proposal: ProfileProposal;
    appliedProfile?: ShoppingProfile;
    diff?: ProfileDiffEntry[];
  } {
    return this.withImmediateTransaction(() => {
      const existing = this.getProposal(id);
      if (!existing) {
        throw new Error(`PROPOSAL_NOT_FOUND: Proposal "${id}" does not exist.`);
      }
      if (existing.status !== "pending") {
        throw new Error(
          `PROPOSAL_ALREADY_RESOLVED: Proposal "${id}" is already "${existing.status}".`,
        );
      }

      const now = new Date().toISOString();
      if (decision === "reject") {
        const info = this.db
          .prepare(
            `UPDATE profile_proposals SET status = 'rejected', resolved_at = ? WHERE id = ? AND status = 'pending'`,
          )
          .run(now, id);
        if (Number(info.changes) !== 1) {
          throw new Error(`PROPOSAL_ALREADY_RESOLVED: Proposal "${id}" is no longer pending.`);
        }
        return {
          proposal: { ...existing, status: "rejected", resolvedAt: now },
        };
      }

      // Accept path: verify baseHash against canonical YAML before committing
      const currentProfile = profileStore.getProfile(existing.memberId);
      const currentHash = computeProfileHash(currentProfile);
      if (currentHash !== existing.baseHash) {
        let reDiff: ProfileDiffEntry[] = [];
        try {
          reDiff = applyProfilePatch(currentProfile, existing.patch, existing.unset).diff;
        } catch {
          // best-effort re-diff
        }
        throw new StaleProposalError({
          proposalId: existing.id,
          memberId: existing.memberId,
          expectedHash: existing.baseHash,
          actualHash: currentHash,
          reDiff,
        });
      }

      if (existing.source === "mission") {
        const distillCheck = validateDistillPatch(existing.patch, existing.unset);
        if (!distillCheck.ok) {
          throw new Error(`DISTILL_WHITELIST_VIOLATION: ${distillCheck.reason}`);
        }
      }

      const { profile: patched, diff } = applyProfilePatch(
        currentProfile,
        existing.patch,
        existing.unset,
      );

      // Update SQLite first inside BEGIN IMMEDIATE; if saveProfile throws, transaction rolls back atomically
      const info = this.db
        .prepare(
          `UPDATE profile_proposals SET status = 'accepted', resolved_at = ? WHERE id = ? AND status = 'pending'`,
        )
        .run(now, id);
      if (Number(info.changes) !== 1) {
        throw new Error(`PROPOSAL_ALREADY_RESOLVED: Proposal "${id}" is no longer pending.`);
      }

      const saved = profileStore.saveProfile(patched);

      return {
        proposal: { ...existing, status: "accepted", resolvedAt: now },
        appliedProfile: saved,
        diff,
      };
    });
  }

  close(): void {
    this.db.close();
  }

  private mapRow(r: Record<string, unknown>): LedgerCandidateRecord {
    return {
      id: String(r.id),
      missionId: r.mission_id ? String(r.mission_id) : undefined,
      compareGroup: String(r.compare_group),
      category: String(r.category),
      platform: String(r.platform) as Platform,
      title: String(r.title),
      shopName: String(r.shop_name),
      url: r.url ? String(r.url) : undefined,
      netPriceCents: Number(r.net_price_cents),
      trustTier: String(r.trust_tier),
      verdict: String(r.verdict),
      score: Number(r.score),
      input: JSON.parse(String(r.input_json)) as CandidateAuditInput,
      audit: JSON.parse(String(r.audit_json)) as CandidateAuditResult,
      updatedAt: String(r.updated_at),
    };
  }

  private mapMissionRow(r: Record<string, unknown>): Mission {
    const payload = JSON.parse(String(r.payload_json)) as Record<string, unknown>;
    return MissionSchema.parse({
      ...payload,
      id: String(r.id),
      memberId: String(r.member_id),
      title: String(r.title),
      status: String(r.status),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    });
  }

  private mapProposalRow(r: Record<string, unknown>): ProfileProposal {
    return ProfileProposalSchema.parse({
      id: String(r.id),
      memberId: String(r.member_id),
      patch: JSON.parse(String(r.patch_json)),
      unset: JSON.parse(String(r.unset_json)),
      diff: JSON.parse(String(r.diff_json)),
      baseHash: String(r.base_hash),
      source: String(r.source),
      missionId: r.mission_id ? String(r.mission_id) : undefined,
      status: String(r.status),
      createdAt: String(r.created_at),
      resolvedAt: r.resolved_at ? String(r.resolved_at) : undefined,
    });
  }
}
