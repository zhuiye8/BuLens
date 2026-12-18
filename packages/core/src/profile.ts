import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import {
  isAllowedProfileUnsetPath,
  ProfilePatchSchema,
  ShoppingProfileSchema,
  type CategoryConstraintPatch,
  type ImportedBodyProfile,
  type MemberRelation,
  type ProfileDiffEntry,
  type ProfilePatch,
  type ShoppingProfile,
} from "./types.js";

/** Neutral all-category L1 profile seed used on fresh installs (no apparel persona or fake measurements). */
export function createDefaultProfile(): ShoppingProfile {
  return ShoppingProfileSchema.parse({
    id: "me",
    displayName: "我自己",
    relation: "self",
    demographics: {},
    categoryRules: {},
  });
}

/** Legacy Clean Fit persona fixture kept exported for golden tests and benchmarks. */
export function createDefaultCleanFitProfile(): ShoppingProfile {
  return ShoppingProfileSchema.parse({
    id: "me",
    displayName: "我自己",
    relation: "self",
    demographics: {
      age: 26,
      gender: "男",
      region: "江苏（冬季湿冷，无集中供暖）",
      heightCm: 172,
      weightKg: 72,
      shoeSize: "42",
      footType: "正常脚型",
      bodyType: "上半身偏瘦，下半身偏壮（大腿与臀部围度较大）",
    },
    style: {
      targetVibe: "Clean Fit 极简利落、显高显年轻，拒绝大 LOGO、拒绝花哨印花、拒绝老气",
      existingWardrobe: [
        "冷调蓝灰色/炭灰色 过膝长款毛呢风衣大衣（主要敞开穿）",
        "百丽 A2639AM7 男款浅杏色哑光羊皮极简薄平底鞋（42码，无大标）",
        "基础款黑色垂感直筒裤",
        "厚底黑鞋（雨天备用）",
      ],
      preferredColors: ["燕麦白", "暖米白", "纯白", "深藏青", "炭黑色", "复古水洗中蓝"],
      avoidStyleTags: ["大LOGO", "花哨印花", "冷惨白", "破洞", "重度猫须做旧", "老气商务"],
    },
    laundry: {
      machineWashOnly: true,
      usesDryer: true,
      notes: "优先支持冷水轻柔机洗；羊毛/毛呢大衣自然晾干，纯棉可低温烘干",
    },
    categoryRules: {
      insole: {
        label: "A. 隐形增高鞋垫",
        budgetCentsRange: [3000, 8000],
        requiredSpecs: ["full_length", "material"],
        bannedKeywords: ["七分垫", "半垫", "后跟垫", "纯硅胶", "硅胶垫"],
        requireComposition: false,
        requireSizeChart: false,
        numericRanges: {
          height_cm: { min: 1.5, max: 2.0, hardMin: 1.0, hardMax: 2.5, unit: "cm" },
        },
        notes: "必须全掌可替换原装鞋垫，轻质 EVA 或高弹 PU + 透气网面，配百丽薄底低帮鞋防掉跟",
      },
      base_tee: {
        label: "B. 纯白重磅长袖打底T恤",
        budgetCentsRange: [8000, 18000],
        requiredSpecs: [],
        bannedKeywords: ["大印花", "大LOGO", "透肉", "冰丝"],
        requireComposition: true,
        requireSizeChart: true,
        minCottonPercent: 90,
        numericRanges: {
          gsm: { min: 240, max: 280, hardMin: 220, hardMax: 320, unit: "g" },
          length_cm: { min: 67, max: 71, hardMin: 65, hardMax: 74, unit: "cm" },
        },
        notes: "纯白色、微高圆领/高领口不易松垮，衣长需比外层毛衣长 2-3cm 露下摆",
      },
      tops_midlayer: {
        label: "C. 内搭毛衣 / 深藏青半拉链卫衣",
        budgetCentsRange: [15000, 40000],
        requiredSpecs: [],
        bannedKeywords: ["大LOGO", "印花", "紧身"],
        requireComposition: true,
        requireSizeChart: true,
        maxCheapSyntheticPercent: 50,
        numericRanges: {
          length_cm: { min: 65, max: 68, hardMin: 63, hardMax: 70, unit: "cm" },
        },
        notes: "燕麦白/米白宽松圆领毛衣（羊毛混纺或精梳纯棉，拒纯腈纶起球）或深藏青重磅半拉链卫衣",
      },
      pants: {
        label: "D. 宽直筒西裤 / 复古中蓝直筒牛仔裤",
        budgetCentsRange: [15000, 40000],
        requiredSpecs: [],
        bannedKeywords: ["破洞", "重度猫须", "修身小脚", "紧身", "束脚"],
        requireComposition: true,
        requireSizeChart: true,
        numericRanges: {
          length_cm: { min: 98, max: 102, hardMin: 96, hardMax: 104, unit: "cm" },
          leg_opening_cm: { min: 21, max: 23, hardMin: 20, hardMax: 25, unit: "cm" },
          thigh_width_cm: { min: 33.5, max: 37.5, hardMin: 32.5, unit: "cm" },
        },
        notes: "炭黑/暖调燕麦米白（拒冷惨白）双褶宽直筒西裤，或复古水洗中蓝宽松直筒牛仔裤，藏肉不拖地",
      },
    },
  });
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Recursively sorts object keys by deterministic UTF-16 code units for 100% locale-independent Prompt-Cache-friendly output. */
export function sortObjectKeys<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((v) => sortObjectKeys(v)) as T;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([k]) => !FORBIDDEN_KEYS.has(k))
      .sort(([a], [b]) => compareCodeUnits(a, b));
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      if (v !== undefined) {
        out[k] = sortObjectKeys(v);
      }
    }
    return out as T;
  }
  return value;
}

