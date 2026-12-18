import {
  allocateProportionally,
  applyMemberRate,
  type Cents,
  formatYuan,
} from "./money.js";
import type {
  CheckoutItemInput,
  CrossStorePromo,
  ThresholdBaselineMode,
  Voucher,
  WalletSnapshot,
} from "./types.js";

export const MAX_SOLVER_ITEMS = 10;

export interface AppliedPromoLine {
  layer:
    | "store_discount"
    | "cross_store"
    | "member_discount"
    | "cash_subsidy"
    | "coin_discount"
    | "platform_voucher";
  name: string;
  discountCents: Cents;
  discountText: string;
  note?: string;
}

export interface ItemReturnSimulation {
  refundCashCents: Cents;
  refundCashText: string;
  proratedVoucherCents: Cents;
  thresholdClawbackRisk: boolean;
  forfeitedVoucherName?: string;
  note: string;
}

export interface SubOrderItemAllocation {
  itemId: string;
  title: string;
  shopName: string;
  sku?: string;
  qty: number;
  grossCents: Cents;
  grossText: string;
  postStoreCents: Cents;
  memberDiscountCents: Cents;
  cashSubsidyCents: Cents;
  coinDiscountCents: Cents;
  proratedCrossStoreCents: Cents;
  proratedVoucherCents: Cents;
  netPayCents: Cents;
  netPayText: string;
  shippingCents: Cents;
  returnSim: ItemReturnSimulation;
}

export interface VoucherGapHint {
  voucherId: string;
  voucherName: string;
  minSpendCents: Cents;
  voucherDiscountCents: Cents;
  currentEligibleBaseCents: Cents;
  needMoreCents: Cents;
  needMoreText: string;
  extraSaveCents: Cents;
  extraSaveText: string;
  effectiveDiscountRatePct: number;
  message: string;
}

export interface SolvedSubOrder {
  orderIndex: number;
  platform: string;
  grossCents: Cents;
  grossText: string;
  postStoreCents: Cents;
  totalDiscountCents: Cents;
  totalDiscountText: string;
  shippingCents: Cents;
  payTotalCents: Cents;
  payTotalText: string;
  voucherBaseCents: Cents;
  appliedVoucher?: {
    id: string;
    name: string;
    minSpendCents: Cents;
    discountCents: Cents;
    expiresAt?: string;
    ratePct: number;
  };
  appliedPromos: AppliedPromoLine[];
  mutexNotes: string[];
  allocations: SubOrderItemAllocation[];
  gapHints: VoucherGapHint[];
}

export interface FillerSuggestion {
  fillerItemId: string;
  fillerTitle: string;
  fillerPriceCents: Cents;
  unlockedVoucherName: string;
  extraVoucherSaveCents: Cents;
  extraVoucherSaveText: string;
  netIncrementalCostCents: Cents;
  netIncrementalCostText: string;
  newTotalPayCents: Cents;
  newTotalPayText: string;
  summary: string;
}

export interface CheckoutPlanResult {
  thresholdMode: ThresholdBaselineMode;
  campaignName?: string;
  campaignEndsAt?: string;
  strategy: "single_order" | "split_orders";
  totalGrossCents: Cents;
  totalGrossText: string;
  totalDiscountCents: Cents;
  totalDiscountText: string;
  totalShippingCents: Cents;
  totalPayCents: Cents;
  totalPayText: string;
  savedVsSingleOrderCents: Cents;
  savedVsSingleOrderText: string;
  subOrders: SolvedSubOrder[];
  singleOrderBaselinePayCents: Cents;
  singleOrderBaselinePayText: string;
  alternateThresholdCheck?: {
    mode: ThresholdBaselineMode;
    totalPayCents: Cents;
    totalPayText: string;
    diffCents: Cents;
    note: string;
  };
  fillerSuggestions: FillerSuggestion[];
  warnings: string[];
}

