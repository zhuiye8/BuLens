import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  applyProfilePatch,
  assessLead,
  assessResearchBrief,
  assessWalletFreshness,
  auditCandidate,
  CategoryConstraintSchema,
  computeProfileHash,
  computeUnitPrice,
  createDefaultCleanFitProfile,
  createDefaultProfile,
  CURRENT_SCHEMA_VERSION,
  extractRegistrableDomain,
  isDirectProfileWriteAllowed,
  loadProfile,
  MAX_PENDING_PROPOSALS_PER_MEMBER,
  MissionBudgetSchema,
  NumericRangeSchema,
  ProfileStore,
  ResearchBriefSchema,
  ResearchNegativeCheckSchema,
  ResearchSourceSchema,
  resolveEffectiveRule,
  sanitizeProfileId,
  saveProfileAtomic,
  serializeProfileYaml,
  ShoppingLedger,
  ShoppingProfileSchema,
  sortObjectKeys,
  StaleProposalError,
  validateDistillPatch,
  type CandidateAuditInput,
  type CheckoutItemInput,
  type Mission,
  type ResearchBrief,
  type ResearchLead,
} from "@buylens/core";

const NOW_ISO = "2026-12-18T12:00:00Z";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeBaseCandidate(overrides: Partial<CandidateAuditInput> = {}): CandidateAuditInput {
  return {
    id: "cand_1",
    compareGroup: "charger",
    category: "charger_3c",
    platform: "jd",
    title: "氮化镓快充头 65W Type-C",
    brand: "Anker",
    shopName: "Anker京东自营官方旗舰店",
    shopBadges: ["京东自营"],
    listedPriceCents: 15900,
    netPriceCents: 12900,
    hasWashLabelEvidence: false,
    hasSizeChartEvidence: false,
    evidenceImages: [],
    buyerReviewRisks: [],
    ...overrides,
  };
}

