import { computeUnitPrice, formatYuan, type UnitPriceInfo } from "./money.js";
import {
  isTrustTierBelow,
  resolveEffectiveRule,
  type FlagSource,
  type RuleSource,
} from "./rules.js";
import type {
  CandidateAuditInput,
  Mission,
  ShoppingProfile,
  TrustTier,
  Verdict,
} from "./types.js";

export interface AuditFlag {
  code: string;
  severity: "info" | "warn" | "block";
  message: string;
  source?: FlagSource;
}

export interface CandidateAuditResult {
  candidateId: string;
  compareGroup: string;
  trustTier: TrustTier;
  trustReason: string;
  ruleSource: RuleSource;
  unitPrice?: UnitPriceInfo;
  verdict: Verdict;
  score: number; // 0..100 deterministic composite hygiene score
  flags: AuditFlag[];
  missingFields: string[];
  followUpQuestions: string[];
}

export function classifyStoreTrust(
  shopName: string,
  badges: string[] = [],
  platform: string = "taobao",
): { tier: TrustTier; reason: string } {
  const joined = `${shopName} ${badges.join(" ")}`;
  if (
    /(?<!非)(?:官方旗舰店|京东自营|天猫超市|天猫国际直营|Apple Store 官方旗舰店|品牌自营)/.test(
      joined,
    ) ||
    (platform === "jd" && /(?<!非|工厂)自营/.test(joined))
  ) {
    return { tier: "T1", reason: "官方旗舰店或平台自营，正品与售后保障最高" };
  }
  if (/旗舰店|专卖店|专营店/.test(shopName) || /品牌授权|假一赔四|正品险/.test(joined)) {
    return {
      tier: "T2",
      reason: "品牌专卖/授权或含正品险保障，建议仍核对货号与吊牌水洗标",
    };
  }
  if (/原创|制衣|工作室|男装馆|服饰店|严选|商店/.test(shopName) && shopName.length >= 4) {
    return {
      tier: "T3",
      reason: "独立店/国潮店，不依赖大牌标，重点核验成分表、平铺尺码与自然光买家秀",
    };
  }
  return {
    tier: "T4",
    reason: "未识别品牌背书的普通/通货店铺，需警惕换料减配、无水洗标与色差风险",
  };
}

const PREMIUM_FIBERS: Array<{ claimRegex: RegExp; fiberRegex: RegExp; label: string }> = [
  { claimRegex: /羊毛|绵羊毛|美利奴/, fiberRegex: /羊毛|绵羊毛|美利奴/, label: "羊毛" },
  { claimRegex: /羊绒|山羊绒/, fiberRegex: /羊绒|山羊绒/, label: "羊绒" },
  { claimRegex: /桑蚕丝|真丝/, fiberRegex: /桑蚕丝|蚕丝|真丝/, label: "真丝" },
  { claimRegex: /亚麻/, fiberRegex: /亚麻/, label: "亚麻" },
];

export const METRIC_KEY_ALIASES: Record<string, string> = {
  // Apparel & footwear
  衣长: "length_cm",
  裤长: "length_cm",
  总长: "length_cm",
  裤脚: "leg_opening_cm",
  裤脚宽: "leg_opening_cm",
  脚口: "leg_opening_cm",
  脚口宽: "leg_opening_cm",
  大腿围: "thigh_width_cm",
  平铺大腿围: "thigh_width_cm",
  克重: "gsm",
  面料克重: "gsm",
  高度: "height_cm",
  增高高度: "height_cm",
  鞋垫高度: "height_cm",
  全掌: "full_length",
  材质: "material",
  // Electronics, appliances, home & groceries
  功率: "power_w",
  额定功率: "power_w",
  输出功率: "power_w",
  充电功率: "power_w",
  瓦数: "power_w",
  噪音: "noise_db",
  噪声: "noise_db",
  运行噪音: "noise_db",
  分贝: "noise_db",
  容量: "capacity_l",
  容积: "capacity_l",
  内胆容量: "capacity_l",
  重量: "weight_kg",
  净重: "weight_kg",
  整机重量: "weight_kg",
  机身重量: "weight_kg",
  质保: "warranty_months",
  保修: "warranty_months",
  质保期: "warranty_months",
  保修期: "warranty_months",
  质保月数: "warranty_months",
  保质期: "shelf_life_days",
  保质天数: "shelf_life_days",
  效期: "shelf_life_days",
};

