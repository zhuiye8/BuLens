import { z } from "zod";

export const PlatformSchema = z.enum(["taobao", "tmall", "jd", "other"]);
export type Platform = z.infer<typeof PlatformSchema>;

export const TrustTierSchema = z.enum(["T1", "T2", "T3", "T4"]);
export type TrustTier = z.infer<typeof TrustTierSchema>;

export const VerdictSchema = z.enum(["PASS", "WARN", "BLOCK"]);
export type Verdict = z.infer<typeof VerdictSchema>;

export const VoucherScopeSchema = z.enum([
  "all",
  "physical",
  "appliance",
  "supermarket",
  "store",
  "category",
]);
export type VoucherScope = z.infer<typeof VoucherScopeSchema>;

export const VoucherSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  platform: PlatformSchema.default("taobao"),
  minSpendCents: z.number().int().nonnegative(),
  discountCents: z.number().int().nonnegative().default(0),
  /** Optional percentage discount rate (e.g. 0.5 for 5折, 0.9 for 9折). When set, overrides fixed discountCents up to maxDiscountCents. */
  discountRate: z.number().gt(0).lt(1).optional(),
  maxDiscountCents: z.number().int().positive().optional(),
  scope: VoucherScopeSchema.default("physical"),
  shopName: z.string().optional(),
  categoryHint: z.string().optional(),
  /** Parallel baseline (e.g., JD "京东价满足券门槛可用") checks pre-member/post-store price instead of post-member price. */
  thresholdUsesPostStore: z.boolean().default(false),
  stackableWithMember: z.boolean().default(true),
  stackableWithCrossStore: z.boolean().default(true),
  partialRefundReturnsVoucher: z.boolean().default(false),
  expiresAt: z.string().optional(),
  quantity: z.number().int().positive().default(1),
  enabled: z.boolean().default(true),
});
export type Voucher = z.infer<typeof VoucherSchema>;

export const CrossStorePromoSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  platform: PlatformSchema.default("taobao"),
  thresholdCents: z.number().int().positive(),
  discountCents: z.number().int().positive(),
  repeatable: z.boolean().default(true),
  enabled: z.boolean().default(true),
});
export type CrossStorePromo = z.infer<typeof CrossStorePromoSchema>;

export const WalletSnapshotSchema = z.object({
  platform: PlatformSchema,
  campaignName: z.string().optional(),
  campaignEndsAt: z.string().optional(),
  membership: z.string().default("none"), // e.g., "88vip", "jd_plus", "none"
  memberDiscountRate: z.number().min(0.5).max(1).default(1), // e.g., 0.95
  hasReturnFreight: z.boolean().default(false),
  coinBalanceCents: z.number().int().nonnegative().default(0),
  vouchers: z.array(VoucherSchema).default([]),
  crossStorePromos: z.array(CrossStorePromoSchema).default([]),
  notes: z.array(z.string()).default([]),
  syncedAt: z.string().default(() => new Date().toISOString()),
});
export type WalletSnapshot = z.infer<typeof WalletSnapshotSchema>;

export const CheckoutItemInputSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  platform: PlatformSchema.default("tmall"),
  shopName: z.string().default(""),
  sku: z.string().optional(),
  qty: z.number().int().positive().default(1),
  listedPriceCents: z.number().int().nonnegative(),
  storeDiscountCents: z.number().int().nonnegative().default(0), // total store + official instant discount for qty
  officialInstantOffCents: z.number().int().nonnegative().default(0), // informational or extra if not folded into storeDiscountCents
  storeCouponCents: z.number().int().nonnegative().default(0),
  storeCouponMinSpendCents: z.number().int().nonnegative().default(0),
  memberDiscountEligible: z.boolean().default(false),
  cashSubsidyCents: z.number().int().nonnegative().default(0), // 首单礼金 / 礼金直降
  coinDiscountCents: z.number().int().nonnegative().default(0), // 淘金币单品抵扣
  voucherEligible: z.boolean().default(true),
  voucherScope: VoucherScopeSchema.default("physical"),
  crossStoreEligible: z.boolean().default(false),
  shippingCents: z.number().int().nonnegative().default(0),
  observedTotalCents: z.number().int().nonnegative().optional(),
  returnUncertain: z.boolean().default(false),
  isFiller: z.boolean().default(false),
});
export type CheckoutItemInput = z.infer<typeof CheckoutItemInputSchema>;

