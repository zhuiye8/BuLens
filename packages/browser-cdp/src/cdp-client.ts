import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import {
  assertLocalCdpUrl,
  assertPlatformUrl,
  assertSafeNavigationUrl,
  assertSafePostRedirectPage,
  AsyncMutex,
  detectRiskWall,
  humanDelay,
  SessionBudgetGuard,
  type RiskWallDetection,
  type SessionBudgetState,
} from "./safety.js";

export interface BrowserTabSummary {
  index: number;
  url: string;
  title: string;
  platform: "taobao" | "tmall" | "jd" | "other";
}

export interface BrowserStatusReport {
  connected: boolean;
  cdpUrl: string;
  browserVersion?: string;
  tabs: BrowserTabSummary[];
  budget: SessionBudgetState;
  launchHint?: string;
}

export interface NavigateOptions {
  readySelector?: string;
  readyTimeoutMs?: number;
  settleMs?: number;
  fastMode?: boolean;
  blockHeavyMedia?: boolean;
}

export function guessPlatformFromUrl(url: string): "taobao" | "tmall" | "jd" | "other" {
  if (/tmall\.com|tmall\.hk/i.test(url)) return "tmall";
  if (/taobao\.com/i.test(url)) return "taobao";
  if (/jd\.com|jd\.hk|yiyaojd\.com/i.test(url)) return "jd";
  return "other";
}

export class ShoppingCdpClient {
  readonly cdpUrl: string;
  readonly budget: SessionBudgetGuard;
  private readonly mutex = new AsyncMutex();
  private cachedBrowser: Browser | null = null;
  private cachedVersion: string | undefined;

  constructor(cdpUrl = process.env.BUYLENS_CDP_URL || "http://127.0.0.1:9333") {
    this.cdpUrl = assertLocalCdpUrl(cdpUrl);
    this.budget = new SessionBudgetGuard();
  }

