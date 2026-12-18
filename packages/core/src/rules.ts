import type {
  CategoryConstraint,
  CategoryConstraintPatch,
  Mission,
  NumericRange,
  ShoppingProfile,
  TrustTier,
} from "./types.js";

export type RuleSource = "L1" | "L2" | "merged" | "none";
export type FlagSource = "L1" | "L2" | "merged" | "global" | "mission" | "system";

export const TRUST_TIER_RANK: Record<TrustTier, number> = {
  T1: 1,
  T2: 2,
  T3: 3,
  T4: 4,
};

/** Returns true when `actual` trust tier is strictly worse (higher rank number) than `minRequired`. */
export function isTrustTierBelow(actual: TrustTier, minRequired: TrustTier): boolean {
  return TRUST_TIER_RANK[actual] > TRUST_TIER_RANK[minRequired];
}

export interface EffectiveBudget {
  minCents?: number;
  maxCents?: number;
  source: "L1" | "L2" | "mission";
  /** True for category-level budgets (L1/L2); false for mission-level total budget (upper-cap only). */
  enforceMinCheck: boolean;
}

export interface RuleFieldSources {
  minTrustTier?: "L1" | "L2";
  requireComposition?: "L1" | "L2";
  requireSizeChart?: "L1" | "L2";
  minCottonPercent?: "L1" | "L2";
  maxCheapSyntheticPercent?: "L1" | "L2";
  bannedKeywords: Map<string, "L1" | "L2" | "merged">;
  requiredSpecs: Map<string, "L1" | "L2" | "merged">;
  numericRanges: Map<string, "L1" | "L2">;
}

export interface EffectiveRuleResult {
  rule?: CategoryConstraint;
  ruleSource: RuleSource;
  effectiveBudget?: EffectiveBudget;
  fieldSources: RuleFieldSources;
}

function combineL2Patches(
  base?: CategoryConstraintPatch,
  slot?: CategoryConstraintPatch,
): CategoryConstraintPatch | undefined {
  if (!base && !slot) return undefined;
  if (!base) return slot;
  if (!slot) return base;
  const merged: CategoryConstraintPatch = { ...base };
  for (const [k, v] of Object.entries(slot)) {
    if (v !== undefined) {
      (merged as Record<string, unknown>)[k] = v;
    }
  }
  merged.bannedKeywords =
    base.bannedKeywords || slot.bannedKeywords
      ? [...new Set([...(base.bannedKeywords ?? []), ...(slot.bannedKeywords ?? [])])]
      : undefined;
  merged.requiredSpecs =
    base.requiredSpecs || slot.requiredSpecs
      ? [...new Set([...(base.requiredSpecs ?? []), ...(slot.requiredSpecs ?? [])])]
      : undefined;
  merged.numericRanges =
    base.numericRanges || slot.numericRanges
      ? { ...(base.numericRanges ?? {}), ...(slot.numericRanges ?? {}) }
      : undefined;
  return merged;
}

/**
 * Resolves the effective CategoryConstraint by layering L2 mission rules over L1 profile rules:
 * - Scalars: L2 overrides L1 (when explicitly set on L2).
 * - `bannedKeywords` and `requiredSpecs`: deduplicated union.
 * - `numericRanges`: overridden per metric.
 * - Budget precedence: L2 slot/category > L1 category > `mission.budget` (upper-cap only; never triggers SUSPICIOUSLY_CHEAP).
 */