export interface SolveCheckoutPlanRequest {
  items: CheckoutItemInput[];
  wallet: WalletSnapshot;
  fillerPool?: CheckoutItemInput[];
  thresholdMode?: ThresholdBaselineMode;
  allowSplitOrders?: boolean;
  maxSubOrders?: number;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function buildShanghaiTimestamp(
  yStr: string,
  mStr: string,
  dStr: string,
  hhStr: string,
  mmStr: string,
  ssStr: string,
): number | null {
  const y = Number.parseInt(yStr, 10);
  const m = Number.parseInt(mStr, 10);
  const d = Number.parseInt(dStr, 10);
  const hh = Number.parseInt(hhStr, 10);
  const mm = Number.parseInt(mmStr, 10);
  const ss = Number.parseInt(ssStr, 10);
  if (!isValidCalendarDate(y, m, d) || hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) {
    return null;
  }
  const iso = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}+08:00`;
  const ts = Date.parse(iso);
  return Number.isNaN(ts) ? null : ts;
}

/**
 * Parses voucher expiry timestamps cleanly in Asia/Shanghai (+08:00) when no offset is present.
 * Supports both `-` and `/` date separators, validates real calendar dates (rejects Feb 31),
 * and maps date-only strings like "2026-12-18" to end-of-day "2026-12-18T23:59:59+08:00".
 */
export function parseExpiryTimestamp(expiresAt?: string): number | null {
  if (!expiresAt) return null;
  const s = expiresAt.trim();
  if (!s) return null;
  // Already ISO with timezone (Z or +/-HH:MM or +/-HHMM)
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const isoDate = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (
      isoDate &&
      !isValidCalendarDate(
        Number.parseInt(isoDate[1]!, 10),
        Number.parseInt(isoDate[2]!, 10),
        Number.parseInt(isoDate[3]!, 10),
      )
    ) {
      return null;
    }
    const ts = Date.parse(s);
    return Number.isNaN(ts) ? null : ts;
  }
  // Date only: YYYY-MM-DD or YYYY/MM/DD
  const dateOnly = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (dateOnly) {
    return buildShanghaiTimestamp(dateOnly[1]!, dateOnly[2]!, dateOnly[3]!, "23", "59", "59");
  }
  // Date + HH:mm or HH:mm:ss without timezone (supports `-` and `/`)
  const dtMatch = s.match(
    /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/,
  );
  if (dtMatch) {
    const [, y, m, d, hh, mm, ss] = dtMatch;
    return buildShanghaiTimestamp(y!, m!, d!, hh!, mm!, ss ?? "59");
  }
  const fallback = Date.parse(s);
  return Number.isNaN(fallback) ? null : fallback;
}

function isVoucherExpired(voucher: Voucher, now: Date): boolean {
  const ts = parseExpiryTimestamp(voucher.expiresAt);
  if (ts === null) return false;
  return ts < now.getTime();
}

function itemMatchesVoucherScope(item: CheckoutItemInput, voucher: Voucher): boolean {
  if (!item.voucherEligible) return false;
  if (voucher.scope === "all") return true;
  if (voucher.scope === "store") {
    return (
      Boolean(voucher.shopName) &&
      item.shopName.toLowerCase().includes(voucher.shopName!.toLowerCase())
    );
  }
  if (voucher.scope === "physical") {
    return item.voucherScope === "physical" || item.voucherScope === "all";
  }
  return item.voucherScope === voucher.scope;
}

interface ItemLayerCalc {
  item: CheckoutItemInput;
  grossCents: Cents;
  storeDeductionCents: Cents;
  postStoreCents: Cents;
  shippingCents: Cents;
}

function computeSubOrderItemLayers(items: CheckoutItemInput[]): ItemLayerCalc[] {
  // Step 1: per-item store instant discounts
  const initial = items.map((item) => {
    const grossCents = item.listedPriceCents * item.qty;
    const rawStoreDed = item.storeDiscountCents + item.officialInstantOffCents;
    const baseStoreDed = Math.min(grossCents, rawStoreDed);
    const afterInitialStore = Math.max(0, grossCents - baseStoreDed);
    return { item, grossCents, baseStoreDed, afterInitialStore };
  });

  // Step 2: pool ALL same-platform + same-shop items for shared store coupons (even if only one item declares the coupon)
  const extraStoreCouponByIdx = new Array<Cents>(items.length).fill(0);
  const byShop = new Map<string, number[]>();
  for (let i = 0; i < initial.length; i++) {
    const it = initial[i]!.item;
    const normalizedShop = it.shopName.trim().toLowerCase();
    const key = normalizedShop ? `${it.platform}::${normalizedShop}` : `__item_${i}`;
    const list = byShop.get(key) ?? [];
    list.push(i);
    byShop.set(key, list);
  }
  for (const idxs of byShop.values()) {
    const shopSubtotal = idxs.reduce((acc, idx) => acc + initial[idx]!.afterInitialStore, 0);
    // Pick the best eligible store coupon declared on any item in this shop
    let bestCoupon = 0;
    for (const idx of idxs) {
      const it = initial[idx]!.item;
      if (
        it.storeCouponCents > 0 &&
        shopSubtotal >= it.storeCouponMinSpendCents &&
        it.storeCouponCents > bestCoupon
      ) {
        bestCoupon = it.storeCouponCents;
      }
    }
    if (bestCoupon > 0) {
      const capped = Math.min(shopSubtotal, bestCoupon);
      const weights = idxs.map((idx) => initial[idx]!.afterInitialStore);
      const splits = allocateProportionally(capped, weights);
      for (let k = 0; k < idxs.length; k++) {
        extraStoreCouponByIdx[idxs[k]!] = splits[k] ?? 0;
      }
    }
  }

  return initial.map((row, i) => {
    const storeDeductionCents = row.baseStoreDed + (extraStoreCouponByIdx[i] ?? 0);
    const postStoreCents = Math.max(0, row.grossCents - storeDeductionCents);
    return {
      item: row.item,
      grossCents: row.grossCents,
      storeDeductionCents,
      postStoreCents,
      shippingCents: row.item.shippingCents,
    };
  });
}

/**
 * Iteratively allocates `totalCents` proportionally across `weights` while strictly respecting
 * per-item `caps` (`0 <= alloc[i] <= caps[i]`, `alloc[i] === 0` when `weights[i] <= 0`).
 * Guarantees `sum(alloc) === Math.min(totalCents, sum(eligible caps))` with zero clamping loss.
 */
function allocateVoucherCapped(
  totalCents: Cents,
  weights: readonly Cents[],
  caps: readonly Cents[],
): { appliedCents: Cents; perItem: Cents[] } {
  const n = weights.length;
  const alloc = new Array<Cents>(n).fill(0);
  if (totalCents <= 0 || n === 0) return { appliedCents: 0, perItem: alloc };

  const activeWeights = weights.map((w, i) => (w > 0 && (caps[i] ?? 0) > 0 ? w : 0));
  const maxEligible = activeWeights.reduce((acc, w, i) => (w > 0 ? acc + (caps[i] ?? 0) : acc), 0);
  let remaining = Math.min(totalCents, maxEligible);
  const target = remaining;

  while (remaining > 0) {
    const hasActive = activeWeights.some((w) => w > 0);
    if (!hasActive) break;
    const step = allocateProportionally(remaining, activeWeights);
    let distributed = 0;
    for (let i = 0; i < n; i++) {
      const share = step[i] ?? 0;
      if (share <= 0) continue;
      const room = Math.max(0, (caps[i] ?? 0) - (alloc[i] ?? 0));
      const give = Math.min(share, room);
      alloc[i] = (alloc[i] ?? 0) + give;
      distributed += give;
      if ((alloc[i] ?? 0) >= (caps[i] ?? 0)) {
        activeWeights[i] = 0;
      }
    }
    if (distributed <= 0) break;
    remaining -= distributed;
  }

  return { appliedCents: target - remaining, perItem: alloc };
}

function computeCrossStoreDiscount(
  calcs: ItemLayerCalc[],
  promos: CrossStorePromo[],
): { promo?: CrossStorePromo; discountCents: Cents; perItem: Cents[] } {
  const eligibleWeights = calcs.map((c) =>
    c.item.crossStoreEligible ? c.postStoreCents : 0,
  );
  const eligibleSum = eligibleWeights.reduce((a, b) => a + b, 0);
  if (eligibleSum <= 0) {
    return { discountCents: 0, perItem: calcs.map(() => 0) };
  }

  let bestPromo: CrossStorePromo | undefined;
  let bestDiscount = 0;

  for (const promo of promos) {
    if (!promo.enabled || promo.thresholdCents <= 0) continue;
    if (eligibleSum < promo.thresholdCents) continue;
    const steps = promo.repeatable
      ? Math.floor(eligibleSum / promo.thresholdCents)
      : 1;
    const disc = Math.min(eligibleSum, steps * promo.discountCents);
    if (disc > bestDiscount) {
      bestDiscount = disc;
      bestPromo = promo;
    }
  }

  if (!bestPromo || bestDiscount <= 0) {
    return { discountCents: 0, perItem: calcs.map(() => 0) };
  }

  return {
    promo: bestPromo,
    discountCents: bestDiscount,
    perItem: allocateProportionally(bestDiscount, eligibleWeights),
  };
}

function computeVoucherDiscountForBase(voucher: Voucher, eligibleBaseCents: Cents): Cents {
  if (voucher.discountRate && voucher.discountRate > 0 && voucher.discountRate < 1) {
    const { discountCents } = applyMemberRate(eligibleBaseCents, voucher.discountRate);
    return voucher.maxDiscountCents
      ? Math.min(discountCents, voucher.maxDiscountCents)
      : discountCents;
  }
  return voucher.discountCents;
}

export interface EvaluateSubOrderOptions {
  disableNonRepeatableCrossStore?: boolean;
  now?: Date;
}

export function evaluateSubOrder(
  items: CheckoutItemInput[],
  wallet: WalletSnapshot,
  voucher: Voucher | null,
  thresholdMode: ThresholdBaselineMode,
  orderIndex: number,
  allAvailableVouchers: Voucher[],
  options: EvaluateSubOrderOptions = {},
): SolvedSubOrder {
  const calcs = computeSubOrderItemLayers(items);
  const grossCents = calcs.reduce((a, c) => a + c.grossCents, 0);
  const totalStoreDed = calcs.reduce((a, c) => a + c.storeDeductionCents, 0);
  const postStoreCents = calcs.reduce((a, c) => a + c.postStoreCents, 0);
  const mutexNotes: string[] = [];

  const eligibleCrossPromos = options.disableNonRepeatableCrossStore
    ? wallet.crossStorePromos.filter((p) => p.repeatable)
    : wallet.crossStorePromos;

  // Determine whether cross-store promo or member discount must be waived when evaluating a mutually exclusive voucher (e.g. JD PLUS 超级补贴 vs PLUS 95折, or JD 5折东券 vs 满减)
  const rawCross = computeCrossStoreDiscount(calcs, eligibleCrossPromos);
  const waiveCrossForVoucher =
    Boolean(voucher && voucher.enabled && !voucher.stackableWithCrossStore && rawCross.discountCents > 0);
  const cross = waiveCrossForVoucher
    ? { promo: undefined, discountCents: 0, perItem: calcs.map(() => 0) }
    : rawCross;

  const waiveMemberForVoucher = Boolean(voucher && voucher.enabled && !voucher.stackableWithMember);

  // Compute member discount (waived if mutually exclusive with selected voucher)
  const adjustedAfterMember: Cents[] = [];
  const memberDiscounts: Cents[] = [];
  for (let i = 0; i < calcs.length; i++) {
    const c = calcs[i]!;
    const crossShare = cross.perItem[i] ?? 0;
    const baseForMember = Math.max(0, c.postStoreCents - crossShare);
    const rate =
      !waiveMemberForVoucher && c.item.memberDiscountEligible && wallet.memberDiscountRate < 1
        ? wallet.memberDiscountRate
        : 1;
    const { afterCents, discountCents } = applyMemberRate(baseForMember, rate);
    adjustedAfterMember.push(afterCents);
    memberDiscounts.push(discountCents);
  }

  const totalMemberDed = memberDiscounts.reduce((a, b) => a + b, 0);
  const cashSubsidies = calcs.map((c, i) =>
    Math.min(adjustedAfterMember[i] ?? 0, c.item.cashSubsidyCents),
  );
  const totalCashSub = cashSubsidies.reduce((a, b) => a + b, 0);

  const coinDiscounts = calcs.map((c, i) => {
    const rem = Math.max(0, (adjustedAfterMember[i] ?? 0) - (cashSubsidies[i] ?? 0));
    return Math.min(rem, c.item.coinDiscountCents);
  });
  const totalCoinDed = coinDiscounts.reduce((a, b) => a + b, 0);

  // Eligible baseline for tiered platform voucher (supports JD "京东价满足券门槛可用" via thresholdUsesPostStore)
  const computeEligibleWeights = (v: Voucher | null): Cents[] =>
    calcs.map((c, i) => {
      if (v ? !itemMatchesVoucherScope(c.item, v) : !c.item.voucherEligible) {
        return 0;
      }
      if (v?.thresholdUsesPostStore) {
        return c.postStoreCents;
      }
      const afterMem = adjustedAfterMember[i] ?? 0;
      if (thresholdMode === "after_cash_subsidy") {
        return Math.max(0, afterMem - (cashSubsidies[i] ?? 0));
      }
      return afterMem;
    });

  const genericEligibleBase = computeEligibleWeights(null).reduce((a, b) => a + b, 0);

  let appliedVoucherCents = 0;
  let voucherPerItem: Cents[] = calcs.map(() => 0);
  let appliedWeights: Cents[] = calcs.map(() => 0);
  let appliedVoucherInfo: SolvedSubOrder["appliedVoucher"];
  let voucherBaseCents = genericEligibleBase;

  if (voucher && voucher.enabled) {
    const weights = computeEligibleWeights(voucher);
    voucherBaseCents = weights.reduce((a, b) => a + b, 0);

    if (voucherBaseCents < voucher.minSpendCents) {
      // Mutex voucher did not meet threshold -> do not leave member/cross-store wrongly stripped
      if (waiveCrossForVoucher || waiveMemberForVoucher) {
        return evaluateSubOrder(
          items,
          wallet,
          null,
          thresholdMode,
          orderIndex,
          allAvailableVouchers,
          options,
        );
      }
    } else {
      const perItemPayableCaps = calcs.map((_c, i) =>
        Math.max(
          0,
          (adjustedAfterMember[i] ?? 0) -
            (cashSubsidies[i] ?? 0) -
            (coinDiscounts[i] ?? 0),
        ),
      );
      const nominalVoucherDisc = computeVoucherDiscountForBase(voucher, voucherBaseCents);
      const cappedAlloc = allocateVoucherCapped(nominalVoucherDisc, weights, perItemPayableCaps);
      appliedVoucherCents = cappedAlloc.appliedCents;
      voucherPerItem = cappedAlloc.perItem;
      appliedWeights = weights;
      if (waiveMemberForVoucher && calcs.some((c) => c.item.memberDiscountEligible)) {
        mutexNotes.push(
          `互斥择优：已放弃 ${wallet.membership.toUpperCase()} 折扣，改用「${voucher.name}」（立省 ${formatYuan(appliedVoucherCents)}）。`,
        );
      }
      if (waiveCrossForVoucher && rawCross.promo) {
        mutexNotes.push(
          `互斥择优：已放弃「${rawCross.promo.name}」（${formatYuan(rawCross.discountCents)}），改用「${voucher.name}」（${formatYuan(appliedVoucherCents)}）。`,
        );
      }
      appliedVoucherInfo = {
        id: voucher.id,
        name: voucher.name,
        minSpendCents: voucher.minSpendCents,
        discountCents: appliedVoucherCents,
        expiresAt: voucher.expiresAt,
        ratePct:
          voucher.discountRate
            ? Number(((1 - voucher.discountRate) * 100).toFixed(2))
            : voucher.minSpendCents > 0
              ? Number(((appliedVoucherCents / voucher.minSpendCents) * 100).toFixed(2))
              : 0,
      };
    }
  }

  const appliedPromos: AppliedPromoLine[] = [];
  if (totalStoreDed > 0) {
    appliedPromos.push({
      layer: "store_discount",
      name: "店铺优惠 / 官方立减",
      discountCents: totalStoreDed,
      discountText: formatYuan(-totalStoreDed),
    });
  }
  if (cross.promo && cross.discountCents > 0) {
    appliedPromos.push({
      layer: "cross_store",
      name: cross.promo.name,
      discountCents: cross.discountCents,
      discountText: formatYuan(-cross.discountCents),
    });
  }
  if (totalMemberDed > 0) {
    appliedPromos.push({
      layer: "member_discount",
      name: `${wallet.membership.toUpperCase()} ${(wallet.memberDiscountRate * 10).toFixed(1)}折`,
      discountCents: totalMemberDed,
      discountText: formatYuan(-totalMemberDed),
    });
  }
  if (totalCashSub > 0) {
    appliedPromos.push({
      layer: "cash_subsidy",
      name: "首单礼金 / 礼金直降",
      discountCents: totalCashSub,
      discountText: formatYuan(-totalCashSub),
    });
  }
  if (totalCoinDed > 0) {
    appliedPromos.push({
      layer: "coin_discount",
      name: "淘金币抵扣",
      discountCents: totalCoinDed,
      discountText: formatYuan(-totalCoinDed),
    });
  }
  if (appliedVoucherInfo && appliedVoucherCents > 0) {
    appliedPromos.push({
      layer: "platform_voucher",
      name: appliedVoucherInfo.name,
      discountCents: appliedVoucherCents,
      discountText: formatYuan(-appliedVoucherCents),
      note: appliedVoucherInfo.expiresAt
        ? `有效期至 ${appliedVoucherInfo.expiresAt}`
        : undefined,
    });
  }

  const allocations: SubOrderItemAllocation[] = calcs.map((c, i) => {
    const crossShare = cross.perItem[i] ?? 0;
    const memberShare = memberDiscounts[i] ?? 0;
    const cashShare = cashSubsidies[i] ?? 0;
    const coinShare = coinDiscounts[i] ?? 0;
    const voucherShare = voucherPerItem[i] ?? 0;
    const netPayCents = Math.max(
      0,
      c.postStoreCents - crossShare - memberShare - cashShare - coinShare - voucherShare,
    );

    const remainingBaseIfReturned = Math.max(0, voucherBaseCents - (appliedWeights[i] ?? 0));
    const thresholdBroken =
      Boolean(voucher && appliedVoucherCents > 0) &&
      (appliedWeights[i] ?? 0) > 0 &&
      remainingBaseIfReturned < (voucher?.minSpendCents ?? 0);

    let returnNote =
      "单退此件将按实付比例退回现金；退货运费按账号权益（如88VIP包运费）结算。";
    if (voucher && appliedVoucherCents > 0) {
      if (calcs.length === 1) {
        returnNote = voucher.partialRefundReturnsVoucher
          ? `全单退款通常退回券「${voucher.name}」（未过期前提）。`
          : `全单退款需核实「${voucher.name}」是否过期退回。`;
      } else if (!voucher.partialRefundReturnsVoucher) {
        returnNote = `部分退货通常按实付比例分摊退回 ${formatYuan(netPayCents)}，已分摊消费券 ${formatYuan(voucherShare)} 不退回；剩余商品仍享受原有分摊比例。`;
      } else if (thresholdBroken) {
        returnNote = `退掉此件后剩余金额低于「${voucher.name}」门槛，可能触发优惠重算或扣回。`;
      }
    }

    return {
      itemId: c.item.id,
      title: c.item.title,
      shopName: c.item.shopName,
      sku: c.item.sku,
      qty: c.item.qty,
      grossCents: c.grossCents,
      grossText: formatYuan(c.grossCents),
      postStoreCents: c.postStoreCents,
      memberDiscountCents: memberShare,
      cashSubsidyCents: cashShare,
      coinDiscountCents: coinShare,
      proratedCrossStoreCents: crossShare,
      proratedVoucherCents: voucherShare,
      netPayCents,
      netPayText: formatYuan(netPayCents),
      shippingCents: c.shippingCents,
      returnSim: {
        refundCashCents: netPayCents,
        refundCashText: formatYuan(netPayCents),
        proratedVoucherCents: voucherShare,
        thresholdClawbackRisk: thresholdBroken && Boolean(voucher?.partialRefundReturnsVoucher),
        forfeitedVoucherName:
          voucher && appliedVoucherCents > 0 && !voucher.partialRefundReturnsVoucher && calcs.length > 1
            ? voucher.name
            : undefined,
        note: returnNote,
      },
    };
  });

  const shippingCents = allocations.reduce((a, x) => a + x.shippingCents, 0);
  const netItemsPay = allocations.reduce((a, x) => a + x.netPayCents, 0);
  const payTotalCents = netItemsPay + shippingCents;
  const totalDiscountCents = Math.max(0, grossCents - netItemsPay);

  // Gap hints to higher vouchers (supports both fixed & percentage vouchers; excludes expired vouchers)
  const gapHints: VoucherGapHint[] = [];
  for (const v of allAvailableVouchers) {
    if (!v.enabled) continue;
    if (options.now && isVoucherExpired(v, options.now)) continue;
    const w = computeEligibleWeights(v).reduce((a, b) => a + b, 0);
    if (w <= 0 || w >= v.minSpendCents) continue;
    const unlockedNominalDisc = computeVoucherDiscountForBase(v, v.minSpendCents);
    const extraSave = unlockedNominalDisc - appliedVoucherCents;
    if (extraSave <= 0) continue;
    const needMore = v.minSpendCents - w;
    // Show actionable hints (within 500 yuan or within 50% of threshold)
    if (needMore <= Math.max(50000, Math.floor(v.minSpendCents * 0.5))) {
      const ratePct = v.discountRate
        ? Number(((1 - v.discountRate) * 100).toFixed(2))
        : Number(((unlockedNominalDisc / v.minSpendCents) * 100).toFixed(2));
      gapHints.push({
        voucherId: v.id,
        voucherName: v.name,
        minSpendCents: v.minSpendCents,
        voucherDiscountCents: unlockedNominalDisc,
        currentEligibleBaseCents: w,
        needMoreCents: needMore,
        needMoreText: formatYuan(needMore),
        extraSaveCents: extraSave,
        extraSaveText: formatYuan(extraSave),
        effectiveDiscountRatePct: ratePct,
        message: `再凑 ${formatYuan(needMore)} 可解锁「${v.name}」，额外多省 ${formatYuan(extraSave)}（满减率 ${ratePct.toFixed(1)}%）`,
      });
    }
  }
  gapHints.sort((a, b) => a.needMoreCents - b.needMoreCents);

  return {
    orderIndex,
    platform: wallet.platform,
    grossCents,
    grossText: formatYuan(grossCents),
    postStoreCents,
    totalDiscountCents,
    totalDiscountText: formatYuan(totalDiscountCents),
    shippingCents,
    payTotalCents,
    payTotalText: formatYuan(payTotalCents),
    voucherBaseCents,
    appliedVoucher: appliedVoucherInfo,
    appliedPromos,
    mutexNotes,
    allocations,
    gapHints,
  };
}

interface ExpandedVoucher extends Voucher {
  baseId: string;
}

/** Expands voucher quantities into discrete voucher instances (capped for safety), preserving baseId for memoization & symmetry breaking. */
function expandVouchers(vouchers: Voucher[], now: Date): ExpandedVoucher[] {
  const out: ExpandedVoucher[] = [];
  for (const v of vouchers) {
    if (!v.enabled || isVoucherExpired(v, now)) continue;
    const qty = Math.min(v.quantity, 4);
    for (let k = 0; k < qty; k++) {
      out.push({
        ...v,
        id: qty > 1 ? `${v.id}#${k + 1}` : v.id,
        baseId: v.id,
        quantity: 1,
      });
    }
  }
  return out;
}

