/**
 * Hard code-level safety guardrails for BuyLens v2 Browser CDP control:
 *  1. Localhost-only CDP endpoint (never connect to remote/non-loopback hosts).
 *  2. Zero-checkout / zero-payment URL & action denylist.
 *  3. Strict platform domain allowlist + post-redirect verification (Shopping Chrome never browses open web).
 *  4. Risk-wall & login/CAPTCHA detector (auto-pause -> NEED_HUMAN, never bypass).
 *  5. Per-session hard step/page budget circuit breaker (prevents runaway quota burn).
 *  6. Single-connection async mutex (prevents concurrent CDP deadlocks).
 */

export const HARD_MAX_DETAIL_PAGES = 8;
export const DEFAULT_MAX_DETAIL_PAGES = 5;
export const HARD_MAX_SEARCH_CALLS = 4;

const FORBIDDEN_URL_PATTERNS: RegExp[] = [
  /buy\.(?:m\.)?(?:tmall|taobao)\.(?:com|hk)/i,
  /h5\.m\.taobao\.com\/cart\/order/i,
  /main\.m\.taobao\.com\/order/i,
  /trade\.(?:jd\.(?:com|hk)|yiyaojd\.com)/i,
  /wqdeal\.jd\.com/i,
  /p\.m\.jd\.com\/norder/i,
  /cashier\./i,
  /alipay\.com/i,
  /pay\.(?:jd|tmall|taobao)\.(?:com|hk)/i,
  /confirm_order/i,
  /order\/confirm/i,
  /createOrder/i,
  /submitOrder/i,
];

const FORBIDDEN_ACTION_PATTERNS: RegExp[] = [
  /提交订单/,
  /立即支付/,
  /确认付款/,
  /去结算/,
  /立刻购买/,
  /立即购买/,
  /免密支付/,
  /submitOrder/i,
  /checkout/i,
];

export function assertLocalCdpUrl(cdpUrl: string): string {
  const parsed = new URL(cdpUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Security red line: CDP endpoint must use http/https protocol, refused: ${cdpUrl}`,
    );
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
    throw new Error(
      `Security red line: CDP endpoint must bind to loopback (127.0.0.1/localhost/::1), refused: ${cdpUrl}`,
    );
  }
  return cdpUrl.replace(/\/+$/, "");
}

function decodeUrlVariants(rawUrl: string): string[] {
  const variants = [rawUrl];
  let current = rawUrl;
  for (let i = 0; i < 2; i++) {
    try {
      const next = decodeURIComponent(current);
      if (next === current) break;
      variants.push(next);
      current = next;
    } catch {
      break;
    }
  }
  return variants;
}

const PLATFORM_ALLOWED_BASE_DOMAINS = [
  "taobao.com",
  "tmall.com",
  "tmall.hk",
  "jd.com",
  "jd.hk",
  "yiyaojd.com",
] as const;

const PLATFORM_SHORTENER_HOSTS = new Set(["m.tb.cn", "3.cn", "u.jd.com"]);

export function assertSafeNavigationUrl(url: string): void {
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Refused non-HTTP(S) URL: ${url}`);
  }
  const variants = decodeUrlVariants(url);
  for (const candidate of variants) {
    for (const pat of FORBIDDEN_URL_PATTERNS) {
      if (pat.test(candidate)) {
        throw new Error(
          `Security red line: navigation to checkout/payment URL is strictly blocked (${url})`,
        );
      }
    }
  }
}

export interface AssertPlatformUrlOptions {
  allowShorteners?: boolean;
}

/**
 * Enforces that Shopping Chrome (which holds logged-in platform cookies) only
 * navigates to allowlisted Taobao/Tmall/JD hosts — never arbitrary open-web URLs.
 *
 * - Always enforces http:/https: and checkout/payment denylist checks first.
 * - `allowShorteners: true` (pre-navigation only) permits platform share shorteners
 *   (`m.tb.cn`, `3.cn`, `u.jd.com`).
 * - `allowShorteners: false` (default / post-redirect check) rejects shorteners
 *   (including `u.jd.com`) so only canonical platform destinations pass.
 */