export function resolveEffectiveRule(
  profile: ShoppingProfile,
  category: string,
  mission?: Mission,
  compareGroup?: string,
): EffectiveRuleResult {
  const l1 = profile.categoryRules[category];
  const l2Cat = mission?.categoryRules?.[category];
  const l2Slot =
    compareGroup && compareGroup !== category
      ? mission?.categoryRules?.[compareGroup]
      : undefined;
  const l2 = combineL2Patches(l2Cat, l2Slot);

  const fieldSources: RuleFieldSources = {
    bannedKeywords: new Map(),
    requiredSpecs: new Map(),
    numericRanges: new Map(),
  };

  let effectiveBudget: EffectiveBudget | undefined;
  if (l2?.budgetCentsRange && l2.budgetCentsRange.length >= 2) {
    effectiveBudget = {
      minCents: l2.budgetCentsRange[0],
      maxCents: l2.budgetCentsRange[1],
      source: "L2",
      enforceMinCheck: true,
    };
  } else if (l1?.budgetCentsRange && l1.budgetCentsRange.length >= 2) {
    effectiveBudget = {
      minCents: l1.budgetCentsRange[0],
      maxCents: l1.budgetCentsRange[1],
      source: "L1",
      enforceMinCheck: true,
    };
  } else if (mission?.budget?.maxCents !== undefined) {
    effectiveBudget = {
      maxCents: mission.budget.maxCents,
      source: "mission",
      enforceMinCheck: false,
    };
  }

  if (!l1 && !l2) {
    return {
      rule: undefined,
      ruleSource: "none",
      effectiveBudget,
      fieldSources,
    };
  }

  const ruleSource: RuleSource = l1 && l2 ? "merged" : l2 ? "L2" : "L1";

  const bannedKeywords: string[] = [];
  for (const kw of l1?.bannedKeywords ?? []) {
    if (!fieldSources.bannedKeywords.has(kw)) {
      fieldSources.bannedKeywords.set(kw, "L1");
      bannedKeywords.push(kw);
    }
  }
  for (const kw of l2?.bannedKeywords ?? []) {
    if (fieldSources.bannedKeywords.has(kw)) {
      fieldSources.bannedKeywords.set(kw, "merged");
    } else {
      fieldSources.bannedKeywords.set(kw, "L2");
      bannedKeywords.push(kw);
    }
  }

  const requiredSpecs: string[] = [];
  for (const sp of l1?.requiredSpecs ?? []) {
    if (!fieldSources.requiredSpecs.has(sp)) {
      fieldSources.requiredSpecs.set(sp, "L1");
      requiredSpecs.push(sp);
    }
  }
  for (const sp of l2?.requiredSpecs ?? []) {
    if (fieldSources.requiredSpecs.has(sp)) {
      fieldSources.requiredSpecs.set(sp, "merged");
    } else {
      fieldSources.requiredSpecs.set(sp, "L2");
      requiredSpecs.push(sp);
    }
  }

  const numericRanges: Record<string, NumericRange> = {};
  for (const [metric, bounds] of Object.entries(l1?.numericRanges ?? {})) {
    numericRanges[metric] = { ...bounds };
    fieldSources.numericRanges.set(metric, "L1");
  }
  for (const [metric, bounds] of Object.entries(l2?.numericRanges ?? {})) {
    numericRanges[metric] = { ...bounds };
    fieldSources.numericRanges.set(metric, "L2");
  }

  const requireComposition =
    l2?.requireComposition !== undefined
      ? l2.requireComposition
      : (l1?.requireComposition ?? false);
  if (l2?.requireComposition !== undefined) fieldSources.requireComposition = "L2";
  else if (l1) fieldSources.requireComposition = "L1";

  const requireSizeChart =
    l2?.requireSizeChart !== undefined
      ? l2.requireSizeChart
      : (l1?.requireSizeChart ?? false);
  if (l2?.requireSizeChart !== undefined) fieldSources.requireSizeChart = "L2";
  else if (l1) fieldSources.requireSizeChart = "L1";

  const minCottonPercent =
    l2?.minCottonPercent !== undefined ? l2.minCottonPercent : l1?.minCottonPercent;
  if (l2?.minCottonPercent !== undefined) fieldSources.minCottonPercent = "L2";
  else if (l1?.minCottonPercent !== undefined) fieldSources.minCottonPercent = "L1";

  const maxCheapSyntheticPercent =
    l2?.maxCheapSyntheticPercent !== undefined
      ? l2.maxCheapSyntheticPercent
      : l1?.maxCheapSyntheticPercent;
  if (l2?.maxCheapSyntheticPercent !== undefined) fieldSources.maxCheapSyntheticPercent = "L2";
  else if (l1?.maxCheapSyntheticPercent !== undefined) {
    fieldSources.maxCheapSyntheticPercent = "L1";
  }

  const minTrustTier = l2?.minTrustTier !== undefined ? l2.minTrustTier : l1?.minTrustTier;
  if (l2?.minTrustTier !== undefined) fieldSources.minTrustTier = "L2";
  else if (l1?.minTrustTier !== undefined) fieldSources.minTrustTier = "L1";

  // Construct merged runtime constraint directly so valid L1 + valid L2 unions never crash on array .max() caps
  const mergedRule: CategoryConstraint = {
    label: l2?.label ?? l1?.label,
    budgetCentsRange: l2?.budgetCentsRange ?? l1?.budgetCentsRange,
    requiredSpecs,
    bannedKeywords,
    requireComposition,
    requireSizeChart,
    numericRanges,
    minCottonPercent,
    maxCheapSyntheticPercent,
    minTrustTier,
    notes: l2?.notes ?? l1?.notes,
  };

  return {
    rule: mergedRule,
    ruleSource,
    effectiveBudget,
    fieldSources,
  };
}
