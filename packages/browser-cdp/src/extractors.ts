import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright-core";
import {
  classifyStoreTrust,
  WalletSnapshotSchema,
  yuanToCents,
  type CheckoutItemInput,
  type Platform,
  type TrustTier,
  type Voucher,
  type WalletSnapshot,
} from "@buylens/core";
import type { ShoppingCdpClient } from "./cdp-client.js";
import { detectRiskWall } from "./safety.js";

export interface SyncAccountResult {
  status: "OK" | "NEED_HUMAN";
  platform: Platform;
  humanActionRequired?: string;
  wallet?: WalletSnapshot;
  cartItems?: CheckoutItemInput[];
  rawNotes: string[];
}

export interface SearchCardCandidate {
  rank: number;
  title: string;
  priceCents: number;
  priceText: string;
  shopName: string;
  trustTier: TrustTier;
  badges: string[];
  salesText?: string;
  url: string;
  imageUrl?: string;
}

export interface SearchFunnelResult {
  status: "OK" | "NEED_HUMAN";
  platform: Platform;
  query: string;
  humanActionRequired?: string;
  totalScraped: number;
  filteredOutCount: number;
  filteredSummary: Record<string, number>;
  shortlist: SearchCardCandidate[];
}

export interface InspectItemResult {
  status: "OK" | "NEED_HUMAN";
  platform: Platform;
  url: string;
  humanActionRequired?: string;
  title?: string;
  shopName?: string;
  trustTier?: TrustTier;
  shopBadges?: string[];
  brand?: string;
  modelNo?: string;
  listedPriceCents?: number;
  promoPriceCents?: number;
  promoTags?: string[];
  skuOptions?: string[];
  rawParams?: Record<string, string>;
  sizeChartText?: string;
  reviewSnippets?: string[];
  detailImageUrls?: string[];
  buyerPhotoUrls?: string[];
  savedEvidenceFiles?: string[];
  rawTextHighlights?: string;
}

const TRUST_ORDER: Record<TrustTier, number> = { T1: 1, T2: 2, T3: 3, T4: 4 };