function pickBestSingleVoucherForGroup(
  items: CheckoutItemInput[],
  wallet: WalletSnapshot,
  available: ExpandedVoucher[],
  thresholdMode: ThresholdBaselineMode,
  orderIndex: number,
  allVouchers: Voucher[],
  now: Date,
): { subOrder: SolvedSubOrder; usedVoucherIdx: number } {
  let bestOrder = evaluateSubOrder(
    items,
    wallet,
    null,
    thresholdMode,
    orderIndex,
    allVouchers,
    { now },
  );
  let bestIdx = -1;
  const seenBaseIds = new Set<string>();

  for (let i = 0; i < available.length; i++) {
    const v = available[i]!;
    if (seenBaseIds.has(v.baseId)) continue;
    seenBaseIds.add(v.baseId);
    const candidate = evaluateSubOrder(
      items,
      wallet,
      v,
      thresholdMode,
      orderIndex,
      allVouchers,
      { now },
    );
    if (candidate.payTotalCents < bestOrder.payTotalCents) {
      bestOrder = candidate;
      bestIdx = i;
    }
  }
  return { subOrder: bestOrder, usedVoucherIdx: bestIdx };
}

/**
 * Generates set partitions of items into up to maxGroups non-empty buckets.
 * Exact enumeration for n <= 8 (Bell(8) = 4140, <2ms); for n = 9..10 caps maxGroups to 3.
 */
