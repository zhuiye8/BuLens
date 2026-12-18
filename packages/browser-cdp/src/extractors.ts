import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright-core";
import {
  classifyStoreTrust,
  ImportedBodyProfileSchema,
  WalletSnapshotSchema,
  yuanToCents,
  type CheckoutItemInput,
  type ImportedBodyProfile,
  type Platform,
  type TrustTier,
  type Voucher,
  type WalletSnapshot,
} from "@buylens/core";
import { guessPlatformFromUrl, type ShoppingCdpClient } from "./cdp-client.js";
import { TtlCache } from "./cache.js";
import {
  assertPlatformUrl,
  assertSafeNavigationUrl,
  assertSafePostRedirectPage,
  detectRiskWall,
} from "./safety.js";

const syncCache = new TtlCache<SyncAccountResult>(180_000, 8);
const searchCache = new TtlCache<SearchFunnelResult>(300_000, 32);
const inspectCache = new TtlCache<InspectItemResult>(300_000, 48);

function clientCacheScope(client: ShoppingCdpClient): string {
  return client.cdpUrl || "default";
}

const WINDOWS_RESERVED_BASENAME_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

export function sanitizeEvidenceDirName(rawId?: string): string {
  if (!rawId || !rawId.trim()) {
    return `item_${Date.now()}`;
  }
  const trimmed = rawId.trim();
  const cleaned = trimmed
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 38);
  const hash = crypto.createHash("sha256").update(trimmed).digest("hex").slice(0, 8);
  if (!cleaned || !/[a-zA-Z0-9]/.test(cleaned)) {
    return `item_${hash}`;
  }
  const base = WINDOWS_RESERVED_BASENAME_RE.test(cleaned) ? `item_${cleaned}` : cleaned;
  // Preserve human-readable clean ASCII IDs; disambiguate with hash when characters were stripped/truncated
  if (cleaned !== trimmed) {
    return `${base}_${hash}`;
  }
  return base;
}

async function safeCloseWorkingPage(client: ShoppingCdpClient, page: Page): Promise<void> {
  if (typeof client.closeWorkingPage === "function") {
    await client.closeWorkingPage(page);
  } else {
    await page.close().catch(() => {});
  }
}

async function safeReleasePageForHuman(client: ShoppingCdpClient, page: Page): Promise<void> {
  if (typeof client.releaseWorkingPageForHuman === "function") {
    await client.releaseWorkingPageForHuman(page);
  }
}

export function clearBrowserCaches(): void {
  syncCache.invalidate();
  searchCache.invalidate();
  inspectCache.invalidate();
}

export interface SyncAccountResult {
  status: "OK" | "NEED_HUMAN";
  platform: Platform;
  cached?: boolean;
  elapsedMs?: number;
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
  cached?: boolean;
  elapsedMs?: number;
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
  cached?: boolean;
  elapsedMs?: number;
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
  const byKey = new Map<string, Voucher>();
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
    let isNoThreshold = false;

