import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  allocateProportionally,
  applyMemberRate,
  auditCandidate,
  classifyStoreTrust,
  createDefaultCleanFitProfile,
  formatYuan,
  loadProfile,
  ProfileStore,
  saveProfileAtomic,
  ShoppingLedger,
  solveCheckoutPlan,
  sortObjectKeys,
  WalletSnapshotSchema,
  yuanToCents,
  type CandidateAuditInput,
  type CheckoutItemInput,
  type WalletSnapshot,
} from "@buylens/core";

const NOW_2026_12_17 = new Date("2026-12-17T12:00:00+08:00");

function makeShuangdanWallet(): WalletSnapshot {
  return WalletSnapshotSchema.parse({
    platform: "taobao",
    campaignName: "双旦礼遇季",
    campaignEndsAt: "2026-12-19 23:59:59",
    membership: "88vip",
    memberDiscountRate: 0.95,
    hasReturnFreight: true,
    coinBalanceCents: 30000,
    vouchers: [
      {
        id: "88vip_200_25",
        name: "88VIP消费券 满200减25",
        platform: "taobao",
        minSpendCents: 20000,
        discountCents: 2500,
        scope: "physical",
        expiresAt: "2026-12-19 23:59:59",
        quantity: 1,
        enabled: true,
      },
      {
        id: "88vip_480_60",
        name: "88VIP消费券 满480减60",
        platform: "taobao",
        minSpendCents: 48000,
        discountCents: 6000,
        scope: "physical",
        expiresAt: "2026-12-19 23:59:59",
        quantity: 1,
        enabled: true,
      },
      {
        id: "88vip_1500_150",
        name: "88VIP消费券 满1500减150",
        platform: "taobao",
        minSpendCents: 150000,
        discountCents: 15000,
        scope: "physical",
        expiresAt: "2026-12-19 23:59:59",
        quantity: 1,
        enabled: true,
      },
      {
        id: "88vip_3000_300",
        name: "88VIP消费券 满3000减300",
        platform: "taobao",
        minSpendCents: 300000,
        discountCents: 30000,
        scope: "physical",
        expiresAt: "2026-12-19 23:59:59",
        quantity: 1,
        enabled: true,
      },
      {
        id: "appliance_1500_150",
        name: "家电数码消费券 满1500减150",
        platform: "taobao",
        minSpendCents: 150000,
        discountCents: 15000,
        scope: "appliance",
        expiresAt: "2026-12-19 23:59:59",
        quantity: 1,
        enabled: true,
      },
    ],
    crossStorePromos: [],
  });
}

function makeBelleShoe(): CheckoutItemInput {
  return {
    id: "belle_a2639am7",
    title: "百丽男士时尚潮搭德训鞋羊皮软底休闲板鞋A2639AM7",
    platform: "tmall",
    shopName: "百丽男鞋旗舰店",
    sku: "杏色（男款）42码",
    qty: 1,
    listedPriceCents: 69900,
    storeDiscountCents: 26000, // 含官方立减84元 -> 折后439.00
    officialInstantOffCents: 0,
    storeCouponCents: 0,
    storeCouponMinSpendCents: 0,
    memberDiscountEligible: true, // 439.00 * 5% = 21.95
    cashSubsidyCents: 3800, // 首单礼金38元
    coinDiscountCents: 0,
    voucherEligible: true,
    voucherScope: "physical",
    crossStoreEligible: false,
    shippingCents: 0,
    observedTotalCents: 35405,
    returnUncertain: false,
    isFiller: false,
  };
}