/** Parses Chinese coupon/red-packet text including relative countdowns like "距失效仅剩 2天7小时". */
export function parseVouchersFromText(
  rawText: string,
  platform: Platform,
  now: Date = new Date(),
): Voucher[] {
  const vouchers: Voucher[] = [];
  const seen = new Set<string>();
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (let i = 0; i < lines.length; i++) {
    const cur = lines[i]!;
    const prev1 = lines[i - 1] ?? "";
    const prev2 = lines[i - 2] ?? "";
    const next1 = lines[i + 1] ?? "";

    let minYuan = 0;
    let discYuan = 0;
    let cardContext = "";

    // Pattern A: single line "满 X (元)? 减 Y"
    const mDirect = cur.match(/满\s*(\d+(?:\.\d+)?)\s*元?\s*减\s*(\d+(?:\.\d+)?)/);
    // Pattern B: current line is "满 X 元?可用", preceding 1 line holds "¥ Y"
    const mThresh = cur.match(/满\s*(\d+(?:\.\d+)?)\s*元?\s*可用/);

    if (mDirect) {
      minYuan = Number(mDirect[1]);
      discYuan = Number(mDirect[2]);
      cardContext = `${prev1} ${cur} ${next1}`;
    } else if (mThresh) {
      minYuan = Number(mThresh[1]);
      const mAmount = `${prev1} ${cur}`.match(/[¥￥]\s*(\d+(?:\s*\.\s*\d+)?)/);
      if (!mAmount) continue;
      discYuan = Number(mAmount[1]!.replace(/\s+/g, ""));
      cardContext = `${prev2} ${prev1} ${cur} ${next1}`;
    } else {
      continue;
    }

    if (!Number.isFinite(minYuan) || !Number.isFinite(discYuan) || discYuan <= 0) {
      continue;
    }
    const minSpendCents = yuanToCents(minYuan);
    const discountCents = yuanToCents(discYuan);
    if (discountCents > minSpendCents && minSpendCents > 0) continue;

    if (
      /已使用|已过期|外卖|饿了么|闪购|飞猪|机票|门票|酒店|旅游|跟团|租车|出境|景区/.test(
        cardContext,
      )
    ) {
      continue; // exclude used/expired & non-shopping travel/takeout vouchers
    }

    let scope: Voucher["scope"] = "physical";
    if (/家电|数码/.test(cardContext)) scope = "appliance";
    else if (/天猫超市|超市/.test(cardContext)) scope = "supermarket";
    else if (/店铺优惠券|限该店铺/.test(cardContext)) scope = "store";

    let expiresAt: string | undefined;
    const expMatch = cardContext.match(
      /(20\d{2}[.-]\d{1,2}[.-]\d{1,2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)/,
    );
    if (expMatch?.[1]) {
      expiresAt = expMatch[1].replace(/\./g, "-");
    } else {
      const relMatch = cardContext.match(/距失效仅剩\s*(?:(\d+)\s*天)?\s*(?:(\d+)\s*小时)?/);
      if (relMatch && (relMatch[1] || relMatch[2])) {
        const days = Number(relMatch[1] || 0);
        const hours = Number(relMatch[2] || 0);
        const expDate = new Date(now.getTime() + (days * 24 + hours) * 3_600_000);
        expiresAt = expDate.toISOString();
      }
    }

    const label = /88VIP/i.test(cardContext)
      ? `88VIP消费券 满${minYuan}减${discYuan}`
      : /百亿补贴/.test(cardContext)
        ? `百亿补贴红包 满${minYuan}减${discYuan}`
        : /PLUS/i.test(cardContext)
          ? `JD PLUS券 满${minYuan}减${discYuan}`
          : scope === "appliance"
            ? `家电数码消费券 满${minYuan}减${discYuan}`
            : scope === "supermarket"
              ? `天猫超市券 满${minYuan}减${discYuan}`
              : scope === "store"
                ? `店铺优惠券 满${minYuan}减${discYuan}`
                : `平台券 满${minYuan}减${discYuan}`;

    const key = `${platform}:${scope}:${minSpendCents}:${discountCents}`;
    if (seen.has(key)) continue;
    seen.add(key);

    vouchers.push({
      id: `${platform}_${scope}_${minSpendCents}_${discountCents}`,
      name: label,
      platform,
      minSpendCents,
      discountCents,
      scope,
      thresholdUsesPostStore: false,
      stackableWithMember: true,
      stackableWithCrossStore: true,
      partialRefundReturnsVoucher: false,
      expiresAt,
      quantity: 1,
      enabled: true,
    });
  }

  return vouchers;
}

/**
 * Parses JD coupon wallet text (`quan.jd.com/user_quan.action`), supporting:
 *  - Fixed vouchers ("¥ 150 东券" + "满1500可用")
 *  - Percentage vouchers ("5.0 折 东券" + "满1可用，最多减￥3000")
 *  - Duplicate card counting (quantity)
 *  - Exact stacking rules ("不可与满减/满折等促销叠加", "京东价满足券门槛可用")
 */
export function parseJdVouchersFromText(rawText: string): Voucher[] {
  const blocks = rawText.split(/立即使用/);
  const byKey = new Map<string, Voucher>();

  for (const block of blocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;

    // Look near the end of each block for the actual coupon card
    const tail = trimmed.slice(-520);
    const fixedMatch = tail.match(/[¥￥]\s*(\d+(?:\.\d+)?)\s*(东券|京券|运费券)/);
    const rateMatch = tail.match(/(\d+(?:\.\d+)?)\s*折\s*(东券|京券)/);
    if (!fixedMatch && !rateMatch) continue;
    if (fixedMatch?.[2] === "运费券") continue;

    const minMatch = tail.match(/满\s*(\d+(?:\.\d+)?)\s*可用/);
    const minSpendCents = minMatch ? yuanToCents(minMatch[1]) : 0;

    let discountCents = 0;
    let discountRate: number | undefined;
    let maxDiscountCents: number | undefined;
    let baseTitle = "";

    if (rateMatch) {
      const zhe = Number(rateMatch[1]);
      if (!Number.isFinite(zhe) || zhe <= 0 || zhe >= 10) continue;
      discountRate = Number((zhe / 10).toFixed(4));
      const capMatch = tail.match(/最多减\s*[¥￥]?\s*(\d+(?:\.\d+)?)/);
      if (capMatch) {
        maxDiscountCents = yuanToCents(capMatch[1]);
      }
      baseTitle = `京东${zhe.toFixed(1)}折东券`;
    } else if (fixedMatch) {
      const discYuan = Number(fixedMatch[1]);
      if (!Number.isFinite(discYuan) || discYuan <= 0) continue;
      discountCents = yuanToCents(discYuan);
      baseTitle = `京东东券 满${minMatch?.[1] ?? "0"}减${discYuan}`;
    }

    const catMatch = tail.match(/限品类[:：]\s*([^\r\n]{2,40})/);
    const categoryHint = catMatch?.[1]?.trim();

    let scope: Voucher["scope"] = "physical";
    if (categoryHint) {
      if (/家电|数码|电脑|手机/.test(categoryHint)) scope = "appliance";
      else if (/服饰|鞋靴|运动户外/.test(categoryHint)) scope = "category";
    }

    const rangeExp = tail.match(
      /20\d{2}\.\d{1,2}\.\d{1,2}(?:\s+\d{1,2}:\d{2})?\s*-\s*(20\d{2}\.\d{1,2}\.\d{1,2}(?:\s+\d{1,2}:\d{2})?)/,
    );
    const expiresAt = rangeExp?.[1]?.replace(/\./g, "-");

    const stackableWithCrossStore = !/不可与满减\/满折等促销叠加|不可与满减/.test(tail);
    const thresholdUsesPostStore = /京东价满足券门槛可用/.test(tail);
    const stackableWithMember = !/不可与PLUS|超级补贴/.test(tail);

    const name = categoryHint ? `${baseTitle}（${categoryHint}）` : baseTitle;
    const key = `jd:${scope}:${minSpendCents}:${discountCents}:${discountRate ?? ""}:${categoryHint ?? ""}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.quantity = Math.min(10, existing.quantity + 1);
    } else {
      byKey.set(key, {
        id: `jd_${scope}_${minSpendCents}_${discountRate ? Math.round(discountRate * 100) + "pct" : discountCents}_${byKey.size + 1}`,
        name,
        platform: "jd",
        minSpendCents,
        discountCents,
        discountRate,
        maxDiscountCents,
        scope,
        categoryHint,
        thresholdUsesPostStore,
        stackableWithMember,
        stackableWithCrossStore,
        partialRefundReturnsVoucher: false,
        expiresAt,
        quantity: 1,
        enabled: true,
      });
    }
  }

  return Array.from(byKey.values());
}

async function capturePageText(page: Page): Promise<string> {
  return page
    .evaluate(() => document.body?.innerText || "")
    .catch(() => "");
}

export async function syncAccountViaCdp(
  client: ShoppingCdpClient,
  platform: Platform,
): Promise<SyncAccountResult> {
  return client.withBrowserContext(async (context) => {
    const rawNotes: string[] = [];

    if (platform === "taobao" || platform === "tmall") {
      const { page, created } = await client.findOrOpenTab(
        context,
        /i\.taobao\.com\/my_itaobao\/coupon/i,
      );
      try {
        const risk1 = await client.safeNavigateAndCheck(
          page,
          "https://i.taobao.com/my_itaobao/coupon",
          2000,
        );
        if (risk1.blocked) {
          return {
            status: "NEED_HUMAN",
            platform: "taobao",
            humanActionRequired: risk1.reason,
            rawNotes,
          };
        }
        const couponTabText = await capturePageText(page);
        // Fast switch to visible "红包" tab on i.taobao.com/my_itaobao/coupon (strict 2.5s timeout prevents 30s hangs)
        let redPacketTabText = "";
        try {
          const hbTab = page.locator("text=红包").locator("visible=true").first();
          if (await hbTab.isVisible({ timeout: 2000 }).catch(() => false)) {
            await hbTab.click({ timeout: 2500 });
            await page.waitForTimeout(1200);
            const expandBtn = page.locator("text=展开全部").locator("visible=true").first();
            if (await expandBtn.isVisible({ timeout: 800 }).catch(() => false)) {
              await expandBtn.click({ timeout: 1500 }).catch(() => {});
              await page.waitForTimeout(500);
            }
            redPacketTabText = await capturePageText(page);
          }
        } catch {
          // Non-fatal if tab layout differs
        }

        const vouchers = [
          ...parseVouchersFromText(redPacketTabText, "taobao"),
          ...parseVouchersFromText(couponTabText, "taobao"),
        ].filter((v, idx, arr) => arr.findIndex((x) => x.id === v.id) === idx);

        // Also inspect cart for live campaign banner & real cart items
        const cartTab = await client.findOrOpenTab(context, /cart\.taobao\.com/i);
        let cartItems: CheckoutItemInput[] = [];
        let campaignName: string | undefined;
        let is88Vip = /88VIP/i.test(`${couponTabText}\n${redPacketTabText}`);

        try {
          const risk2 = await client.safeNavigateAndCheck(
            cartTab.page,
            "https://cart.taobao.com/cart.htm",
            2200,
          );
          if (risk2.blocked) {
            rawNotes.push(`购物车触发验证，仅同步卡券包：${risk2.reason}`);
          } else {
            const cartText = await capturePageText(cartTab.page);
            if (/88VIP/i.test(cartText)) is88Vip = true;
            const campMatch = cartText.match(/(双旦礼遇季|年货节|618|双11|38焕新周|秋冬新势力周)/);
            campaignName = campMatch?.[1];

            // Extract deduplicated cart items anchored on unique item.htm links (handles spaced decimals like "￥ 346 . 05")
            const extractedCart = await cartTab.page
              .evaluate(() => {
                const links = Array.from(
                  document.querySelectorAll('a[href*="item.htm"]'),
                ) as HTMLAnchorElement[];
                const seen = new Set<string>();
                const items: Array<{
                  title: string;
                  href: string;
                  sku: string;
                  observedPrice: string;
                  listedPrice: string;
                  tags: string[];
                }> = [];

                for (const a of links) {
                  const href = (a.href || "").split("&")[0] || "";
                  if (!href || seen.has(href)) continue;
                  const title = (a.innerText || a.getAttribute("title") || "").trim();
                  if (title.length < 6) continue;
                  seen.add(href);

                  let box: HTMLElement | null = a;
                  for (let d = 0; d < 7 && box?.parentElement; d++) {
                    const t = box.innerText || "";
                    if (/[¥￥]\s*\d+/.test(t) && t.length > title.length + 10) break;
                    box = box.parentElement;
                  }
                  const text = (box?.innerText || "").replace(/\s+/g, " ");
                  const cleanedText = text.replace(
                    /距加入降\s*[¥￥]\s*\d+(?:\s*\.\s*\d{1,2})?/g,
                    "",
                  );
                  const cleanPrices = Array.from(
                    cleanedText.matchAll(/[¥￥]\s*(\d+(?:\s*\.\s*\d{1,2})?)/g),
                  )
                    .map((m) => (m[1] || "0").replace(/\s+/g, ""))
                    .map((s) => ({ str: s, num: Number(s) }))
                    .filter((p) => Number.isFinite(p.num) && p.num > 0);
                  if (cleanPrices.length === 0) continue;

                  const observedPrice = cleanPrices[0]!.str;
                  const listedPrice =
                    cleanPrices.length > 1
                      ? cleanPrices[cleanPrices.length - 1]!.str
                      : observedPrice;

                  const skuMatch = text.match(
                    /((?:尺码|颜色分类|净含量|存储容量|大小|尺寸)[:：][^¥￥]{2,60})/,
                  );
                  const tags: string[] = [];
                  for (const tag of [
                    "官方立减",
                    "88VIP",
                    "消费券",
                    "首单礼金",
                    "礼金直降",
                    "淘金币",
                    "假一赔四",
                    "大促价保",
                    "88VIP退货包运费",
                  ]) {
                    if (text.includes(tag)) tags.push(tag);
                  }

                  items.push({
                    title: title.slice(0, 120),
                    href,
                    sku: skuMatch?.[1]?.trim() || "",
                    observedPrice,
                    listedPrice,
                    tags,
                  });
                  if (items.length >= 20) break;
                }
                return items;
              })
              .catch(() => []);

            cartItems = extractedCart.map((c, idx) => {
              const listedCents = yuanToCents(c.listedPrice);
              const obsCents = yuanToCents(c.observedPrice);
              return {
                id: `tb_cart_${idx + 1}`,
                title: c.title,
                platform: "tmall" as const,
                shopName: "淘宝/天猫店铺",
                sku: c.sku || undefined,
                qty: 1,
                listedPriceCents: Math.max(listedCents, obsCents),
                storeDiscountCents: Math.max(0, listedCents - obsCents),
                officialInstantOffCents: 0,
                storeCouponCents: 0,
                storeCouponMinSpendCents: 0,
                memberDiscountEligible: c.tags.includes("88VIP"),
                cashSubsidyCents: 0,
                coinDiscountCents: 0,
                voucherEligible: c.tags.includes("消费券"),
                voucherScope: "physical" as const,
                crossStoreEligible: false,
                shippingCents: 0,
                observedTotalCents: obsCents,
                returnUncertain: false,
                isFiller: false,
              };
            });
          }
        } finally {
          if (cartTab.created) {
            await cartTab.page.close().catch(() => {});
          }
        }

        const wallet = WalletSnapshotSchema.parse({
          platform: "taobao",
          campaignName,
          membership: is88Vip ? "88vip" : "none",
          memberDiscountRate: is88Vip ? 0.95 : 1,
          hasReturnFreight: is88Vip,
          vouchers,
          crossStorePromos: [],
          notes: rawNotes,
          syncedAt: new Date().toISOString(),
        });

        return {
          status: "OK",
          platform: "taobao",
          wallet,
          cartItems,
          rawNotes: [
            ...rawNotes,
            `解析到 ${vouchers.length} 张可用券，${cartItems.length} 件购物车商品。`,
          ],
        };
      } finally {
        if (created) {
          await page.close().catch(() => {});
        }
      }
    }

    // JD account sync: inspect home.jd.com (PLUS status + 京豆) & quan.jd.com (vouchers)
    let isPlus = false;
    let coinBalanceCents = 0;

    const homeTab = await client.findOrOpenTab(context, /home\.jd\.com/i);
    try {
      const riskHome = await client.safeNavigateAndCheck(
        homeTab.page,
        "https://home.jd.com/",
        2000,
      );
      if (riskHome.blocked) {
        return {
          status: "NEED_HUMAN",
          platform: "jd",
          humanActionRequired: riskHome.reason,
          rawNotes,
        };
      }
      const homeText = await capturePageText(homeTab.page);
      if (/PLUS会员|PLUS到手价|尊贵会员身份/.test(homeText)) {
        isPlus = true;
      }
      // 1000 京豆 = ¥1 = 100 cents => 10 京豆 = 1 cent
      const beanMatch = homeText.match(/(\d{1,7})\s*(?:\r?\n\s*赚更多\s*)?\r?\n\s*京豆/);
      if (beanMatch?.[1]) {
        const beans = Number(beanMatch[1]);
        if (Number.isFinite(beans) && beans > 0) {
          coinBalanceCents = Math.floor(beans / 10);
          rawNotes.push(`京豆余额 ${beans}（约可抵 ¥${(coinBalanceCents / 100).toFixed(2)}）`);
        }
      }
    } finally {
      if (homeTab.created) {
        await homeTab.page.close().catch(() => {});
      }
    }

    const { page, created } = await client.findOrOpenTab(context, /quan\.jd\.com/i);
    try {
      const risk = await client.safeNavigateAndCheck(
        page,
        "https://quan.jd.com/user_quan.action",
        2000,
      );
      if (risk.blocked) {
        return {
          status: "NEED_HUMAN",
          platform: "jd",
          humanActionRequired: risk.reason,
          rawNotes,
        };
      }
      const text = await capturePageText(page);
      const vouchers = parseJdVouchersFromText(text);

      // Also extract live JD cart items
      let jdCartItems: CheckoutItemInput[] = [];
      const jdCartTab = await client.findOrOpenTab(context, /cart\.jd\.com/i);
      try {
        const riskCart = await client.safeNavigateAndCheck(
          jdCartTab.page,
          "https://cart.jd.com/cart_index",
          2000,
        );
        if (!riskCart.blocked) {
          const rawJdCart = await jdCartTab.page
            .evaluate(() => {
              const items: Array<{
                title: string;
                shopName: string;
                obsPrice: string;
                listedPrice: string;
                tags: string[];
              }> = [];
              const blocks = Array.from(
                document.querySelectorAll('[class*="goods"], [class*="item-single"], .item-item'),
              ) as HTMLElement[];
              const seenTitles = new Set<string>();
              for (const el of blocks) {
                const txt = (el.innerText || "").trim();
                if (txt.length < 25 || txt.length > 700) continue;
                if (/商品已下架|商品补货中|猜你喜欢/.test(txt)) continue;
                const prices = Array.from(
                  txt.matchAll(/[¥￥]\s*(\d+(?:\s*\.\s*\d{1,2})?)/g),
                )
                  .map((m) => (m[1] || "0").replace(/\s+/g, ""))
                  .filter((p) => Number(p) > 0);
                if (prices.length === 0) continue;
                const lines = txt
                  .split(/\r?\n/)
                  .map((l) => l.trim())
                  .filter(Boolean);
                const title =
                  lines.find(
                    (l) =>
                      l.length >= 10 &&
                      !/^[¥￥\d.\s]+$/.test(l) &&
                      !/已享|7天价保|移入收藏|删除|获取AI搭配|可选择增值服务/.test(l),
                  ) || "";
                if (!title || seenTitles.has(title)) continue;
                seenTitles.add(title);
                const shop =
                  lines.find((l) => /旗舰店|自营|专营店|专卖店/.test(l) && l !== title) ||
                  "京东店铺";
                const tags: string[] = [];
                if (/PLUS/.test(txt)) tags.push("PLUS");
                if (/自营/.test(txt)) tags.push("京东自营");
                if (/满\d+/.test(txt)) tags.push("满减");
                items.push({
                  title: title.slice(0, 120),
                  shopName: shop.slice(0, 60),
                  obsPrice: prices[0]!,
                  listedPrice: prices.length > 1 ? prices[1]! : prices[0]!,
                  tags,
                });
                if (items.length >= 15) break;
              }
              return items;
            })
            .catch(() => []);

          jdCartItems = rawJdCart.map((c, idx) => {
            const listedCents = yuanToCents(c.listedPrice);
            const obsCents = yuanToCents(c.obsPrice);
            return {
              id: `jd_cart_${idx + 1}`,
              title: c.title,
              platform: "jd" as const,
              shopName: c.shopName,
              qty: 1,
              listedPriceCents: Math.max(listedCents, obsCents),
              storeDiscountCents: Math.max(0, listedCents - obsCents),
              officialInstantOffCents: 0,
              storeCouponCents: 0,
              storeCouponMinSpendCents: 0,
              memberDiscountEligible: isPlus && (c.tags.includes("PLUS") || c.tags.includes("京东自营")),
              cashSubsidyCents: 0,
              coinDiscountCents: 0,
              voucherEligible: true,
              voucherScope: "physical" as const,
              crossStoreEligible: c.tags.includes("满减"),
              shippingCents: 0,
              observedTotalCents: obsCents,
              returnUncertain: false,
              isFiller: false,
            };
          });
        }
      } finally {
        if (jdCartTab.created) {
          await jdCartTab.page.close().catch(() => {});
        }
      }

      const wallet = WalletSnapshotSchema.parse({
        platform: "jd",
        membership: isPlus ? "jd_plus" : "none",
        memberDiscountRate: isPlus ? 0.95 : 1,
        hasReturnFreight: isPlus,
        coinBalanceCents,
        vouchers,
        crossStorePromos: [],
        notes: rawNotes,
        syncedAt: new Date().toISOString(),
      });
      return {
        status: "OK",
        platform: "jd",
        wallet,
        cartItems: jdCartItems,
        rawNotes: [
          ...rawNotes,
          `京东同步完成：PLUS=${isPlus ? "已开通" : "未开通"}，解析到 ${vouchers.length} 类可用东券，${jdCartItems.length} 件购物车商品。`,
        ],
      };
    } finally {
      if (created) {
        await page.close().catch(() => {});
      }
    }
  });
}

export interface SearchFunnelParams {
  platform: "taobao" | "tmall" | "jd";
  query: string;
  minPriceCents?: number;
  maxPriceCents?: number;
  bannedKeywords?: string[];
  minTrustTier?: TrustTier;
  maxResults?: number;
}

export async function searchFunnelViaCdp(
  client: ShoppingCdpClient,
  params: SearchFunnelParams,
): Promise<SearchFunnelResult> {
  client.budget.consumeSearch();

  const searchUrl =
    params.platform === "jd"
      ? `https://search.jd.com/Search?keyword=${encodeURIComponent(params.query)}&enc=utf-8`
      : `https://s.taobao.com/search?q=${encodeURIComponent(params.query)}${params.platform === "tmall" ? "&tab=mall" : ""}`;

  return client.withBrowserContext(async (context) => {
    const page = await context.newPage();
    try {
      const risk = await client.safeNavigateAndCheck(page, searchUrl, 2400);
      if (risk.blocked) {
        return {
          status: "NEED_HUMAN",
          platform: params.platform,
          query: params.query,
          humanActionRequired: risk.reason,
          totalScraped: 0,
          filteredOutCount: 0,
          filteredSummary: {},
          shortlist: [],
        };
      }

      await client.humanScroll(page, 2);

      const rawCards = await page
        .evaluate((plat) => {
          const out: Array<{
            title: string;
            priceText: string;
            shopName: string;
            badges: string[];
            salesText: string;
            url: string;
            imageUrl: string;
          }> = [];
          const seenKey = new Set<string>();

          const extractBadges = (text: string): string[] => {
            const badges: string[] = [];
            for (const b of [
              "官方旗舰店",
              "京东自营",
              "自营",
              "PLUS95折",
              "PLUS到手价",
              "天猫",
              "官方立减",
              "88VIP",
              "假一赔四",
              "退货宝",
              "百亿补贴",
            ]) {
              if (text.includes(b)) badges.push(b);
            }
            return badges;
          };

          if (plat === "jd") {
            // 2026 JD search renders cards with [data-sku] (no literal item.jd.com <a> tags)
            const skuCards = Array.from(document.querySelectorAll("[data-sku]")) as HTMLElement[];
            for (const card of skuCards) {
              const sku = (card.getAttribute("data-sku") || "").trim();
              if (!/^\d{5,}$/.test(sku) || seenKey.has(sku)) continue;
              const text = (card.innerText || "").trim();
              if (text.length < 15) continue;

              const priceMatch = text.match(/[¥￥]\s*(\d+(?:\s*\.\s*\d{1,2})?)/);
              if (!priceMatch) continue;
              const priceText = (priceMatch[1] || "0").replace(/\s+/g, "");

              const lines = text
                .split(/\r?\n/)
                .map((l) => l.trim())
                .filter(Boolean);
              const title =
                lines.find(
                  (l) =>
                    l.length >= 10 &&
                    !/^(广告|自营|京东物流|PLUS到手价|PLUS95折|包邮)$/.test(l) &&
                    !/^[¥￥\d.\s]+$/.test(l) &&
                    !/^\|/.test(l),
                ) || "";
              if (!title) continue;

              // Shop name on JD cards is typically the last meaningful line containing 店/自营/旗舰/专营/官方
              const revLines = [...lines].reverse();
              const shopName =
                revLines.find(
                  (l) =>
                    l !== title &&
                    /(自营|旗舰店|专营店|专卖店|官方店|超市|严选|商城|店)$/.test(l) &&
                    !/官方立减|好评|种草|已售/.test(l),
                ) || "未知店铺";
              const salesText =
                lines.find((l) => /(已售|评价|好评|人种草)/.test(l)) || "";
              const img = card.querySelector("img");
              const imageUrl =
                (img as HTMLImageElement | null)?.currentSrc ||
                (img as HTMLImageElement | null)?.src ||
                img?.getAttribute("data-lazy-img") ||
                "";

              seenKey.add(sku);
              out.push({
                title: title.slice(0, 120),
                priceText,
                shopName: shopName.slice(0, 60),
                badges: extractBadges(text),
                salesText,
                url: `https://item.jd.com/${sku}.html`,
                imageUrl,
              });
              if (out.length >= 24) break;
            }
            return out;
          }

          // 2026 Taobao/Tmall search renders doubleCard containers + dedicated shopName elements
          const cardEls = Array.from(
            document.querySelectorAll(
              '[class*="doubleCardWrapper"], [class*="doubleCard--"], a[href*="item.htm"]',
            ),
          ) as HTMLElement[];

          for (const card of cardEls) {
            const anchor =
              card.tagName === "A"
                ? (card as HTMLAnchorElement)
                : (card.querySelector('a[href*="item.htm"], a[href*="detail.tmall"], a[href*="simba"]') as HTMLAnchorElement | null);
            const rawHref = anchor?.href || "";
            if (!rawHref) continue;

            // Normalize item URL when possible; keep unique key by item id or href prefix
            const idMatch = rawHref.match(/[?&]id=(\d{6,})/);
            const cleanUrl = idMatch
              ? `${rawHref.includes("tmall") ? "https://detail.tmall.com/item.htm" : "https://item.taobao.com/item.htm"}?id=${idMatch[1]}`
              : rawHref.split("#")[0] || rawHref;
            const dedupeKey = idMatch ? idMatch[1]! : cleanUrl.slice(0, 90);
            if (seenKey.has(dedupeKey)) continue;

            const text = (card.innerText || "").trim();
            if (text.length < 15) continue;

            // Match spaced Taobao decimals like "¥ 42 .2" or "¥ 23 .37"
            const priceMatch = text.match(/[¥￥]\s*(\d+(?:\s*\.\s*\d{1,2})?)/);
            if (!priceMatch) continue;
            const priceText = (priceMatch[1] || "0").replace(/\s+/g, "");

            const lines = text
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter(Boolean);
            const title =
              lines.find(
                (l) =>
                  l.length >= 10 &&
                  !/^[¥￥\d.+\s万+人付款评价]+$/.test(l) &&
                  !/^(官方立减|百亿补贴|包邮|退货宝|满\d+减\d+|热销爆款)/.test(l),
              ) || "";
            if (!title) continue;

            // Prefer dedicated shopName element; strip badges like "回头客10万", "6年老店", "天猫" (with or without space)
            const shopEl = card.querySelector('[class*="shopName"], [class*="ShopName"]');
            let shopName = (shopEl?.textContent || "").trim();
            if (shopName) {
              shopName = shopName
                .replace(/^(?:回头客[\d.]+[万千百+]*|\d+年老店|天猫|淘宝|企|金牌卖家|老店)\s*/g, "")
                .trim();
            } else {
              shopName =
                [...lines]
                  .reverse()
                  .find(
                    (l) =>
                      l !== title &&
                      /(旗舰店|专卖店|专营店|官方店|工作室|制衣|服饰|男装|鞋靴|店)$/.test(l) &&
                      !/官方立减|满\d+减\d+/.test(l),
                  ) || "未知店铺";
            }

            const salesText =
              lines.find((l) => /\d+.*(人付款|已售|评价|人逛过)/.test(l)) || "";
            const img = card.querySelector("img");
            const imageUrl =
              (img as HTMLImageElement | null)?.currentSrc ||
              (img as HTMLImageElement | null)?.src ||
              "";

            seenKey.add(dedupeKey);
            out.push({
              title: title.slice(0, 120),
              priceText,
              shopName: shopName.slice(0, 60),
              badges: extractBadges(text),
              salesText,
              url: cleanUrl,
              imageUrl,
            });
            if (out.length >= 24) break;
          }
          return out;
        }, params.platform)
        .catch(() => []);

      const filteredSummary: Record<string, number> = {};
      const bump = (reason: string) => {
        filteredSummary[reason] = (filteredSummary[reason] ?? 0) + 1;
      };

      const maxTrustNum = params.minTrustTier ? TRUST_ORDER[params.minTrustTier] : 4;
      const kept: SearchCardCandidate[] = [];

      for (const c of rawCards) {
        const priceCents = yuanToCents(c.priceText);
        if (params.minPriceCents && priceCents < params.minPriceCents) {
          bump("below_min_price");
          continue;
        }
        if (params.maxPriceCents && priceCents > params.maxPriceCents) {
          bump("above_max_price");
          continue;
        }
        const banned = params.bannedKeywords?.find((kw) => kw && c.title.includes(kw));
        if (banned) {
          bump(`banned_keyword:${banned}`);
          continue;
        }
        const { tier } = classifyStoreTrust(c.shopName, c.badges, params.platform);
        if (TRUST_ORDER[tier] > maxTrustNum) {
          bump(`below_trust_tier:${tier}`);
          continue;
        }
        kept.push({
          rank: 0,
          title: c.title,
          priceCents,
          priceText: `¥${(priceCents / 100).toFixed(2)}`,
          shopName: c.shopName,
          trustTier: tier,
          badges: c.badges,
          salesText: c.salesText || undefined,
          url: c.url,
          imageUrl: c.imageUrl || undefined,
        });
      }

      kept.sort((a, b) => {
        if (TRUST_ORDER[a.trustTier] !== TRUST_ORDER[b.trustTier]) {
          return TRUST_ORDER[a.trustTier] - TRUST_ORDER[b.trustTier];
        }
        return a.priceCents - b.priceCents;
      });

      const limit = Math.min(params.maxResults ?? 8, 12);
      const shortlist = kept.slice(0, limit).map((item, idx) => ({
        ...item,
        rank: idx + 1,
      }));

      return {
        status: "OK",
        platform: params.platform,
        query: params.query,
        totalScraped: rawCards.length,
        filteredOutCount: rawCards.length - kept.length,
        filteredSummary,
        shortlist,
      };
    } finally {
      await page.close().catch(() => {});
    }
  });
}

export interface InspectItemParams {
  url: string;
  itemId?: string;
  evidenceRootDir: string;
  captureScreenshot?: boolean;
}

export async function inspectItemViaCdp(
  client: ShoppingCdpClient,
  params: InspectItemParams,
): Promise<InspectItemResult> {
  client.budget.consumeDetailPage();

  const platform: Platform = /tmall\./i.test(params.url)
    ? "tmall"
    : /taobao\./i.test(params.url)
      ? "taobao"
      : /jd\.com/i.test(params.url)
        ? "jd"
        : "other";

  return client.withBrowserContext(async (context) => {
    const page = await context.newPage();
    try {
      const risk = await client.safeNavigateAndCheck(page, params.url, 2200);
      if (risk.blocked) {
        return {
          status: "NEED_HUMAN",
          platform,
          url: params.url,
          humanActionRequired: risk.reason,
        };
      }

      // Slowly scroll to trigger lazy-loaded detail & size/composition images
      await client.humanScroll(page, 4);

      const postScrollText = await capturePageText(page);
      const postRisk = detectRiskWall(
        page.url(),
        await page.title().catch(() => ""),
        postScrollText.slice(0, 1500),
      );
      if (postRisk.blocked) {
        return {
          status: "NEED_HUMAN",
          platform,
          url: params.url,
          humanActionRequired: postRisk.reason,
        };
      }

      const extracted = await page.evaluate(() => {
        const bodyText = document.body?.innerText || "";
        const h1 =
          document.querySelector("h1")?.textContent?.trim() ||
          document.title.replace(/[-_].*$/, "").trim();

        // 1. Targeted primary price extraction (avoids ¥46 coupon/recommendation noise!)
        const extractMoney = (s: string): number | undefined => {
          const m = s.match(/[¥￥]\s*(\d+(?:\s*\.\s*\d{1,2})?)/);
          if (!m?.[1]) return undefined;
          const n = Number(m[1].replace(/\s+/g, ""));
          return Number.isFinite(n) && n > 0 && n < 200000 ? n : undefined;
        };

        const highlightEl = document.querySelector(
          '[class*="highlightPrice"], .summary-price .p-price, .p-price .price',
        );
        const subPriceEl = document.querySelector(
          '[class*="subPrice"], .summary-price .pricing, .p-price-plus',
        );
        let promoPriceNum = highlightEl ? extractMoney(highlightEl.textContent || "") : undefined;
        let listedPriceNum = subPriceEl ? extractMoney(subPriceEl.textContent || "") : undefined;

        if (!promoPriceNum) {
          const fallbackPrices: number[] = [];
          for (const m of bodyText.slice(0, 1800).matchAll(/[¥￥]\s*(\d+(?:\s*\.\s*\d{1,2})?)/g)) {
            const n = Number((m[1] || "").replace(/\s+/g, ""));
            if (Number.isFinite(n) && n > 0 && n < 200000) fallbackPrices.push(n);
            if (fallbackPrices.length >= 4) break;
          }
          if (fallbackPrices.length > 0) {
            promoPriceNum = fallbackPrices[0];
            listedPriceNum = fallbackPrices[1] ?? fallbackPrices[0];
          }
        }
        if (promoPriceNum && (!listedPriceNum || listedPriceNum < promoPriceNum)) {
          listedPriceNum = promoPriceNum;
        }

        const promoTags: string[] = [];
        for (const tag of [
          "官方立减",
          "跨店满减",
          "88VIP",
          "9.5折",
          "PLUS95折",
          "PLUS到手价",
          "首单礼金",
          "消费券",
          "淘金币",
          "假一赔四",
          "大促价保",
          "88VIP退货包运费",
          "退货宝",
          "京东自营",
          "品牌授权",
          "正品险",
        ]) {
          if (bodyText.includes(tag)) promoTags.push(tag);
        }

        // 2. Clean first-line shop name (strips rating / shipping stats on subsequent lines)
        const shopRaw =
          (document.querySelector(
            '[class*="shopName"], [class*="ShopHeader"], .J-hove-wrap .name a, .shop-name',
          ) as HTMLElement | null)?.innerText || "";
        const shopName =
          shopRaw
            .split(/\r?\n/)
            .map((l) => l.trim())
            .find((l) => l.length >= 2 && !/^\d+(\.\d+)?$/.test(l))
            ?.slice(0, 60) || "";

        // 3. SKU options
        const skuOptions = Array.from(
          document.querySelectorAll('[class*="skuItem"], [class*="valueItem"], .dd .item'),
        )
          .map((el) => (el.textContent || "").replace(/\s+/g, " ").trim())
          .filter((s) => s.length >= 1 && s.length <= 40)
          .filter((v, idx, arr) => arr.indexOf(v) === idx)
          .slice(0, 30);

        // 4. Parameter table: handles BOTH "key: value" single-line AND 2026 Tmall 2-line pairs ("品牌\nBelle/百丽")
        const rawParams: Record<string, string> = {};
        const paramKeys = new Set([
          "品牌",
          "货号",
          "款号",
          "材质成分",
          "面料",
          "成分",
          "鞋面材质",
          "鞋底材质",
          "鞋垫材质",
          "鞋帮高度",
          "版型",
          "衣长",
          "裤长",
          "厚薄",
          "克重",
          "功能",
          "适用季节",
          "适用性别",
          "颜色分类",
          "吊牌价",
        ]);
        const lines = bodyText
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);

        for (let i = 0; i < lines.length; i++) {
          const line = lines[i]!;
          const kv = line.match(
            /^(品牌|货号|款号|材质成分|面料|成分|鞋面材质|鞋底材质|鞋垫材质|鞋帮高度|版型|衣长|裤长|厚薄|克重|功能|适用季节|适用性别|吊牌价)[:：]\s*(.{1,120})$/,
          );
          if (kv && kv[1] && kv[2]) {
            rawParams[kv[1]] = kv[2].trim();
            continue;
          }
          if (paramKeys.has(line)) {
            const prev = lines[i - 1];
            const next = lines[i + 1];
            const nextNext = lines[i + 2];
            // Tmall emphasis highlight cards render VALUE above KEY (e.g. "橡胶\n鞋底材质\n头层猪皮\n鞋垫材质")
            const isInvertedHighlight =
              Boolean(prev) &&
              !paramKeys.has(prev!) &&
              prev!.length <= 24 &&
              !/^(参数信息|尺码信息|图文详情|查看)/.test(prev!) &&
              Boolean(next) &&
              Boolean(nextNext) &&
              paramKeys.has(nextNext!);
            if (isInvertedHighlight && prev) {
              rawParams[line] = prev;
            } else if (
              next &&
              !paramKeys.has(next) &&
              next.length <= 100 &&
              !/^(查看|参数|尺码|图文详情|切换大图模式)/.test(next)
            ) {
              rawParams[line] = next;
            }
          }
        }

        // 5. Extract size-chart text section & buyer review snippets
        const sizeIdx = bodyText.indexOf("尺码信息");
        const sizeChartText =
          sizeIdx >= 0 ? bodyText.slice(sizeIdx, sizeIdx + 600).trim() : undefined;

        const reviewIdx = bodyText.search(/用户评价|宝贝评价|商品评价/);
        const reviewSnippets: string[] = [];
        if (reviewIdx >= 0) {
          const revBlock = bodyText.slice(reviewIdx, reviewIdx + 1200);
          for (const l of revBlock.split(/\r?\n/).map((s) => s.trim())) {
            if (
              l.length >= 12 &&
              l.length <= 200 &&
              !/^(用户评价|宝贝评价|查看全部评价|问大家|更多回答|查看全部问答|20\d{2}-)/.test(l)
            ) {
              reviewSnippets.push(l);
            }
            if (reviewSnippets.length >= 6) break;
          }
        }

        // 6. Collect detail images & buyer-photo images separately
        const detailImages: string[] = [];
        const buyerPhotos: string[] = [];
        const reviewRoot = document.querySelector(
          '[class*="Comments"], [class*="comment"], [class*="Review"], #comment',
        );
        if (reviewRoot) {
          reviewRoot.querySelectorAll("img").forEach((img) => {
            const src = img.currentSrc || img.src || "";
            const rect = img.getBoundingClientRect();
            if (
              /^https?:\/\//i.test(src) &&
              rect.width >= 60 &&
              rect.height >= 60 &&
              !/avatar|head|icon|badge/i.test(src) &&
              !buyerPhotos.includes(src) &&
              buyerPhotos.length < 10
            ) {
              buyerPhotos.push(src);
            }
          });
        }

        for (const img of Array.from(document.querySelectorAll("img"))) {
          const src = img.currentSrc || img.src || "";
          if (!src || !/^https?:\/\//i.test(src) || buyerPhotos.includes(src)) continue;
          const rect = img.getBoundingClientRect();
          if (rect.width >= 300 && rect.height >= 200) {
            if (!detailImages.includes(src)) detailImages.push(src);
          }
          if (detailImages.length >= 16) break;
        }

        return {
          title: h1.slice(0, 160),
          shopName,
          promoPriceNum,
          listedPriceNum,
          promoTags,
          skuOptions,
          rawParams,
          sizeChartText,
          reviewSnippets,
          detailImages,
          buyerPhotos,
          highlights: bodyText.slice(0, 2200),
        };
      });

      const savedEvidenceFiles: string[] = [];
      if (params.captureScreenshot !== false) {
        const safeId = (params.itemId || `item_${Date.now()}`).replace(
          /[^a-zA-Z0-9_-]/g,
          "_",
        );
        const dir = path.join(params.evidenceRootDir, safeId);
        fs.mkdirSync(dir, { recursive: true });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForTimeout(300);
        const topShot = path.join(dir, "top_overview.jpg");
        await page.screenshot({ path: topShot, type: "jpeg", quality: 78 });
        savedEvidenceFiles.push(topShot);
      }

      const promoPriceCents = extracted.promoPriceNum
        ? yuanToCents(extracted.promoPriceNum)
        : undefined;
      const listedPriceCents = extracted.listedPriceNum
        ? yuanToCents(extracted.listedPriceNum)
        : promoPriceCents;

      const resolvedShopName = extracted.shopName || "待核实店铺";
      const { tier: trustTier } = classifyStoreTrust(
        resolvedShopName,
        extracted.promoTags,
        platform,
      );

      return {
        status: "OK",
        platform,
        url: params.url,
        title: extracted.title,
        shopName: resolvedShopName,
        trustTier,
        shopBadges: extracted.promoTags,
        brand: extracted.rawParams["品牌"],
        modelNo: extracted.rawParams["货号"] || extracted.rawParams["款号"],
        listedPriceCents,
        promoPriceCents,
        promoTags: extracted.promoTags,
        skuOptions: extracted.skuOptions,
        rawParams: extracted.rawParams,
        sizeChartText: extracted.sizeChartText,
        reviewSnippets: extracted.reviewSnippets,
        detailImageUrls: extracted.detailImages,
        buyerPhotoUrls: extracted.buyerPhotos,
        savedEvidenceFiles,
        rawTextHighlights: extracted.highlights,
      };
    } finally {
      await page.close().catch(() => {});
    }
  });
}