    // Pattern A: single line "满 X (元)? 减 Y"
    const mDirect = cur.match(/满\s*(\d+(?:\.\d+)?)\s*元?\s*减\s*(\d+(?:\.\d+)?)/);
    // Pattern B: current line is "满 X 元?可用", preceding 1 line holds "¥ Y"
    const mThresh = cur.match(/满\s*(\d+(?:\.\d+)?)\s*元?\s*可用/);
    // Pattern C: unconditional red packet / voucher ("无门槛" + "¥ Y")
    const mNoThresh = /无门槛(?:可用|使用|红包|券)?/.test(cur);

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
    } else if (mNoThresh) {
      minYuan = 0;
      const mAmount = `${prev1} ${cur}`.match(/[¥￥]\s*(\d+(?:\s*\.\s*\d+)?)/);
      if (!mAmount) continue;
      discYuan = Number(mAmount[1]!.replace(/\s+/g, ""));
      cardContext = `${prev2} ${prev1} ${cur} ${next1}`;
      isNoThreshold = true;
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

    const amountDesc = isNoThreshold ? `无门槛减${discYuan}` : `满${minYuan}减${discYuan}`;
    const label = /88VIP/i.test(cardContext)
      ? `88VIP消费券 ${amountDesc}`
      : /百亿补贴/.test(cardContext)
        ? `百亿补贴红包 ${amountDesc}`
        : /PLUS/i.test(cardContext)
          ? `JD PLUS券 ${amountDesc}`
          : scope === "appliance"
            ? `家电数码消费券 ${amountDesc}`
            : scope === "supermarket"
              ? `天猫超市券 ${amountDesc}`
              : scope === "store"
                ? `店铺优惠券 ${amountDesc}`
                : isNoThreshold
                  ? `平台无门槛红包 ¥${discYuan}`
                  : `平台券 ${amountDesc}`;

    const key = `${platform}:${scope}:${minSpendCents}:${discountCents}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.quantity = Math.min(10, existing.quantity + 1);
      if (!existing.expiresAt && expiresAt) {
        existing.expiresAt = expiresAt;
      }
      continue;
    }

    byKey.set(key, {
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

  return Array.from(byKey.values());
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
    if (!rateMatch && fixedMatch?.[2] === "运费券") continue;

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
    const stackableWithMember = !/不可与[^，。\r\n]*(?:PLUS|超级补贴)/i.test(tail);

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
  options: { forceRefresh?: boolean; fastMode?: boolean } = {},
): Promise<SyncAccountResult> {
  const startedAt = Date.now();
  const normPlatform = platform === "tmall" ? "taobao" : platform;
  const cacheKey = `${clientCacheScope(client)}|${normPlatform}`;
  if (!options.forceRefresh) {
    const hit = syncCache.get(cacheKey);
    if (hit) {
      return {
        ...hit.value,
        cached: true,
        elapsedMs: Date.now() - startedAt,
      };
    }
  }

  const fastMode = options.fastMode ?? true;
  let partialBlocked = false;

  const result = await client.withBrowserContext(async (context) => {
    const rawNotes: string[] = [];

    if (normPlatform === "taobao") {
      // Parallelize independent read-only coupon wallet + cart sync using allSettled
      // so both tabs always complete cleanup before releasing the CDP mutex.
      const [couponSettled, cartSettled] = await Promise.allSettled([
        (async () => {
          const { page, created } = await client.findOrOpenTab(
            context,
            /i\.taobao\.com\/my_itaobao\/coupon/i,
          );
          let keepOpenForHuman = false;
          try {
            const risk1 = await client.safeNavigateAndCheck(
              page,
              "https://i.taobao.com/my_itaobao/coupon",
              { readySelector: "text=优惠券", readyTimeoutMs: 3500, settleMs: 250, fastMode },
            );
            if (risk1.blocked) {
              keepOpenForHuman = true;
              await safeReleasePageForHuman(client, page);
              return { blocked: true as const, reason: risk1.reason, couponText: "", redPacketText: "" };
            }
            const couponText = await capturePageText(page);
            let redPacketText = "";
            try {
              const hbTab = page.locator("text=红包").locator("visible=true").first();
              if (await hbTab.isVisible({ timeout: 1500 }).catch(() => false)) {
                await hbTab.click({ timeout: 2000 });
                await page.waitForTimeout(650);
                const expandBtn = page.locator("text=展开全部").locator("visible=true").first();
                if (await expandBtn.isVisible({ timeout: 500 }).catch(() => false)) {
                  await expandBtn.click({ timeout: 1200 }).catch(() => {});
                  await page.waitForTimeout(350);
                }
                redPacketText = await capturePageText(page);
              }
            } catch {
              // Non-fatal
            }
            return { blocked: false as const, couponText, redPacketText };
          } finally {
            if (created && !keepOpenForHuman) await safeCloseWorkingPage(client, page);
          }
        })(),
        (async () => {
          const cartTab = await client.findOrOpenTab(context, /cart\.taobao\.com/i);
          let keepOpenForHuman = false;
          try {
            const risk2 = await client.safeNavigateAndCheck(
              cartTab.page,
              "https://cart.taobao.com/cart.htm",
              { readySelector: 'a[href*="item.htm"]', readyTimeoutMs: 3800, settleMs: 250, fastMode },
            );
            if (risk2.blocked) {
              keepOpenForHuman = true;
              await safeReleasePageForHuman(client, cartTab.page);
              return {
                blocked: true as const,
                reason: risk2.reason,
                cartText: "",
                extractedCart: [] as Array<{
                  title: string;
                  href: string;
                  shopName: string;
                  sku: string;
                  qty: number;
                  observedPrice: string;
                  listedPrice: string;
                  tags: string[];
                }>,
              };
            }
            const cartText = await capturePageText(cartTab.page);
            const extractedCart = await cartTab.page
              .evaluate(() => {
                const links = Array.from(
                  document.querySelectorAll('a[href*="item.htm"]'),
                ) as HTMLAnchorElement[];
                const seen = new Set<string>();
                const items: Array<{
                  title: string;
                  href: string;
                  shopName: string;
                  sku: string;
                  qty: number;
                  observedPrice: string;
                  listedPrice: string;
                  tags: string[];
                }> = [];

                for (const a of links) {
                  const rawHref = a.href || "";
                  if (!rawHref) continue;
                  const idMatch = rawHref.match(/[?&]id=(\d{6,})/);
                  const canonHref = idMatch
                    ? `${rawHref.includes("tmall") ? "https://detail.tmall.com/item.htm" : "https://item.taobao.com/item.htm"}?id=${idMatch[1]}`
                    : rawHref.split("#")[0] || "";
                  if (!canonHref) continue;

                  const title = (a.innerText || a.getAttribute("title") || "").trim();
                  if (title.length < 6) continue;

                  let box: HTMLElement | null = a;
                  for (let d = 0; d < 7 && box?.parentElement; d++) {
                    const t = box.innerText || "";
                    if (/[¥￥]\s*\d+/.test(t) && t.length > title.length + 10) break;
                    box = box.parentElement;
                  }
                  const text = (box?.innerText || "").replace(/\s+/g, " ");
                  const skuMatch = text.match(
                    /((?:尺码|颜色分类|净含量|存储容量|大小|尺寸)[:：][^¥￥]{2,60})/,
                  );
                  const sku = skuMatch?.[1]?.trim() || "";
                  const dedupeKey = `${canonHref}|${sku}`;
                  if (seen.has(dedupeKey)) continue;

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

                  // Extract quantity from input inside the cart row when available
                  let qty = 1;
                  const qtyInput = box?.querySelector(
                    'input[type="text"], input[type="number"], input[class*="amount"], input[class*="count"]',
                  ) as HTMLInputElement | null;
                  if (qtyInput?.value) {
                    const parsedQty = Number.parseInt(qtyInput.value.trim(), 10);
                    if (Number.isFinite(parsedQty) && parsedQty >= 1 && parsedQty <= 99) {
                      qty = parsedQty;
                    }
                  }

                  // Avoid mixing subtotal when qty > 1: use min/max from the first two unit-price candidates
                  const unitPricePool = qty > 1 ? cleanPrices.slice(0, 2) : cleanPrices;
                  const minPriceObj = unitPricePool.reduce((acc, p) => (p.num < acc.num ? p : acc));
                  const maxPriceObj = unitPricePool.reduce((acc, p) => (p.num > acc.num ? p : acc));
                  const observedPrice = minPriceObj.str;
                  const listedPrice = maxPriceObj.str;

                  // Walk up to find enclosing shop header/name
                  let shopName = "";
                  let groupEl: HTMLElement | null = box?.parentElement ?? null;
                  for (let d = 0; d < 6 && groupEl; d++) {
                    const shopEl = groupEl.querySelector(
                      '[class*="shopName"], [class*="ShopName"], [class*="storeName"], a[href*="store.taobao.com"], a[href*="shop"]',
                    );
                    const candidateShop = (shopEl?.textContent || "").replace(/\s+/g, " ").trim();
                    if (candidateShop.length >= 2 && candidateShop.length <= 50 && candidateShop !== title) {
                      shopName = candidateShop;
                      break;
                    }
                    groupEl = groupEl.parentElement;
                  }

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

                  seen.add(dedupeKey);
                  items.push({
                    title: title.slice(0, 120),
                    href: canonHref,
                    shopName: shopName || "淘宝/天猫店铺",
                    sku,
                    qty,
                    observedPrice,
                    listedPrice,
                    tags,
                  });
                  if (items.length >= 20) break;
                }
                return items;
              })
              .catch(() => []);
            return { blocked: false as const, cartText, extractedCart };
          } finally {
            if (cartTab.created && !keepOpenForHuman) await safeCloseWorkingPage(client, cartTab.page);
          }
        })(),
      ]);

      if (couponSettled.status === "rejected") throw couponSettled.reason;
      if (cartSettled.status === "rejected") throw cartSettled.reason;
      const couponRes = couponSettled.value;
      const cartRes = cartSettled.value;

      if (couponRes.blocked) {
        return {
          status: "NEED_HUMAN" as const,
          platform: "taobao" as const,
          humanActionRequired: couponRes.reason,
          rawNotes,
        };
      }

      // Merge vouchers across redPacket + coupon tabs without double-counting overlapping IDs,
      // while preserving genuine within-tab duplicate counts.
      const mergedVouchers = new Map<string, Voucher>();
      for (const v of [
        ...parseVouchersFromText(couponRes.redPacketText, "taobao"),
        ...parseVouchersFromText(couponRes.couponText, "taobao"),
      ]) {
        const existing = mergedVouchers.get(v.id);
        if (!existing) {
          mergedVouchers.set(v.id, v);
        } else {
          existing.quantity = Math.max(existing.quantity, v.quantity);
          if (!existing.expiresAt && v.expiresAt) existing.expiresAt = v.expiresAt;
        }
      }
      const vouchers = Array.from(mergedVouchers.values());

      if (cartRes.blocked) {
        partialBlocked = true;
        rawNotes.push(`购物车触发验证，仅同步卡券包（未写入缓存，验证后可重新同步）：${cartRes.reason}`);
      }

      const is88Vip = /88VIP/i.test(
        `${couponRes.couponText}\n${couponRes.redPacketText}\n${cartRes.cartText}`,
      );
      const campMatch = cartRes.cartText.match(
        /(双旦礼遇季|年货节|618|双11|38焕新周|秋冬新势力周)/,
      );
      const campaignName = campMatch?.[1];

      const cartItems: CheckoutItemInput[] = cartRes.extractedCart.map((c, idx) => {
        const listedCents = yuanToCents(c.listedPrice);
        const obsCents = yuanToCents(c.observedPrice);
        const detectedPlat = guessPlatformFromUrl(c.href);
        const itemPlatform: Platform =
          detectedPlat === "taobao" || detectedPlat === "tmall" ? detectedPlat : "tmall";
        return {
          id: `tb_cart_${idx + 1}`,
          title: c.title,
          platform: itemPlatform,
          shopName: c.shopName || "淘宝/天猫店铺",
          sku: c.sku || undefined,
          qty: c.qty,
          listedPriceCents: Math.max(listedCents, obsCents),
          storeDiscountCents: Math.max(0, listedCents - obsCents) * c.qty,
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
          observedTotalCents: obsCents * c.qty,
          returnUncertain: false,
          isFiller: false,
        };
      });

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
        status: "OK" as const,
        platform: "taobao" as const,
        wallet,
        cartItems,
        rawNotes: [
          ...rawNotes,
          `解析到 ${vouchers.length} 类可用券，${cartItems.length} 件购物车商品。`,
        ],
      };
    }

    // JD account sync: parallelize home + quan with allSettled so mutex is never released while a tab is in-flight
    const [homeSettled, quanSettled] = await Promise.allSettled([
      (async () => {
        const homeTab = await client.findOrOpenTab(context, /home\.jd\.com/i);
        let keepOpenForHuman = false;
        try {
          const riskHome = await client.safeNavigateAndCheck(
            homeTab.page,
            "https://home.jd.com/",
            { readySelector: "text=京豆", readyTimeoutMs: 3500, settleMs: 200, fastMode },
          );
          if (riskHome.blocked) {
            keepOpenForHuman = true;
            await safeReleasePageForHuman(client, homeTab.page);
            return { blocked: true as const, reason: riskHome.reason, text: "" };
          }
          return { blocked: false as const, text: await capturePageText(homeTab.page) };
        } finally {
          if (homeTab.created && !keepOpenForHuman) await safeCloseWorkingPage(client, homeTab.page);
        }
      })(),
      (async () => {
        const { page, created } = await client.findOrOpenTab(context, /quan\.jd\.com/i);
        let keepOpenForHuman = false;
        try {
          const risk = await client.safeNavigateAndCheck(
            page,
            "https://quan.jd.com/user_quan.action",
            { readySelector: "text=立即使用", readyTimeoutMs: 3500, settleMs: 200, fastMode },
          );
          if (risk.blocked) {
            keepOpenForHuman = true;
            await safeReleasePageForHuman(client, page);
            return { blocked: true as const, reason: risk.reason, text: "" };
          }
          return { blocked: false as const, text: await capturePageText(page) };
        } finally {
          if (created && !keepOpenForHuman) await safeCloseWorkingPage(client, page);
        }
      })(),
    ]);

    if (homeSettled.status === "rejected") throw homeSettled.reason;
    if (quanSettled.status === "rejected") throw quanSettled.reason;
    const homeRes = homeSettled.value;
    const quanRes = quanSettled.value;

    if (homeRes.blocked) {
      return {
        status: "NEED_HUMAN" as const,
        platform: "jd" as const,
        humanActionRequired: homeRes.reason,
        rawNotes,
      };
    }
    if (quanRes.blocked) {
      return {
        status: "NEED_HUMAN" as const,
        platform: "jd" as const,
        humanActionRequired: quanRes.reason,
        rawNotes,
      };
    }

    // Avoid false positives on non-PLUS upsell banners ("开通PLUS会员" / "成为PLUS")
    const cleanedHome = homeRes.text.replace(
      /(?:立即|免费|去)?(?:开通|成为|升级|加入)\s*PLUS(?:会员)?/gi,
      "",
    );
    const hasUpsellCta = /(?:立即|免费|去)?(?:开通|成为)\s*PLUS/i.test(homeRes.text);
    const isPlus =
      /尊贵会员身份|PLUS会员\s*(?:到期|有效期|已省|专享权益)|已开通\s*PLUS/i.test(cleanedHome) ||
      (!hasUpsellCta && /PLUS会员/.test(cleanedHome));
    let coinBalanceCents = 0;
    const beanMatch = homeRes.text.match(/(\d{1,7})\s*(?:\r?\n\s*赚更多\s*)?\r?\n\s*京豆/);
    if (beanMatch?.[1]) {
      const beans = Number(beanMatch[1]);
      if (Number.isFinite(beans) && beans > 0) {
        coinBalanceCents = Math.floor(beans / 10);
        rawNotes.push(`京豆余额 ${beans}（约可抵 ¥${(coinBalanceCents / 100).toFixed(2)}）`);
      }
    }

    const vouchers = parseJdVouchersFromText(quanRes.text);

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
      status: "OK" as const,
      platform: "jd" as const,
      wallet,
      cartItems: [],
      rawNotes: [
        ...rawNotes,
        `京东同步完成：PLUS=${isPlus ? "已开通" : "未开通"}，解析到 ${vouchers.length} 类可用东券（京东购物车暂未自动同步）。`,
      ],
    };
  });

  const finalRes: SyncAccountResult = {
    ...result,
    cached: false,
    elapsedMs: Date.now() - startedAt,
  };
  if (finalRes.status === "OK" && !partialBlocked) {
    syncCache.set(cacheKey, finalRes);
  }
  return finalRes;
}

export interface SearchFunnelParams {
  platform: "taobao" | "tmall" | "jd";
  query: string;
  minPriceCents?: number;
  maxPriceCents?: number;
  bannedKeywords?: string[];
  minTrustTier?: TrustTier;
  maxResults?: number;
  forceRefresh?: boolean;
  fastMode?: boolean;
}

export async function searchFunnelViaCdp(
  client: ShoppingCdpClient,
  params: SearchFunnelParams,
): Promise<SearchFunnelResult> {
  const startedAt = Date.now();
  const normalizedBanned = params.bannedKeywords
    ? [...new Set(params.bannedKeywords.map((k) => k.trim().toLowerCase()).filter(Boolean))].sort()
    : undefined;
  const cacheKey = JSON.stringify({
    cdp: clientCacheScope(client),
    p: params.platform,
    q: params.query.trim(),
    min: params.minPriceCents,
    max: params.maxPriceCents,
    ban: normalizedBanned,
    tier: params.minTrustTier,
    lim: params.maxResults,
  });

  if (!params.forceRefresh) {
    const hit = searchCache.get(cacheKey);
    if (hit) {
      return {
        ...hit.value,
        cached: true,
        elapsedMs: Date.now() - startedAt,
      };
    }
  }

  client.budget.assertCanSearch();
  const fastMode = params.fastMode ?? true;

  const searchUrl =
    params.platform === "jd"
      ? `https://search.jd.com/Search?keyword=${encodeURIComponent(params.query)}&enc=utf-8`
      : `https://s.taobao.com/search?q=${encodeURIComponent(params.query)}${params.platform === "tmall" ? "&tab=mall" : ""}`;

  const result = await client.withBrowserContext(async (context) => {
    client.budget.consumeSearch();
    const page = await client.openWorkingPage(context, true);
    let keepOpenForHuman = false;
    try {
      const readySelector =
        params.platform === "jd"
          ? "[data-sku]"
          : '[class*="doubleCardWrapper"], [class*="doubleCard--"]';
      const risk = await client.safeNavigateAndCheck(page, searchUrl, {
        readySelector,
        readyTimeoutMs: 4200,
        settleMs: fastMode ? 180 : 600,
        fastMode,
      });
      if (risk.blocked) {
        client.budget.refundSearch();
        keepOpenForHuman = true;
        await safeReleasePageForHuman(client, page);
        return {
          status: "NEED_HUMAN" as const,
          platform: params.platform,
          query: params.query,
          humanActionRequired: risk.reason,
          totalScraped: 0,
          filteredOutCount: 0,
          filteredSummary: {},
          shortlist: [],
        };
      }

      await client.humanScroll(page, fastMode ? 1 : 2, fastMode);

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

              const priceEl = card.querySelector('.p-price, [class*="price"]');
              const priceSourceText =
                (priceEl?.textContent || "").trim() ||
                text.replace(/(?:立减|满\d+减|省|减|降)\s*[¥￥]\s*\d+(?:\s*\.\s*\d{1,2})?/g, "");
              const priceMatch =
                priceSourceText.match(/[¥￥]\s*(\d+(?:\s*\.\s*\d{1,2})?)/) ??
                text.match(/[¥￥]\s*(\d+(?:\s*\.\s*\d{1,2})?)/);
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

            // Normalize item URL when possible; keep full cleanUrl as dedupe key when id is absent
            const idMatch = rawHref.match(/[?&]id=(\d{6,})/);
            const cleanUrl = idMatch
              ? `${rawHref.includes("tmall") ? "https://detail.tmall.com/item.htm" : "https://item.taobao.com/item.htm"}?id=${idMatch[1]}`
              : rawHref.split("#")[0] || rawHref;
            const dedupeKey = idMatch ? idMatch[1]! : cleanUrl;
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

            // Prefer dedicated shopName element; strip all stacked badge prefixes (e.g. "天猫 6年老店 ...")
            const shopEl = card.querySelector('[class*="shopName"], [class*="ShopName"]');
            let shopName = (shopEl?.textContent || "").trim();
            if (shopName) {
              shopName = shopName
                .replace(/^(?:(?:回头客[\d.]+[万千百+]*|\d+年老店|天猫|淘宝|企|金牌卖家|老店)\s*)+/g, "")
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
        if (priceCents <= 0) {
          bump("invalid_price");
          continue;
        }
        if (params.minPriceCents && priceCents < params.minPriceCents) {
          bump("below_min_price");
          continue;
        }
        if (params.maxPriceCents && priceCents > params.maxPriceCents) {
          bump("above_max_price");
          continue;
        }
        const lowerTitle = c.title.toLowerCase();
        const banned = params.bannedKeywords?.find(
          (kw) => kw && lowerTitle.includes(kw.toLowerCase()),
        );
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
        status: "OK" as const,
        platform: params.platform,
        query: params.query,
        totalScraped: rawCards.length,
        filteredOutCount: rawCards.length - kept.length,
        filteredSummary,
        shortlist,
      };
    } finally {
      if (!keepOpenForHuman) await safeCloseWorkingPage(client, page);
    }
  });

  const finalRes: SearchFunnelResult = {
    ...result,
    cached: false,
    elapsedMs: Date.now() - startedAt,
  };
  if (finalRes.status === "OK" && finalRes.totalScraped > 0) {
    searchCache.set(cacheKey, finalRes);
  }
  return finalRes;
}