const FORBIDDEN_RECORD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function normalizeMetricKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  return METRIC_KEY_ALIASES[trimmed] ?? trimmed;
}

function normalizeRecordKeys<T>(
  record?: Record<string, T>,
): Record<string, T> | undefined {
  if (!record) return undefined;
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(record)) {
    const trimmed = k.trim();
    if (!trimmed || FORBIDDEN_RECORD_KEYS.has(trimmed)) continue;
    const canonical = METRIC_KEY_ALIASES[trimmed] ?? trimmed;
    if (FORBIDDEN_RECORD_KEYS.has(canonical)) continue;
    out[canonical] = v;
  }
  return out;
}

function buildSpecHaystack(specs?: Record<string, string | number | boolean>): string {
  if (!specs) return "";
  const parts: string[] = [];
  for (const [k, v] of Object.entries(specs)) {
    if (v === false) continue;
    if (v === true) {
      parts.push(k);
    } else {
      parts.push(`${k} ${String(v)}`);
    }
  }
  return parts.join(" ");
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesAvoidBrand(haystackLower: string, rawBrand: string): boolean {
  const brand = rawBrand.trim().toLowerCase();
  if (!brand) return false;
  if (/^[a-z0-9]{1,4}$/.test(brand)) {
    return new RegExp(`(?<![a-z0-9])${escapeRegExp(brand)}(?![a-z0-9])`, "i").test(
      haystackLower,
    );
  }
  return haystackLower.includes(brand);
}

export function auditCandidate(
  input: CandidateAuditInput,
  profile: ShoppingProfile,
  mission?: Mission,
): CandidateAuditResult {
  const flags: AuditFlag[] = [];
  const missingFields: string[] = [];
  const followUpQuestions: string[] = [];

  const normMeasurements = normalizeRecordKeys(input.flatMeasurements);
  const normSpecs = normalizeRecordKeys(input.specs);
  const unitPrice = computeUnitPrice(input.netPriceCents, input.unitQuantity, input.unit);

  const { tier: trustTier, reason: trustReason } = classifyStoreTrust(
    input.shopName,
    input.shopBadges,
    input.platform,
  );

  if (trustTier === "T4") {
    flags.push({
      code: "LOW_TRUST_STORE",
      severity: "warn",
      source: "system",
      message: `店铺「${input.shopName}」属于 T4 无明确品牌背书店铺，谨防低质通货。`,
    });
  }

  const specHaystack = buildSpecHaystack(normSpecs);

  // Global L1 rules (applied across ALL categories)
  if (profile.globalRules) {
    const globalHaystackLower =
      `${input.title} ${input.sku ?? ""} ${input.brand ?? ""} ${specHaystack}`.toLowerCase();
    for (const kw of profile.globalRules.bannedKeywords ?? []) {
      if (kw && globalHaystackLower.includes(kw.toLowerCase())) {
        flags.push({
          code: "GLOBAL_BANNED_KEYWORD",
          severity: "block",
          source: "global",
          message: `命中全局红线排除词「${kw}」，已按 L1 全局规则直接拦截。`,
        });
      }
    }

    const brandHaystackLower = `${input.brand ?? ""} ${input.title} ${input.shopName}`.toLowerCase();
    for (const avoidBrand of profile.globalRules.avoidBrands ?? []) {
      if (avoidBrand && matchesAvoidBrand(brandHaystackLower, avoidBrand)) {
        flags.push({
          code: "AVOID_BRAND",
          severity: "block",
          source: "global",
          message: `命中全局避雷品牌「${avoidBrand}」，已按 L1 全局规则拦截。`,
        });
      }
    }

    if (
      profile.globalRules.minTrustTier &&
      isTrustTierBelow(trustTier, profile.globalRules.minTrustTier)
    ) {
      flags.push({
        code: "BELOW_GLOBAL_TRUST_TIER",
        severity: "warn",
        source: "global",
        message: `店铺信任等级 ${trustTier} 低于全局建议下限 ${profile.globalRules.minTrustTier}。`,
      });
    }
  }

  // Abnormal low price vs official benchmark (anti-counterfeit check)
  if (
    input.officialBenchmarkCents &&
    input.officialBenchmarkCents > 0 &&
    input.netPriceCents > 0 &&
    trustTier !== "T1"
  ) {
    const ratio = input.netPriceCents / input.officialBenchmarkCents;
    if (ratio < 0.58) {
      flags.push({
        code: "ABNORMAL_LOW_PRICE_RISK",
        severity: "block",
        source: "system",
        message: `到手价 ${formatYuan(input.netPriceCents)} 仅为官旗基准价 ${formatYuan(input.officialBenchmarkCents)} 的 ${(ratio * 100).toFixed(0)}%，高度疑似打版仿货、剪标或严重减配。`,
      });
    } else if (ratio < 0.72) {
      flags.push({
        code: "BELOW_OFFICIAL_PRICE_CHECK",
        severity: "warn",
        source: "system",
        message: `到手价低于官旗基准价 72%（${(ratio * 100).toFixed(0)}%），下单前务必核对品牌货号、吊牌与防伪查验。`,
      });
    }
  }

  const { rule, ruleSource, effectiveBudget, fieldSources } = resolveEffectiveRule(
    profile,
    input.category,
    mission,
    input.compareGroup,
  );

  if (ruleSource === "none") {
    flags.push({
      code: "UNKNOWN_CATEGORY_RULE",
      severity: "warn",
      source: "system",
      message: `档案与当前任务均未配置品类「${input.category}」的专属硬约束，当前仅完成店铺信任与基础核验（Fail-Closed 封顶 WARN）。`,
    });
  }

  const categoryFlagSource: FlagSource = ruleSource === "none" ? "system" : ruleSource;

  // Category-level hard minTrustTier (e.g., 3C -> T2; below is BLOCK)
  if (rule?.minTrustTier && isTrustTierBelow(trustTier, rule.minTrustTier)) {
    flags.push({
      code: "BELOW_MIN_TRUST_TIER",
      severity: "block",
      source: fieldSources.minTrustTier ?? categoryFlagSource,
      message: `品类「${input.category}」要求店铺信任等级不低于 ${rule.minTrustTier}，当前「${input.shopName}」为 ${trustTier}，已硬拦截。`,
    });
  }

  // Budget check (L2 slot > L1 category > mission.budget upper-cap only)
  if (effectiveBudget) {
    if (effectiveBudget.maxCents !== undefined && input.netPriceCents > effectiveBudget.maxCents) {
      flags.push({
        code: "OVER_BUDGET",
        severity: "warn",
        source: effectiveBudget.source,
        message: `真实到手价 ${formatYuan(input.netPriceCents)} 超出预算上限 ${formatYuan(effectiveBudget.maxCents)}。`,
      });
    } else if (
      effectiveBudget.enforceMinCheck &&
      effectiveBudget.minCents !== undefined &&
      effectiveBudget.minCents > 0 &&
      input.netPriceCents < Math.floor(effectiveBudget.minCents * 0.5)
    ) {
      flags.push({
        code: "SUSPICIOUSLY_CHEAP",
        severity: "warn",
        source: effectiveBudget.source,
        message: `价格 ${formatYuan(input.netPriceCents)} 远低于品类合理预算下限 ${formatYuan(effectiveBudget.minCents)}，警惕偷工减料。`,
      });
    }
  }

  // Category banned keywords check (case-insensitive, includes brand, skips false boolean specs)
  if (rule?.bannedKeywords?.length) {
    const haystackLower =
      `${input.title} ${input.brand ?? ""} ${input.sku ?? ""} ${specHaystack}`.toLowerCase();
    for (const kw of rule.bannedKeywords) {
      if (kw && haystackLower.includes(kw.toLowerCase())) {
        flags.push({
          code: "BANNED_KEYWORD",
          severity: "block",
          source: fieldSources.bannedKeywords.get(kw) ?? categoryFlagSource,
          message: `命中硬性排除词「${kw}」，不符合筛选要求。`,
        });
      }
    }
  }

  // Composition & <15% concept-addition check (runs when required OR when composition data is provided)
  const compositionRequired = Boolean(
    rule?.requireComposition ||
      rule?.minCottonPercent !== undefined ||
      rule?.maxCheapSyntheticPercent !== undefined,
  );
  const hasComposition = Boolean(input.composition && input.composition.length > 0);
  if (compositionRequired || hasComposition) {
    const compSource: FlagSource = fieldSources.requireComposition ?? categoryFlagSource;
    if (!hasComposition) {
      missingFields.push("composition");
      followUpQuestions.push("请向客服索要水洗标实拍或完整材质成分百分比。");
      flags.push({
        code: "MISSING_COMPOSITION",
        severity: "warn",
        source: compSource,
        message: "缺少真实成分百分比（Fail-Closed：未见成分表前不可判定 PASS）。",
      });
    } else {
      const composition = input.composition!;
      const compSum = composition.reduce((acc, e) => acc + e.percent, 0);
      if (compSum < 95 || compSum > 105) {
        flags.push({
          code: "INVALID_COMPOSITION_SUM",
          severity: "warn",
          source: compSource,
          message: `成分百分比总和为 ${compSum.toFixed(1)}%（偏离 100%），疑似识别残缺，请核对水洗标原图。`,
        });
      }

      for (const pf of PREMIUM_FIBERS) {
        if (pf.claimRegex.test(input.title)) {
          const pct = composition
            .filter((e) => pf.fiberRegex.test(e.material))
            .reduce((a, b) => a + b.percent, 0);
          if (pct > 0 && pct < 15) {
            flags.push({
              code: "CONCEPT_ADDITION_TRAP",
              severity: "block",
              source: compSource,
              message: `标题宣称含「${pf.label}」，但实际仅占 ${pct}%（<15% 概念添加红线）。`,
            });
          } else if (pct === 0) {
            flags.push({
              code: "MISLEADING_FABRIC_CLAIM",
              severity: "block",
              source: compSource,
              message: `标题宣称「${pf.label}」，成分表中实际含量为 0%。`,
            });
          }
        }
      }

      const titleClaimsPureCotton = /纯棉|全棉|100%棉/.test(input.title);
      const hasMinCottonRule = rule?.minCottonPercent !== undefined && rule.minCottonPercent > 0;
      if (titleClaimsPureCotton || hasMinCottonRule) {
        const cottonPct = composition
          .filter((e) => /棉/.test(e.material) && !/(人造|仿|羽绒|太空|珍珠|石)棉/.test(e.material))
          .reduce((a, b) => a + b.percent, 0);
        const minReq = Math.max(rule?.minCottonPercent ?? 0, titleClaimsPureCotton ? 95 : 0);
        if (cottonPct < minReq) {
          flags.push({
            code: "INSUFFICIENT_COTTON",
            severity: "block",
            source: fieldSources.minCottonPercent ?? compSource,
            message: `含棉量 ${cottonPct}% 低于要求下限 ${minReq}%。`,
          });
        }
      }

      if (rule?.maxCheapSyntheticPercent !== undefined) {
        const synPct = composition
          .filter((e) => /腈纶|晴纶|聚酯纤维|涤纶/.test(e.material))
          .reduce((a, b) => a + b.percent, 0);
        if (synPct > rule.maxCheapSyntheticPercent) {
          flags.push({
            code: "HIGH_CHEAP_SYNTHETIC",
            severity: "block",
            source: fieldSources.maxCheapSyntheticPercent ?? compSource,
            message: `廉价化纤/腈纶占比达 ${synPct}%（上限 ${rule.maxCheapSyntheticPercent}%），易起球闷汗显廉价。`,
          });
        }
      }
    }
  }

  // Laundry compatibility check (safe optional chaining for minimal/non-apparel profiles)
  if (profile.laundry?.machineWashOnly && input.careInstructions) {
    if (/仅干洗|不可水洗/.test(input.careInstructions)) {
      flags.push({
        code: "DRY_CLEAN_ONLY",
        severity: "warn",
        source: "L1",
        message: `洗护标注「${input.careInstructions}」，与你机洗习惯冲突，日常打理成本高。`,
      });
    }
  }

  // Required specs check (normalizes rule spec keys through METRIC_KEY_ALIASES)
  if (rule?.requiredSpecs?.length) {
    for (const specKey of rule.requiredSpecs) {
      const canonicalKey = normalizeMetricKey(specKey);
      const val = normSpecs?.[canonicalKey] ?? normMeasurements?.[canonicalKey];
      if (val === undefined || val === "") {
        missingFields.push(specKey);
        followUpQuestions.push(`请核实规格字段「${specKey}」。`);
      }
    }
  }

  // Size chart & numeric range validation
  const hasMeasurements = Boolean(normMeasurements && Object.keys(normMeasurements).length > 0);
  if (rule?.requireSizeChart && !input.hasSizeChartEvidence && !hasMeasurements) {
    missingFields.push("size_chart");
    followUpQuestions.push("请补齐尺码表（衣长/裤长/大腿围/裤脚宽等平铺数据）。");
    flags.push({
      code: "MISSING_SIZE_CHART",
      severity: "warn",
      source: fieldSources.requireSizeChart ?? categoryFlagSource,
      message: "缺少平铺尺码表（Fail-Closed：无法确认上身比例，不可判定 PASS）。",
    });
  }

  if (rule?.numericRanges) {
    for (const [metric, bounds] of Object.entries(rule.numericRanges)) {
      const canonicalMetric = normalizeMetricKey(metric);
      const rawVal = normMeasurements?.[canonicalMetric] ?? normSpecs?.[canonicalMetric];
      const val = typeof rawVal === "number" && Number.isFinite(rawVal) ? rawVal : undefined;
      if (val === undefined) {
        if (!missingFields.includes(metric)) {
          missingFields.push(metric);
          followUpQuestions.push(
            `请补齐关键指标「${metric}」${bounds.unit ? `（${bounds.unit}）` : ""}。`,
          );
        }
        continue;
      }
      const u = bounds.unit ?? "";
      const metricSource: FlagSource = fieldSources.numericRanges.get(metric) ?? categoryFlagSource;
      if (bounds.hardMin !== undefined && val < bounds.hardMin) {
        flags.push({
          code: `HARD_MIN_${canonicalMetric.toUpperCase()}`,
          severity: "block",
          source: metricSource,
          message: `${metric}=${val}${u} 低于硬底线 ${bounds.hardMin}${u}。`,
        });
      } else if (bounds.hardMax !== undefined && val > bounds.hardMax) {
        flags.push({
          code: `HARD_MAX_${canonicalMetric.toUpperCase()}`,
          severity: "block",
          source: metricSource,
          message: `${metric}=${val}${u} 超过硬上限 ${bounds.hardMax}${u}。`,
        });
      } else if (
        (bounds.min !== undefined && val < bounds.min) ||
        (bounds.max !== undefined && val > bounds.max)
      ) {
        flags.push({
          code: `RANGE_WARN_${canonicalMetric.toUpperCase()}`,
          severity: "warn",
          source: metricSource,
          message: `${metric}=${val}${u} 略偏离理想区间 [${bounds.min ?? "-"}, ${bounds.max ?? "-"}]${u}。`,
        });
      }
    }
  }

  // Buyer review risk notes
  if (input.buyerReviewRisks.length > 0) {
    flags.push({
      code: "BUYER_REVIEW_ALERTS",
      severity: "warn",
      source: "system",
      message: `买家秀/差评高频提醒：${input.buyerReviewRisks.join("；")}`,
    });
  }

  // Deterministic verdict (Fail-Closed!)
  const hasBlock = flags.some((f) => f.severity === "block");
  const hasWarn = flags.some((f) => f.severity === "warn") || missingFields.length > 0;

  let verdict: Verdict = "PASS";
  if (hasBlock) {
    verdict = "BLOCK";
  } else if (hasWarn) {
    verdict = "WARN";
  }

  // Score calculation (100 base, transparent deductions)
  let score = 100;
  if (trustTier === "T2") score -= 6;
  if (trustTier === "T3") score -= 12;
  if (trustTier === "T4") score -= 28;
  for (const f of flags) {
    if (f.severity === "block") score -= 35;
    else if (f.severity === "warn") score -= 10;
  }
  score -= Math.min(20, missingFields.length * 6);
  score = Math.max(0, Math.min(100, score));

  return {
    candidateId: input.id,
    compareGroup: input.compareGroup,
    trustTier,
    trustReason,
    ruleSource,
    ...(unitPrice ? { unitPrice } : {}),
    verdict,
    score,
    flags,
    missingFields: [...new Set(missingFields)],
    followUpQuestions: [...new Set(followUpQuestions)],
  };
}
