import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CandidateAuditResult } from "./audit.js";
import type {
  CandidateAuditInput,
  CheckoutItemInput,
  Platform,
  WalletSnapshot,
} from "./types.js";
import { CheckoutItemInputSchema, WalletSnapshotSchema } from "./types.js";

export interface LedgerCandidateRecord {
  id: string;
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

export class ShoppingLedger {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;");
    }
    this.initSchema();
  }

  private initSchema(): void {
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
  }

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

  upsertCandidate(
    input: CandidateAuditInput,
    audit: CandidateAuditResult,
  ): LedgerCandidateRecord {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      INSERT INTO candidates (
        id, compare_group, category, platform, title, shop_name, url,
        net_price_cents, trust_tier, verdict, score, input_json, audit_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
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
      input.id,
      input.compareGroup,
      input.category,
      input.platform,
      input.title,
      input.shopName,
      input.url ?? null,
      input.netPriceCents,
      audit.trustTier,
      audit.verdict,
      audit.score,
      JSON.stringify(input),
      JSON.stringify(audit),
      now,
    );

    return {
      id: input.id,
      compareGroup: input.compareGroup,
      category: input.category,
      platform: input.platform,
      title: input.title,
      shopName: input.shopName,
      url: input.url,
      netPriceCents: input.netPriceCents,
      trustTier: audit.trustTier,
      verdict: audit.verdict,
      score: audit.score,
      input,
      audit,
      updatedAt: now,
    };
  }

  listCompareGroup(compareGroup: string): LedgerCandidateRecord[] {
    const stmt = this.db.prepare(`
      SELECT * FROM candidates
      WHERE compare_group = ?
      ORDER BY
        CASE verdict WHEN 'PASS' THEN 0 WHEN 'WARN' THEN 1 ELSE 2 END ASC,
        score DESC,
        net_price_cents ASC
    `);
    const rows = stmt.all(compareGroup) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapRow(r));
  }

  listAllGroups(): Array<{
    compareGroup: string;
    count: number;
    passCount: number;
    bestNetPriceCents: number;
  }> {
    const stmt = this.db.prepare(`
      SELECT
        compare_group,
        COUNT(*) as count,
        SUM(CASE WHEN verdict = 'PASS' THEN 1 ELSE 0 END) as pass_count,
        MIN(net_price_cents) as best_net_price_cents
      FROM candidates
      GROUP BY compare_group
      ORDER BY compare_group ASC
    `);
    const rows = stmt.all() as Array<{
      compare_group: string;
      count: number;
      pass_count: number;
      best_net_price_cents: number;
    }>;
    return rows.map((r) => ({
      compareGroup: r.compare_group,
      count: r.count,
      passCount: r.pass_count,
      bestNetPriceCents: r.best_net_price_cents,
    }));
  }

  deleteCandidate(id: string): boolean {
    const stmt = this.db.prepare(`DELETE FROM candidates WHERE id = ?`);
    const info = stmt.run(id);
    return Number(info.changes) > 0;
  }

  close(): void {
    this.db.close();
  }

  private mapRow(r: Record<string, unknown>): LedgerCandidateRecord {
    return {
      id: String(r.id),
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
}