export interface InspectItemParams {
  url: string;
  itemId?: string;
  evidenceRootDir: string;
  captureScreenshot?: boolean;
  forceRefresh?: boolean;
  fastMode?: boolean;
}

export async function inspectItemViaCdp(
  client: ShoppingCdpClient,
  params: InspectItemParams,
): Promise<InspectItemResult> {
  assertSafeNavigationUrl(params.url);
  assertPlatformUrl(params.url, { allowShorteners: true });

  const startedAt = Date.now();
  const resolvedEvidenceRoot = path.resolve(params.evidenceRootDir);
  const cacheKey = JSON.stringify({
    cdp: clientCacheScope(client),
    url: params.url,
    shot: params.captureScreenshot !== false,
    itemId: params.itemId ?? "",
    dir: resolvedEvidenceRoot,
  });
  if (!params.forceRefresh) {
    const hit = inspectCache.get(cacheKey);
    if (hit) {
      return {
        ...hit.value,
        cached: true,
        elapsedMs: Date.now() - startedAt,
      };
    }
  }

  client.budget.assertCanDetailPage();
  const fastMode = params.fastMode ?? true;

  const initialPlatform = guessPlatformFromUrl(params.url);

  const result = await client.withBrowserContext(async (context) => {
    client.budget.consumeDetailPage();
    const page = await client.openWorkingPage(context, true);
    let keepOpenForHuman = false;
    try {
      const readySelector =
        initialPlatform === "jd"
          ? ".p-price, .sku-name"
          : initialPlatform === "other"
            ? '.p-price, .sku-name, [class*="highlightPrice"], h1'
            : '[class*="highlightPrice"], h1';
      const risk = await client.safeNavigateAndCheck(page, params.url, {
        readySelector,
        readyTimeoutMs: 4200,
        settleMs: fastMode ? 200 : 700,
        fastMode,
      });
      // Defense-in-depth post-redirect check (also resolves final platform after shortener redirect).
      const finalUrl = await assertSafePostRedirectPage(page, {
        allowShorteners: false,
      });
      const finalPlatform = guessPlatformFromUrl(finalUrl);
      const platform: Platform =
        finalPlatform !== "other" ? finalPlatform : initialPlatform;
      if (risk.blocked) {
        client.budget.refundDetailPage();
        keepOpenForHuman = true;
        await safeReleasePageForHuman(client, page);
        return {
          status: "NEED_HUMAN" as const,
          platform,
          url: finalUrl,
          humanActionRequired: risk.reason,
        };
      }

      // Scroll deep enough to hydrate Tmall/JD lazy-loaded parameter & size blocks cleanly
      if (fastMode) {
        await page.evaluate(() => window.scrollTo(0, 1400)).catch(() => {});
        await page.waitForTimeout(220);
        await page.evaluate(() => window.scrollTo(0, 2600)).catch(() => {});
        const paramWaitSelector =
          platform === "jd" ? ".p-parameter-list, text=规格与包装" : "text=参数信息";
        await page
          .waitForSelector(paramWaitSelector, { state: "attached", timeout: 1200 })
          .catch(() => {});
        await page.waitForTimeout(220);
      } else {
        await client.humanScroll(page, 4, false);
      }

      const postScrollUrl = await assertSafePostRedirectPage(page, {
        allowShorteners: false,
      });
      const postScrollText = await capturePageText(page);
      const postRisk = detectRiskWall(
        postScrollUrl,
        await page.title().catch(() => ""),
        postScrollText.slice(0, 1500),
      );
      if (postRisk.blocked) {
        client.budget.refundDetailPage();
        keepOpenForHuman = true;
        await safeReleasePageForHuman(client, page);
        return {
          status: "NEED_HUMAN" as const,
          platform,
          url: postScrollUrl,
          humanActionRequired: postRisk.reason,
        };
      }

      const extracted = await page.evaluate(() => {
        const bodyText = document.body?.innerText || "";
        const h1 =
          document.querySelector("h1")?.textContent?.trim() ||
          document.title.replace(/[-_].*$/, "").trim();

        // 1. Targeted primary price extraction (avoids ¥46 coupon/recommendation noise and preserves JD PLUS price)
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
          '[class*="subPrice"], .summary-price .pricing, .origin-price',
        );
        const plusPriceEl = document.querySelector(".p-price-plus");
        let promoPriceNum = highlightEl ? extractMoney(highlightEl.textContent || "") : undefined;
        let listedPriceNum = subPriceEl ? extractMoney(subPriceEl.textContent || "") : undefined;
        const plusPriceNum = plusPriceEl ? extractMoney(plusPriceEl.textContent || "") : undefined;

        if (plusPriceNum && promoPriceNum && plusPriceNum < promoPriceNum) {
          if (!listedPriceNum || listedPriceNum < promoPriceNum) {
            listedPriceNum = promoPriceNum;
          }
          promoPriceNum = plusPriceNum;
        }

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

        // 4. All-category parameter extraction:
        //    (a) Structured JD parameter list & spec tables (.p-parameter-list li, .Ptable-item dl)
        //    (b) Tmall parameter rows ([class*="infoItem"], "参数信息" section key:value)
        //    (c) Universal single-line & 2-line highlight pairs
        const rawParams: Record<string, string> = {};
        const addParam = (k: string, v: string) => {
          const key = k.replace(/[:：\s]+$/g, "").trim();
          const val = v.replace(/\s+/g, " ").trim();
          if (
            key.length >= 1 &&
            key.length <= 24 &&
            val.length >= 1 &&
            val.length <= 120 &&
            Object.keys(rawParams).length < 48
          ) {
            rawParams[key] = val;
          }
        };

        // (a) JD structured parameters
        for (const li of Array.from(document.querySelectorAll(".p-parameter-list li"))) {
          const txt = (li.textContent || "").trim();
          const m = txt.match(/^([^:：]{1,24})[:：]\s*(.{1,120})$/);
          if (m && m[1] && m[2]) addParam(m[1], m[2]);
        }
        for (const dl of Array.from(document.querySelectorAll(".Ptable-item dl"))) {
          const dt = (dl.querySelector("dt")?.textContent || "").trim();
          const dd = (dl.querySelector("dd:not(.Ptable-tips)")?.textContent || "").trim();
          if (dt && dd) addParam(dt, dd);
        }

        // (b) Tmall structured infoItem cells
        for (const row of Array.from(document.querySelectorAll('[class*="infoItem"]'))) {
          const txt = (row.textContent || "").trim();
          const m = txt.match(/^([^:：\r\n]{1,24})[:：\r\n]+\s*(.{1,120})$/);
          if (m && m[1] && m[2]) addParam(m[1], m[2]);
        }

        const paramKeys = new Set([
          "品牌",
          "型号",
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
          "吊牌价",
          "额定功率",
          "功率",
          "噪音",
          "噪声",
          "净含量",
          "保质期",
          "能效等级",
          "质保期",
          "产地",
          "容量",
          "重量",
          "规格",
        ]);
        const lines = bodyText
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);

        const paramSectionIdx = lines.findIndex((l) => /^(参数信息|规格与包装|商品参数)$/.test(l));
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i]!;
          const kv = line.match(
            /^(品牌|型号|货号|款号|材质成分|面料|成分|鞋面材质|鞋底材质|鞋垫材质|鞋帮高度|版型|衣长|裤长|厚薄|克重|功能|适用季节|适用性别|吊牌价|额定功率|功率|噪音|噪声|净含量|保质期|能效等级|质保期|质保|产地|容量|重量|商品毛重|规格|适用面积)[:：]\s*(.{1,120})$/,
          );
          if (kv && kv[1] && kv[2]) {
            addParam(kv[1], kv[2]);
            continue;
          }
          // Generic key:value lines inside the 参数信息 section
          if (paramSectionIdx >= 0 && i > paramSectionIdx && i < paramSectionIdx + 60) {
            const genKv = line.match(/^([\u4e00-\u9fa5A-Za-z0-9/()（）]{2,18})[:：]\s*(.{1,120})$/);
            if (genKv && genKv[1] && genKv[2]) {
              addParam(genKv[1], genKv[2]);
              continue;
            }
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
              addParam(line, prev);
            } else if (
              next &&
              !paramKeys.has(next) &&
              next.length <= 100 &&
              !/^(查看|参数|尺码|图文详情|切换大图模式)/.test(next)
            ) {
              addParam(line, next);
            }
          }
        }

        // 5. Extract size-chart text section & buyer review snippets (Tmall + JD headings)
        const sizeIdx = bodyText.search(/尺码信息|尺码表|尺码参考|建议尺码/);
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
        const safeId = sanitizeEvidenceDirName(params.itemId);
        const dir = path.resolve(resolvedEvidenceRoot, safeId);
        if (dir !== resolvedEvidenceRoot && !dir.startsWith(resolvedEvidenceRoot + path.sep)) {
          throw new Error(`Security red line: evidence path escapes root directory (${dir})`);
        }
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
        status: "OK" as const,
        platform,
        url: postScrollUrl,
        title: extracted.title,
        shopName: resolvedShopName,
        trustTier,
        shopBadges: extracted.promoTags,
        brand: extracted.rawParams["品牌"],
        modelNo:
          extracted.rawParams["货号"] ||
          extracted.rawParams["款号"] ||
          extracted.rawParams["型号"],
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
      if (!keepOpenForHuman) await safeCloseWorkingPage(client, page);
    }
  });

  const finalRes: InspectItemResult = {
    ...result,
    cached: false,
    elapsedMs: Date.now() - startedAt,
  };
  if (finalRes.status === "OK") {
    inspectCache.set(cacheKey, finalRes);
  }
  return finalRes;
}

