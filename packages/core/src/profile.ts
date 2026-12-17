import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { ShoppingProfileSchema, type ShoppingProfile } from "./types.js";

export function createDefaultCleanFitProfile(): ShoppingProfile {
  return ShoppingProfileSchema.parse({
    id: "me",
    displayName: "我自己",
    demographics: {
      age: 26,
      gender: "男",
      region: "江苏（冬季湿冷，无集中供暖）",
      heightCm: 172,
      weightKg: 72,
      shoeSize: "42",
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
