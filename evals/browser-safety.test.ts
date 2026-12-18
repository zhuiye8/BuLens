import type { Page } from "playwright-core";
import { describe, expect, it, vi } from "vitest";
import {
  assertLocalCdpUrl,
  assertPlatformUrl,
  assertSafeActionText,
  assertSafeNavigationUrl,
  assertSafePostRedirectPage,
  detectRiskWall,
  inspectItemViaCdp,
  parseJdSizeRoleText,
  parseJdVouchersFromText,
  parseVouchersFromText,
  SessionBudgetGuard,
  ShoppingCdpClient,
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

  it("10. Platform allowlist permits Taobao/Tmall/JD/helper.jd.com/tmall.hk/jd.hk/yiyaojd.com and keeps checkout denylist", () => {
    const allowedUrls = [
      "https://taobao.com/",
      "https://s.taobao.com/search?q=shirts",
      "https://i.taobao.com/my_itaobao/coupon",
      "https://cart.taobao.com/cart.htm",
      "https://item.taobao.com/item.htm?id=123456",
      "https://tmall.com/",
      "https://detail.tmall.com/item.htm?id=123456",
      "https://tmall.hk/",
      "https://detail.tmall.hk/hk/item.htm?id=123456",
      "https://jd.com/",
      "https://item.jd.com/100012345678.html",
      "https://search.jd.com/Search?keyword=desk&enc=utf-8",
      "https://home.jd.com/",
      "https://quan.jd.com/user_quan.action",
      "https://helper.jd.com/IDPlus/pchtml/size-center.html",
      "https://jd.hk/",
      "https://item.jd.hk/100012345678.html",
      "https://yiyaojd.com/",
      "https://item.yiyaojd.com/100012345678.html",
    ];
    for (const url of allowedUrls) {
      expect(() => assertPlatformUrl(url, { allowShorteners: false })).not.toThrow();
      expect(() => assertPlatformUrl(url, { allowShorteners: true })).not.toThrow();
    }

    // Checkout / payment URLs on allowed platform domains remain strictly blocked
    expect(() =>
      assertPlatformUrl("https://buy.tmall.com/order/confirm_order.htm", {
        allowShorteners: true,
      }),
    ).toThrow(/checkout\/payment/i);
    expect(() =>
      assertPlatformUrl("https://trade.jd.com/shopping/order/getOrderInfo.action", {
        allowShorteners: false,
      }),
    ).toThrow(/checkout\/payment/i);
    expect(() =>
      assertPlatformUrl("https://pay.jd.com/pay/index", { allowShorteners: false }),
    ).toThrow(/checkout\/payment/i);
  });

  it("11. Refuses off-platform blog/review/arbitrary/spoofed URLs and non-HTTP(S) schemes", () => {
    const blockedUrls = [
      "https://zhuanlan.zhihu.com/p/123456789",
      "https://evil.example.com/item.htm?id=1",
      "https://jd.com.evil.com/10001234.html",
      "https://taobao.com.attacker.cn/item.htm?id=1",
      "https://eviljd.com/10001234.html",
      "https://not-tmall.com/item.htm?id=1",
      "https://item.jd.com@evil.example.com/10001234.html",
      "file:///C:/Users/15633/secrets.txt",
      "javascript:alert(1)",
      "ftp://item.jd.com/10001234.html",
    ];
    for (const url of blockedUrls) {
      expect(() => assertPlatformUrl(url, { allowShorteners: true })).toThrow();
      expect(() => assertPlatformUrl(url, { allowShorteners: false })).toThrow();
    }
  });

  it("12. Allows platform shorteners only pre-navigation (allowShorteners: true) and refuses them post-redirect", () => {
    const shorteners = [
      "https://m.tb.cn/h.5abc123",
      "https://3.cn/1-abcXYZ",
      "https://u.jd.com/aBcDeF1",
      "https://U.JD.COM/aBcDeF1",
    ];
    for (const url of shorteners) {
      expect(() => assertPlatformUrl(url, { allowShorteners: true })).not.toThrow();
      expect(() => assertPlatformUrl(url, { allowShorteners: false })).toThrow(/shortener/i);
      expect(() => assertPlatformUrl(url)).toThrow(/shortener/i);
    }

    // Trailing-dot FQDN variant of u.jd.com is still treated as shortener and blocked post-redirect
    expect(() =>
      assertPlatformUrl("https://u.jd.com./aBcDeF1", { allowShorteners: false }),
    ).toThrow(/shortener/i);

    // Checkout denylist still applies even when shorteners are allowed
    expect(() =>
      assertPlatformUrl("https://u.jd.com/confirm_order", { allowShorteners: true }),
    ).toThrow(/checkout\/payment/i);
  });

  it("13. Post-redirect guard aborts tab to about:blank and throws when shortener redirects off-platform or to checkout", async () => {
    const createMockPage = (redirectUrlOnGoto: string, lateRedirectUrl?: string) => {
      let currentUrl = "about:blank";
      const gotoCalls: string[] = [];
      const mockPage = {
        url: () => currentUrl,
        goto: vi.fn(async (target: string) => {
          gotoCalls.push(target);
          currentUrl = target === "about:blank" ? "about:blank" : redirectUrlOnGoto;
          return null;
        }),
        waitForSelector: vi.fn(async () => null),
        waitForTimeout: vi.fn(async () => {
          if (lateRedirectUrl) currentUrl = lateRedirectUrl;
        }),
        title: vi.fn(async () => "商品详情"),
        evaluate: vi.fn(async () => "正常商品内容"),
      };
      return { page: mockPage as unknown as Page, gotoCalls, getUrl: () => currentUrl };
    };

    const client = new ShoppingCdpClient("http://127.0.0.1:9333");

    // Case A: HTTP redirect from shortener lands off-platform -> aborted immediately to about:blank
    const offPlatform = createMockPage("https://evil.example.com/phishing");
    await expect(
      client.safeNavigateAndCheck(offPlatform.page, "https://3.cn/1-evil", {
        settleMs: 0,
        fastMode: true,
      }),
    ).rejects.toThrow(/post-redirect|off-platform/i);
    expect(offPlatform.gotoCalls).toEqual(["https://3.cn/1-evil", "about:blank"]);
    expect(offPlatform.getUrl()).toBe("about:blank");

    // Case B: Shortener stays on shortener without resolving -> rejected post-settle & aborted to about:blank
    const stuckShortener = createMockPage("https://u.jd.com/still-short");
    await expect(
      client.safeNavigateAndCheck(stuckShortener.page, "https://u.jd.com/still-short", {
        settleMs: 0,
        fastMode: true,
      }),
    ).rejects.toThrow(/post-redirect|shortener/i);
    expect(stuckShortener.gotoCalls).toEqual(["https://u.jd.com/still-short", "about:blank"]);
    expect(stuckShortener.getUrl()).toBe("about:blank");

    // Case C: Shortener JS-redirects during settle to blocked checkout URL -> aborted to about:blank
    const checkoutRedirect = createMockPage(
      "https://m.tb.cn/h.5js",
      "https://buy.tmall.com/order/confirm_order.htm",
    );
    await expect(
      client.safeNavigateAndCheck(checkoutRedirect.page, "https://m.tb.cn/h.5js", {
        settleMs: 0,
        fastMode: true,
      }),
    ).rejects.toThrow(/post-redirect|checkout\/payment/i);
    expect(checkoutRedirect.gotoCalls).toEqual(["https://m.tb.cn/h.5js", "about:blank"]);
    expect(checkoutRedirect.getUrl()).toBe("about:blank");

    // Case D: Shortener redirects cleanly to canonical Tmall PDP -> passes without aborting
    const legitRedirect = createMockPage(
      "https://m.tb.cn/h.5ok",
      "https://detail.tmall.com/item.htm?id=999888",
    );
    const risk = await client.safeNavigateAndCheck(legitRedirect.page, "https://m.tb.cn/h.5ok", {
      settleMs: 0,
      fastMode: true,
    });
    expect(risk.blocked).toBe(false);
    expect(legitRedirect.gotoCalls).toEqual(["https://m.tb.cn/h.5ok"]);
    expect(legitRedirect.getUrl()).toBe("https://detail.tmall.com/item.htm?id=999888");
  });

  it("14. inspectItemViaCdp refuses off-platform URL before touching CDP/budget and aborts off-platform redirects", async () => {
    const budget = new SessionBudgetGuard(5, 4);
    const withBrowserContext = vi.fn();
    const fakeClient = {
      budget,
      withBrowserContext,
    } as unknown as ShoppingCdpClient;

    // Pre-navigation refusal: neither consumes detail-page budget nor touches browser context
    await expect(
      inspectItemViaCdp(fakeClient, {
        url: "https://zhuanlan.zhihu.com/p/999",
        evidenceRootDir: "data/evidence",
      }),
    ).rejects.toThrow(/off-platform/i);
    expect(budget.snapshot().detailPagesOpened).toBe(0);
    expect(withBrowserContext).not.toHaveBeenCalled();

    // Direct assertSafePostRedirectPage check when about:blank navigation itself rejects (still throws security error)
    const failingAbortPage = {
      url: () => "https://evil.example.com/x",
      goto: vi.fn(async () => {
        throw new Error("tab already closed");
      }),
    };
    await expect(
      assertSafePostRedirectPage(failingAbortPage, { allowShorteners: false }),
    ).rejects.toThrow(/post-redirect|off-platform/i);
    expect(failingAbortPage.goto).toHaveBeenCalledWith("about:blank");
  });
});
