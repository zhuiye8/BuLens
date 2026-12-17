import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import {
  ShoppingProfileSchema,
  type ImportedBodyProfile,
  type ShoppingProfile,
} from "./types.js";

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

/** Recursively sorts object keys alphabetically for 100% deterministic Prompt-Cache-friendly output. */
export function sortObjectKeys<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((v) => sortObjectKeys(v)) as T;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b),
    );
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

export function loadProfile(profilePath: string): ShoppingProfile {
  if (!fs.existsSync(profilePath)) {
    const def = createDefaultCleanFitProfile();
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
  const tmpPath = `${profilePath}.tmp.${process.pid}.${Date.now()}`;
  const yamlText = YAML.stringify(sorted, { lineWidth: 120 });
  fs.writeFileSync(tmpPath, yamlText, "utf-8");
  fs.renameSync(tmpPath, profilePath);
  return sorted;
}

// --- Multi-member profile store (`data/profiles/<id>.yaml` + legacy `data/profile.yaml` sync) ---

export function sanitizeProfileId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_\-\u4e00-\u9fa5]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  return cleaned || `member_${Date.now()}`;
}

export class ProfileStore {
  private readonly profilesDir: string;
  private readonly legacyMePath: string;
  private readonly activeMetaPath: string;

  constructor(dataDir: string) {
    this.profilesDir = path.join(dataDir, "profiles");
    this.legacyMePath = path.join(dataDir, "profile.yaml");
    this.activeMetaPath = path.join(this.profilesDir, "_active.json");
    this.ensureBootstrapped();
  }

  private ensureBootstrapped(): void {
    fs.mkdirSync(this.profilesDir, { recursive: true });
    const meFile = this.fileFor("me");
    if (!fs.existsSync(meFile)) {
      if (fs.existsSync(this.legacyMePath)) {
        const loaded = loadProfile(this.legacyMePath);
        saveProfileAtomic(meFile, { ...loaded, id: "me" });
      } else {
        const def = createDefaultCleanFitProfile();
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
    const tmp = `${this.activeMetaPath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify({ activeId: safeId }, null, 2), "utf-8");
    fs.renameSync(tmp, this.activeMetaPath);
    return loadProfile(target);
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
        profiles.push(loadProfile(path.join(this.profilesDir, f)));
      } catch {
        // skip malformed external files safely
      }
    }
    // Always place "me" first, then alphabetical by id
    profiles.sort((a, b) => {
      if (a.id === "me" && b.id !== "me") return -1;
      if (b.id === "me" && a.id !== "me") return 1;
      return a.id.localeCompare(b.id);
    });
    return { activeProfileId: this.getActiveProfileId(), profiles };
  }

  getProfile(id?: string): ShoppingProfile {
    const targetId = id ? sanitizeProfileId(id) : this.getActiveProfileId();
    const file = this.fileFor(targetId);
    if (!fs.existsSync(file)) {
      if (targetId === "me") {
        this.ensureBootstrapped();
        return loadProfile(file);
      }
      throw new Error(`Profile "${targetId}" not found`);
    }
    return loadProfile(file);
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

  deleteProfile(id: string): boolean {
    const safeId = sanitizeProfileId(id);
    if (safeId === "me") {
      throw new Error('Cannot delete primary profile "me"');
    }
    const file = this.fileFor(safeId);
    if (!fs.existsSync(file)) return false;
    fs.unlinkSync(file);
    if (this.getActiveProfileId() === safeId) {
      this.setActiveProfileId("me");
    }
    return true;
  }

  /**
   * Non-destructively merges body measurements imported from JD Size Center into existing profiles
   * (or creates new family/friend profiles) without overwriting hand-crafted style or category rules.
   */
  mergeImportedProfiles(imported: ImportedBodyProfile[]): {
    updatedIds: string[];
    createdIds: string[];
  } {
    const { profiles } = this.listProfiles();
    const updatedIds: string[] = [];
    const createdIds: string[] = [];

    for (const imp of imported) {
      const isSelf = /^(自己|我自己|本人|me)$/i.test(imp.name.trim());
      const existing = isSelf
        ? profiles.find((p) => p.id === "me")
        : profiles.find(
            (p) =>
              p.displayName.trim() === imp.name.trim() ||
              p.id === sanitizeProfileId(imp.name),
          );

      if (existing) {
        const merged: ShoppingProfile = {
          ...existing,
          demographics: {
            ...existing.demographics,
            gender: imp.gender ?? existing.demographics.gender,
            heightCm: imp.heightCm ?? existing.demographics.heightCm,
            weightKg: imp.weightKg ?? existing.demographics.weightKg,
            shoulderCm: imp.shoulderCm ?? existing.demographics.shoulderCm,
            chestCm: imp.chestCm ?? existing.demographics.chestCm,
            waistCm: imp.waistCm ?? existing.demographics.waistCm,
            hipCm: imp.hipCm ?? existing.demographics.hipCm,
            pantsLengthCm: imp.pantsLengthCm ?? existing.demographics.pantsLengthCm,
            shoeSize: imp.shoeSize ?? existing.demographics.shoeSize,
            footLengthCm: imp.footLengthCm ?? existing.demographics.footLengthCm,
          },
        };
        this.saveProfile(merged);
        updatedIds.push(merged.id);
      } else {
        const newId = sanitizeProfileId(imp.name);
        const created = ShoppingProfileSchema.parse({
          id: newId,
          displayName: imp.name.trim(),
          relation: "family",
          demographics: {
            gender: imp.gender,
            heightCm: imp.heightCm ?? 168,
            weightKg: imp.weightKg ?? 60,
            shoulderCm: imp.shoulderCm,
            chestCm: imp.chestCm,
            waistCm: imp.waistCm,
            hipCm: imp.hipCm,
            pantsLengthCm: imp.pantsLengthCm,
            shoeSize: imp.shoeSize,
            footLengthCm: imp.footLengthCm,
            bodyType: "从京东尺码中心导入，可在面板补充体型特征",
          },
          style: {
            targetVibe: "待补充风格偏好",
            existingWardrobe: [],
            preferredColors: [],
            avoidStyleTags: [],
          },
          laundry: {
            machineWashOnly: true,
            usesDryer: false,
          },
          categoryRules: {},
          notes: `已从 ${imp.source.toUpperCase()} 尺码中心导入`,
        });
        this.saveProfile(created);
        createdIds.push(created.id);
      }
    }

    return { updatedIds, createdIds };
  }
}