/** Serializes a validated profile to canonical key-sorted YAML. */
export function serializeProfileYaml(profile: ShoppingProfile): string {
  const validated = ShoppingProfileSchema.parse(profile);
  const sorted = sortObjectKeys(validated);
  return YAML.stringify(sorted, { lineWidth: 120 });
}

/** Computes a deterministic SHA-256 hash over the canonical sorted YAML representation of a profile. */
export function computeProfileHash(profile: ShoppingProfile): string {
  const yamlText = serializeProfileYaml(profile);
  return crypto.createHash("sha256").update(yamlText, "utf-8").digest("hex");
}

/** Opt-in headless env override allowing direct model-side L1 profile writes (default false: strict proposal flow). */
export function isDirectProfileWriteAllowed(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.CURATO_ALLOW_DIRECT_PROFILE_WRITES === "1";
}

const MISSION_DISTILL_ALLOWED_TOP_KEYS = new Set<string>([
  "principles",
  "trustedBrands",
  "globalRules",
  "categoryRules",
]);

export type DistillValidationResult =
  | { ok: true }
  | { ok: false; rejectedPaths: string[]; reason: string };

/**
 * Enforces the mission distillation whitelist: when `source === "mission"`, only
 * `principles`, `trustedBrands`, `globalRules`, and `categoryRules` may be patched or unset
 * (never `demographics`, `style`, `laundry`, `notes`, `displayName`, etc.).
 */
export function validateDistillPatch(
  patch: ProfilePatch,
  unset: readonly string[] = [],
): DistillValidationResult {
  const rejectedPaths: string[] = [];

  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined && !MISSION_DISTILL_ALLOWED_TOP_KEYS.has(key)) {
      rejectedPaths.push(key);
    }
  }

  for (const rawPath of unset) {
    const trimmed = rawPath.trim();
    const rootKey = trimmed.split(".")[0] ?? "";
    if (!MISSION_DISTILL_ALLOWED_TOP_KEYS.has(rootKey)) {
      rejectedPaths.push(`unset:${trimmed}`);
    }
  }

  if (rejectedPaths.length > 0) {
    return {
      ok: false,
      rejectedPaths,
      reason: `Mission distillation only allows [principles, trustedBrands, globalRules, categoryRules]; rejected: ${rejectedPaths.join(", ")}`,
    };
  }
  return { ok: true };
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

function mergeDefinedShallow<T extends Record<string, unknown>>(
  base: T | undefined,
  patch: Partial<T>,
): T {
  const out: Record<string, unknown> = base ? { ...base } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    if (v !== undefined) {
      out[k] = Array.isArray(v) ? [...v] : isPlainObject(v) ? { ...v } : v;
    }
  }
  return out as T;
}