describe("Memory & Multi-Category Suite — 1. L1 Profile Generalization & Write Safety", () => {
  it("M01. Legacy Clean Fit YAML round-trips byte-stable without adding new keys or timestamps", () => {
    const tmpDir = makeTempDir("curato-l1-rt-");
    const file = path.join(tmpDir, "me.yaml");
    try {
      const legacy = createDefaultCleanFitProfile();
      saveProfileAtomic(file, legacy);
      const firstBytes = fs.readFileSync(file, "utf-8");
      const firstHash = computeProfileHash(legacy);

      const reloaded = loadProfile(file);
      saveProfileAtomic(file, reloaded);
      const secondBytes = fs.readFileSync(file, "utf-8");
      const secondHash = computeProfileHash(reloaded);

      expect(secondBytes).toBe(firstBytes);
      expect(secondHash).toBe(firstHash);
      expect(firstBytes).not.toContain("updatedAt");
      expect(firstBytes).not.toContain("createdAt");
      expect(firstBytes).not.toContain("globalRules");
      expect(firstBytes).not.toContain("principles");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("M02. Default ProfileStore uses neutral all-category seed without apparel persona or fake measurements", () => {
    const tmpDir = makeTempDir("curato-l1-seed-");
    try {
      const store = new ProfileStore(tmpDir);
      const me = store.getProfile("me");
      expect(me.id).toBe("me");
      expect(me.demographics.heightCm).toBeUndefined();
      expect(me.demographics.weightKg).toBeUndefined();
      expect(me.style).toBeUndefined();
      expect(me.laundry).toBeUndefined();
      expect(Object.keys(me.categoryRules)).toHaveLength(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("M03. Minimal profile without style/laundry/height audits cleanly without throwing", () => {
    const minimal = ShoppingProfileSchema.parse({
      id: "bob",
      displayName: "小李",
      relation: "friend",
    });
    expect(minimal.style).toBeUndefined();
    expect(minimal.laundry).toBeUndefined();
    expect(minimal.demographics.heightCm).toBeUndefined();

    const res = auditCandidate(
      makeBaseCandidate({
        careInstructions: "不可水洗，仅专业干洗",
      }),
      minimal,
    );
    expect(res.verdict).toBe("WARN");
    expect(res.ruleSource).toBe("none");
    expect(res.flags.some((f) => f.code === "UNKNOWN_CATEGORY_RULE")).toBe(true);
    expect(res.flags.some((f) => f.code === "DRY_CLEAN_ONLY")).toBe(false);
  });

  it("M04. applyProfilePatch merges objects recursively and preserves hidden fields (wardrobe, laundry, notes, rules)", () => {
    const base = {
      ...createDefaultCleanFitProfile(),
      notes: "长期备注：不买预售超过15天",
    };
    const { profile: patched, diff } = applyProfilePatch(base, {
      demographics: { waistCm: 84 },
      style: { preferredColors: ["炭黑", "深藏青"] },
      principles: ["优先看实测数据", "拒绝智商税"],
      globalRules: { avoidBrands: ["杂牌X"] },
    });

    // Preserved unpatched fields
    expect(patched.style?.existingWardrobe).toEqual(base.style?.existingWardrobe);
    expect(patched.style?.targetVibe).toBe(base.style?.targetVibe);
    expect(patched.laundry).toEqual(base.laundry);
    expect(patched.notes).toBe("长期备注：不买预售超过15天");
    expect(patched.categoryRules["insole"]).toEqual(base.categoryRules["insole"]);
    expect(patched.demographics.heightCm).toBe(172);

    // Updated fields
    expect(patched.demographics.waistCm).toBe(84);
    expect(patched.style?.preferredColors).toEqual(["炭黑", "深藏青"]);
    expect(patched.principles).toEqual(["优先看实测数据", "拒绝智商税"]);
    expect(patched.globalRules?.avoidBrands).toEqual(["杂牌X"]);
    expect(diff.some((d) => d.path === "demographics.waistCm" && d.op === "add")).toBe(true);
    expect(diff.some((d) => d.path === "style.preferredColors" && d.op === "update")).toBe(true);
  });

  it("M05. unset clears only whitelisted dotted paths and rejects forbidden/unknown paths", () => {
    const base = createDefaultCleanFitProfile();
    const { profile: cleared, diff } = applyProfilePatch(
      base,
      {},
      [
        "demographics.heightCm",
        "style.targetVibe",
        "categoryRules.insole.notes",
        "categoryRules.insole.numericRanges.height_cm",
      ],
    );

    expect(cleared.demographics.heightCm).toBeUndefined();
    expect(cleared.demographics.weightKg).toBe(72); // untouched
    expect(cleared.style?.targetVibe).toBeUndefined();
    expect(cleared.style?.existingWardrobe).toHaveLength(4); // untouched
    expect(cleared.categoryRules["insole"]?.notes).toBeUndefined();
    expect(cleared.categoryRules["insole"]?.numericRanges["height_cm"]).toBeUndefined();
    expect(diff.filter((d) => d.op === "unset")).toHaveLength(4);

    // Reject identity / non-whitelisted / prototype-pollution paths
    expect(() => applyProfilePatch(base, {}, ["id"])).toThrow(/UNSET_PATH_NOT_ALLOWED/);
    expect(() => applyProfilePatch(base, {}, ["displayName"])).toThrow(/UNSET_PATH_NOT_ALLOWED/);
    expect(() => applyProfilePatch(base, {}, ["relation"])).toThrow(/UNSET_PATH_NOT_ALLOWED/);
    expect(() => applyProfilePatch(base, {}, ["demographics.__proto__"])).toThrow(
      /UNSET_PATH_NOT_ALLOWED/,
    );
    expect(() => applyProfilePatch(base, {}, ["unknown.path"])).toThrow(/UNSET_PATH_NOT_ALLOWED/);
  });

  it("M06. mergeImportedProfiles creates NO fake 168cm/60kg/待补充 fallbacks for sparse imports", () => {
    const tmpDir = makeTempDir("curato-import-");
    try {
      const store = new ProfileStore(tmpDir);
      const res = store.mergeImportedProfiles([
        {
          source: "jd",
          name: "爸爸",
          shoeSize: "43",
        },
      ]);
      expect(res.createdIds).toEqual(["爸爸"]);
      const dad = store.getProfile("爸爸");
      expect(dad.demographics.shoeSize).toBe("43");
      expect(dad.demographics.heightCm).toBeUndefined();
      expect(dad.demographics.weightKg).toBeUndefined();
      expect(dad.demographics.bodyType).toBeUndefined();
      expect(dad.style).toBeUndefined();
      expect(dad.laundry).toBeUndefined();
      expect(res.diffs["爸爸"]?.length).toBeGreaterThan(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("M06b. mergeImportedProfiles preserves all fields across duplicate records, sanitizeProfileId caps at 64 chars, and sortObjectKeys strips __proto__", () => {
    const tmpDir = makeTempDir("curato-import-dup-");
    try {
      const store = new ProfileStore(tmpDir);
      const res = store.mergeImportedProfiles([
        { source: "jd", name: "妈妈", heightCm: 162 },
        { source: "jd", name: "妈妈", shoeSize: "37" },
        { source: "jd", name: "自己", heightCm: 175 },
        { source: "jd", name: "本人", waistCm: 84 },
      ]);
      expect(res.createdIds).toEqual(["妈妈"]);
      expect(res.updatedIds).toEqual(["me"]);
      expect(store.getProfile("妈妈").demographics).toEqual({ heightCm: 162, shoeSize: "37" });
      expect(store.getProfile("me").demographics).toEqual({ heightCm: 175, waistCm: 84 });

      // createProfile & patchProfile round-trip
      const created = store.createProfile({
        id: "sister",
        displayName: "姐姐",
        relation: "family",
        patch: { principles: ["少而精"] },
      });
      expect(created.principles).toEqual(["少而精"]);
      const patched = store.patchProfile("sister", { demographics: { shoeSize: "38" } });
      expect(patched.beforeHash).not.toBe(patched.afterHash);
      expect(patched.profile.demographics.shoeSize).toBe("38");

      // sanitizeProfileId caps at 64 chars
      expect(sanitizeProfileId("a".repeat(100)).length).toBe(64);

      // sortObjectKeys strips __proto__ and uses deterministic UTF-16 code-unit ordering
      const malicious = JSON.parse('{"b":1,"A":2,"__proto__":{"polluted":true}}') as Record<
        string,
        unknown
      >;
      const sorted = sortObjectKeys(malicious);
      expect(Object.keys(sorted)).toEqual(["A", "b"]);
      expect(Object.prototype.hasOwnProperty.call(sorted, "__proto__")).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("M07. Proposals do NOT mutate YAML until accepted; reject leaves YAML unchanged; stale baseHash is refused with reDiff", () => {
    const tmpDir = makeTempDir("curato-prop-");
    const ledger = new ShoppingLedger(":memory:");
    try {
      const store = new ProfileStore(tmpDir);
      const beforeYaml = serializeProfileYaml(store.getProfile("me"));

      // Create proposal 1 (will be rejected)
      const pReject = ledger.createProfileProposal({
        memberId: "me",
        currentProfile: store.getProfile("me"),
        patch: { principles: ["绝不买预售"] },
        source: "chat",
      });
      // YAML must NOT have changed yet
      expect(serializeProfileYaml(store.getProfile("me"))).toBe(beforeYaml);
      expect(ledger.listPendingProposals("me")).toHaveLength(1);

      const rejected = ledger.resolveProposal(pReject.id, "reject", store);
      expect(rejected.proposal.status).toBe("rejected");
      expect(serializeProfileYaml(store.getProfile("me"))).toBe(beforeYaml);

      // Create two proposals against the same baseHash
      const p1 = ledger.createProfileProposal({
        memberId: "me",
        currentProfile: store.getProfile("me"),
        patch: { trustedBrands: ["Anker", "绿联"] },
        source: "chat",
      });
      const p2 = ledger.createProfileProposal({
        memberId: "me",
        currentProfile: store.getProfile("me"),
        patch: { globalRules: { minTrustTier: "T2" } },
        source: "chat",
      });

      // Accepting p1 commits YAML
      const accepted = ledger.resolveProposal(p1.id, "accept", store);
      expect(accepted.proposal.status).toBe("accepted");
      expect(store.getProfile("me").trustedBrands).toEqual(["Anker", "绿联"]);

      // Accepting p2 now MUST fail with STALE_BASE_HASH and provide reDiff
      let caught: unknown;
      try {
        ledger.resolveProposal(p2.id, "accept", store);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(StaleProposalError);
      const staleErr = caught as StaleProposalError;
      expect(staleErr.code).toBe("STALE_BASE_HASH");
      expect(staleErr.reDiff.some((d) => d.path === "globalRules.minTrustTier")).toBe(true);
      // YAML still reflects only p1
      expect(store.getProfile("me").globalRules).toBeUndefined();
    } finally {
      ledger.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("M08. Mission distill whitelist rejects demographics/style/notes and allows principles/trustedBrands/globalRules/categoryRules", () => {
    const ledger = new ShoppingLedger(":memory:");
    try {
      const profile = createDefaultProfile();

      expect(validateDistillPatch({ demographics: { heightCm: 175 } }).ok).toBe(false);
      expect(validateDistillPatch({}, ["demographics.heightCm"]).ok).toBe(false);
      expect(validateDistillPatch({ notes: "injected" }).ok).toBe(false);
      expect(
        validateDistillPatch({
          principles: ["优先国标一级能效"],
          trustedBrands: ["美的"],
          globalRules: { avoidBrands: ["山寨牌"] },
          categoryRules: { air_purifier: { minTrustTier: "T2" } },
        }).ok,
      ).toBe(true);

      expect(() =>
        ledger.createProfileProposal({
          memberId: "me",
          currentProfile: profile,
          patch: { demographics: { weightKg: 70 } },
          source: "mission",
          missionId: "m_1",
        }),
      ).toThrow(/DISTILL_WHITELIST_VIOLATION/);

      const okProp = ledger.createProfileProposal({
        memberId: "me",
        currentProfile: profile,
        patch: {
          principles: ["3C只买T1/T2"],
          categoryRules: { charger_3c: { minTrustTier: "T2" } },
        },
        source: "mission",
        missionId: "m_1",
      });
      expect(okProp.source).toBe("mission");
      expect(okProp.missionId).toBe("m_1");
    } finally {
      ledger.close();
    }
  });

  it("M09. Pending proposal cap strictly holds at 5 per member and opt-in env helper is false by default", () => {
    const tmpDir = makeTempDir("curato-cap-");
    const ledger = new ShoppingLedger(":memory:");
    try {
      const store = new ProfileStore(tmpDir);
      const profile = store.getProfile("me");

      const createdIds: string[] = [];
      for (let i = 0; i < MAX_PENDING_PROPOSALS_PER_MEMBER; i++) {
        const p = ledger.createProfileProposal({
          memberId: "me",
          currentProfile: profile,
          patch: { principles: [`原则#${i + 1}`] },
          source: "chat",
        });
        createdIds.push(p.id);
      }
      expect(ledger.listPendingProposals("me")).toHaveLength(5);

      expect(() =>
        ledger.createProfileProposal({
          memberId: "me",
          currentProfile: profile,
          patch: { principles: ["第6条"] },
          source: "chat",
        }),
      ).toThrow(/PROPOSAL_CAP_REACHED/);

      // Rejecting one frees capacity
      ledger.resolveProposal(createdIds[0]!, "reject", store);
      const p6 = ledger.createProfileProposal({
        memberId: "me",
        currentProfile: profile,
        patch: { principles: ["第6条成功"] },
        source: "chat",
      });
      expect(p6.status).toBe("pending");

      expect(isDirectProfileWriteAllowed({})).toBe(false);
      expect(isDirectProfileWriteAllowed({ CURATO_ALLOW_DIRECT_PROFILE_WRITES: "0" })).toBe(false);
      expect(isDirectProfileWriteAllowed({ CURATO_ALLOW_DIRECT_PROFILE_WRITES: "1" })).toBe(true);
    } finally {
      ledger.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("M09b. Proposals reject memberId mismatch, no-op diffs, and double resolution; rejectMemberPendingProposals bulk-rejects", () => {
    const tmpDir = makeTempDir("curato-prop-edge-");
    const ledger = new ShoppingLedger(":memory:");
    try {
      const store = new ProfileStore(tmpDir);
      const me = store.getProfile("me");

      // memberId mismatch rejected
      expect(() =>
        ledger.createProfileProposal({
          memberId: "mom",
          currentProfile: me,
          patch: { principles: ["test"] },
        }),
      ).toThrow(/MEMBER_ID_MISMATCH/);

      // Empty/no-op diff rejected
      expect(() =>
        ledger.createProfileProposal({
          memberId: "me",
          currentProfile: me,
          patch: { displayName: me.displayName },
        }),
      ).toThrow(/EMPTY_PROPOSAL_DIFF/);

      const p1 = ledger.createProfileProposal({
        memberId: "me",
        currentProfile: me,
        patch: { principles: ["原则A"] },
      });
      const p2 = ledger.createProfileProposal({
        memberId: "me",
        currentProfile: me,
        patch: { trustedBrands: ["Anker"] },
      });
      ledger.resolveProposal(p1.id, "reject", store);
      expect(() => ledger.resolveProposal(p1.id, "reject", store)).toThrow(
        /PROPOSAL_ALREADY_RESOLVED/,
      );

      // Bulk-reject remaining pending proposals for "me"
      const rejectedCount = ledger.rejectMemberPendingProposals("me");
      expect(rejectedCount).toBe(1);
      expect(ledger.getProposal(p2.id)?.status).toBe("rejected");
      expect(ledger.listPendingProposals("me")).toHaveLength(0);
    } finally {
      ledger.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Memory & Multi-Category Suite — 2. SQLite v0->v1 Migration & L2 Missions", () => {
  it("M10. Legacy v0 & v1 SQLite DBs migrate cleanly to current schema version preserving rows, reopen is idempotent, and future schema versions throw", () => {
    const tmpDir = makeTempDir("curato-v0-");
    const dbPath = path.join(tmpDir, "ledger.db");
    try {
      // Simulate a real v0 database (no mission_id column, no missions/proposals tables, user_version=0)
      const rawDb = new DatabaseSync(dbPath);
      try {
        rawDb.exec(`
          CREATE TABLE wallet_snapshots (
            platform TEXT PRIMARY KEY,
            payload_json TEXT NOT NULL,
            synced_at TEXT NOT NULL
          );
          CREATE TABLE cart_snapshots (
            platform TEXT PRIMARY KEY,
            items_json TEXT NOT NULL,
            synced_at TEXT NOT NULL
          );
          CREATE TABLE candidates (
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
        `);
        const legacyInput = makeBaseCandidate({
          id: "legacy_row_1",
          compareGroup: "pants",
          category: "pants",
        });
        const legacyAudit = {
          candidateId: "legacy_row_1",
          compareGroup: "pants",
          trustTier: "T1",
          trustReason: "官旗",
          verdict: "PASS",
          score: 100,
          flags: [],
          missingFields: [],
          followUpQuestions: [],
        };
        rawDb
          .prepare(
            `INSERT INTO candidates (id, compare_group, category, platform, title, shop_name, url, net_price_cents, trust_tier, verdict, score, input_json, audit_json, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            legacyInput.id,
            legacyInput.compareGroup,
            legacyInput.category,
            legacyInput.platform,
            legacyInput.title,
            legacyInput.shopName,
            legacyInput.netPriceCents,
            "T1",
            "PASS",
            100,
            JSON.stringify(legacyInput),
            JSON.stringify(legacyAudit),
            NOW_ISO,
          );
      } finally {
        rawDb.close();
      }

      // Open with ShoppingLedger -> triggers v0 -> v2 migration
      const ledger1 = new ShoppingLedger(dbPath);
      try {
        expect(ledger1.getSchemaVersion()).toBe(CURRENT_SCHEMA_VERSION);
        const unfiled = ledger1.listCompareGroup("pants", null);
        expect(unfiled).toHaveLength(1);
        expect(unfiled[0]!.id).toBe("legacy_row_1");
        expect(unfiled[0]!.missionId).toBeUndefined();
      } finally {
        ledger1.close();
      }

      // Reopen again -> idempotent
      const ledger2 = new ShoppingLedger(dbPath);
      try {
        expect(ledger2.getSchemaVersion()).toBe(CURRENT_SCHEMA_VERSION);
        expect(ledger2.listCompareGroup("pants", null)).toHaveLength(1);
      } finally {
        ledger2.close();
      }

      // Simulate v1 -> v2 upgrade and verify v2 indexes are created
      const downgradeDb = new DatabaseSync(dbPath);
      try {
        downgradeDb.exec(`
          DROP INDEX IF EXISTS idx_missions_member_status;
          DROP INDEX IF EXISTS idx_proposals_status_created;
          PRAGMA user_version = 1;
        `);
      } finally {
        downgradeDb.close();
      }
      const ledgerV2 = new ShoppingLedger(dbPath);
      try {
        expect(ledgerV2.getSchemaVersion()).toBe(2);
      } finally {
        ledgerV2.close();
      }

      // Future schema version (> CURRENT_SCHEMA_VERSION) must be refused
      const futureDb = new DatabaseSync(dbPath);
      try {
        futureDb.exec("PRAGMA user_version = 99;");
      } finally {
        futureDb.close();
      }
      expect(() => new ShoppingLedger(dbPath)).toThrow(/UNSUPPORTED_SCHEMA_VERSION/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("M11. Same compareGroup in two missions stays isolated; cross-mission id collision refused; NULL row adoption allowed", () => {
    const ledger = new ShoppingLedger(":memory:");
    const profile = createDefaultCleanFitProfile();
    try {
      const m1 = ledger.upsertMission({ id: "m_winter", title: "冬季穿搭", memberId: "me" });
      const m2 = ledger.upsertMission({ id: "m_commute", title: "春夏通勤", memberId: "me" });

      const c1 = makeBaseCandidate({
        id: "m_winter_pants_1",
        compareGroup: "pants",
        category: "pants",
        title: "炭黑宽直筒西裤",
        shopName: "优衣库官方旗舰店",
        netPriceCents: 24900,
      });
      const c2 = makeBaseCandidate({
        id: "m_commute_pants_1",
        compareGroup: "pants",
        category: "pants",
        title: "藏青轻薄西裤",
        shopName: "优衣库官方旗舰店",
        netPriceCents: 19900,
      });
      const legacyUnfiled = makeBaseCandidate({
        id: "legacy_adoptable",
        compareGroup: "pants",
        category: "pants",
        title: "历史未归档裤子",
        shopName: "优衣库官方旗舰店",
        netPriceCents: 22900,
      });

      ledger.saveCandidate(c1, auditCandidate(c1, profile, m1), m1.id);
      ledger.saveCandidate(c2, auditCandidate(c2, profile, m2), m2.id);
      ledger.saveCandidate(legacyUnfiled, auditCandidate(legacyUnfiled, profile));

      expect(ledger.listCompareGroup("pants", m1.id).map((r) => r.id)).toEqual(["m_winter_pants_1"]);
      expect(ledger.listCompareGroup("pants", m2.id).map((r) => r.id)).toEqual(["m_commute_pants_1"]);
      expect(ledger.listCompareGroup("pants", null).map((r) => r.id)).toEqual(["legacy_adoptable"]);
      expect(ledger.listCompareGroups(m1.id)).toHaveLength(1);

      // Cross-mission id collision must be refused
      expect(() =>
        ledger.saveCandidate(
          { ...c1, missionId: m2.id },
          auditCandidate(c1, profile, m2),
          m2.id,
        ),
      ).toThrow(/CANDIDATE_ID_IN_OTHER_MISSION/);

      // Legacy NULL row CAN be adopted into m1
      const adopted = ledger.saveCandidate(
        legacyUnfiled,
        auditCandidate(legacyUnfiled, profile, m1),
        m1.id,
      );
      expect(adopted.missionId).toBe(m1.id);
      expect(ledger.listCompareGroup("pants", null)).toHaveLength(0);
      expect(ledger.listCompareGroup("pants", m1.id)).toHaveLength(2);
    } finally {
      ledger.close();
    }
  });

  it("M11b. listCompareGroup maintains strict weak ordering across mixed unitPrice/basisUnit; cart snapshots & mission filters work", () => {
    const ledger = new ShoppingLedger(":memory:");
    const profile = ShoppingProfileSchema.parse({
      id: "me",
      displayName: "我自己",
      categoryRules: { snack: { label: "零食" } },
    });
    try {
      const cA = makeBaseCandidate({
        id: "cand_A",
        compareGroup: "mix",
        category: "snack",
        netPriceCents: 2000,
        unitQuantity: 2000,
        unit: "g", // ¥1.00/100g
      });
      const cB = makeBaseCandidate({
        id: "cand_B",
        compareGroup: "mix",
        category: "snack",
        netPriceCents: 1500, // no unitPrice
      });
      const cC = makeBaseCandidate({
        id: "cand_C",
        compareGroup: "mix",
        category: "snack",
        netPriceCents: 1000,
        unitQuantity: 200,
        unit: "g", // ¥5.00/100g
      });
      // Insert in reverse order to confirm input-order independence and transitivity
      ledger.saveCandidate(cC, auditCandidate(cC, profile));
      ledger.saveCandidate(cB, auditCandidate(cB, profile));
      ledger.saveCandidate(cA, auditCandidate(cA, profile));
      // A (¥1/100g) MUST beat C (¥5/100g), followed by B (no unit price)
      expect(ledger.listCompareGroup("mix").map((r) => r.id)).toEqual([
        "cand_A",
        "cand_C",
        "cand_B",
      ]);

      // Cart snapshot round-trip
      const cartItem: CheckoutItemInput = {
        id: "cart_1",
        title: "测试商品",
        platform: "jd",
        shopName: "京东自营",
        qty: 1,
        listedPriceCents: 9900,
        storeDiscountCents: 0,
        officialInstantOffCents: 0,
        storeCouponCents: 0,
        storeCouponMinSpendCents: 0,
        memberDiscountEligible: false,
        cashSubsidyCents: 0,
        coinDiscountCents: 0,
        voucherEligible: true,
        voucherScope: "physical",
        crossStoreEligible: false,
        shippingCents: 0,
        returnUncertain: false,
        isFiller: false,
      };
      ledger.saveCartSnapshot("jd", [cartItem]);
      expect(ledger.getLatestCart("jd")).toHaveLength(1);
      expect(ledger.getLatestCart("taobao")).toHaveLength(0);

      // listMissions filters by status & memberId
      const mMe = ledger.upsertMission({ title: "我的任务", memberId: "me" });
      ledger.upsertMission({ title: "妈妈任务", memberId: "mom" });
      ledger.setMissionStatus(mMe.id, "archived");
      expect(ledger.listMissions({ memberId: "mom" })).toHaveLength(1);
      expect(ledger.listMissions({ memberId: "me", status: "archived" })).toHaveLength(1);
      expect(ledger.listMissions({ memberId: "me", status: "active" })).toHaveLength(0);
    } finally {
      ledger.close();
    }
  });

  it("M12. Completed and archived missions are immutable apart from valid status transitions", () => {
    const ledger = new ShoppingLedger(":memory:");
    const profile = createDefaultProfile();
    try {
      const m = ledger.upsertMission({
        id: "m_desk",
        title: "书桌改造",
        anchors: [{ label: "1.4m 实木书桌" }],
      });

      // active -> archived -> active allowed
      const archived = ledger.setMissionStatus(m.id, "archived");
      expect(archived.status).toBe("archived");

      // Archived mission cannot be edited or receive candidates
      expect(() => ledger.upsertMission({ id: m.id, title: "改名失败" })).toThrow(
        /MISSION_IMMUTABLE/,
      );
      const cand = makeBaseCandidate({ id: "desk_lamp_1", compareGroup: "lamp", category: "lamp" });
      expect(() =>
        ledger.saveCandidate(cand, auditCandidate(cand, profile, archived), m.id),
      ).toThrow(/MISSION_IMMUTABLE/);
      // Archived cannot jump straight to completed
      expect(() => ledger.closeMission(m.id, "completed")).toThrow(/INVALID_MISSION_TRANSITION/);

      // Reactivate archived -> active
      const reactivated = ledger.setMissionStatus(m.id, "active");
      expect(reactivated.status).toBe("active");

      // active -> completed with outcome
      const completed = ledger.closeMission(m.id, "completed", {
        summary: "最终购入明基护眼灯",
        chosenCandidateIds: ["desk_lamp_1"],
      });
      expect(completed.status).toBe("completed");
      expect(completed.outcome?.summary).toContain("明基");

      // Completed mission cannot be edited or transitioned back to active
      expect(() => ledger.upsertMission({ id: m.id, scenario: "新场景" })).toThrow(
        /MISSION_IMMUTABLE/,
      );
      expect(() => ledger.setMissionStatus(m.id, "active")).toThrow(/INVALID_MISSION_TRANSITION/);

      // Completed -> archived allowed
      const archivedAfterComplete = ledger.setMissionStatus(m.id, "archived");
      expect(archivedAfterComplete.status).toBe("archived");
    } finally {
      ledger.close();
    }
  });
});

describe("Memory & Multi-Category Suite — 3. Rules Merge, Multi-Category Audit & Integer Unit Price", () => {
  it("M13. resolveEffectiveRule covers L1-only, L2-only, merged, none (#25b intact), and globalRules block/warn", () => {
    const profile = ShoppingProfileSchema.parse({
      id: "me",
      displayName: "我自己",
      globalRules: {
        bannedKeywords: ["山寨", "三无"],
        avoidBrands: ["雷区品牌"],
        minTrustTier: "T2",
      },
      categoryRules: {
        base_tee: {
          label: "打底T恤",
          budgetCentsRange: [8000, 18000],
          requiredSpecs: ["color"],
          bannedKeywords: ["透肉"],
          requireComposition: true,
          requireSizeChart: true,
          minCottonPercent: 90,
          numericRanges: {
            gsm: { min: 240, max: 280, hardMin: 220, unit: "g" },
            length_cm: { min: 67, max: 71, unit: "cm" },
          },
        },
      },
    });

    const mission: Mission = {
      id: "m_mix",
      memberId: "me",
      title: "综合采购",
      status: "active",
      scenario: "测试规则合并",
      anchors: [],
      categoryRules: {
        base_tee: {
          budgetCentsRange: [10000, 22000],
          bannedKeywords: ["大LOGO"],
          requiredSpecs: ["collar_type"],
          numericRanges: {
            gsm: { min: 260, max: 300, hardMin: 250, unit: "g" },
          },
        },
        desk_lamp: {
          label: "护眼台灯",
          minTrustTier: "T2",
          requiredSpecs: ["cri"],
          numericRanges: {
            power_w: { min: 10, max: 24, hardMin: 8, unit: "W" },
          },
        },
      },
    };

    // 1. L1-only (no mission passed)
    const rL1 = resolveEffectiveRule(profile, "base_tee");
    expect(rL1.ruleSource).toBe("L1");
    expect(rL1.effectiveBudget?.source).toBe("L1");

    // 2. L2-only
    const rL2 = resolveEffectiveRule(profile, "desk_lamp", mission);
    expect(rL2.ruleSource).toBe("L2");
    expect(rL2.rule?.minTrustTier).toBe("T2");
    expect(rL2.rule?.requireComposition).toBe(false);

    // 3. Merged: L2 overrides scalars & per-metric gsm, preserves L1 requireComposition & length_cm, unions keywords/specs
    const rMerged = resolveEffectiveRule(profile, "base_tee", mission);
    expect(rMerged.ruleSource).toBe("merged");
    expect(rMerged.rule?.requireComposition).toBe(true); // preserved from L1!
    expect(rMerged.rule?.bannedKeywords).toEqual(["透肉", "大LOGO"]);
    expect(rMerged.rule?.requiredSpecs).toEqual(["color", "collar_type"]);
    expect(rMerged.rule?.numericRanges["gsm"]?.hardMin).toBe(250); // overridden by L2
    expect(rMerged.rule?.numericRanges["length_cm"]?.min).toBe(67); // preserved from L1
    expect(rMerged.effectiveBudget).toEqual({
      minCents: 10000,
      maxCents: 22000,
      source: "L2",
      enforceMinCheck: true,
    });

    // 4. None -> UNKNOWN_CATEGORY_RULE (Fail-Closed WARN)
    const rNone = auditCandidate(
      makeBaseCandidate({ category: "unconfigured_cat", compareGroup: "misc" }),
      profile,
      mission,
    );
    expect(rNone.ruleSource).toBe("none");
    expect(rNone.verdict).toBe("WARN");
    expect(rNone.flags.some((f) => f.code === "UNKNOWN_CATEGORY_RULE")).toBe(true);

    // 5. Global rules: bannedKeyword & avoidBrand -> BLOCK, below global minTrustTier -> WARN
    const gBlockKw = auditCandidate(
      makeBaseCandidate({
        category: "desk_lamp",
        compareGroup: "desk_lamp",
        title: "山寨护眼台灯",
        specs: { cri: "Ra98", 功率: 15 },
      }),
      profile,
      mission,
    );
    expect(gBlockKw.verdict).toBe("BLOCK");
    expect(
      gBlockKw.flags.some((f) => f.code === "GLOBAL_BANNED_KEYWORD" && f.source === "global"),
    ).toBe(true);

    const gBlockBrand = auditCandidate(
      makeBaseCandidate({
        category: "desk_lamp",
        compareGroup: "desk_lamp",
        brand: "雷区品牌",
        specs: { cri: "Ra98", 功率: 15 },
      }),
      profile,
      mission,
    );
    expect(gBlockBrand.verdict).toBe("BLOCK");
    expect(gBlockBrand.flags.some((f) => f.code === "AVOID_BRAND" && f.source === "global")).toBe(
      true,
    );

    const gWarnTier = auditCandidate(
      makeBaseCandidate({
        category: "unconfigured_cat",
        shopName: "独立原创设计工作室",
        shopBadges: [],
      }),
      profile,
    );
    expect(
      gWarnTier.flags.some((f) => f.code === "BELOW_GLOBAL_TRUST_TIER" && f.severity === "warn"),
    ).toBe(true);
  });

  it("M13b. L2 compareGroup slot override, undefined-safe patch merge, >50 keyword union safety, short ASCII avoidBrands word-boundary & min<=max schemas", () => {
    const profile = ShoppingProfileSchema.parse({
      id: "me",
      displayName: "我自己",
      globalRules: { avoidBrands: ["MI"] },
      categoryRules: {
        charger: {
          label: "充电器",
          bannedKeywords: Array.from({ length: 35 }, (_, i) => `l1_kw_${i}`),
        },
      },
    });
    const mission: Mission = {
      id: "m_slot",
      memberId: "me",
      title: "槽位覆盖测试",
      status: "active",
      scenario: "",
      anchors: [],
      categoryRules: {
        charger: {
          label: "通用快充",
          bannedKeywords: Array.from({ length: 30 }, (_, i) => `l2_kw_${i}`),
        },
        travel_charger: {
          label: undefined, // explicit undefined must NOT wipe base label
          minTrustTier: "T2",
          budgetCentsRange: [5000, 15000],
        },
      },
    };
    const resolved = resolveEffectiveRule(profile, "charger", mission, "travel_charger");
    expect(resolved.ruleSource).toBe("merged");
    expect(resolved.rule?.label).toBe("通用快充");
    expect(resolved.rule?.minTrustTier).toBe("T2");
    expect(resolved.rule?.bannedKeywords.length).toBe(65); // >50 union does NOT throw

    // Short ASCII avoidBrands ("MI") must NOT false-positive on "mini" or "xiaomi", but MUST block "MI 65W"
    const resMini = auditCandidate(
      makeBaseCandidate({
        category: "charger",
        compareGroup: "travel_charger",
        brand: "Anker",
        title: "Anker Nano Mini 30W 迷你快充头",
        netPriceCents: 9900,
      }),
      profile,
      mission,
    );
    expect(resMini.verdict).toBe("PASS");

    const resMi = auditCandidate(
      makeBaseCandidate({
        category: "charger",
        compareGroup: "travel_charger",
        brand: "MI",
        title: "MI 65W 氮化镓充电器",
        netPriceCents: 9900,
      }),
      profile,
      mission,
    );
    expect(resMi.verdict).toBe("BLOCK");
    expect(resMi.flags.some((f) => f.code === "AVOID_BRAND")).toBe(true);

    // Schema min<=max validations
    expect(() => NumericRangeSchema.parse({ min: 100, max: 50 })).toThrow();
    expect(() => NumericRangeSchema.parse({ hardMin: 20, hardMax: 10 })).toThrow();
    expect(() => MissionBudgetSchema.parse({ minCents: 50000, maxCents: 10000 })).toThrow();
    expect(() =>
      CategoryConstraintSchema.parse({ budgetCentsRange: [20000, 10000] }),
    ).toThrow();
  });

  it("M14. Multi-slot budget precedence: ¥50 insole in a ¥1000-¥2000 mission is NEVER flagged SUSPICIOUSLY_CHEAP", () => {
    const cleanFit = createDefaultCleanFitProfile();
    const outfitMission: Mission = {
      id: "m_outfit",
      memberId: "me",
      title: "冬季全套穿搭",
      status: "active",
      scenario: "鞋垫+内搭+裤子总预算1000-2000",
      anchors: [{ label: "百丽浅杏色德训鞋" }],
      budget: { minCents: 100000, maxCents: 200000 },
      categoryRules: {
        // Slot without its own budget -> falls back to mission.budget upper-cap ONLY
        socks: {
          label: "纯棉中筒袜",
          requiredSpecs: ["material"],
        },
      },
    };

    // Case A: L1 insole rule budget [3000, 8000] beats mission budget [100000, 200000]
    const insoleAudit = auditCandidate(
      makeBaseCandidate({
        id: "insole_50",
        compareGroup: "insole",
        category: "insole",
        title: "全掌EVA透气增高鞋垫1.5cm",
        netPriceCents: 5000,
        specs: { full_length: true, material: "EVA+网面", height_cm: 1.5 },
      }),
      cleanFit,
      outfitMission,
    );
    expect(insoleAudit.verdict).toBe("PASS");
    expect(insoleAudit.flags.some((f) => f.code === "SUSPICIOUSLY_CHEAP")).toBe(false);

    // Case B: Slot has NO category budget -> mission.budget acts ONLY as upper cap, never triggers SUSPICIOUSLY_CHEAP
    const socksAudit = auditCandidate(
      makeBaseCandidate({
        id: "socks_39",
        compareGroup: "socks",
        category: "socks",
        title: "精梳棉中筒袜3双装",
        netPriceCents: 3900,
        specs: { material: "精梳棉" },
      }),
      cleanFit,
      outfitMission,
    );
    expect(socksAudit.verdict).toBe("PASS");
    expect(socksAudit.flags.some((f) => f.code === "SUSPICIOUSLY_CHEAP")).toBe(false);

    // Exceeding mission.budget.maxCents DOES emit OVER_BUDGET with source="mission"
    const expensiveSocks = auditCandidate(
      makeBaseCandidate({
        id: "socks_2500",
        compareGroup: "socks",
        category: "socks",
        title: "天价礼盒袜",
        netPriceCents: 250000,
        specs: { material: "羊绒" },
      }),
      cleanFit,
      outfitMission,
    );
    expect(
      expensiveSocks.flags.some((f) => f.code === "OVER_BUDGET" && f.source === "mission"),
    ).toBe(true);
  });

  it("M15. 3C category minTrustTier=T2 blocks T3/T4 shops, and electronics PASS without composition using non-apparel metric aliases", () => {
    const profile = ShoppingProfileSchema.parse({
      id: "me",
      displayName: "我自己",
      categoryRules: {
        charger_3c: {
          label: "氮化镓快充",
          minTrustTier: "T2",
          budgetCentsRange: [8000, 20000],
          requiredSpecs: ["protocol"],
          numericRanges: {
            power_w: { min: 65, max: 140, hardMin: 60, unit: "W" },
            weight_kg: { max: 0.25, hardMax: 0.35, unit: "kg" },
            warranty_months: { min: 18, hardMin: 12, unit: "个月" },
          },
        },
      },
    });

    // T1 official flagship with Chinese non-apparel aliases -> PASS with NO composition or size chart!
    const passRes = auditCandidate(
      makeBaseCandidate({
        id: "anker_65w",
        category: "charger_3c",
        shopName: "Anker官方旗舰店",
        netPriceCents: 13900,
        specs: { protocol: "PD3.1/PPS", 功率: 65, 重量: 0.13, 质保期: 24 },
      }),
      profile,
    );
    expect(passRes.verdict).toBe("PASS");
    expect(passRes.score).toBe(100);
    expect(passRes.missingFields).toHaveLength(0);

    // T3/T4 shop -> BLOCK via BELOW_MIN_TRUST_TIER
    const blockT3 = auditCandidate(
      makeBaseCandidate({
        id: "t3_charger",
        category: "charger_3c",
        shopName: "华强北数码严选商店",
        shopBadges: [],
        netPriceCents: 11900,
        specs: { protocol: "PD3.0", 功率: 65, 重量: 0.15, 质保期: 18 },
      }),
      profile,
    );
    expect(blockT3.trustTier).toBe("T3");
    expect(blockT3.verdict).toBe("BLOCK");
    expect(blockT3.flags.some((f) => f.code === "BELOW_MIN_TRUST_TIER")).toBe(true);
  });

  it("M16. Integer BigInt unit price normalizes kg/g/斤/L/ml/count accurately and BLOCK never outranks PASS", () => {
    const uKg = computeUnitPrice(5000, 1, "kg");
    const uG = computeUnitPrice(2500, 500, "g");
    const uJin = computeUnitPrice(2500, 1, "斤");
    const uHalfKg = computeUnitPrice(2500, 0.5, "kg");

    expect(uKg?.unitPriceCents).toBe(500);
    expect(uKg?.displayText).toBe("¥5.00/100g");
    expect(uG?.unitPriceCents).toBe(500);
    expect(uJin?.unitPriceCents).toBe(500);
    expect(uHalfKg?.unitPriceCents).toBe(500);
    expect(uKg?.basisUnit).toBe("100g");

    const uVol = computeUnitPrice(3000, 1.5, "L");
    expect(uVol?.unitPriceCents).toBe(200);
    expect(uVol?.displayText).toBe("¥2.00/100ml");

    const uCount = computeUnitPrice(1000, 100, "片");
    expect(uCount?.unitPriceCents).toBe(10);
    expect(uCount?.displayText).toBe("¥0.10/片");

    // Exact half-up rounding: 100 cents / 200 片 = 0.5 cent -> 1 cent
    expect(computeUnitPrice(100, 200, "片")?.unitPriceCents).toBe(1);

    // Ledger ranking: unitPrice breaks equal verdict+score ties, but cheaper BLOCK never outranks PASS!
    const ledger = new ShoppingLedger(":memory:");
    try {
      const profile = ShoppingProfileSchema.parse({
        id: "me",
        displayName: "我自己",
        categoryRules: {
          coffee_beans: {
            label: "咖啡豆",
            bannedKeywords: ["植脂末"],
            numericRanges: {
              shelf_life_days: { min: 180, hardMin: 90, unit: "天" },
            },
          },
        },
      });

      const smallBag = makeBaseCandidate({
        id: "beans_500g",
        compareGroup: "coffee",
        category: "coffee_beans",
        title: "意式拼配咖啡豆 500g",
        shopName: "隅田川官方旗舰店",
        netPriceCents: 6000, // ¥12.00/100g
        unitQuantity: 500,
        unit: "g",
        specs: { 保质期: 365 },
      });
      const bigBagBetterUnit = makeBaseCandidate({
        id: "beans_2jin",
        compareGroup: "coffee",
        category: "coffee_beans",
        title: "意式拼配咖啡豆 2斤装",
        shopName: "隅田川官方旗舰店",
        netPriceCents: 9000, // Higher total price, but ¥9.00/100g (cheaper unit price!)
        unitQuantity: 2,
        unit: "斤",
        specs: { 保质期: 365 },
      });
      const cheapBlocked = makeBaseCandidate({
        id: "beans_blocked",
        compareGroup: "coffee",
        category: "coffee_beans",
        title: "超低价含植脂末速溶咖啡粉 1kg",
        shopName: "隅田川官方旗舰店",
        netPriceCents: 1990, // ¥1.99/100g — super cheap, but BLOCKED!
        unitQuantity: 1,
        unit: "kg",
        specs: { 保质期: 365 },
      });

      ledger.saveCandidate(smallBag, auditCandidate(smallBag, profile));
      ledger.saveCandidate(bigBagBetterUnit, auditCandidate(bigBagBetterUnit, profile));
      ledger.saveCandidate(cheapBlocked, auditCandidate(cheapBlocked, profile));

      const ranked = ledger.listCompareGroup("coffee");
      expect(ranked.map((r) => r.id)).toEqual(["beans_2jin", "beans_500g", "beans_blocked"]);
      expect(ranked[0]!.verdict).toBe("PASS");
      expect(ranked[0]!.audit.unitPrice?.unitPriceCents).toBe(900);
      expect(ranked[2]!.verdict).toBe("BLOCK");
    } finally {
      ledger.close();
    }
  });

  it("M17. assessWalletFreshness flags wallets older than 120 minutes as stale", () => {
    const now = new Date("2026-12-18T12:00:00Z");
    const fresh = assessWalletFreshness("2026-12-18T11:30:00Z", now);
    expect(fresh).toEqual({ walletSyncedMinutesAgo: 30, walletStale: false });

    const stale = assessWalletFreshness("2026-12-18T09:00:00Z", now);
    expect(stale).toEqual({ walletSyncedMinutesAgo: 180, walletStale: true });
  });
});

describe("Memory & Multi-Category Suite — 4. Step 0 Open-Web Discovery (assessLead)", () => {
  function makeHealthyLead(overrides: Partial<ResearchLead> = {}): ResearchLead {
    return {
      name: "Anker 65W 氮化镓",
      kind: "product",
      claim: "满载温升控制优于同类，支持 PD3.1 与双口盲插",
      sources: [
        {
          url: "https://www.chongdiantou.com/archives/12345.html",
          publishedAt: "2026-08",
          stance: "pro",
          type: "teardown",
        },
        {
          url: "https://post.smzdm.com/p/abcde/",
          publishedAt: "2026-05",
          stance: "con",
          type: "forum_ugc",
        },
      ],
      negativeCheck: {
        query: "Anker 65W 翻车 啸叫 避坑",
        sourceUrls: ["https://www.zhihu.com/question/999999"],
        verdict: "minor",
        notes: "极少数批次夜间近距离有轻微电流声",
      },
      ...overrides,
    };
  }

  it("M18. Healthy lead passes cross-verification as ready; registrable domain handles .com.cn correctly", () => {
    expect(extractRegistrableDomain("https://tech.sina.com.cn/article/1")).toBe("sina.com.cn");
    expect(extractRegistrableDomain("https://zhuanlan.zhihu.com/p/123")).toBe("zhihu.com");

    const res = assessLead(makeHealthyLead(), NOW_ISO);
    expect(res.status).toBe("ready");
    expect(res.distinctDomains).toEqual(["chongdiantou.com", "smzdm.com"]);
    expect(res.reasons).toHaveLength(0);
  });

  it("M19. Spoofed self-reported domain is strictly ignored -> single real domain yields needs_check", () => {
    const spoofed = makeHealthyLead({
      sources: [
        {
          url: "https://zhuanlan.zhihu.com/p/111",
          domain: "chongdiantou.com", // spoofed!
          publishedAt: "2026-09",
          stance: "pro",
          type: "teardown",
        },
        {
          url: "https://www.zhihu.com/question/222",
          domain: "bilibili.com", // spoofed!
          publishedAt: "2026-08",
          stance: "con",
          type: "forum_ugc",
        },
      ],
    });
    const res = assessLead(spoofed, NOW_ISO);
    expect(res.distinctDomains).toEqual(["zhihu.com"]);
    expect(res.status).toBe("needs_check");
  });

  it("M20. Stale-only sources and rubber-stamped negativeCheck (no sourceUrls / no confirmation) yield needs_check", () => {
    const stale = makeHealthyLead({
      sources: [
        {
          url: "https://www.chongdiantou.com/archives/1.html",
          publishedAt: "2023-05",
          stance: "pro",
          type: "teardown",
        },
        {
          url: "https://post.smzdm.com/p/2/",
          publishedAt: "2024-01",
          stance: "con",
          type: "forum_ugc",
        },
      ],
    });
    const staleRes = assessLead(stale, NOW_ISO, 18);
    expect(staleRes.hasFreshSource).toBe(false);
    expect(staleRes.status).toBe("needs_check");

    const rubberStamped = makeHealthyLead({
      negativeCheck: {
        query: "Anker 避坑",
        sourceUrls: [],
        verdict: "clean",
      },
    });
    const rubberRes = assessLead(rubberStamped, NOW_ISO);
    expect(rubberRes.hasValidNegativeCheck).toBe(false);
    expect(rubberRes.status).toBe("needs_check");
  });

  it("M21. All-listicle/official/ecommerce sources OR severe negativeCheck yield rejected", () => {
    const allListicle = makeHealthyLead({
      sources: [
        {
          url: "https://top10.example.com/chargers",
          publishedAt: "2026-10",
          stance: "pro",
          type: "listicle",
        },
        {
          url: "https://official.brand.com/product",
          publishedAt: "2026-11",
          stance: "neutral",
          type: "official",
        },
      ],
    });
    const listicleRes = assessLead(allListicle, NOW_ISO);
    expect(listicleRes.status).toBe("rejected");

    const severeNeg = makeHealthyLead({
      negativeCheck: {
        query: "某型号 召回 起火",
        sourceUrls: ["https://www.zhihu.com/question/888"],
        verdict: "severe",
        notes: "官方已发布批次召回公告",
      },
    });
    const severeRes = assessLead(severeNeg, NOW_ISO);
    expect(severeRes.status).toBe("rejected");
  });

  it("M22. assessResearchBrief aggregates counts and ResearchBriefSchema enforces 16KB size cap", () => {
    const brief: ResearchBrief = ResearchBriefSchema.parse({
      question: "65W 氮化镓快充头怎么选",
      generatedAt: NOW_ISO,
      leads: [
        makeHealthyLead({ name: "Lead-Ready" }),
        makeHealthyLead({
          name: "Lead-NeedsCheck",
          sources: [
            {
              url: "https://www.chongdiantou.com/archives/99.html",
              publishedAt: "2026-09",
              stance: "pro",
              type: "teardown",
            },
          ],
        }),
        makeHealthyLead({
          name: "Lead-Rejected",
          sources: [
            {
              url: "https://rank.example.com/top10",
              publishedAt: "2026-10",
              stance: "pro",
              type: "listicle",
            },
          ],
        }),
      ],
      pitfalls: ["警惕虚标65W实际单口仅30W"],
      platformQueries: ["65W 氮化镓 PD3.1"],
    });

    const summary = assessResearchBrief(brief, NOW_ISO);
    expect(summary.counts).toEqual({ ready: 1, needs_check: 1, rejected: 1 });
    expect(summary.leads.map((l) => l.status)).toEqual(["ready", "needs_check", "rejected"]);

    // >16KB ResearchBrief rejected by schema
    const hugeBrief = {
      question: "q",
      generatedAt: NOW_ISO,
      leads: Array.from({ length: 8 }, (_, idx) => ({
        name: `L${idx}`,
        kind: "product" as const,
        claim: "x".repeat(290),
        sources: Array.from({ length: 6 }, (_, sIdx) => ({
          url: `https://example${sIdx}.com/${"a".repeat(380)}`,
          stance: "pro" as const,
          type: "teardown" as const,
        })),
      })),
      pitfalls: [],
      platformQueries: [],
    };
    expect(() => ResearchBriefSchema.parse(hugeBrief)).toThrow(/16384/);
  });

  it("M23. Research hardening: rejects non-http(s) URLs, loopback/bare-suffix hosts, invalid/future dates, and contradictory minor+noFindingsConfirmed", () => {
    expect(
      ResearchSourceSchema.safeParse({
        url: "javascript:alert(1)",
        stance: "pro",
        type: "teardown",
      }).success,
    ).toBe(false);
    expect(
      ResearchSourceSchema.safeParse({
        url: "file:///etc/passwd",
        stance: "con",
        type: "teardown",
      }).success,
    ).toBe(false);
    expect(
      ResearchNegativeCheckSchema.safeParse({
        query: "避坑",
        sourceUrls: ["ftp://example.com/a"],
        verdict: "minor",
      }).success,
    ).toBe(false);

    // Loopback, private IP, single-label, and bare public suffix return null
    expect(extractRegistrableDomain("http://localhost/a")).toBeNull();
    expect(extractRegistrableDomain("http://127.0.0.1/b")).toBeNull();
    expect(extractRegistrableDomain("http://192.168.1.1/c")).toBeNull();
    expect(extractRegistrableDomain("https://com.cn/d")).toBeNull();

    // Non-http(s) source must NOT supply independence/freshness/stance; invalid Feb 99 & contradictory minor/noFindings rejected
    const spoofedLead: ResearchLead = {
      name: "Spoof",
      kind: "product",
      claim: "claim",
      sources: [
        { url: "https://a.com/1", publishedAt: "2020-01", stance: "pro", type: "official" },
        { url: "https://b.com/2", publishedAt: "2020-01", stance: "pro", type: "listicle" },
        { url: "file:///etc/passwd", publishedAt: "2026-02-99", stance: "con", type: "teardown" },
      ],
      negativeCheck: {
        query: "避坑",
        sourceUrls: [],
        noFindingsConfirmed: true,
        verdict: "minor",
      },
    };
    const spoofRes = assessLead(spoofedLead, NOW_ISO);
    expect(spoofRes.status).toBe("rejected"); // remaining valid sources are all official/listicle!
    expect(spoofRes.hasIndependentSource).toBe(false);
    expect(spoofRes.hasFreshSource).toBe(false);
    expect(spoofRes.hasValidNegativeCheck).toBe(false);

    // Future date (+44 days) and invalid calendar day (2026-02-99) are NOT fresh
    const futureLead = makeHealthyLead({
      sources: [
        { url: "https://chongdiantou.com/1", publishedAt: "2027-01-31", stance: "pro", type: "teardown" },
        { url: "https://smzdm.com/2", publishedAt: "2026-02-99", stance: "con", type: "forum_ugc" },
      ],
    });
    const futureRes = assessLead(futureLead, NOW_ISO);
    expect(futureRes.hasFreshSource).toBe(false);
    expect(futureRes.status).toBe("needs_check");
  });
});