function generatePartitions<T>(items: T[], maxGroups: number): T[][][] {
  const results: T[][][] = [];
  const current: T[][] = [];

  function backtrack(idx: number): void {
    if (idx === items.length) {
      results.push(current.map((g) => [...g]));
      return;
    }
    const item = items[idx]!;
    for (let g = 0; g < current.length; g++) {
      current[g]!.push(item);
      backtrack(idx + 1);
      current[g]!.pop();
    }
    if (current.length < maxGroups) {
      current.push([item]);
      backtrack(idx + 1);
      current.pop();
    }
  }

  backtrack(0);
  return results;
}

function usesNonRepeatableCrossStore(order: SolvedSubOrder, nonRepPromoNames: Set<string>): boolean {
  if (nonRepPromoNames.size === 0) return false;
  return order.appliedPromos.some(
    (p) => p.layer === "cross_store" && nonRepPromoNames.has(p.name),
  );
}

/** Assigns distinct vouchers optimally to a fixed list of item groups using bitmask+baseId memo, symmetry breaking, and branch-and-bound. */
function assignVouchersToPartition(
  groups: CheckoutItemInput[][],
  itemIndexMap: Map<CheckoutItemInput, number>,
  wallet: WalletSnapshot,
  voucherPool: ExpandedVoucher[],
  thresholdMode: ThresholdBaselineMode,
  allVouchers: Voucher[],
  now: Date,
  memo: Map<string, SolvedSubOrder>,
  upperBoundPay: Cents,
  nonRepPromoNames: Set<string>,
): { totalPayCents: Cents; subOrders: SolvedSubOrder[] } {
  const m = groups.length;
  const k = voucherPool.length;
  const hasNonRepCross = nonRepPromoNames.size > 0;

  const groupMasks = groups.map((g) => {
    let mask = 0;
    for (const item of g) {
      const idx = itemIndexMap.get(item);
      if (idx !== undefined) mask |= 1 << idx;
    }
    return mask;
  });

  const evalCached = (
    group: CheckoutItemInput[],
    mask: number,
    v: ExpandedVoucher | null,
    gi: number,
    disableNonRep: boolean,
  ): SolvedSubOrder => {
    const key = `${mask}::${v ? v.baseId : "_none_"}::${disableNonRep ? 1 : 0}`;
    let cached = memo.get(key);
    if (!cached) {
      cached = evaluateSubOrder(group, wallet, v, thresholdMode, gi + 1, allVouchers, {
        disableNonRepeatableCrossStore: disableNonRep,
        now,
      });
      memo.set(key, cached);
    }
    const needsIdPatch = Boolean(v && cached.appliedVoucher && cached.appliedVoucher.id !== v.id);
    if (cached.orderIndex === gi + 1 && !needsIdPatch) {
      return cached;
    }
    return {
      ...cached,
      orderIndex: gi + 1,
      appliedVoucher:
        needsIdPatch && cached.appliedVoucher && v
          ? { ...cached.appliedVoucher, id: v.id }
          : cached.appliedVoucher,
    };
  };

  // Evaluate candidate orders for each group under mode 0 (allow non-repeatable cross-store) and mode 1 (disabled)
  const buildModeTables = (disableNonRep: boolean) => {
    const noVoucher = groups.map((g, gi) => evalCached(g, groupMasks[gi]!, null, gi, disableNonRep));
    const withVoucher: Array<Array<SolvedSubOrder | null>> = groups.map((g, gi) =>
      voucherPool.map((v) => {
        const ord = evalCached(g, groupMasks[gi]!, v, gi, disableNonRep);
        return ord.appliedVoucher ? ord : null;
      }),
    );
    return { noVoucher, withVoucher };
  };

  const modeAllowed = buildModeTables(false);
  const modeDisabled = hasNonRepCross ? buildModeTables(true) : modeAllowed;

  // Compute per-group minimum possible pay for branch-and-bound suffix lower bounds
  // Must include BOTH modeAllowed and modeDisabled when hasNonRepCross is true so the bound is always admissible
  const suffixMinPay = new Array<Cents>(m + 1).fill(0);
  for (let gi = m - 1; gi >= 0; gi--) {
    let minGroupPay = modeAllowed.noVoucher[gi]!.payTotalCents;
    if (hasNonRepCross && modeDisabled.noVoucher[gi]!.payTotalCents < minGroupPay) {
      minGroupPay = modeDisabled.noVoucher[gi]!.payTotalCents;
    }
    for (let vi = 0; vi < k; vi++) {
      const ord = modeAllowed.withVoucher[gi]?.[vi];
      if (ord && ord.payTotalCents < minGroupPay) {
        minGroupPay = ord.payTotalCents;
      }
      if (hasNonRepCross) {
        const disabledOrd = modeDisabled.withVoucher[gi]?.[vi];
        if (disabledOrd && disabledOrd.payTotalCents < minGroupPay) {
          minGroupPay = disabledOrd.payTotalCents;
        }
      }
    }
    suffixMinPay[gi] = minGroupPay + suffixMinPay[gi + 1]!;
  }

  let bestPay = upperBoundPay;
  let bestChosen: SolvedSubOrder[] = modeAllowed.noVoucher;
  let foundBetter = false;
  const used = new Array<boolean>(k).fill(false);
  const chosen: SolvedSubOrder[] = new Array<SolvedSubOrder>(m);

  function tryOrder(gi: number, accPay: Cents, ord: SolvedSubOrder, nonRepUsed: boolean): void {
    const nextPay = accPay + ord.payTotalCents;
    if (nextPay + suffixMinPay[gi + 1]! >= bestPay) return;
    chosen[gi] = ord;
    const triggeredNonRep = !nonRepUsed && usesNonRepeatableCrossStore(ord, nonRepPromoNames);
    search(gi + 1, nextPay, nonRepUsed || triggeredNonRep);
  }

  function search(gi: number, accPay: Cents, nonRepUsed: boolean): void {
    if (accPay + suffixMinPay[gi]! >= bestPay) return;
    if (gi === m) {
      bestPay = accPay;
      bestChosen = [...chosen];
      foundBetter = true;
      return;
    }

    const table = nonRepUsed ? modeDisabled : modeAllowed;
    const triedBaseIds = new Set<string>();

    // Option A: try each eligible unused voucher (deduplicated by baseId at this depth)
    for (let vi = 0; vi < k; vi++) {
      if (used[vi]) continue;
      const v = voucherPool[vi]!;
      if (triedBaseIds.has(v.baseId)) continue;
      const ord = table.withVoucher[gi]?.[vi] ?? null;
      const deferredOrd =
        !nonRepUsed && hasNonRepCross ? (modeDisabled.withVoucher[gi]?.[vi] ?? null) : null;
      const shouldTryDeferred = Boolean(
        deferredOrd && (!ord || usesNonRepeatableCrossStore(ord, nonRepPromoNames)),
      );
      if (!ord && !shouldTryDeferred) continue;
      triedBaseIds.add(v.baseId);
      used[vi] = true;
      if (ord) {
        tryOrder(gi, accPay, ord, nonRepUsed);
      }
      if (shouldTryDeferred && deferredOrd) {
        tryOrder(gi, accPay, deferredOrd, false);
      }
      used[vi] = false;
    }

    // Option B: no voucher for this group
    const base = table.noVoucher[gi]!;
    tryOrder(gi, accPay, base, nonRepUsed);
    if (!nonRepUsed && hasNonRepCross && usesNonRepeatableCrossStore(base, nonRepPromoNames)) {
      const deferredBase = modeDisabled.noVoucher[gi]!;
      tryOrder(gi, accPay, deferredBase, false);
    }
  }

  search(0, 0, false);
  return { totalPayCents: foundBetter ? bestPay : Number.MAX_SAFE_INTEGER, subOrders: bestChosen };
}