export const ThresholdBaselineModeSchema = z.enum([
  "before_cash_subsidy",
  "after_cash_subsidy",
]);
export type ThresholdBaselineMode = z.infer<typeof ThresholdBaselineModeSchema>;

export const FabricEntrySchema = z.object({
  material: z.string().min(1),
  percent: z.number().min(0).max(100),
});
export type FabricEntry = z.infer<typeof FabricEntrySchema>;

export const CandidateAuditInputSchema = z.object({
  id: z.string().min(1).max(64),
  missionId: z.string().min(1).max(64).optional(),
  compareGroup: z.string().min(1).max(64), // e.g., "insole", "base_tee", "sweater", "pants"
  category: z.string().min(1).max(64), // matches profile.categoryRules or mission.categoryRules key
  platform: PlatformSchema,
  url: z.string().max(1000).optional(),
  title: z.string().min(1).max(300),
  brand: z.string().max(80).optional(),
  modelNo: z.string().max(80).optional(),
  shopName: z.string().min(1).max(120),
  shopBadges: z.array(z.string().max(60)).max(20).default([]), // e.g., ["官方旗舰店", "假一赔四", "88VIP退货包运费"]
  listedPriceCents: z.number().int().nonnegative().default(0),
  netPriceCents: z.number().int().nonnegative(),
  officialBenchmarkCents: z.number().int().nonnegative().optional(),
  unitQuantity: z.number().positive().optional(),
  unit: z.string().min(1).max(16).optional(),
  sku: z.string().max(160).optional(),
  composition: z.array(FabricEntrySchema).max(20).optional(),
  hasWashLabelEvidence: z.boolean().default(false),
  hasSizeChartEvidence: z.boolean().default(false),
  careInstructions: z.string().max(300).optional(),
  flatMeasurements: z.record(z.string(), z.number()).optional(),
  specs: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  evidenceImages: z.array(z.string().max(500)).max(20).default([]),
  visualNotes: z.string().max(1000).optional(),
  buyerReviewRisks: z.array(z.string().max(200)).max(20).default([]),
  authenticityNotes: z.string().max(500).optional(),
});
export type CandidateAuditInput = z.infer<typeof CandidateAuditInputSchema>;

export const NumericRangeSchema = z
  .object({
    min: z.number().optional(),
    max: z.number().optional(),
    hardMin: z.number().optional(),
    hardMax: z.number().optional(),
    unit: z.string().max(20).optional(),
  })
  .refine((v) => v.min === undefined || v.max === undefined || v.min <= v.max, {
    message: "NumericRange min must be <= max",
  })
  .refine(
    (v) => v.hardMin === undefined || v.hardMax === undefined || v.hardMin <= v.hardMax,
    {
      message: "NumericRange hardMin must be <= hardMax",
    },
  );
export type NumericRange = z.infer<typeof NumericRangeSchema>;

const BudgetCentsRangeSchema = z
  .array(z.number().int().nonnegative())
  .min(2)
  .max(2)
  .refine((arr) => arr[0]! <= arr[1]!, {
    message: "budgetCentsRange min must be <= max",
  });

export const CategoryConstraintSchema = z.object({
  label: z.string().max(120).optional(),
  budgetCentsRange: BudgetCentsRangeSchema.optional(),
  requiredSpecs: z.array(z.string().min(1).max(60)).max(30).default([]),
  bannedKeywords: z.array(z.string().min(1).max(60)).max(50).default([]),
  requireComposition: z.boolean().default(false),
  requireSizeChart: z.boolean().default(false),
  numericRanges: z.record(z.string(), NumericRangeSchema).default({}),
  minCottonPercent: z.number().min(0).max(100).optional(),
  maxCheapSyntheticPercent: z.number().min(0).max(100).optional(),
  minTrustTier: TrustTierSchema.optional(),
  notes: z.string().max(500).optional(),
});
export type CategoryConstraint = z.infer<typeof CategoryConstraintSchema>;