export function mergeCategoryConstraintPatch(
  existing: Record<string, unknown> | undefined,
  patch: CategoryConstraintPatch,
): Record<string, unknown> {
  const out: Record<string, unknown> = existing ? { ...existing } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (FORBIDDEN_KEYS.has(k) || v === undefined) continue;
    if (k === "numericRanges" && isPlainObject(v)) {
      const prevRanges = isPlainObject(out.numericRanges)
        ? { ...(out.numericRanges as Record<string, unknown>) }
        : {};
      for (const [metric, bounds] of Object.entries(v)) {
        if (FORBIDDEN_KEYS.has(metric) || bounds === undefined) continue;
        prevRanges[metric] = isPlainObject(bounds) ? { ...bounds } : bounds;
      }
      out.numericRanges = prevRanges;
    } else if (Array.isArray(v)) {
      out[k] = [...v];
    } else {
      out[k] = v;
    }
  }
  return out;
}

function deleteByDottedPath(target: Record<string, unknown>, dottedPath: string): void {
  const parts = dottedPath.split(".");
  if (parts.length === 1) {
    delete target[parts[0]!];
    return;
  }
  let cursor: Record<string, unknown> = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i]!;
    const next = cursor[seg];
    if (!isPlainObject(next)) return;
    cursor = next;
  }
  delete cursor[parts[parts.length - 1]!];
}

function collectDiff(
  before: unknown,
  after: unknown,
  prefix: string,
  out: ProfileDiffEntry[],
): void {
  if (before === undefined && after === undefined) return;

  if (before !== undefined && after === undefined) {
    out.push({ path: prefix, op: "unset", before });
    return;
  }

  if (before === undefined && after !== undefined) {
    if (isPlainObject(after) && Object.keys(after).length > 0) {
      for (const key of Object.keys(after).sort(compareCodeUnits)) {
        const nextPath = prefix ? `${prefix}.${key}` : key;
        collectDiff(undefined, after[key], nextPath, out);
      }
    } else {
      out.push({ path: prefix, op: "add", after });
    }
    return;
  }

  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of [...keys].sort(compareCodeUnits)) {
      const nextPath = prefix ? `${prefix}.${key}` : key;
      collectDiff(before[key], after[key], nextPath, out);
    }
    return;
  }

  if (JSON.stringify(before) !== JSON.stringify(after)) {
    out.push({ path: prefix, op: "update", before, after });
  }
}

/**
 * Applies a partial patch + whitelisted `unset` paths onto an existing profile.
 * Merge rule: objects merge recursively; arrays and scalars replace; omitted fields stay untouched.
 */
export function applyProfilePatch(
  existing: ShoppingProfile,
  patch: ProfilePatch,
  unset: readonly string[] = [],
): { profile: ShoppingProfile; diff: ProfileDiffEntry[] } {
  const validPatch = ProfilePatchSchema.parse(patch);

  for (const rawPath of unset) {
    if (!isAllowedProfileUnsetPath(rawPath)) {
      throw new Error(`UNSET_PATH_NOT_ALLOWED: Path "${rawPath}" is not in the profile unset whitelist`);
    }
  }

  const normalizedBefore = sortObjectKeys(ShoppingProfileSchema.parse(existing));
  const draft = structuredClone(normalizedBefore) as Record<string, unknown>;

  if (validPatch.displayName !== undefined) draft.displayName = validPatch.displayName;
  if (validPatch.relation !== undefined) draft.relation = validPatch.relation;
  if (validPatch.notes !== undefined) draft.notes = validPatch.notes;
  if (validPatch.principles !== undefined) draft.principles = [...validPatch.principles];
  if (validPatch.trustedBrands !== undefined) draft.trustedBrands = [...validPatch.trustedBrands];
  if (validPatch.preferredChannels !== undefined) {
    draft.preferredChannels = [...validPatch.preferredChannels];
  }

  if (validPatch.demographics !== undefined) {
    draft.demographics = mergeDefinedShallow(
      draft.demographics as Record<string, unknown> | undefined,
      validPatch.demographics as Record<string, unknown>,
    );
  }
  if (validPatch.style !== undefined) {
    draft.style = mergeDefinedShallow(
      draft.style as Record<string, unknown> | undefined,
      validPatch.style as Record<string, unknown>,
    );
  }
  if (validPatch.laundry !== undefined) {
    draft.laundry = mergeDefinedShallow(
      draft.laundry as Record<string, unknown> | undefined,
      validPatch.laundry as Record<string, unknown>,
    );
  }
  if (validPatch.globalRules !== undefined) {
    draft.globalRules = mergeDefinedShallow(
      draft.globalRules as Record<string, unknown> | undefined,
      validPatch.globalRules as Record<string, unknown>,
    );
  }
  if (validPatch.categoryRules !== undefined) {
    const prevRules = isPlainObject(draft.categoryRules)
      ? { ...(draft.categoryRules as Record<string, unknown>) }
      : {};
    for (const [catKey, catPatch] of Object.entries(validPatch.categoryRules)) {
      if (FORBIDDEN_KEYS.has(catKey) || catPatch === undefined) continue;
      prevRules[catKey] = mergeCategoryConstraintPatch(
        isPlainObject(prevRules[catKey]) ? (prevRules[catKey] as Record<string, unknown>) : undefined,
        catPatch,
      );
    }
    draft.categoryRules = prevRules;
  }

  for (const rawPath of unset) {
    deleteByDottedPath(draft, rawPath.trim());
  }

  const normalizedAfter = sortObjectKeys(ShoppingProfileSchema.parse(draft));
  const diff: ProfileDiffEntry[] = [];
  collectDiff(normalizedBefore, normalizedAfter, "", diff);

  return { profile: normalizedAfter, diff };
}