function solveCore(
  items: CheckoutItemInput[],
  wallet: WalletSnapshot,
  thresholdMode: ThresholdBaselineMode,
  allowSplitOrders: boolean,
  maxSubOrders: number,
  now: Date,
): {
  singleOrder: SolvedSubOrder;
  bestSubOrders: SolvedSubOrder[];
  bestTotalPayCents: Cents;
} {
  const nonExpiredBaseVouchers = wallet.vouchers.filter(
    (v) => v.enabled && !isVoucherExpired(v, now),
  );
  const activeVouchers = expandVouchers(nonExpiredBaseVouchers, now);
  const { subOrder: singleOrder } = pickBestSingleVoucherForGroup(
    items,
    wallet,
    activeVouchers,
    thresholdMode,
    1,
    nonExpiredBaseVouchers,
    now,
  );

  // Allow splitting when >= 2 vouchers OR a single voucher is mutually exclusive with member/cross-store
  const canBenefitFromSplit =
    activeVouchers.length > 1 ||
    activeVouchers.some((v) => !v.stackableWithMember || !v.stackableWithCrossStore);

  if (!allowSplitOrders || items.length <= 1 || !canBenefitFromSplit) {
    return {
      singleOrder,
      bestSubOrders: [singleOrder],
      bestTotalPayCents: singleOrder.payTotalCents,
    };
  }

  const effectiveMaxGroups = Math.min(
    maxSubOrders,
    items.length,
    items.length > 8 ? 3 : 4,
    activeVouchers.length + 1,
  );
  const partitions = generatePartitions(items, effectiveMaxGroups);
  const itemIndexMap = new Map<CheckoutItemInput, number>(items.map((it, idx) => [it, idx]));
  const nonRepPromoNames = new Set(
    wallet.crossStorePromos.filter((p) => p.enabled && !p.repeatable).map((p) => p.name),
  );

  let bestTotalPayCents = singleOrder.payTotalCents;
  let bestSubOrders: SolvedSubOrder[] = [singleOrder];
  const subsetMemo = new Map<string, SolvedSubOrder>();

  for (const partition of partitions) {
    if (partition.length === 1) continue;
    // Allow matching bestTotalPayCents only if partition has strictly fewer sub-orders than current best
    const upperBound =
      partition.length < bestSubOrders.length ? bestTotalPayCents + 1 : bestTotalPayCents;
    const { totalPayCents, subOrders } = assignVouchersToPartition(
      partition,
      itemIndexMap,
      wallet,
      activeVouchers,
      thresholdMode,
      nonExpiredBaseVouchers,
      now,
      subsetMemo,
      upperBound,
      nonRepPromoNames,
    );
    // Prefer lower pay; tie-break by fewer orders
    if (
      totalPayCents < bestTotalPayCents ||
      (totalPayCents === bestTotalPayCents && subOrders.length < bestSubOrders.length)
    ) {
      bestTotalPayCents = totalPayCents;
      bestSubOrders = subOrders.map((o, idx) => ({ ...o, orderIndex: idx + 1 }));
    }
  }

  return { singleOrder, bestSubOrders, bestTotalPayCents };
}