export interface SyncJdSizeCenterResult {
  status: "OK" | "NEED_HUMAN";
  humanActionRequired?: string;
  profiles: ImportedBodyProfile[];
  elapsedMs: number;
  notes: string[];
}

/** Parses one role's text from JD Size Center (`helper.jd.com/IDPlus/pchtml/size-center.html`). */
export function parseJdSizeRoleText(
  bodyText: string,
  shoeTabText = "",
): ImportedBodyProfile | null {
  const combined = `${bodyText}\n${shoeTabText}`;
  const pickNum = (re: RegExp, maxVal: number): number | undefined => {
    const m = combined.match(re);
    if (!m?.[1]) return undefined;
    const n = Number(m[1]);
    return Number.isFinite(n) && n > 0 && n <= maxVal ? n : undefined;
  };
  const nameMatch = bodyText.match(/姓名[:：]\s*([^\r\n]{1,24})/);
  const name = nameMatch?.[1]?.trim();
  if (!name) return null;

  const genderMatch = bodyText.match(/性别[:：]\s*(男|女)/);
  const shoeMatch = combined.match(/(?:鞋码|平时鞋码|运动鞋码|皮鞋码)[:：]?\s*(\d{2}(?:\.5)?)\s*码?/);

  const parsed = ImportedBodyProfileSchema.safeParse({
    source: "jd",
    name,
    gender: genderMatch?.[1],
    heightCm: pickNum(/身高[:：]\s*(\d{2,3}(?:\.\d+)?)\s*cm/i, 260),
    weightKg: pickNum(/体重[:：]\s*(\d{2,3}(?:\.\d+)?)\s*kg/i, 300),
    shoulderCm: pickNum(/肩宽[:：]\s*(\d{2,3}(?:\.\d+)?)\s*cm/i, 100),
    chestCm: pickNum(/胸围[:：]\s*(\d{2,3}(?:\.\d+)?)\s*cm/i, 200),
    waistCm: pickNum(/腰围[:：]\s*(\d{2,3}(?:\.\d+)?)\s*cm/i, 200),
    hipCm: pickNum(/臀围[:：]\s*(\d{2,3}(?:\.\d+)?)\s*cm/i, 200),
    pantsLengthCm: pickNum(/裤长[:：]\s*(\d{2,3}(?:\.\d+)?)\s*cm/i, 160),
    footLengthCm: pickNum(/脚长[:：]\s*(\d{2}(?:\.\d+)?)\s*cm/i, 45),
    shoeSize: shoeMatch?.[1],
  });
  return parsed.success ? parsed.data : null;
}