/** All-optional category rule patch (NO .default() so merging L2 over L1 never wipes L1 flags). */
export const CategoryConstraintPatchSchema = z.object({
  label: z.string().max(120).optional(),
  budgetCentsRange: BudgetCentsRangeSchema.optional(),
  requiredSpecs: z.array(z.string().min(1).max(60)).max(30).optional(),
  bannedKeywords: z.array(z.string().min(1).max(60)).max(50).optional(),
  requireComposition: z.boolean().optional(),
  requireSizeChart: z.boolean().optional(),
  numericRanges: z.record(z.string(), NumericRangeSchema).optional(),
  minCottonPercent: z.number().min(0).max(100).optional(),
  maxCheapSyntheticPercent: z.number().min(0).max(100).optional(),
  minTrustTier: TrustTierSchema.optional(),
  notes: z.string().max(500).optional(),
});
export type CategoryConstraintPatch = z.infer<typeof CategoryConstraintPatchSchema>;

export const MemberRelationSchema = z.enum(["self", "family", "friend"]);
export type MemberRelation = z.infer<typeof MemberRelationSchema>;

export const GlobalRulesSchema = z.object({
  bannedKeywords: z.array(z.string().min(1).max(60)).max(50).optional(),
  avoidBrands: z.array(z.string().min(1).max(60)).max(50).optional(),
  minTrustTier: TrustTierSchema.optional(),
});
export type GlobalRules = z.infer<typeof GlobalRulesSchema>;

export const DemographicsSchema = z.object({
  age: z.number().int().min(0).max(130).optional(),
  gender: z.string().max(20).optional(),
  region: z.string().max(100).optional(),
  heightCm: z.number().positive().max(260).optional(),
  weightKg: z.number().positive().max(300).optional(),
  shoeSize: z.string().max(20).optional(),
  footLengthCm: z.number().positive().max(45).optional(),
  footType: z.string().max(60).optional(),
  shoulderCm: z.number().positive().max(100).optional(),
  chestCm: z.number().positive().max(200).optional(),
  waistCm: z.number().positive().max(200).optional(),
  hipCm: z.number().positive().max(200).optional(),
  pantsLengthCm: z.number().positive().max(160).optional(),
  bodyType: z.string().max(200).optional(),
});
export type Demographics = z.infer<typeof DemographicsSchema>;

export const StylePreferencesSchema = z.object({
  targetVibe: z.string().max(300).optional(),
  existingWardrobe: z.array(z.string().min(1).max(200)).max(30).optional(),
  preferredColors: z.array(z.string().min(1).max(40)).max(30).optional(),
  avoidStyleTags: z.array(z.string().min(1).max(60)).max(30).optional(),
});
export type StylePreferences = z.infer<typeof StylePreferencesSchema>;

export const LaundryPreferencesSchema = z.object({
  machineWashOnly: z.boolean().optional(),
  usesDryer: z.boolean().optional(),
  notes: z.string().max(300).optional(),
});
export type LaundryPreferences = z.infer<typeof LaundryPreferencesSchema>;

/**
 * L1 Global Member Profile (`data/profiles/<id>.yaml`).
 * Intentionally contains NO volatile timestamps so sorted-YAML serialization stays Prompt-Cache stable.
 */
export const ShoppingProfileSchema = z.object({
  id: z.string().min(1).max(64).default("me"),
  displayName: z.string().min(1).max(60).default("我自己"),
  relation: MemberRelationSchema.default("self"),
  demographics: DemographicsSchema.default({}),
  style: StylePreferencesSchema.optional(),
  laundry: LaundryPreferencesSchema.optional(),
  principles: z.array(z.string().min(1).max(120)).max(20).optional(),
  trustedBrands: z.array(z.string().min(1).max(60)).max(50).optional(),
  preferredChannels: z.array(z.string().min(1).max(60)).max(20).optional(),
  globalRules: GlobalRulesSchema.optional(),
  categoryRules: z.record(z.string(), CategoryConstraintSchema).default({}),
  notes: z.string().max(1000).optional(),
});
export type ShoppingProfile = z.infer<typeof ShoppingProfileSchema>;