export function loadProfile(
  profilePath: string,
  seed: () => ShoppingProfile = createDefaultProfile,
): ShoppingProfile {
  if (!fs.existsSync(profilePath)) {
    const def = seed();
    saveProfileAtomic(profilePath, def);
    return def;
  }
  const raw = fs.readFileSync(profilePath, "utf-8");
  const parsed = YAML.parse(raw);
  return ShoppingProfileSchema.parse(parsed);
}

export function saveProfileAtomic(profilePath: string, profile: ShoppingProfile): ShoppingProfile {
  const validated = ShoppingProfileSchema.parse(profile);
  const sorted = sortObjectKeys(validated);
  const dir = path.dirname(profilePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${profilePath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}`;
  const yamlText = YAML.stringify(sorted, { lineWidth: 120 });
  let renamed = false;
  try {
    fs.writeFileSync(tmpPath, yamlText, "utf-8");
    fs.renameSync(tmpPath, profilePath);
    renamed = true;
  } finally {
    if (!renamed) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup errors
      }
    }
  }
  return sorted;
}

// --- Multi-member profile store (`data/profiles/<id>.yaml` + legacy `data/profile.yaml` sync) ---

export function sanitizeProfileId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_\-\u4e00-\u9fa5]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 64)
    .replace(/_+$/, "");
  return cleaned || `member_${Date.now()}`;
}

export interface ProfileStoreOptions {
  seed?: () => ShoppingProfile;
}

export class ProfileStore {
  private readonly profilesDir: string;
  private readonly legacyMePath: string;
  private readonly activeMetaPath: string;
  private readonly seed: () => ShoppingProfile;

  constructor(dataDir: string, options: ProfileStoreOptions = {}) {
    this.profilesDir = path.join(dataDir, "profiles");
    this.legacyMePath = path.join(dataDir, "profile.yaml");
    this.activeMetaPath = path.join(this.profilesDir, "_active.json");
    this.seed = options.seed ?? createDefaultProfile;
    this.ensureBootstrapped();
  }

  private ensureBootstrapped(): void {
    fs.mkdirSync(this.profilesDir, { recursive: true });
    const meFile = this.fileFor("me");
    if (!fs.existsSync(meFile)) {
      if (fs.existsSync(this.legacyMePath)) {
        const loaded = loadProfile(this.legacyMePath, this.seed);
        saveProfileAtomic(meFile, { ...loaded, id: "me" });
      } else {
        const def = this.seed();
        saveProfileAtomic(meFile, def);
        saveProfileAtomic(this.legacyMePath, def);
      }
    }
  }

  private fileFor(id: string): string {
    return path.join(this.profilesDir, `${sanitizeProfileId(id)}.yaml`);
  }

  getActiveProfileId(): string {
    if (fs.existsSync(this.activeMetaPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.activeMetaPath, "utf-8")) as {
          activeId?: string;
        };
        if (parsed.activeId && fs.existsSync(this.fileFor(parsed.activeId))) {
          return parsed.activeId;
        }
      } catch {
        // fallback to me
      }
    }
    return "me";
  }

  setActiveProfileId(id: string): ShoppingProfile {
    const safeId = sanitizeProfileId(id);
    const target = this.fileFor(safeId);
    if (!fs.existsSync(target)) {
      throw new Error(`Profile "${safeId}" does not exist`);
    }
    const tmp = `${this.activeMetaPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString("hex")}`;
    let renamed = false;
    try {
      fs.writeFileSync(tmp, JSON.stringify({ activeId: safeId }, null, 2), "utf-8");
      fs.renameSync(tmp, this.activeMetaPath);
      renamed = true;
    } finally {
      if (!renamed) {
        try {
          fs.unlinkSync(tmp);
        } catch {
          // ignore cleanup errors
        }
      }
    }
    return loadProfile(target, this.seed);
  }

  listProfiles(): { activeProfileId: string; profiles: ShoppingProfile[] } {
    this.ensureBootstrapped();
    const files = fs
      .readdirSync(this.profilesDir)
      .filter((f) => f.endsWith(".yaml") && !f.startsWith("_"))
      .sort();

    const profiles: ShoppingProfile[] = [];
    for (const f of files) {
      try {
        profiles.push(loadProfile(path.join(this.profilesDir, f), this.seed));
      } catch {
        // skip malformed external files safely
      }
    }
    // Always place "me" first, then deterministic code-unit order by id
    profiles.sort((a, b) => {
      if (a.id === "me" && b.id !== "me") return -1;
      if (b.id === "me" && a.id !== "me") return 1;
      return compareCodeUnits(a.id, b.id);
    });
    return { activeProfileId: this.getActiveProfileId(), profiles };
  }

  listProfileSummaries(): {
    activeProfileId: string;
    members: Array<{ id: string; displayName: string; relation: MemberRelation }>;
  } {
    const { activeProfileId, profiles } = this.listProfiles();
    return {
      activeProfileId,
      members: profiles.map((p) => ({
        id: p.id,
        displayName: p.displayName,
        relation: p.relation,
      })),
    };
  }

  getProfile(id?: string): ShoppingProfile {
    const targetId = id ? sanitizeProfileId(id) : this.getActiveProfileId();
    const file = this.fileFor(targetId);
    if (!fs.existsSync(file)) {
      if (targetId === "me") {
        this.ensureBootstrapped();
        return loadProfile(file, this.seed);
      }
      throw new Error(`Profile "${targetId}" not found`);
    }
    return loadProfile(file, this.seed);
  }

  saveProfile(profile: ShoppingProfile): ShoppingProfile {
    const safeId = sanitizeProfileId(profile.id || profile.displayName);
    const saved = saveProfileAtomic(this.fileFor(safeId), {
      ...profile,
      id: safeId,
    });
    if (safeId === "me") {
      // Keep data/profile.yaml mirrored for backward compatibility
      saveProfileAtomic(this.legacyMePath, saved);
    }
    return saved;
  }

  /** Creates a new minimal member profile (without fake body measurements) and optionally applies a patch. */
  createProfile(params: {
    id?: string;
    displayName: string;
    relation?: MemberRelation;
    patch?: ProfilePatch;
  }): ShoppingProfile {
    const safeId = sanitizeProfileId(params.id || params.displayName);
    if (fs.existsSync(this.fileFor(safeId))) {
      throw new Error(`Profile "${safeId}" already exists`);
    }
    let base = ShoppingProfileSchema.parse({
      id: safeId,
      displayName: params.displayName.trim(),
      relation: params.relation ?? "family",
      demographics: {},
      categoryRules: {},
    });
    if (params.patch) {
      base = applyProfilePatch(base, params.patch).profile;
    }
    return this.saveProfile(base);
  }

  /** Loads an existing profile, merges patch + unset safely, and saves atomically. */
  patchProfile(
    id: string,
    patch: ProfilePatch,
    unset: readonly string[] = [],
  ): {
    profile: ShoppingProfile;
    diff: ProfileDiffEntry[];
    beforeHash: string;
    afterHash: string;
  } {
    const existing = this.getProfile(id);
    const beforeHash = computeProfileHash(existing);
    const { profile: patched, diff } = applyProfilePatch(existing, patch, unset);
    const saved = this.saveProfile(patched);
    const afterHash = computeProfileHash(saved);
    return { profile: saved, diff, beforeHash, afterHash };
  }

  deleteProfile(id: string): boolean {
    const safeId = sanitizeProfileId(id);
    if (safeId === "me") {
      throw new Error('Cannot delete primary profile "me"');
    }
    const file = this.fileFor(safeId);
    if (!fs.existsSync(file)) return false;
    const wasActive = this.getActiveProfileId() === safeId;
    fs.unlinkSync(file);
    if (wasActive) {
      this.setActiveProfileId("me");
    }
    return true;
  }

  /**
   * Non-destructively merges body measurements imported from JD Size Center into existing profiles
   * (or creates new minimal family/friend profiles without fake 168/60 fallbacks).
   */
  mergeImportedProfiles(imported: ImportedBodyProfile[]): {
    updatedIds: string[];
    createdIds: string[];
    diffs: Record<string, ProfileDiffEntry[]>;
  } {
    const { profiles } = this.listProfiles();
    const byId = new Map<string, ShoppingProfile>(profiles.map((p) => [p.id, p]));
    const updatedIdSet = new Set<string>();
    const createdIdSet = new Set<string>();
    const diffs: Record<string, ProfileDiffEntry[]> = {};

    for (const imp of imported) {
      const trimmedName = imp.name.trim();
      const isSelf = /^(自己|我自己|本人|me)$/i.test(trimmedName);
      const safeNameId = sanitizeProfileId(trimmedName);
      let existing: ShoppingProfile | undefined;
      if (isSelf) {
        existing = byId.get("me");
      } else {
        existing = byId.get(safeNameId);
        if (!existing) {
          for (const p of byId.values()) {
            if (p.displayName.trim() === trimmedName) {
              existing = p;
              break;
            }
          }
        }
      }

      const importedDemo: Record<string, unknown> = {};
      if (imp.gender !== undefined) importedDemo.gender = imp.gender;
      if (imp.heightCm !== undefined) importedDemo.heightCm = imp.heightCm;
      if (imp.weightKg !== undefined) importedDemo.weightKg = imp.weightKg;
      if (imp.shoulderCm !== undefined) importedDemo.shoulderCm = imp.shoulderCm;
      if (imp.chestCm !== undefined) importedDemo.chestCm = imp.chestCm;
      if (imp.waistCm !== undefined) importedDemo.waistCm = imp.waistCm;
      if (imp.hipCm !== undefined) importedDemo.hipCm = imp.hipCm;
      if (imp.pantsLengthCm !== undefined) importedDemo.pantsLengthCm = imp.pantsLengthCm;
      if (imp.shoeSize !== undefined) importedDemo.shoeSize = imp.shoeSize;
      if (imp.footLengthCm !== undefined) importedDemo.footLengthCm = imp.footLengthCm;

      if (existing) {
        const { profile: merged, diff } = applyProfilePatch(existing, {
          demographics: importedDemo as ProfilePatch["demographics"],
        });
        const saved = this.saveProfile(merged);
        byId.set(saved.id, saved);
        if (!createdIdSet.has(saved.id)) {
          updatedIdSet.add(saved.id);
        }
        diffs[saved.id] = [...(diffs[saved.id] ?? []), ...diff];
      } else {
        const created = ShoppingProfileSchema.parse({
          id: safeNameId,
          displayName: trimmedName,
          relation: "family",
          demographics: importedDemo,
          categoryRules: {},
          notes: `已从 ${imp.source.toUpperCase()} 尺码中心导入`,
        });
        const saved = this.saveProfile(created);
        byId.set(saved.id, saved);
        createdIdSet.add(saved.id);
        diffs[saved.id] = [
          { path: "displayName", op: "add", after: saved.displayName },
          ...Object.entries(importedDemo).map(([k, v]) => ({
            path: `demographics.${k}`,
            op: "add" as const,
            after: v,
          })),
        ];
      }
    }

    return {
      updatedIds: [...updatedIdSet],
      createdIds: [...createdIdSet],
      diffs,
    };
  }
}
