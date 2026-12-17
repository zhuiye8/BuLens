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
  id: z.string().min(1),
  compareGroup: z.string().min(1), // e.g., "insole", "base_tee", "sweater", "pants"
  category: z.string().min(1), // matches profile.categoryRules key
  platform: PlatformSchema,
  url: z.string().optional(),
  title: z.string().min(1),
  brand: z.string().optional(),
  modelNo: z.string().optional(),
  shopName: z.string().min(1),
  shopBadges: z.array(z.string()).default([]), // e.g., ["官方旗舰店", "假一赔四", "88VIP退货包运费"]
  listedPriceCents: z.number().int().nonnegative().default(0),
  netPriceCents: z.number().int().nonnegative(),
  officialBenchmarkCents: z.number().int().nonnegative().optional(),
  sku: z.string().optional(),
  composition: z.array(FabricEntrySchema).optional(),
  hasWashLabelEvidence: z.boolean().default(false),
  hasSizeChartEvidence: z.boolean().default(false),
  careInstructions: z.string().optional(),
  flatMeasurements: z.record(z.string(), z.number()).optional(),
  specs: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  evidenceImages: z.array(z.string()).default([]),
  visualNotes: z.string().optional(),
  buyerReviewRisks: z.array(z.string()).default([]),
  authenticityNotes: z.string().optional(),
});
export type CandidateAuditInput = z.infer<typeof CandidateAuditInputSchema>;

export const CategoryConstraintSchema = z.object({
  label: z.string().optional(),
  budgetCentsRange: z.array(z.number().int().nonnegative()).min(2).max(2).optional(),
  requiredSpecs: z.array(z.string()).default([]),
  bannedKeywords: z.array(z.string()).default([]),
  requireComposition: z.boolean().default(false),
  requireSizeChart: z.boolean().default(false),
  numericRanges: z
    .record(
      z.string(),
      z.object({
        min: z.number().optional(),
        max: z.number().optional(),
        hardMin: z.number().optional(),
        hardMax: z.number().optional(),
        unit: z.string().optional(),
      }),
    )
    .default({}),
  minCottonPercent: z.number().min(0).max(100).optional(),
  maxCheapSyntheticPercent: z.number().min(0).max(100).optional(),
  notes: z.string().optional(),
});
export type CategoryConstraint = z.infer<typeof CategoryConstraintSchema>;

export const MemberRelationSchema = z.enum(["self", "family", "friend"]);
export type MemberRelation = z.infer<typeof MemberRelationSchema>;

export const ShoppingProfileSchema = z.object({
  id: z.string().min(1).default("me"),
  displayName: z.string().min(1).default("我自己"),
  relation: MemberRelationSchema.default("self"),
  demographics: z.object({
    age: z.number().int().optional(),
    gender: z.string().optional(),
    region: z.string().optional(),
    heightCm: z.number().positive(),
    weightKg: z.number().positive(),
    shoeSize: z.string().optional(),
    footLengthCm: z.number().positive().optional(),
    footType: z.string().optional(),
    shoulderCm: z.number().positive().optional(),
    chestCm: z.number().positive().optional(),
    waistCm: z.number().positive().optional(),
    hipCm: z.number().positive().optional(),
    pantsLengthCm: z.number().positive().optional(),
    bodyType: z.string(),
  }),
  style: z.object({
    targetVibe: z.string(),
    existingWardrobe: z.array(z.string()).default([]),
    preferredColors: z.array(z.string()).default([]),
    avoidStyleTags: z.array(z.string()).default([]),
  }),
  laundry: z.object({
    machineWashOnly: z.boolean().default(true),
    usesDryer: z.boolean().default(true),
    notes: z.string().optional(),
  }),
  categoryRules: z.record(z.string(), CategoryConstraintSchema).default({}),
  notes: z.string().optional(),
});
export type ShoppingProfile = z.infer<typeof ShoppingProfileSchema>;

export const ImportedBodyProfileSchema = z.object({
  source: z.enum(["jd", "taobao"]),
  name: z.string().min(1),
  gender: z.string().optional(),
  heightCm: z.number().positive().optional(),
  weightKg: z.number().positive().optional(),
  shoulderCm: z.number().positive().optional(),
  chestCm: z.number().positive().optional(),
  waistCm: z.number().positive().optional(),
  hipCm: z.number().positive().optional(),
  pantsLengthCm: z.number().positive().optional(),
  shoeSize: z.string().optional(),
  footLengthCm: z.number().positive().optional(),
});
export type ImportedBodyProfile = z.infer<typeof ImportedBodyProfileSchema>;