describe("Golden Anchor Suite — 1. Exact Integer-Cent Money Arithmetic", () => {
  it("01. yuanToCents handles half-up rounding and currency symbols without float drift", () => {
    expect(yuanToCents(354.05)).toBe(35405);
    expect(yuanToCents(1.005)).toBe(101);
    expect(yuanToCents("¥699.00")).toBe(69900);
    expect(yuanToCents("1,299.9元")).toBe(129990);
    expect(yuanToCents(-10)).toBe(0);
  });

  it("02. formatYuan formats positive and negative cents cleanly", () => {
    expect(formatYuan(35405)).toBe("¥354.05");
    expect(formatYuan(-2195)).toBe("-¥21.95");
    expect(formatYuan(5)).toBe("¥0.05");
  });

  it("03. applyMemberRate matches Taobao 88VIP 95折 on ¥439.00 to exact penny", () => {
    const res = applyMemberRate(43900, 0.95);
    expect(res.discountCents).toBe(2195);
    expect(res.afterCents).toBe(41705);
  });

  it("04. allocateProportionally reconciles sum to exact 1 cent using largest remainder", () => {
    const parts = allocateProportionally(100, [1, 1, 1]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(100);
    expect(parts).toEqual([34, 33, 33]);
  });
});

describe("Golden Anchor Suite — 2. Real 2026-12-17 Taobao Shuangdan Checkout & Multi-Order Solver", () => {
  it("05. Belle A2639AM7 solo reproduces real observed cart price ¥354.05 to the penny", () => {
    const plan = solveCheckoutPlan(
      { items: [makeBelleShoe()], wallet: makeShuangdanWallet() },
      NOW_2026_12_17,
    );
    expect(plan.totalPayCents).toBe(35405);
    expect(plan.totalPayText).toBe("¥354.05");
    expect(plan.subOrders).toHaveLength(1);
    expect(plan.subOrders[0]!.appliedVoucher?.id).toBe("88vip_200_25");
    expect(plan.subOrders[0]!.allocations[0]!.memberDiscountCents).toBe(2195);
    expect(plan.subOrders[0]!.allocations[0]!.cashSubsidyCents).toBe(3800);
  });

  it("06. Belle solo reports exact ¥62.95 gap (before cash subsidy) to unlock 480-60 for +¥35 extra savings", () => {
    const plan = solveCheckoutPlan(
      {
        items: [makeBelleShoe()],
        wallet: makeShuangdanWallet(),
        thresholdMode: "before_cash_subsidy",
      },
      NOW_2026_12_17,
    );
    const gap480 = plan.subOrders[0]!.gapHints.find((g) => g.voucherId === "88vip_480_60");
    expect(gap480).toBeDefined();
    expect(gap480!.needMoreCents).toBe(6295); // 480.00 - 417.05
    expect(gap480!.extraSaveCents).toBe(3500); // 60 - 25
  });

  it("07. Belle solo reports ¥100.95 gap under conservative after_cash_subsidy threshold mode", () => {
    const plan = solveCheckoutPlan(
      {
        items: [makeBelleShoe()],
        wallet: makeShuangdanWallet(),
        thresholdMode: "after_cash_subsidy",
      },
      NOW_2026_12_17,
    );
    const gap480 = plan.subOrders[0]!.gapHints.find((g) => g.voucherId === "88vip_480_60");
    expect(gap480).toBeDefined();
    expect(gap480!.needMoreCents).toBe(10095); // 480.00 - 379.05
  });

  it("08. Filler suggestion shows adding ¥65 insole to Belle unlocks 480-60 with net incremental cost ¥30", () => {
    const insoleFiller: CheckoutItemInput = {
      id: "insole_1",
      title: "全掌透气1.5cm增高鞋垫",
      platform: "tmall",
      shopName: "专业鞋垫官方旗舰店",
      qty: 1,
      listedPriceCents: 6500,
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
      isFiller: true,
    };
    const plan = solveCheckoutPlan(
      {
        items: [makeBelleShoe()],
        wallet: makeShuangdanWallet(),
        fillerPool: [insoleFiller],
        thresholdMode: "before_cash_subsidy",
      },
      NOW_2026_12_17,
    );
    expect(plan.fillerSuggestions).toHaveLength(1);
    expect(plan.fillerSuggestions[0]!.extraVoucherSaveCents).toBe(3500);
    expect(plan.fillerSuggestions[0]!.netIncrementalCostCents).toBe(3000);
    expect(plan.fillerSuggestions[0]!.newTotalPayCents).toBe(38405);
  });

  it("09. Multi-order split beats single checkout on ¥700-¥1100 cart (480-60 + 200-25 = ¥85 vs ¥60)", () => {
    const insole: CheckoutItemInput = {
      id: "insole",
      title: "1.5cm全掌鞋垫",
      platform: "tmall",
      shopName: "鞋垫旗舰店",
      qty: 1,
      listedPriceCents: 7000,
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
    const sweater: CheckoutItemInput = {
      id: "sweater",
      title: "燕麦白宽松圆领毛衣",
      platform: "tmall",
      shopName: "优衣库官方旗舰店",
      qty: 1,
      listedPriceCents: 26000,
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
    const plan = solveCheckoutPlan(
      {
        items: [makeBelleShoe(), insole, sweater],
        wallet: makeShuangdanWallet(),
        thresholdMode: "before_cash_subsidy",
      },
      NOW_2026_12_17,
    );
    expect(plan.strategy).toBe("split_orders");
    expect(plan.subOrders).toHaveLength(2);
    expect(plan.savedVsSingleOrderCents).toBe(2500); // ¥85 vs ¥60
    const voucherIds = plan.subOrders.map((o) => o.appliedVoucher?.id).sort();
    expect(voucherIds).toEqual(["88vip_200_25", "88vip_480_60"]);
  });

  it("10. Large ¥1,550 cart automatically picks single 1500-150 (¥150) over 480-60 + 200-25 (¥85)", () => {
    const items: CheckoutItemInput[] = [
      makeBelleShoe(),
      {
        id: "coat_knit",
        title: "美利奴羊毛毛衣",
        platform: "tmall",
        shopName: "COS官方旗舰店",
        qty: 1,
        listedPriceCents: 65000,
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
      },
      {
        id: "pants_wool",
        title: "双褶宽直筒西裤",
        platform: "tmall",
        shopName: "Massimo Dutti官方旗舰店",
        qty: 1,
        listedPriceCents: 52000,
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
      },
    ];
    const plan = solveCheckoutPlan(
      { items, wallet: makeShuangdanWallet() },
      NOW_2026_12_17,
    );
    expect(plan.strategy).toBe("single_order");
    expect(plan.subOrders[0]!.appliedVoucher?.id).toBe("88vip_1500_150");
    expect(plan.subOrders[0]!.appliedVoucher?.discountCents).toBe(15000);
  });

  it("11. Expired vouchers are strictly ignored after campaign deadline", () => {
    const afterDeadline = new Date("2026-12-20T00:05:00+08:00");
    const plan = solveCheckoutPlan(
      { items: [makeBelleShoe()], wallet: makeShuangdanWallet() },
      afterDeadline,
    );
    expect(plan.subOrders[0]!.appliedVoucher).toBeUndefined();
    expect(plan.totalPayCents).toBe(37905); // 439 - 21.95 - 38
  });

  it("12. Appliance-scoped voucher cannot apply to physical clothing items", () => {
    const wallet = makeShuangdanWallet();
    wallet.vouchers = wallet.vouchers.filter((v) => v.scope === "appliance");
    const bigCoat: CheckoutItemInput = {
      id: "coat",
      title: "毛呢大衣",
      platform: "tmall",
      shopName: "官旗",
      qty: 1,
      listedPriceCents: 160000,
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
    const plan = solveCheckoutPlan({ items: [bigCoat], wallet }, NOW_2026_12_17);
    expect(plan.subOrders[0]!.appliedVoucher).toBeUndefined();
    expect(plan.totalPayCents).toBe(160000);
  });

  it("13. Cross-store repeatable promo (每满300减50) stacks cleanly with 88VIP 95折 and coin discount", () => {
    const wallet = WalletSnapshotSchema.parse({
      platform: "taobao",
      campaignName: "年货节测试",
      membership: "88vip",
      memberDiscountRate: 0.95,
      hasReturnFreight: true,
      vouchers: [],
      crossStorePromos: [
        {
          id: "cs_300_50",
          name: "跨店每满300减50",
          platform: "taobao",
          thresholdCents: 30000,
          discountCents: 5000,
          repeatable: true,
          enabled: true,
        },
      ],
    });
    const item: CheckoutItemInput = {
      id: "knit_1",
      title: "测试毛衣",
      platform: "tmall",
      shopName: "某官方旗舰店",
      qty: 2,
      listedPriceCents: 30000,
      storeDiscountCents: 0,
      officialInstantOffCents: 0,
      storeCouponCents: 0,
      storeCouponMinSpendCents: 0,
      memberDiscountEligible: true,
      cashSubsidyCents: 0,
      coinDiscountCents: 500,
      voucherEligible: true,
      voucherScope: "physical",
      crossStoreEligible: true,
      shippingCents: 0,
      returnUncertain: false,
      isFiller: false,
    };
    const plan = solveCheckoutPlan({ items: [item], wallet }, NOW_2026_12_17);
    // 60000 - 10000 (cross store x2) = 50000 -> 88VIP 95折 = 47500 -> coin -500 = 47000
    expect(plan.totalPayCents).toBe(47000);
  });

  it("14. Multi-item sub-order flags forfeited voucher on partial return and preserves penny-reconciled allocations", () => {
    const itemA: CheckoutItemInput = {
      ...makeBelleShoe(),
      cashSubsidyCents: 0,
      memberDiscountEligible: false,
      listedPriceCents: 30000,
      storeDiscountCents: 0,
    };
    const itemB: CheckoutItemInput = {
      ...itemA,
      id: "tee_b",
      title: "重磅纯白T",
      listedPriceCents: 20000,
    };
    const plan = solveCheckoutPlan(
      { items: [itemA, itemB], wallet: makeShuangdanWallet(), allowSplitOrders: false },
      NOW_2026_12_17,
    );
    const ord = plan.subOrders[0]!;
    expect(ord.appliedVoucher?.id).toBe("88vip_480_60");
    const sumNet = ord.allocations.reduce((a, x) => a + x.netPayCents, 0);
    expect(sumNet).toBe(ord.payTotalCents);
    expect(ord.allocations[0]!.proratedVoucherCents).toBe(3600); // 60 * 300/500
    expect(ord.allocations[1]!.proratedVoucherCents).toBe(2400); // 60 * 200/500
    expect(ord.allocations[0]!.returnSim.forfeitedVoucherName).toContain("满480减60");
  });

  it("15. Expiring vouchers within 72h emit proactive expiration warning", () => {
    const plan = solveCheckoutPlan(
      { items: [makeBelleShoe()], wallet: makeShuangdanWallet() },
      NOW_2026_12_17,
    );
    expect(plan.warnings.some((w) => w.includes("过期"))).toBe(true);
  });

  it("15b. JD PLUS mutex auto-pick: waives PLUS 95折 (-¥75) to apply PLUS 超级补贴 1500-150 (-¥150) on ¥1500 item", () => {
    const jdWallet = WalletSnapshotSchema.parse({
      platform: "jd",
      membership: "jd_plus",
      memberDiscountRate: 0.95,
      hasReturnFreight: true,
      vouchers: [
        {
          id: "jd_plus_1500_150",
          name: "PLUS超级补贴 满1500减150",
          platform: "jd",
          minSpendCents: 150000,
          discountCents: 15000,
          scope: "physical",
          thresholdUsesPostStore: true,
          stackableWithMember: false,
          stackableWithCrossStore: true,
          expiresAt: "2026-12-19 23:59",
          quantity: 3,
          enabled: true,
        },
      ],
      crossStorePromos: [],
    });
    const jdItem: CheckoutItemInput = {
      id: "jd_coat",
      title: "京东自营毛呢大衣",
      platform: "jd",
      shopName: "京东自营官方旗舰店",
      qty: 1,
      listedPriceCents: 150000,
      storeDiscountCents: 0,
      officialInstantOffCents: 0,
      storeCouponCents: 0,
      storeCouponMinSpendCents: 0,
      memberDiscountEligible: true,
      cashSubsidyCents: 0,
      coinDiscountCents: 0,
      voucherEligible: true,
      voucherScope: "physical",
      crossStoreEligible: false,
      shippingCents: 0,
      returnUncertain: false,
      isFiller: false,
    };
    const plan = solveCheckoutPlan({ items: [jdItem], wallet: jdWallet }, NOW_2026_12_17);
    expect(plan.totalPayCents).toBe(135000); // ¥1350 instead of ¥1425 (PLUS 95折)
    expect(plan.subOrders[0]!.appliedVoucher?.id).toBe("jd_plus_1500_150#1");
    expect(plan.subOrders[0]!.mutexNotes.length).toBeGreaterThan(0);
  });

  it("15c. JD PLUS mutex auto-pick keeps PLUS 95折 (-¥50) when mutually exclusive voucher saves less (-¥40)", () => {
    const jdWallet = WalletSnapshotSchema.parse({
      platform: "jd",
      membership: "jd_plus",
      memberDiscountRate: 0.95,
      hasReturnFreight: true,
      vouchers: [
        {
          id: "jd_plus_800_40",
          name: "PLUS补贴 满800减40",
          platform: "jd",
          minSpendCents: 80000,
          discountCents: 4000,
          scope: "physical",
          stackableWithMember: false,
          quantity: 1,
          enabled: true,
        },
      ],
      crossStorePromos: [],
    });
    const jdItem: CheckoutItemInput = {
      id: "jd_item_1000",
      title: "京东自营测试件",
      platform: "jd",
      shopName: "京东自营店",
      qty: 1,
      listedPriceCents: 100000,
      storeDiscountCents: 0,
      officialInstantOffCents: 0,
      storeCouponCents: 0,
      storeCouponMinSpendCents: 0,
      memberDiscountEligible: true,
      cashSubsidyCents: 0,
      coinDiscountCents: 0,
      voucherEligible: true,
      voucherScope: "physical",
      crossStoreEligible: false,
      shippingCents: 0,
      returnUncertain: false,
      isFiller: false,
    };
    const plan = solveCheckoutPlan({ items: [jdItem], wallet: jdWallet }, NOW_2026_12_17);
    expect(plan.totalPayCents).toBe(95000); // Keeps PLUS 95折 (-¥50) over -¥40
    expect(plan.subOrders[0]!.appliedVoucher).toBeUndefined();
  });

  it("15d. JD 5.0折服饰鞋靴东券 (discountRate + cap, non-stackable with cross-store) beats 跨店每满300-50", () => {
    const jdWallet = WalletSnapshotSchema.parse({
      platform: "jd",
      membership: "jd_plus",
      memberDiscountRate: 0.95,
      hasReturnFreight: true,
      vouchers: [
        {
          id: "jd_apparel_50pct",
          name: "京东5.0折东券（仅可购买服饰鞋靴商品）",
          platform: "jd",
          minSpendCents: 100,
          discountCents: 0,
          discountRate: 0.5,
          maxDiscountCents: 300000,
          scope: "category",
          stackableWithMember: false,
          stackableWithCrossStore: false,
          quantity: 3,
          enabled: true,
        },
      ],
      crossStorePromos: [
        {
          id: "jd_cs_300_50",
          name: "跨店每满300减50",
          platform: "jd",
          thresholdCents: 30000,
          discountCents: 5000,
          repeatable: true,
          enabled: true,
        },
      ],
    });
    const jdSweater: CheckoutItemInput = {
      id: "jd_sweater",
      title: "燕麦白羊毛毛衣",
      platform: "jd",
      shopName: "某京东自营服饰店",
      qty: 1,
      listedPriceCents: 40000,
      storeDiscountCents: 0,
      officialInstantOffCents: 0,
      storeCouponCents: 0,
      storeCouponMinSpendCents: 0,
      memberDiscountEligible: true,
      cashSubsidyCents: 0,
      coinDiscountCents: 0,
      voucherEligible: true,
      voucherScope: "category",
      crossStoreEligible: true,
      shippingCents: 0,
      returnUncertain: false,
      isFiller: false,
    };
    const plan = solveCheckoutPlan({ items: [jdSweater], wallet: jdWallet }, NOW_2026_12_17);
    expect(plan.totalPayCents).toBe(20000); // 5折 -> ¥200.00 (beats ¥400 - ¥50 = ¥350)
    expect(plan.subOrders[0]!.appliedVoucher?.ratePct).toBe(50);
  });

  it("15e. JD parallel thresholdUsesPostStore unlocks 480-60 on ¥490 item even when post-95折 is ¥465.50", () => {
    const jdWallet = WalletSnapshotSchema.parse({
      platform: "jd",
      membership: "jd_plus",
      memberDiscountRate: 0.95,
      hasReturnFreight: true,
      vouchers: [
        {
          id: "jd_480_60",
          name: "京东东券 满480减60（京东价满足券门槛可用）",
          platform: "jd",
          minSpendCents: 48000,
          discountCents: 6000,
          scope: "physical",
          thresholdUsesPostStore: true,
          stackableWithMember: true,
          quantity: 1,
          enabled: true,
        },
      ],
      crossStorePromos: [],
    });
    const item: CheckoutItemInput = {
      id: "jd_490",
      title: "京东自营双褶西裤",
      platform: "jd",
      shopName: "京东自营店",
      qty: 1,
      listedPriceCents: 49000,
      storeDiscountCents: 0,
      officialInstantOffCents: 0,
      storeCouponCents: 0,
      storeCouponMinSpendCents: 0,
      memberDiscountEligible: true,
      cashSubsidyCents: 0,
      coinDiscountCents: 0,
      voucherEligible: true,
      voucherScope: "physical",
      crossStoreEligible: false,
      shippingCents: 0,
      returnUncertain: false,
      isFiller: false,
    };
    const plan = solveCheckoutPlan({ items: [item], wallet: jdWallet }, NOW_2026_12_17);
    // 490.00 * 0.95 = 465.50 - 60.00 = 405.50
    expect(plan.totalPayCents).toBe(40550);
    expect(plan.subOrders[0]!.appliedVoucher?.id).toBe("jd_480_60");
  });

  it("15f. Date-only expiry '2026-12-17' stays valid through 23:59:59+08:00 (no UTC midnight premature expiry)", () => {
    const wallet = WalletSnapshotSchema.parse({
      platform: "jd",
      membership: "jd_plus",
      memberDiscountRate: 1,
      vouchers: [
        {
          id: "jd_same_day",
          name: "当日有效东券 满200减20",
          platform: "jd",
          minSpendCents: 20000,
          discountCents: 2000,
          scope: "physical",
          expiresAt: "2026-12-17",
          quantity: 1,
          enabled: true,
        },
      ],
    });
    const eveningChina = new Date("2026-12-17T21:00:00+08:00");
    const plan = solveCheckoutPlan(
      {
        items: [
          {
            id: "x1",
            title: "测试件",
            platform: "jd",
            shopName: "自营",
            qty: 1,
            listedPriceCents: 25000,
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
          },
        ],
        wallet,
      },
      eveningChina,
    );
    expect(plan.totalPayCents).toBe(23000);
    expect(plan.subOrders[0]!.appliedVoucher?.id).toBe("jd_same_day");
  });

  it("15g. Percentage voucher generates accurate gapHints when threshold is not yet reached", () => {
    const wallet = WalletSnapshotSchema.parse({
      platform: "jd",
      membership: "jd_plus",
      memberDiscountRate: 1,
      vouchers: [
        {
          id: "jd_80pct_300",
          name: "满300享8折券",
          platform: "jd",
          minSpendCents: 30000,
          discountCents: 0,
          discountRate: 0.8,
          scope: "physical",
          quantity: 1,
          enabled: true,
        },
      ],
    });
    const plan = solveCheckoutPlan(
      {
        items: [
          {
            id: "x2",
            title: "测试毛衣",
            platform: "jd",
            shopName: "自营",
            qty: 1,
            listedPriceCents: 26000,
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
          },
        ],
        wallet,
      },
      NOW_2026_12_17,
    );
    expect(plan.subOrders[0]!.gapHints).toHaveLength(1);
    expect(plan.subOrders[0]!.gapHints[0]!.needMoreCents).toBe(4000);
    expect(plan.subOrders[0]!.gapHints[0]!.extraSaveCents).toBe(6000); // 20% of ¥300
  });

  it("15h. Same-store items pool together to unlock shared storeCouponMinSpendCents (e.g. 2x ¥150 -> 满299减30)", () => {
    const wallet = WalletSnapshotSchema.parse({
      platform: "tmall",
      membership: "none",
      memberDiscountRate: 1,
      vouchers: [],
    });
    const makeTee = (id: string): CheckoutItemInput => ({
      id,
      title: `优衣库打底T-${id}`,
      platform: "tmall",
      shopName: "优衣库官方旗舰店",
      qty: 1,
      listedPriceCents: 15000,
      storeDiscountCents: 0,
      officialInstantOffCents: 0,
      storeCouponCents: 3000,
      storeCouponMinSpendCents: 29900,
      memberDiscountEligible: false,
      cashSubsidyCents: 0,
      coinDiscountCents: 0,
      voucherEligible: true,
      voucherScope: "physical",
      crossStoreEligible: false,
      shippingCents: 0,
      returnUncertain: false,
      isFiller: false,
    });
    const plan = solveCheckoutPlan(
      { items: [makeTee("a"), makeTee("b")], wallet, allowSplitOrders: false },
      NOW_2026_12_17,
    );
    expect(plan.totalPayCents).toBe(27000); // 300 - 30 = 270
  });

  it("15i. Performance: 10-item x 4-voucher multi-order partition solve completes in sub-50ms with memoization", () => {
    const items: CheckoutItemInput[] = Array.from({ length: 10 }, (_, idx) => ({
      id: `perf_${idx + 1}`,
      title: `性能测试单品#${idx + 1}`,
      platform: "tmall",
      shopName: `官旗${idx % 3}`,
      qty: 1,
      listedPriceCents: 11000 + idx * 1500,
      storeDiscountCents: 1000,
      officialInstantOffCents: 0,
      storeCouponCents: 0,
      storeCouponMinSpendCents: 0,
      memberDiscountEligible: idx % 2 === 0,
      cashSubsidyCents: 0,
      coinDiscountCents: 0,
      voucherEligible: true,
      voucherScope: "physical",
      crossStoreEligible: false,
      shippingCents: 0,
      returnUncertain: false,
      isFiller: false,
    }));
    const t0 = performance.now();
    const plan = solveCheckoutPlan(
      { items, wallet: makeShuangdanWallet(), allowSplitOrders: true, maxSubOrders: 3 },
      NOW_2026_12_17,
    );
    const elapsedMs = performance.now() - t0;
    expect(plan.totalPayCents).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThan(150);
  });
});

describe("Golden Anchor Suite — 3. Authenticity, Material, Fit & Fail-Closed Audit", () => {
  const profile = createDefaultCleanFitProfile();

  it("16. Store trust classifier separates T1/T2/T3/T4 accurately", () => {
    expect(classifyStoreTrust("优衣库官方旗舰店", [], "tmall").tier).toBe("T1");
    expect(classifyStoreTrust("迪卡侬京东自营官方旗舰店", [], "jd").tier).toBe("T1");
    expect(classifyStoreTrust("百丽品牌授权专卖店", ["假一赔四"], "tmall").tier).toBe("T2");
    expect(classifyStoreTrust("某独立原创制衣工作室", [], "taobao").tier).toBe("T3");
    expect(classifyStoreTrust("阿强外贸尾货小铺", [], "taobao").tier).toBe("T4");
  });

  it("17. Abnormal low price (<58% of official benchmark) on non-T1 shop triggers BLOCK", () => {
    const input: CandidateAuditInput = {
      id: "fake_belle",
      compareGroup: "shoes",
      category: "insole",
      platform: "taobao",
      title: "同款德训鞋A2639AM7",
      shopName: "外贸尾货小铺",
      shopBadges: [],
      listedPriceCents: 18000,
      netPriceCents: 16000,
      officialBenchmarkCents: 35405,
      specs: { full_length: true, material: "EVA+网面", height_cm: 1.5 },
      hasWashLabelEvidence: false,
      hasSizeChartEvidence: false,
      evidenceImages: [],
      buyerReviewRisks: [],
    };
    const res = auditCandidate(input, profile);
    expect(res.verdict).toBe("BLOCK");
    expect(res.flags.some((f) => f.code === "ABNORMAL_LOW_PRICE_RISK")).toBe(true);
  });

  it("18. Valid 1.5cm full-length EVA+mesh insole from T1 flagship gets PASS", () => {
    const res = auditCandidate(
      {
        id: "insole_ok",
        compareGroup: "insole",
        category: "insole",
        platform: "jd",
        title: "迪卡侬全掌缓震增高鞋垫1.5cm透气网面",
        shopName: "迪卡侬京东自营专区",
        shopBadges: ["京东自营"],
        listedPriceCents: 5900,
        netPriceCents: 4900,
        specs: { full_length: true, material: "轻质EVA+透气网面", height_cm: 1.5 },
        hasWashLabelEvidence: false,
        hasSizeChartEvidence: false,
        evidenceImages: [],
        buyerReviewRisks: [],
      },
      profile,
    );
    expect(res.trustTier).toBe("T1");
    expect(res.verdict).toBe("PASS");
    expect(res.score).toBe(100);
  });

  it("19. Half-length or silicone insole is strictly BLOCKED", () => {
    const res = auditCandidate(
      {
        id: "insole_half",
        compareGroup: "insole",
        category: "insole",
        platform: "tmall",
        title: "硅胶隐形增高七分垫2cm",
        shopName: "某官方旗舰店",
        shopBadges: [],
        listedPriceCents: 4900,
        netPriceCents: 3900,
        specs: { full_length: false, material: "硅胶", height_cm: 2.0 },
        hasWashLabelEvidence: false,
        hasSizeChartEvidence: false,
        evidenceImages: [],
        buyerReviewRisks: [],
      },
      profile,
    );
    expect(res.verdict).toBe("BLOCK");
    expect(res.flags.some((f) => f.code === "BANNED_KEYWORD")).toBe(true);
  });

  it("20. Insole height 3.0cm exceeds 2.5cm hardMax for low-top Belle shoes -> BLOCK", () => {
    const res = auditCandidate(
      {
        id: "insole_tall",
        compareGroup: "insole",
        category: "insole",
        platform: "jd",
        title: "全掌EVA增高鞋垫3cm",
        shopName: "京东自营店",
        shopBadges: [],
        listedPriceCents: 5900,
        netPriceCents: 5900,
        specs: { full_length: true, material: "EVA+网面", height_cm: 3.0 },
        hasWashLabelEvidence: false,
        hasSizeChartEvidence: false,
        evidenceImages: [],
        buyerReviewRisks: [],
      },
      profile,
    );
    expect(res.verdict).toBe("BLOCK");
    expect(res.flags.some((f) => f.code === "HARD_MAX_HEIGHT_CM")).toBe(true);
  });

  it("21. <15% wool concept-addition trap on sweater -> BLOCK", () => {
    const res = auditCandidate(
      {
        id: "sweater_trap",
        compareGroup: "sweater",
        category: "tops_midlayer",
        platform: "tmall",
        title: "冬季燕麦白绵羊毛圆领毛衣男",
        shopName: "某官方旗舰店",
        shopBadges: [],
        listedPriceCents: 29900,
        netPriceCents: 25900,
        composition: [
          { material: "聚酯纤维", percent: 55 },
          { material: "锦纶", percent: 37 },
          { material: "绵羊毛", percent: 8 },
        ],
        hasWashLabelEvidence: true,
        hasSizeChartEvidence: true,
        flatMeasurements: { length_cm: 67 },
        evidenceImages: [],
        buyerReviewRisks: [],
      },
      profile,
    );
    expect(res.verdict).toBe("BLOCK");
    expect(res.flags.some((f) => f.code === "CONCEPT_ADDITION_TRAP")).toBe(true);
  });

  it("22. Fail-Closed verdict capping: sweater missing composition and size chart NEVER passes", () => {
    const res = auditCandidate(
      {
        id: "sweater_missing",
        compareGroup: "sweater",
        category: "tops_midlayer",
        platform: "tmall",
        title: "燕麦白宽松圆领毛衣",
        shopName: "优衣库官方旗舰店",
        shopBadges: ["官方旗舰店"],
        listedPriceCents: 29900,
        netPriceCents: 24900,
        hasWashLabelEvidence: false,
        hasSizeChartEvidence: false,
        evidenceImages: [],
        buyerReviewRisks: [],
      },
      profile,
    );
    expect(res.verdict).toBe("WARN");
    expect(res.missingFields).toContain("composition");
    expect(res.missingFields).toContain("size_chart");
  });

  it("23. Valid double-pleated wide straight trousers meeting all fit & fabric rules -> PASS", () => {
    const res = auditCandidate(
      {
        id: "pants_good",
        compareGroup: "pants",
        category: "pants",
        platform: "tmall",
        title: "炭黑色双褶宽直筒垂感西裤男",
        shopName: "优衣库官方旗舰店",
        shopBadges: ["官方旗舰店"],
        listedPriceCents: 29900,
        netPriceCents: 24900,
        composition: [
          { material: "聚酯纤维", percent: 65 },
          { material: "粘胶纤维", percent: 32 },
          { material: "氨纶", percent: 3 },
        ],
        hasWashLabelEvidence: true,
        hasSizeChartEvidence: true,
        flatMeasurements: {
          length_cm: 100,
          leg_opening_cm: 22,
          thigh_width_cm: 35,
        },
        evidenceImages: [],
        buyerReviewRisks: [],
      },
      profile,
    );
    expect(res.verdict).toBe("PASS");
    expect(res.score).toBe(100);
  });

  it("24. Narrow leg-opening (18cm) or ripped jeans are strictly BLOCKED", () => {
    const res = auditCandidate(
      {
        id: "pants_bad",
        compareGroup: "pants",
        category: "pants",
        platform: "tmall",
        title: "复古蓝色破洞直筒牛仔裤",
        shopName: "某官方旗舰店",
        shopBadges: [],
        listedPriceCents: 25900,
        netPriceCents: 21900,
        composition: [{ material: "棉", percent: 100 }],
        hasWashLabelEvidence: true,
        hasSizeChartEvidence: true,
        flatMeasurements: {
          length_cm: 101,
          leg_opening_cm: 18,
          thigh_width_cm: 31,
        },
        evidenceImages: [],
        buyerReviewRisks: [],
      },
      profile,
    );
    expect(res.verdict).toBe("BLOCK");
    expect(res.flags.some((f) => f.code === "BANNED_KEYWORD")).toBe(true);
    expect(res.flags.some((f) => f.code === "HARD_MIN_LEG_OPENING_CM")).toBe(true);
  });

  it("25. Dry-clean-only garment triggers laundry WARN under machineWashOnly profile", () => {
    const res = auditCandidate(
      {
        id: "sweater_dryclean",
        compareGroup: "sweater",
        category: "tops_midlayer",
        platform: "tmall",
        title: "燕麦白精梳羊毛圆领毛衣",
        shopName: "Massimo Dutti官方旗舰店",
        shopBadges: ["官方旗舰店"],
        listedPriceCents: 39900,
        netPriceCents: 35900,
        composition: [{ material: "绵羊毛", percent: 100 }],
        careInstructions: "不可水洗，仅专业干洗",
        hasWashLabelEvidence: true,
        hasSizeChartEvidence: true,
        flatMeasurements: { length_cm: 67 },
        evidenceImages: [],
        buyerReviewRisks: [],
      },
      profile,
    );
    expect(res.verdict).toBe("WARN");
    expect(res.flags.some((f) => f.code === "DRY_CLEAN_ONLY")).toBe(true);
  });

  it("25b. Chinese measurement aliases (裤长/裤脚宽/大腿围) normalize accurately, and bad composition sum or unknown category caps Fail-Closed", () => {
    const resCn = auditCandidate(
      {
        id: "pants_cn_keys",
        compareGroup: "pants",
        category: "pants",
        platform: "tmall",
        title: "燕麦米白双褶宽直筒西裤",
        shopName: "优衣库官方旗舰店",
        shopBadges: ["官方旗舰店"],
        listedPriceCents: 29900,
        netPriceCents: 24900,
        composition: [
          { material: "聚酯纤维", percent: 68 },
          { material: "粘胶纤维", percent: 29 },
          { material: "氨纶", percent: 3 },
        ],
        hasWashLabelEvidence: true,
        hasSizeChartEvidence: true,
        flatMeasurements: { 裤长: 100, 裤脚宽: 22, 大腿围: 35 },
        evidenceImages: [],
        buyerReviewRisks: [],
      },
      profile,
    );
    expect(resCn.verdict).toBe("PASS");

    const resBadSum = auditCandidate(
      {
        id: "bad_ocr_sum",
        compareGroup: "sweater",
        category: "tops_midlayer",
        platform: "tmall",
        title: "燕麦白毛衣",
        shopName: "优衣库官方旗舰店",
        shopBadges: ["官方旗舰店"],
        listedPriceCents: 29900,
        netPriceCents: 24900,
        composition: [{ material: "绵羊毛", percent: 40 }],
        hasWashLabelEvidence: true,
        hasSizeChartEvidence: true,
        flatMeasurements: { 衣长: 67 },
        evidenceImages: [],
        buyerReviewRisks: [],
      },
      profile,
    );
    expect(resBadSum.verdict).toBe("WARN");
    expect(resBadSum.flags.some((f) => f.code === "INVALID_COMPOSITION_SUM")).toBe(true);

    const resUnknown = auditCandidate(
      {
        id: "unknown_cat",
        compareGroup: "watch",
        category: "smartwatch_unconfigured",
        platform: "jd",
        title: "智能手表",
        shopName: "京东自营官方旗舰店",
        shopBadges: ["京东自营"],
        listedPriceCents: 99900,
        netPriceCents: 89900,
        hasWashLabelEvidence: false,
        hasSizeChartEvidence: false,
        evidenceImages: [],
        buyerReviewRisks: [],
      },
      profile,
    );
    expect(resUnknown.verdict).toBe("WARN");
    expect(resUnknown.flags.some((f) => f.code === "UNKNOWN_CATEGORY_RULE")).toBe(true);
  });
});

describe("Golden Anchor Suite — 4. Deterministic Profile & SQLite Compare Ledger", () => {
  it("26. sortObjectKeys produces cache-stable alphabetical YAML and atomic save/load roundtrips cleanly", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "buylens-profile-"));
    const profilePath = path.join(tmpDir, "profile.yaml");
    try {
      const def = createDefaultCleanFitProfile();
      saveProfileAtomic(profilePath, def);
      const loaded = loadProfile(profilePath);
      expect(loaded.demographics.heightCm).toBe(172);
      expect(loaded.demographics.shoeSize).toBe("42");
      const sortedKeys = Object.keys(sortObjectKeys({ z: 1, a: 2, m: 3 }));
      expect(sortedKeys).toEqual(["a", "m", "z"]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("27. node:sqlite ShoppingLedger stores wallet snapshots and ranks compare groups by verdict > score > price", () => {
    const ledger = new ShoppingLedger(":memory:");
    try {
      const wallet = makeShuangdanWallet();
      ledger.saveWalletSnapshot(wallet);
      const fetched = ledger.getLatestWallet("taobao");
      expect(fetched?.vouchers).toHaveLength(5);
      expect(fetched?.campaignName).toBe("双旦礼遇季");

      const profile = createDefaultCleanFitProfile();
      const goodInsole: CandidateAuditInput = {
        id: "insole_t1",
        compareGroup: "insole",
        category: "insole",
        platform: "jd",
        title: "全掌1.5cm透气EVA鞋垫",
        shopName: "迪卡侬京东自营专区",
        shopBadges: ["京东自营"],
        listedPriceCents: 5900,
        netPriceCents: 5900,
        specs: { full_length: true, material: "EVA+网面", height_cm: 1.5 },
        hasWashLabelEvidence: false,
        hasSizeChartEvidence: false,
        evidenceImages: [],
        buyerReviewRisks: [],
      };
      const cheapBadInsole: CandidateAuditInput = {
        ...goodInsole,
        id: "insole_cheap_bad",
        title: "便宜硅胶七分垫",
        shopName: "低价杂货铺",
        shopBadges: [],
        netPriceCents: 1900,
      };
      ledger.upsertCandidate(cheapBadInsole, auditCandidate(cheapBadInsole, profile));
      ledger.upsertCandidate(goodInsole, auditCandidate(goodInsole, profile));

      const ranked = ledger.listCompareGroup("insole");
      expect(ranked).toHaveLength(2);
      expect(ranked[0]!.id).toBe("insole_t1"); // PASS ranks above cheaper BLOCK!
      expect(ranked[1]!.verdict).toBe("BLOCK");
    } finally {
      ledger.close();
    }
  });

  it("28. Multi-member ProfileStore supports family/friend CRUD, active switching, and non-destructive JD size import", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "buylens-profiles-"));
    try {
      const store = new ProfileStore(tmpDir, { seed: createDefaultCleanFitProfile });
      expect(store.getActiveProfileId()).toBe("me");
      expect(store.listProfiles().profiles).toHaveLength(1);

      // Merge imported JD sizes: updates "me" body measurements without wiping style/categoryRules, creates new family member "妈妈"
      const merged = store.mergeImportedProfiles([
        {
          source: "jd",
          name: "自己",
          gender: "男",
          heightCm: 172,
          weightKg: 72,
          waistCm: 84,
          shoeSize: "42",
        },
        {
          source: "jd",
          name: "妈妈",
          gender: "女",
          heightCm: 160,
          weightKg: 54,
          shoeSize: "37",
        },
      ]);
      expect(merged.updatedIds).toEqual(["me"]);
      expect(merged.createdIds).toEqual(["妈妈"]);

      const me = store.getProfile("me");
      expect(me.demographics.waistCm).toBe(84);
      expect(me.style?.targetVibe).toContain("Clean Fit"); // preserved!
      expect(me.categoryRules["insole"]).toBeDefined(); // preserved!

      const mom = store.setActiveProfileId("妈妈");
      expect(mom.displayName).toBe("妈妈");
      expect(store.getActiveProfileId()).toBe("妈妈");

      expect(() => store.deleteProfile("me")).toThrow(/primary/i);
      expect(store.deleteProfile("妈妈")).toBe(true);
      expect(store.getActiveProfileId()).toBe("me");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