  private async fetchVersionInfo(): Promise<{ Browser?: string } | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    try {
      const res = await fetch(`${this.cdpUrl}/json/version`, {
        signal: controller.signal,
      });
      if (!res.ok) return null;
      return (await res.json()) as { Browser?: string };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Reuses a single persistent CDP connection to avoid ~500ms connect/teardown per call. */
  private async ensureConnectedBrowser(): Promise<Browser> {
    if (this.cachedBrowser && this.cachedBrowser.isConnected()) {
      return this.cachedBrowser;
    }
    this.cachedBrowser = null;
    const version = await this.fetchVersionInfo();
    if (!version) {
      throw new Error(
        `Cannot connect to Shopping Chrome at ${this.cdpUrl}. Launch it first with: powershell -ExecutionPolicy Bypass -File scripts/launch-shopping-chrome.ps1`,
      );
    }
    this.cachedVersion = version.Browser;
    const browser = await chromium.connectOverCDP(this.cdpUrl, { timeout: 6000 });
    browser.on("disconnected", () => {
      if (this.cachedBrowser === browser) {
        this.cachedBrowser = null;
      }
    });
    this.cachedBrowser = browser;
    return browser;
  }

  async dispose(): Promise<void> {
    const b = this.cachedBrowser;
    this.cachedBrowser = null;
    if (b) {
      await b.close().catch(() => {});
    }
  }

  async checkStatus(): Promise<BrowserStatusReport> {
    return this.mutex.runExclusive(async () => {
      let browser: Browser;
      try {
        browser = await this.ensureConnectedBrowser();
      } catch {
        return {
          connected: false,
          cdpUrl: this.cdpUrl,
          tabs: [],
          budget: this.budget.snapshot(),
          launchHint:
            "未检测到购物专用 Chrome。请先运行 powershell -ExecutionPolicy Bypass -File scripts/launch-shopping-chrome.ps1 启动专用窗口并扫码登录淘宝/京东。",
        };
      }

      const tabs: BrowserTabSummary[] = [];
      let idx = 0;
      for (const ctx of browser.contexts()) {
        for (const page of ctx.pages()) {
          const url = page.url();
          let title = "";
          try {
            title = await page.title();
          } catch {
            title = "";
          }
          tabs.push({
            index: idx++,
            url,
            title,
            platform: guessPlatformFromUrl(url),
          });
        }
      }
      return {
        connected: true,
        cdpUrl: this.cdpUrl,
        browserVersion: this.cachedVersion,
        tabs,
        budget: this.budget.snapshot(),
      };
    });
  }

  async withBrowserContext<T>(
    fn: (context: BrowserContext) => Promise<T>,
  ): Promise<T> {
    return this.mutex.runExclusive(async () => {
      const browser = await this.ensureConnectedBrowser();
      const context = browser.contexts()[0] ?? (await browser.newContext());
      return await fn(context);
    });
  }

  async openWorkingPage(
    context: BrowserContext,
    blockHeavyMedia = true,
  ): Promise<Page> {
    const page = await context.newPage();
    if (blockHeavyMedia) {
      // Abort heavy auto-playing videos and web fonts on temporary scraping tabs (never blocks images/scripts/XHR)
      await page
        .route("**/*", (route) => {
          const type = route.request().resourceType();
          if (type === "media" || type === "font") {
            return route.abort();
          }
          return route.continue();
        })
        .catch(() => {});
    }
    return page;
  }

  async findOrOpenTab(
    context: BrowserContext,
    urlMatch?: RegExp,
  ): Promise<{ page: Page; created: boolean }> {
    const pages = context.pages();
    if (urlMatch) {
      const existing = pages.find((p) => urlMatch.test(p.url()));
      if (existing) {
        return { page: existing, created: false };
      }
    }
    const page = await this.openWorkingPage(context, true);
    return { page, created: true };
  }

  async safeNavigateAndCheck(
    page: Page,
    url: string,
    waitOrOpts: number | NavigateOptions = {},
  ): Promise<RiskWallDetection> {
    assertSafeNavigationUrl(url);
    assertPlatformUrl(url, { allowShorteners: true });
    const opts: NavigateOptions =
      typeof waitOrOpts === "number" ? { settleMs: waitOrOpts } : waitOrOpts;
    const fastMode = opts.fastMode ?? true;

    if (!fastMode) {
      await humanDelay(450, 950);
    } else {
      await humanDelay(80, 180);
    }

    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 22000 });
    // Immediately abort HTTP-level off-platform or checkout redirects before waiting to settle.
    await assertSafePostRedirectPage(page, { allowShorteners: true });

    if (opts.readySelector) {
      await page
        .waitForSelector(opts.readySelector, {
          state: "attached",
          timeout: opts.readyTimeoutMs ?? 3800,
        })
        .catch(() => {});
      await page.waitForTimeout(opts.settleMs ?? 200);
    } else {
      await page.waitForTimeout(opts.settleMs ?? (fastMode ? 700 : 1500));
    }

    // Strict post-redirect check: shorteners are NOT allowed as final destinations.
    const currentUrl = await assertSafePostRedirectPage(page, {
      allowShorteners: false,
    });
    const title = await page.title().catch(() => "");
    const bodySnippet = await page
      .evaluate(() => (document.body?.innerText || "").slice(0, 2500))
      .catch(() => "");
    return detectRiskWall(currentUrl, title, bodySnippet);
  }

  async humanScroll(page: Page, steps = 2, fastMode = true): Promise<void> {
    for (let i = 0; i < steps; i++) {
      const delta = 680 + Math.floor(Math.random() * 240);
      await page.mouse.wheel(0, delta).catch(async () => {
        await page.evaluate((dy) => window.scrollBy(0, dy), delta);
      });
      if (fastMode) {
        await humanDelay(180, 320);
      } else {
        await humanDelay(550, 1050);
      }
    }
  }
}