/**
 * Dedicated L1 patch schema: every nested field is `.optional()` with ZERO `.default()`,
 * preventing silent wipes of unrendered/hidden fields like `existingWardrobe` or `notes`.
 */
export const ProfilePatchSchema = z.object({
  displayName: z.string().min(1).max(60).optional(),
  relation: MemberRelationSchema.optional(),
  demographics: DemographicsSchema.optional(),
  style: StylePreferencesSchema.optional(),
  laundry: LaundryPreferencesSchema.optional(),
  principles: z.array(z.string().min(1).max(120)).max(20).optional(),
  trustedBrands: z.array(z.string().min(1).max(60)).max(50).optional(),
  preferredChannels: z.array(z.string().min(1).max(60)).max(20).optional(),
  globalRules: GlobalRulesSchema.optional(),
  categoryRules: z.record(z.string(), CategoryConstraintPatchSchema).optional(),
  notes: z.string().max(1000).optional(),
});
export type ProfilePatch = z.infer<typeof ProfilePatchSchema>;

export const PROFILE_UNSET_ALLOWED_PATHS = new Set<string>([
  "demographics.age",
  "demographics.gender",
  "demographics.region",
  "demographics.heightCm",
  "demographics.weightKg",
  "demographics.shoeSize",
  "demographics.footLengthCm",
  "demographics.footType",
  "demographics.shoulderCm",
  "demographics.chestCm",
  "demographics.waistCm",
  "demographics.hipCm",
  "demographics.pantsLengthCm",
  "demographics.bodyType",
  "style",
  "style.targetVibe",
  "style.existingWardrobe",
  "style.preferredColors",
  "style.avoidStyleTags",
  "laundry",
  "laundry.machineWashOnly",
  "laundry.usesDryer",
  "laundry.notes",
  "principles",
  "trustedBrands",
  "preferredChannels",
  "globalRules",
  "globalRules.bannedKeywords",
  "globalRules.avoidBrands",
  "globalRules.minTrustTier",
  "notes",
]);

const ALLOWED_CATEGORY_RULE_UNSET_FIELDS = new Set<string>([
  "label",
  "budgetCentsRange",
  "requiredSpecs",
  "bannedKeywords",
  "requireComposition",
  "requireSizeChart",
  "numericRanges",
  "minCottonPercent",
  "maxCheapSyntheticPercent",
  "minTrustTier",
  "notes",
]);

const FORBIDDEN_PATH_SEGMENTS = new Set<string>(["__proto__", "constructor", "prototype"]);
const SAFE_SEGMENT_RE = /^[a-zA-Z0-9_\-\u4e00-\u9fa5]{1,64}$/;

export function isAllowedProfileUnsetPath(dottedPath: string): boolean {
  const trimmed = dottedPath.trim();
  if (!trimmed || trimmed.length > 160) return false;
  if (PROFILE_UNSET_ALLOWED_PATHS.has(trimmed)) return true;

  const parts = trimmed.split(".");
  if (parts.some((p) => !p || FORBIDDEN_PATH_SEGMENTS.has(p))) return false;

  if (parts[0] === "categoryRules") {
    if (parts.length === 2) {
      return SAFE_SEGMENT_RE.test(parts[1]!);
    }
    if (parts.length === 3) {
      return SAFE_SEGMENT_RE.test(parts[1]!) && ALLOWED_CATEGORY_RULE_UNSET_FIELDS.has(parts[2]!);
    }
    if (parts.length === 4 && parts[2] === "numericRanges") {
      return SAFE_SEGMENT_RE.test(parts[1]!) && SAFE_SEGMENT_RE.test(parts[3]!);
    }
  }
  return false;
}

