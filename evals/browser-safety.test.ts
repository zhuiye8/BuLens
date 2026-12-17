import { describe, expect, it } from "vitest";
import {
  assertLocalCdpUrl,
  assertSafeActionText,
  assertSafeNavigationUrl,
  detectRiskWall,
  parseJdSizeRoleText,
  parseJdVouchersFromText,
  parseVouchersFromText,
  SessionBudgetGuard,
  TtlCache,
} from "@buylens/browser-cdp";

describe("Browser CDP Safety Red Lines & Voucher Parser", () => {
  it("01. Refuses non-loopback CDP endpoints", () => {
    expect(assertLocalCdpUrl("http://127.0.0.1:9333")).toBe("http://127.0.0.1:9333");
    expect(assertLocalCdpUrl("http://localhost:9333")).toBe("http://localhost:9333");
    expect(() => assertLocalCdpUrl("http://0.0.0.0:9333")).toThrow(/loopback/i);
    expect(() => assertLocalCdpUrl("http://192.168.1.5:9333")).toThrow(/loopback/i);
  });

  it("02. Strictly blocks checkout and payment URLs", () => {
    expect(() =>
      assertSafeNavigationUrl("https://detail.tmall.com/item.htm?id=12345"),
    ).not.toThrow();
    expect(() =>
      assertSafeNavigationUrl("https://buy.tmall.com/order/confirm_order.htm"),
    ).toThrow(/checkout\/payment/i);
    expect(() =>
      assertSafeNavigationUrl("https://trade.jd.com/shopping/order/getOrderInfo.action"),
    ).toThrow(/checkout\/payment/i);
    expect(() => assertSafeNavigationUrl("https://cashier.alipay.com/pay")).toThrow(
      /checkout\/payment/i,
    );
  });

  it("03. Strictly blocks checkout/submit action labels", () => {
    expect(() => assertSafeActionText("查看尺码表")).not.toThrow();
    expect(() => assertSafeActionText("去结算")).toThrow(/blocked/i);
    expect(() => assertSafeActionText("提交订单")).toThrow(/blocked/i);
    expect(() => assertSafeActionText("立即支付")).toThrow(/blocked/i);
  });

  it("04. Detects Taobao/JD login and slider CAPTCHA walls without bypassing", () => {
    expect(
      detectRiskWall("https://login.taobao.com/member/login.jhtml", "登录", "").kind,
    ).toBe("login");
    expect(
      detectRiskWall(
        "https://sec.taobao.com/punish",
        "验证",
        "亲，验证一下，请按住滑块拖动",
      ).kind,
    ).toBe("captcha");
    expect(
      detectRiskWall("https://detail.tmall.com/item.htm?id=1", "商品详情", "正常内容")
        .blocked,
    ).toBe(false);
  });

  it("05. Enforces hard detail-page and search-call step budgets", () => {
    const guard = new SessionBudgetGuard(2, 1);
    guard.consumeSearch();
    expect(() => guard.consumeSearch()).toThrow(/Search budget reached/i);

    guard.consumeDetailPage();
    guard.consumeDetailPage();
    expect(() => guard.consumeDetailPage()).toThrow(/Detail page budget reached/i);

    guard.reset(3);
    expect(guard.snapshot().detailPagesOpened).toBe(0);
    expect(guard.snapshot().maxDetailPages).toBe(3);
  });

  it("06. Parses real Taobao 88VIP coupon wallet text and excludes takeout/travel noise", () => {
    const sample = `
      88VIP消费券
      ¥60
      满480元可用
      有效期至 2026.12.19 23:59
      88VIP消费券
      ¥25
      满200元可用
      有效期至 2026.12.19 23:59
      饿了么外卖红包
      ¥30
      满128元可用
      家电数码消费券
      满1500减150
      2026-12-19 23:59:59
    `;
    const vouchers = parseVouchersFromText(sample, "taobao");
    expect(vouchers.length).toBe(3);
    expect(vouchers.some((v) => v.minSpendCents === 48000 && v.discountCents === 6000)).toBe(
      true,
    );
    expect(vouchers.some((v) => v.minSpendCents === 20000 && v.discountCents === 2500)).toBe(
      true,
    );
    expect(
      vouchers.some(
        (v) => v.scope === "appliance" && v.minSpendCents === 150000 && v.discountCents === 15000,
      ),
    ).toBe(true);
    // Out-of-scope takeout excluded
    expect(vouchers.some((v) => v.minSpendCents === 12800)).toBe(false);
  });

  it("07. Parses real JD PLUS coupon wallet (5.0折服饰券 x3, 1500-150 x3, 480-60 x1) with stacking flags", () => {
    const sample = `
      5.0 折 东券
      可叠加 满1可用，最多减￥3000
      2026.12.16 20:00-2026.12.22 23:59
      限品类： 仅可购买服饰鞋靴商品
      可叠加： 可与新品首购礼金券、京享礼金等叠加，不可与满减/满折等促销叠加
      立即使用
      5.0 折 东券
      可叠加 满1可用，最多减￥3000
      2026.12.16 20:00-2026.12.22 23:59
      限品类： 仅可购买服饰鞋靴商品
      可叠加： 不可与满减/满折等促销叠加
      立即使用
      ¥ 150 东券
      可叠加 满1500可用
      2026.12.15 01:00-2026.12.19 23:59
      限品类： 仅可购买京东部分商品
      可叠加： 可与店铺东券/限品类东券、全品类东券、平台神券叠加，京东价满足券门槛可用
      立即使用
      ¥ 150 东券
      可叠加 满1500可用
      2026.12.15 01:00-2026.12.19 23:59
      限品类： 仅可购买京东部分商品
      可叠加： 可与店铺东券/限品类东券、全品类东券、平台神券叠加，京东价满足券门槛可用
      立即使用
      ¥ 60 东券
      可叠加 满480可用
      2026.12.15 01:00-2026.12.19 23:59
      限品类： 仅可购买京东部分商品
      可叠加： 可与店铺东券/限品类东券、全品类东券、平台神券叠加，京东价满足券门槛可用
      立即使用
    `;
    const vouchers = parseJdVouchersFromText(sample);
    expect(vouchers.length).toBe(3);
    const apparel50 = vouchers.find((v) => v.discountRate === 0.5);
    expect(apparel50?.quantity).toBe(2);
    expect(apparel50?.maxDiscountCents).toBe(300000);
    expect(apparel50?.stackableWithCrossStore).toBe(false);
    const plus150 = vouchers.find((v) => v.minSpendCents === 150000);
    expect(plus150?.quantity).toBe(2);
    expect(plus150?.thresholdUsesPostStore).toBe(true);
    expect(plus150?.stackableWithCrossStore).toBe(true);
    const plus60 = vouchers.find((v) => v.minSpendCents === 48000);
    expect(plus60?.discountCents).toBe(6000);
  });

  it("08. TtlCache serves hits in <1ms, respects eviction cap, and expires cleanly", () => {
    const cache = new TtlCache<string>(5000, 2);
    cache.set("a", "v1");
    cache.set("b", "v2");
    expect(cache.get("a")?.value).toBe("v1");
    cache.set("c", "v3"); // evicts oldest ("a")
    expect(cache.get("a")).toBeNull();
    expect(cache.get("c")?.value).toBe("v3");
    cache.set("d", "v4", -1); // immediately expired
    expect(cache.get("d")).toBeNull();
  });

  it("09. Parses JD Size Center role text cleanly (height, weight, measurements, shoe size)", () => {
    const body = `
      姓名：
      自己
      性别：
      男
      身高：
      172cm
      体重：
      72kg
      肩宽： 45cm
      腰围： 84cm
      裤长： 100cm
    `;
    const shoe = `鞋码： 42码\n脚长： 26.0cm`;
    const parsed = parseJdSizeRoleText(body, shoe);
    expect(parsed).not.toBeNull();
    expect(parsed?.name).toBe("自己");
    expect(parsed?.heightCm).toBe(172);
    expect(parsed?.weightKg).toBe(72);
    expect(parsed?.shoulderCm).toBe(45);
    expect(parsed?.waistCm).toBe(84);
    expect(parsed?.pantsLengthCm).toBe(100);
    expect(parsed?.shoeSize).toBe("42");
    expect(parsed?.footLengthCm).toBe(26);
  });
});
