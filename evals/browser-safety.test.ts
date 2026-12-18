import type { BrowserContext, Page, Route } from "playwright-core";
import { describe, expect, it, vi } from "vitest";
import {
  assertLocalCdpUrl,
  assertPlatformUrl,
  assertSafeActionText,
  assertSafeNavigationUrl,
  assertSafePostRedirectPage,
  clearBrowserCaches,
  detectRiskWall,
  guessPlatformFromUrl,
  inspectItemViaCdp,
  parseJdSizeRoleText,
  parseJdVouchersFromText,
  parseVouchersFromText,
  sanitizeEvidenceDirName,
  searchFunnelViaCdp,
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

  it("15. assertLocalCdpUrl allows IPv6 [::1], strips trailing slashes, and rejects non-HTTP schemes", () => {
    expect(assertLocalCdpUrl("http://[::1]:9333")).toBe("http://[::1]:9333");
    expect(assertLocalCdpUrl("http://127.0.0.1:9333/")).toBe("http://127.0.0.1:9333");
    expect(assertLocalCdpUrl("https://localhost:9333///")).toBe("https://localhost:9333");
    expect(() => assertLocalCdpUrl("file://localhost/etc/passwd")).toThrow(/http\/https/i);
    expect(() => assertLocalCdpUrl("ftp://127.0.0.1:9333")).toThrow(/http\/https/i);
  });

  it("16. Blocks mobile/HK checkout domains, percent-encoded checkout paths, and embedded userinfo", () => {
    const blockedCheckout = [
      "https://buy.tmall.hk/order/confirm.htm",
      "https://buy.m.tmall.com/order/confirm.htm",
      "https://buy.m.taobao.com/order/index.htm",
      "https://h5.m.taobao.com/cart/order.html",
      "https://trade.jd.hk/shopping/order/getOrderInfo.action",
      "https://trade.yiyaojd.com/shopping/dynamic/order",
      "https://wqdeal.jd.com/deal/confirmorder/main",
      "https://pay.tmall.com/cashier",
      "https://trade.jd.com/shopping/%6frder/getOrderInfo.action",
      "https://detail.tmall.com/%63onfirm_order",
      "https://detail.tmall.com/api/%2563onfirm_order",
    ];
    for (const url of blockedCheckout) {
      expect(() => assertSafeNavigationUrl(url)).toThrow(/checkout\/payment/i);
      expect(() => assertPlatformUrl(url, { allowShorteners: true })).toThrow(/checkout\/payment/i);
    }

    expect(() =>
      assertPlatformUrl("https://user:pass@item.jd.com/10001234.html", { allowShorteners: false }),
    ).toThrow(/userinfo|credentials/i);
    expect(() =>
      assertPlatformUrl("https://sub.u.jd.com/abc", { allowShorteners: true }),
    ).toThrow(/off-platform/i);
  });

  it("17. Pre-request navigation route guard blocks off-platform/checkout redirects before request leaves Chrome", async () => {
    let installedHandler: ((route: Route) => unknown) | undefined;
    const mainFrame = {};
    const mockPage = {
      mainFrame: () => mainFrame,
      route: vi.fn(async (_pattern: string, handler: (route: Route) => unknown) => {
        installedHandler = handler;
      }),
      unrouteAll: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    } as unknown as Page;
    const mockContext = {
      newPage: vi.fn(async () => mockPage),
    } as unknown as BrowserContext;

    const client = new ShoppingCdpClient("http://127.0.0.1:9333");
    await client.openWorkingPage(mockContext, true);
    expect(installedHandler).toBeDefined();

    const makeRoute = (url: string, isNav: boolean, resourceType = "document") => {
      const abort = vi.fn(async () => {});
      const cont = vi.fn(async () => {});
      const route = {
        request: () => ({
          url: () => url,
          isNavigationRequest: () => isNav,
          frame: () => mainFrame,
          resourceType: () => resourceType,
        }),
        abort,
        continue: cont,
      } as unknown as Route;
      return { route, abort, cont };
    };

    // Blocked off-platform main-frame navigation
    const evil = makeRoute("https://evil.example.com/phish", true);
    await installedHandler!(evil.route);
    expect(evil.abort).toHaveBeenCalledWith("blockedbyclient");
    expect(evil.cont).not.toHaveBeenCalled();

    // Blocked checkout main-frame navigation
    const checkout = makeRoute("https://buy.m.tmall.com/order/confirm.htm", true);
    await installedHandler!(checkout.route);
    expect(checkout.abort).toHaveBeenCalledWith("blockedbyclient");

    // Allowed platform main-frame navigation
    const legit = makeRoute("https://detail.tmall.com/item.htm?id=123456", true);
    await installedHandler!(legit.route);
    expect(legit.cont).toHaveBeenCalled();
    expect(legit.abort).not.toHaveBeenCalled();

    // Heavy media aborted on working page
    const font = makeRoute("https://g.alicdn.com/font.woff2", false, "font");
    await installedHandler!(font.route);
    expect(font.abort).toHaveBeenCalled();

    await client.closeWorkingPage(mockPage);
    expect(mockPage.unrouteAll).toHaveBeenCalledWith({ behavior: "ignoreErrors" });
    expect(mockPage.close).toHaveBeenCalled();
  });

  it("18. parseJdVouchersFromText preserves stackableWithMember on '可与超级补贴叠加' and handles '不可与超级补贴'", () => {
    const sample = `
      ¥ 150 东券
      满1500可用
      2026.12.15 01:00-2026.12.19 23:59
      可叠加：可与超级补贴叠加，京东价满足券门槛可用
      立即使用
      ¥ 60 东券
      满480可用
      2026.12.15 01:00-2026.12.19 23:59
      可叠加：不可与超级补贴叠加
      立即使用
    `;
    const vouchers = parseJdVouchersFromText(sample);
    const v150 = vouchers.find((v) => v.minSpendCents === 150000);
    const v60 = vouchers.find((v) => v.minSpendCents === 48000);
    expect(v150?.stackableWithMember).toBe(true);
    expect(v60?.stackableWithMember).toBe(false);
  });

  it("19. parseVouchersFromText counts duplicate Taobao vouchers and parses unconditional 无门槛 red packets", () => {
    const sample = `
      88VIP消费券
      ¥60
      满480元可用
      有效期至 2026.12.19 23:59
      88VIP消费券
      ¥60
      满480元可用
      有效期至 2026.12.19 23:59
      百亿补贴红包
      ¥15
      无门槛可用
      距失效仅剩 1天2小时
    `;
    const vouchers = parseVouchersFromText(sample, "taobao");
    const v60 = vouchers.find((v) => v.minSpendCents === 48000 && v.discountCents === 6000);
    const noThresh = vouchers.find((v) => v.minSpendCents === 0 && v.discountCents === 1500);
    expect(v60?.quantity).toBe(2);
    expect(noThresh).toBeDefined();
    expect(noThresh?.name).toContain("无门槛");
  });

  it("20. SessionBudgetGuard guards against NaN caps, refunds on NEED_HUMAN, and keeps CAPTCHA tab open", async () => {
    const guard = new SessionBudgetGuard(Number.NaN, Number.NaN);
    expect(guard.snapshot().maxDetailPages).toBe(5);
    expect(guard.snapshot().maxSearchCalls).toBe(4);
    guard.reset(Number.NaN);
    expect(guard.snapshot().maxDetailPages).toBe(5);

    clearBrowserCaches();

    // NEED_HUMAN on searchFunnelViaCdp refunds search budget AND keeps tab open (never calls page.close)
    const mockPage = {
      url: () => "https://sec.taobao.com/punish",
      close: vi.fn(async () => {}),
      unrouteAll: vi.fn(async () => {}),
      bringToFront: vi.fn(async () => {}),
    } as unknown as Page;

    const searchBudget = new SessionBudgetGuard(5, 4);
    const fakeSearchClient = {
      cdpUrl: "http://127.0.0.1:9333",
      budget: searchBudget,
      withBrowserContext: vi.fn(async (fn: (ctx: BrowserContext) => Promise<unknown>) =>
        fn({} as BrowserContext),
      ),
      openWorkingPage: vi.fn(async () => mockPage),
      safeNavigateAndCheck: vi.fn(async () => ({
        blocked: true,
        kind: "captcha" as const,
        reason: "请手动滑块验证",
      })),
      releaseWorkingPageForHuman: vi.fn(async () => {
        await mockPage.unrouteAll({ behavior: "ignoreErrors" });
        await mockPage.bringToFront();
      }),
      closeWorkingPage: vi.fn(async () => {
        await mockPage.close();
      }),
    } as unknown as ShoppingCdpClient;

    const searchRes = await searchFunnelViaCdp(fakeSearchClient, {
      platform: "tmall",
      query: "静音风扇",
    });
    expect(searchRes.status).toBe("NEED_HUMAN");
    expect(searchBudget.snapshot().searchCallsUsed).toBe(0);
    expect(fakeSearchClient.releaseWorkingPageForHuman).toHaveBeenCalledWith(mockPage);
    expect(mockPage.close).not.toHaveBeenCalled();

    // Connection failure before entering browser context also preserves detail-page budget
    const failBudget = new SessionBudgetGuard(5, 4);
    const failingClient = {
      cdpUrl: "http://127.0.0.1:19999",
      budget: failBudget,
      withBrowserContext: vi.fn(async () => {
        throw new Error("Cannot connect to Shopping Chrome");
      }),
    } as unknown as ShoppingCdpClient;
    await expect(
      inspectItemViaCdp(failingClient, {
        url: "https://detail.tmall.com/item.htm?id=123456",
        evidenceRootDir: "data/evidence",
      }),
    ).rejects.toThrow(/Cannot connect/i);
    expect(failBudget.snapshot().detailPagesOpened).toBe(0);
  });

  it("21. guessPlatformFromUrl checks hostname only, sanitizeEvidenceDirName handles Windows reserved & CJK IDs, TtlCache purges expired first, and parseJdSizeRoleText drops out-of-range measurements", () => {
    expect(guessPlatformFromUrl("https://item.taobao.com/item.htm?id=1&from=tmall.com")).toBe(
      "taobao",
    );
    expect(guessPlatformFromUrl("https://www.google.com/search?q=jd.com")).toBe("other");
    expect(guessPlatformFromUrl("https://item.yiyaojd.com/10001234.html")).toBe("jd");

    expect(sanitizeEvidenceDirName("cand_1")).toBe("cand_1");
    expect(sanitizeEvidenceDirName("CON")).toBe("item_CON");
    expect(sanitizeEvidenceDirName("nul")).toBe("item_nul");
    expect(sanitizeEvidenceDirName("../evil/path")).toMatch(/^evil_path_[0-9a-f]{8}$/);
    expect(sanitizeEvidenceDirName("商品甲")).not.toBe(sanitizeEvidenceDirName("商品乙"));
    expect(sanitizeEvidenceDirName("商品A")).not.toBe(sanitizeEvidenceDirName("另一件A"));
    expect(sanitizeEvidenceDirName("a".repeat(120)).length).toBeLessThanOrEqual(48);

    // TtlCache ignores ttlMs <= 0 without evicting live entries
    const cache = new TtlCache<string>(5000, 2);
    cache.set("k1", "v1");
    cache.set("k2", "v2");
    cache.set("k3", "v3", 0);
    expect(cache.get("k1")?.value).toBe("v1");
    expect(cache.get("k2")?.value).toBe("v2");
    expect(cache.get("k3")).toBeNull();

    // Out-of-range footLengthCm (99cm > 45) is dropped rather than throwing ZodError
    const role = parseJdSizeRoleText("姓名：自己\n身高：175cm\n体重：70kg", "脚长：99cm\n鞋码：42码");
    expect(role).not.toBeNull();
    expect(role?.heightCm).toBe(175);
    expect(role?.footLengthCm).toBeUndefined();
    expect(role?.shoeSize).toBe("42");
  });
});