export const ProfileUnsetPathSchema = z
  .string()
  .min(1)
  .max(160)
  .refine(isAllowedProfileUnsetPath, {
    message: "Unset path is not in the allowed profile field whitelist",
  });
export type ProfileUnsetPath = z.infer<typeof ProfileUnsetPathSchema>;

export const ProfileDiffEntrySchema = z.object({
  path: z.string().min(1).max(160),
  op: z.enum(["add", "update", "unset"]),
  before: z.unknown().optional(),
  after: z.unknown().optional(),
});
export type ProfileDiffEntry = z.infer<typeof ProfileDiffEntrySchema>;

export const ProposalSourceSchema = z.enum(["chat", "mission"]);
export type ProposalSource = z.infer<typeof ProposalSourceSchema>;

export const ProposalStatusSchema = z.enum(["pending", "accepted", "rejected"]);
export type ProposalStatus = z.infer<typeof ProposalStatusSchema>;

export const ProfileProposalSchema = z.object({
  id: z.string().min(1).max(64),
  memberId: z.string().min(1).max(64),
  patch: ProfilePatchSchema,
  unset: z.array(ProfileUnsetPathSchema).max(50).default([]),
  diff: z.array(ProfileDiffEntrySchema).default([]),
  baseHash: z.string().min(1).max(128),
  source: ProposalSourceSchema.default("chat"),
  missionId: z.string().min(1).max(64).optional(),
  status: ProposalStatusSchema.default("pending"),
  createdAt: z.string(),
  resolvedAt: z.string().optional(),
});
export type ProfileProposal = z.infer<typeof ProfileProposalSchema>;

// --- Step 0 Open-Web Research Brief ---

export const ResearchLeadKindSchema = z.enum(["product", "solution", "spec"]);
export type ResearchLeadKind = z.infer<typeof ResearchLeadKindSchema>;

export const ResearchSourceStanceSchema = z.enum(["pro", "con", "neutral"]);
export type ResearchSourceStance = z.infer<typeof ResearchSourceStanceSchema>;

export const ResearchSourceTypeSchema = z.enum([
  "teardown",
  "measurement",
  "forum_ugc",
  "review_media",
  "official",
  "ecommerce",
  "listicle",
]);
export type ResearchSourceType = z.infer<typeof ResearchSourceTypeSchema>;

export function isHttpOrHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const HttpUrlSchema = z
  .string()
  .url()
  .max(500)
  .refine(isHttpOrHttpsUrl, { message: "URL must use http or https protocol" });

export const ResearchSourceSchema = z.object({
  url: HttpUrlSchema,
  /** Optional caller-supplied domain is strictly ignored by assessLead(); domain is always derived from url. */
  domain: z.string().max(120).optional(),
  publishedAt: z
    .string()
    .regex(/^\d{4}-\d{2}(-\d{2})?$/, "publishedAt must be YYYY-MM or YYYY-MM-DD")
    .optional(),
  stance: ResearchSourceStanceSchema,
  type: ResearchSourceTypeSchema,
  title: z.string().max(160).optional(),
});
export type ResearchSource = z.infer<typeof ResearchSourceSchema>;

export const ResearchNegativeVerdictSchema = z.enum(["clean", "minor", "severe"]);
export type ResearchNegativeVerdict = z.infer<typeof ResearchNegativeVerdictSchema>;

export const ResearchNegativeCheckSchema = z.object({
  query: z.string().min(1).max(160),
  sourceUrls: z.array(HttpUrlSchema).max(6).default([]),
  noFindingsConfirmed: z.boolean().optional(),
  verdict: ResearchNegativeVerdictSchema,
  notes: z.string().max(400).optional(),
});
export type ResearchNegativeCheck = z.infer<typeof ResearchNegativeCheckSchema>;

export const ResearchLeadSchema = z.object({
  name: z.string().min(1).max(120),
  kind: ResearchLeadKindSchema,
  claim: z.string().min(1).max(300),
  sources: z.array(ResearchSourceSchema).max(6).default([]),
  negativeCheck: ResearchNegativeCheckSchema.optional(),
});
export type ResearchLead = z.infer<typeof ResearchLeadSchema>;