export function assertPlatformUrl(
  rawUrl: string,
  options?: AssertPlatformUrlOptions,
): void {
  assertSafeNavigationUrl(rawUrl);

  const parsed = new URL(rawUrl);
  if (parsed.username || parsed.password) {
    throw new Error(
      `Security red line: credentials/userinfo in navigation URL are not allowed (${rawUrl})`,
    );
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  const allowShorteners = options?.allowShorteners === true;

  if (PLATFORM_SHORTENER_HOSTS.has(host)) {
    if (allowShorteners) {
      return;
    }
    throw new Error(
      `Security red line: platform shortener host "${host}" is not allowed as final destination (${rawUrl})`,
    );
  }

  if (host.endsWith(".u.jd.com")) {
    throw new Error(
      `Security red line: navigation to off-platform URL is strictly blocked (${rawUrl})`,
    );
  }

  const allowed = PLATFORM_ALLOWED_BASE_DOMAINS.some(
    (base) => host === base || host.endsWith(`.${base}`),
  );
  if (!allowed) {
    throw new Error(
      `Security red line: navigation to off-platform URL is strictly blocked (${rawUrl})`,
    );
  }
}

export interface NavigablePageLike {
  url(): string;
  goto(url: string, options?: Record<string, unknown>): Promise<unknown>;
}

/**
 * Verifies the live page URL after navigation/redirects. If the destination is
 * off-platform, a blocked checkout/payment URL, or an unresolved shortener (when
 * `allowShorteners` is false), immediately aborts the tab to `about:blank` and throws.
 */
export async function assertSafePostRedirectPage(
  page: NavigablePageLike,
  options?: AssertPlatformUrlOptions,
): Promise<string> {
  const finalUrl = page.url();
  try {
    assertSafeNavigationUrl(finalUrl);
    assertPlatformUrl(finalUrl, { allowShorteners: options?.allowShorteners ?? false });
    return finalUrl;
  } catch (err) {
    try {
      await page.goto("about:blank");
    } catch {
      // Best-effort abort to blank page before rethrowing security error
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Security red line: post-redirect URL blocked (${finalUrl}) — aborted to about:blank. ${detail}`,
    );
  }
}

export function assertSafeActionText(label: string): void {
  for (const pat of FORBIDDEN_ACTION_PATTERNS) {
    if (pat.test(label)) {
      throw new Error(
        `Security red line: checkout/order-submission action is strictly blocked ("${label}")`,
      );
    }
  }
}

export interface RiskWallDetection {
  blocked: boolean;
  kind?: "login" | "captcha" | "risk_control";
  reason?: string;
}

export function detectRiskWall(
  url: string,
  title: string,
  bodySnippet: string,
): RiskWallDetection {
  const combined = `${url}\n${title}\n${bodySnippet}`;

  if (
    /login\.taobao\.com|login\.tmall\.com|passport\.jd\.com|login\.jd\.com/i.test(url) ||
    /亲，请登录|密码登录.*短信登录|扫码登录.*安全登录|你好，请登录/.test(bodySnippet.slice(0, 1200))
  ) {
    return {
      blocked: true,
      kind: "login",
      reason: "页面需要登录，请在「购物专用 Chrome」窗口中手动扫码登录后告诉我继续。",
    };
  }

  if (
    /punish|baxia|sec\.taobao\.com|captcha|verify\.jd\.com/i.test(url) ||
    /亲，验证一下|请按住滑块|拖动滑块|安全验证|向右滑动完成拼图|人机验证|访问被拒绝|哎哟喂,被挤爆啦/.test(
      combined,
    )
  ) {
    return {
      blocked: true,
      kind: "captcha",
      reason:
        "触发平台滑块/安全验证，已自动暂停。请在「购物专用 Chrome」窗口手动划过验证后告诉我继续（绝不自动绕过验证码）。",
    };
  }

  return { blocked: false };
}

export interface SessionBudgetState {
  detailPagesOpened: number;
  maxDetailPages: number;
  searchCallsUsed: number;
  maxSearchCalls: number;
}

export class SessionBudgetGuard {
  private detailPagesOpened = 0;
  private searchCallsUsed = 0;
  private maxDetailPages: number;
  private maxSearchCalls: number;

  private static clampCap(val: number | undefined, fallback: number, hardMax: number): number {
    const n = typeof val === "number" && Number.isFinite(val) ? Math.trunc(val) : fallback;
    return Math.min(hardMax, Math.max(1, n));
  }

  constructor(
    maxDetailPages = DEFAULT_MAX_DETAIL_PAGES,
    maxSearchCalls = HARD_MAX_SEARCH_CALLS,
  ) {
    this.maxDetailPages = SessionBudgetGuard.clampCap(
      maxDetailPages,
      DEFAULT_MAX_DETAIL_PAGES,
      HARD_MAX_DETAIL_PAGES,
    );
    this.maxSearchCalls = SessionBudgetGuard.clampCap(
      maxSearchCalls,
      HARD_MAX_SEARCH_CALLS,
      HARD_MAX_SEARCH_CALLS,
    );
  }

  assertCanSearch(): void {
    if (this.searchCallsUsed >= this.maxSearchCalls) {
      throw new Error(
        `Search budget reached (${this.searchCallsUsed}/${this.maxSearchCalls}). Pause and report shortlist to user before starting another search.`,
      );
    }
  }

  consumeSearch(): void {
    this.assertCanSearch();
    this.searchCallsUsed++;
  }

  refundSearch(): void {
    if (this.searchCallsUsed > 0) {
      this.searchCallsUsed--;
    }
  }

  assertCanDetailPage(): void {
    if (this.detailPagesOpened >= this.maxDetailPages) {
      throw new Error(
        `Detail page budget reached (${this.detailPagesOpened}/${this.maxDetailPages}). Report collected candidates to user before inspecting more items.`,
      );
    }
  }

  consumeDetailPage(): void {
    this.assertCanDetailPage();
    this.detailPagesOpened++;
  }

  refundDetailPage(): void {
    if (this.detailPagesOpened > 0) {
      this.detailPagesOpened--;
    }
  }

  reset(maxDetailPages?: number): void {
    this.detailPagesOpened = 0;
    this.searchCallsUsed = 0;
    if (maxDetailPages !== undefined) {
      this.maxDetailPages = SessionBudgetGuard.clampCap(
        maxDetailPages,
        this.maxDetailPages,
        HARD_MAX_DETAIL_PAGES,
      );
    }
  }

  snapshot(): SessionBudgetState {
    return {
      detailPagesOpened: this.detailPagesOpened,
      maxDetailPages: this.maxDetailPages,
      searchCallsUsed: this.searchCallsUsed,
      maxSearchCalls: this.maxSearchCalls,
    };
  }
}

export class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();

  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prev = this.tail;
    this.tail = prev.then(() => next);
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

export async function humanDelay(minMs = 650, maxMs = 1350): Promise<void> {
  const span = Math.max(0, maxMs - minMs);
  const ms = minMs + Math.floor(Math.random() * (span + 1));
  await new Promise((resolve) => setTimeout(resolve, ms));
}