/**
 * Reads all roles (self + family/friends) saved in JD's official PC Size Center
 * (`https://helper.jd.com/IDPlus/pchtml/size-center.html`). Strictly read-only.
 */
export async function syncJdSizeCenterViaCdp(
  client: ShoppingCdpClient,
): Promise<SyncJdSizeCenterResult> {
  const startedAt = Date.now();
  const notes: string[] = [];

  return client.withBrowserContext(async (context) => {
    const page = await client.openWorkingPage(context, true);
    let keepOpenForHuman = false;
    try {
      const risk = await client.safeNavigateAndCheck(
        page,
        "https://helper.jd.com/IDPlus/pchtml/size-center.html",
        { readySelector: "text=身材尺码", readyTimeoutMs: 4200, settleMs: 350, fastMode: true },
      );
      if (risk.blocked) {
        keepOpenForHuman = true;
        await safeReleasePageForHuman(client, page);
        return {
          status: "NEED_HUMAN",
          humanActionRequired: risk.reason,
          profiles: [],
          elapsedMs: Date.now() - startedAt,
          notes,
        };
      }

      // Discover all saved role tabs listed before innermost "新建角色" and mark the container for scoped clicks
      const roleNames = await page
        .evaluate(() => {
          const all = Array.from(document.querySelectorAll("li, div, span, a, button"));
          const matches = all.filter((el) => (el.textContent || "").trim() === "新建角色");
          const newRoleEl =
            matches.find((el) => el.children.length === 0) ?? matches[matches.length - 1];
          let parent = newRoleEl?.parentElement ?? null;
          while (parent && parent.children.length <= 1 && parent.parentElement) {
            parent = parent.parentElement;
          }
          if (!parent) return [] as string[];
          parent.setAttribute("data-buylens-role-tabs", "1");
          const names: string[] = [];
          for (const child of Array.from(parent.children)) {
            const txt = (child.textContent || "").trim();
            if (txt && txt !== "新建角色" && txt.length <= 20 && !names.includes(txt)) {
              names.push(txt);
            }
          }
          return names;
        })
        .catch(() => [] as string[]);

      const profiles: ImportedBodyProfile[] = [];
      const readCurrentRole = async (): Promise<ImportedBodyProfile | null> => {
        const bodyText = await capturePageText(page);
        let shoeText = "";
        let switchedToShoe = false;
        try {
          const shoeTab = page.locator("text=鞋靴尺码").locator("visible=true").first();
          if (await shoeTab.isVisible({ timeout: 800 }).catch(() => false)) {
            await shoeTab.click({ timeout: 1500 });
            switchedToShoe = true;
            await page.waitForTimeout(350);
            shoeText = await capturePageText(page);
          }
        } catch {
          // non-fatal
        } finally {
          if (switchedToShoe) {
            const bodyTab = page.locator("text=身材尺码").locator("visible=true").first();
            await bodyTab.click({ timeout: 1200 }).catch(() => {});
            await page.waitForTimeout(250);
          }
        }
        return parseJdSizeRoleText(bodyText, shoeText);
      };

      if (roleNames.length <= 1) {
        const p = await readCurrentRole();
        if (p) profiles.push(p);
      } else {
        const tabContainer = page.locator('[data-buylens-role-tabs="1"]');
        let lastSeenName = "";
        for (const roleName of roleNames.slice(0, 8)) {
          const scopedBtn = tabContainer.getByText(roleName, { exact: true }).first();
          const roleBtn = (await scopedBtn.isVisible({ timeout: 600 }).catch(() => false))
            ? scopedBtn
            : page.getByText(roleName, { exact: true }).first();
          if (await roleBtn.isVisible({ timeout: 800 }).catch(() => false)) {
            await roleBtn.click({ timeout: 1500 }).catch(() => {});
            // Wait up to ~1200ms for displayed role name to update instead of blind sleep
            for (let attempt = 0; attempt < 8; attempt++) {
              await page.waitForTimeout(150);
              const snap = await capturePageText(page);
              const nm = snap.match(/姓名[:：]\s*([^\r\n]{1,24})/)?.[1]?.trim() || "";
              if (nm && (nm === roleName || (lastSeenName && nm !== lastSeenName))) {
                break;
              }
            }
          }
          const p = await readCurrentRole();
          if (p) {
            lastSeenName = p.name;
            if (!profiles.some((x) => x.name === p.name)) {
              profiles.push(p);
            }
          }
        }
      }

      notes.push(`已从京东尺码中心读取 ${profiles.length} 位成员尺码（淘宝 PC 端暂未开放统一尺码中心，可在面板手动补充）。`);
      return {
        status: "OK",
        profiles,
        elapsedMs: Date.now() - startedAt,
        notes,
      };
    } finally {
      if (!keepOpenForHuman) await safeCloseWorkingPage(client, page);
    }
  });
}