export const MAX_RESEARCH_BRIEF_BYTES = 16384;

export const ResearchBriefSchema = z
  .object({
    question: z.string().min(1).max(240),
    generatedAt: z.string().min(1).max(40),
    leads: z.array(ResearchLeadSchema).max(8).default([]),
    pitfalls: z.array(z.string().min(1).max(200)).max(10).default([]),
    platformQueries: z.array(z.string().min(1).max(100)).max(6).default([]),
  })
  .refine((val) => Buffer.byteLength(JSON.stringify(val), "utf-8") <= MAX_RESEARCH_BRIEF_BYTES, {
    message: `ResearchBrief serialized size exceeds ${MAX_RESEARCH_BRIEF_BYTES} bytes`,
  });
export type ResearchBrief = z.infer<typeof ResearchBriefSchema>;

// --- L2 Shopping Mission ---

export const MissionStatusSchema = z.enum(["active", "completed", "archived"]);
export type MissionStatus = z.infer<typeof MissionStatusSchema>;

export const MissionAnchorSchema = z.object({
  label: z.string().min(1).max(80),
  note: z.string().max(200).optional(),
});
export type MissionAnchor = z.infer<typeof MissionAnchorSchema>;

export const MissionBudgetSchema = z
  .object({
    minCents: z.number().int().nonnegative().optional(),
    maxCents: z.number().int().nonnegative().optional(),
  })
  .refine(
    (v) => v.minCents === undefined || v.maxCents === undefined || v.minCents <= v.maxCents,
    {
      message: "MissionBudget minCents must be <= maxCents",
    },
  );
export type MissionBudget = z.infer<typeof MissionBudgetSchema>;

export const MissionOutcomeSchema = z.object({
  summary: z.string().min(1).max(500),
  chosenCandidateIds: z.array(z.string().min(1).max(64)).max(20).default([]),
});
export type MissionOutcome = z.infer<typeof MissionOutcomeSchema>;

export const MissionSchema = z.object({
  id: z.string().min(1).max(64),
  memberId: z.string().min(1).max(64).default("me"),
  title: z.string().min(1).max(60),
  status: MissionStatusSchema.default("active"),
  scenario: z.string().max(500).default(""),
  anchors: z.array(MissionAnchorSchema).max(10).default([]),
  budget: MissionBudgetSchema.optional(),
  categoryRules: z.record(z.string(), CategoryConstraintPatchSchema).default({}),
  research: ResearchBriefSchema.optional(),
  outcome: MissionOutcomeSchema.optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type Mission = z.infer<typeof MissionSchema>;

export const MissionPatchSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  memberId: z.string().min(1).max(64).optional(),
  title: z.string().min(1).max(60).optional(),
  scenario: z.string().max(500).optional(),
  anchors: z.array(MissionAnchorSchema).max(10).optional(),
  budget: MissionBudgetSchema.optional(),
  categoryRules: z.record(z.string(), CategoryConstraintPatchSchema).optional(),
  research: ResearchBriefSchema.optional(),
  outcome: MissionOutcomeSchema.optional(),
});
export type MissionPatch = z.infer<typeof MissionPatchSchema>;

export const ImportedBodyProfileSchema = z.object({
  source: z.enum(["jd", "taobao"]),
  name: z.string().min(1).max(60),
  gender: z.string().max(20).optional(),
  heightCm: z.number().positive().max(260).optional(),
  weightKg: z.number().positive().max(300).optional(),
  shoulderCm: z.number().positive().max(100).optional(),
  chestCm: z.number().positive().max(200).optional(),
  waistCm: z.number().positive().max(200).optional(),
  hipCm: z.number().positive().max(200).optional(),
  pantsLengthCm: z.number().positive().max(160).optional(),
  shoeSize: z.string().max(20).optional(),
  footLengthCm: z.number().positive().max(45).optional(),
});
export type ImportedBodyProfile = z.infer<typeof ImportedBodyProfileSchema>;