export function solveCheckoutPlan(
  req: SolveCheckoutPlanRequest,
  now: Date = new Date(),
): CheckoutPlanResult {
  if (req.items.length === 0) {
    throw new Error("items must not be empty");
  }
  if (req.items.length > MAX_SOLVER_ITEMS) {
    throw new Error(`items exceeds maximum solver limit (${MAX_SOLVER_ITEMS})`);
  }

  const thresholdMode: ThresholdBaselineMode =
    req.thresholdMode ?? "before_cash_subsidy";
  const allowSplitOrders = req.allowSplitOrders ?? true;
  const maxSubOrders = req.maxSubOrders ?? 3;

  const { singleOrder, bestSubOrders, bestTotalPayCents } = solveCore(
    req.items,
    req.wallet,
    thresholdMode,
    allowSplitOrders,
    maxSubOrders,
    now,
  );

  const totalGrossCents = bestSubOrders.reduce((a, o) => a + o.grossCents, 0);
  const totalShippingCents = bestSubOrders.reduce((a, o) => a + o.shippingCents, 0);
  const totalDiscountCents = Math.max(
    0,
    totalGrossCents - (bestTotalPayCents - totalShippingCents),
  );
  const savedVsSingle = Math.max(0, singleOrder.payTotalCents - bestTotalPayCents);

  const warnings: string[] = [];

  // Check if any item has cashSubsidyCents > 0; if so, compute alternate threshold interpretation!
  const hasCashSubsidy = req.items.some((it) => it.cashSubsidyCents > 0);
  let alternateThresholdCheck: CheckoutPlanResult["alternateThresholdCheck"];
  if (hasCashSubsidy) {
    const altMode: ThresholdBaselineMode =
      thresholdMode === "before_cash_subsidy"
        ? "after_cash_subsidy"
        : "before_cash_subsidy";
    const alt = solveCore(
      req.items,
      req.wallet,
      altMode,
      allowSplitOrders,
      maxSubOrders,
      now,
    );
    const diffCents = alt.bestTotalPayCents - bestTotalPayCents;
    alternateThresholdCheck = {
      mode: altMode,
      totalPayCents: alt.bestTotalPayCents,
      totalPayText: formatYuan(alt.bestTotalPayCents),
      diffCents,
      note:
        diffCents === 0
          ? "首单礼金是否计入消费券门槛对当前实付金额无影响。"
          : `口径提醒：按 ${altMode === "after_cash_subsidy" ? "扣除首单礼金后" : "扣除首单礼金前"} 计算消费券门槛时，实付为 ${formatYuan(alt.bestTotalPayCents)}（差额 ${formatYuan(diffCents)}），建议在购物车勾选实测确认。`,
    };
    if (diffCents !== 0) {
      warnings.push(alternateThresholdCheck.note);
    }
  }

  // Evaluate optional filler pool to unlock higher voucher tiers
  const fillerSuggestions: FillerSuggestion[] = [];
  if (req.fillerPool && req.fillerPool.length > 0 && req.items.length < MAX_SOLVER_ITEMS) {
    const baseVoucherDiscount = bestSubOrders.reduce(
      (acc, o) => acc + (o.appliedVoucher?.discountCents ?? 0),
      0,
    );
    for (const filler of req.fillerPool) {
      const withFiller = solveCore(
        [...req.items, { ...filler, isFiller: true }],
        req.wallet,
        thresholdMode,
        allowSplitOrders,
        maxSubOrders,
        now,
      );
      const newVoucherDiscount = withFiller.bestSubOrders.reduce(
        (acc, o) => acc + (o.appliedVoucher?.discountCents ?? 0),
        0,
      );
      const extraVoucherSave = newVoucherDiscount - baseVoucherDiscount;
      if (extraVoucherSave > 0) {
        const netInc = withFiller.bestTotalPayCents - bestTotalPayCents;
        const unlocked =
          withFiller.bestSubOrders
            .map((o) => o.appliedVoucher?.name)
            .filter(Boolean)
            .join(" + ") || "更高档消费券";
        fillerSuggestions.push({
          fillerItemId: filler.id,
          fillerTitle: filler.title,
          fillerPriceCents: Math.max(
            0,
            filler.listedPriceCents * filler.qty -
              filler.storeDiscountCents -
              filler.officialInstantOffCents,
          ),
          unlockedVoucherName: unlocked,
          extraVoucherSaveCents: extraVoucherSave,
          extraVoucherSaveText: formatYuan(extraVoucherSave),
          netIncrementalCostCents: netInc,
          netIncrementalCostText: formatYuan(netInc),
          newTotalPayCents: withFiller.bestTotalPayCents,
          newTotalPayText: formatYuan(withFiller.bestTotalPayCents),
          summary: `加入刚需「${filler.title}」可解锁 ${unlocked}（多省 ${formatYuan(extraVoucherSave)}），整单净增花费仅 ${formatYuan(netInc)}（总实付 ${formatYuan(withFiller.bestTotalPayCents)}）`,
        });
      }
    }
    fillerSuggestions.sort((a, b) => a.netIncrementalCostCents - b.netIncrementalCostCents);
  }

  // Warn if total coin discounts exceed synced wallet coin balance
  const totalCoinUsed = bestSubOrders.reduce(
    (sum, o) => sum + o.allocations.reduce((a, x) => a + x.coinDiscountCents, 0),
    0,
  );
  if (req.wallet.coinBalanceCents > 0 && totalCoinUsed > req.wallet.coinBalanceCents) {
    warnings.push(
      `本方案预计抵扣金币/京豆 ${formatYuan(totalCoinUsed)}，超出当前账号余额 ${formatYuan(req.wallet.coinBalanceCents)}，实付可能上浮 ${formatYuan(totalCoinUsed - req.wallet.coinBalanceCents)}。`,
    );
  }

  // Flag vouchers expiring within 72 hours
  const activeVouchers = expandVouchers(req.wallet.vouchers, now);
  for (const v of activeVouchers) {
    const ts = parseExpiryTimestamp(v.expiresAt);
    if (ts !== null) {
      const hoursLeft = (ts - now.getTime()) / 3_600_000;
      if (hoursLeft > 0 && hoursLeft <= 72) {
        warnings.push(
          `券「${v.name}」将在约 ${Math.ceil(hoursLeft)} 小时后过期（${v.expiresAt}）`,
        );
      }
    }
  }

  return {
    thresholdMode,
    campaignName: req.wallet.campaignName,
    campaignEndsAt: req.wallet.campaignEndsAt,
    strategy: bestSubOrders.length > 1 ? "split_orders" : "single_order",
    totalGrossCents,
    totalGrossText: formatYuan(totalGrossCents),
    totalDiscountCents,
    totalDiscountText: formatYuan(totalDiscountCents),
    totalShippingCents,
    totalPayCents: bestTotalPayCents,
    totalPayText: formatYuan(bestTotalPayCents),
    savedVsSingleOrderCents: savedVsSingle,
    savedVsSingleOrderText: formatYuan(savedVsSingle),
    subOrders: bestSubOrders,
    singleOrderBaselinePayCents: singleOrder.payTotalCents,
    singleOrderBaselinePayText: formatYuan(singleOrder.payTotalCents),
    alternateThresholdCheck,
    fillerSuggestions,
    warnings: [...new Set(warnings)],
  };
}
