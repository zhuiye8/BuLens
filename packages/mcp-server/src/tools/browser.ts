import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ShoppingLedger } from "@buylens/core";
import {
  inspectItemViaCdp,
  searchFunnelViaCdp,
  syncAccountViaCdp,
  type ShoppingCdpClient,
} from "@buylens/browser-cdp";
import { jsonResult, normalizeWalletPlatform } from "../helpers.js";
import { freshTrustTierSchema } from "../schemas.js";

export interface BrowserToolsDeps {
  server: McpServer;
  ledger: ShoppingLedger;
  cdp: ShoppingCdpClient;
  evidenceDir: string;
}

export function registerBrowserTools({
  server,
  ledger,
  cdp,
  evidenceDir,
}: BrowserToolsDeps): void {
  // 1. browser_status
  server.registerTool(
    "browser_status",
    {
      title: "检查购物浏览器状态",
      description:
        "Check dedicated Shopping Chrome CDP status (127.0.0.1:9333), open tabs, and remaining per-session step budget. Optionally reset the session budget for a new shopping round.",
      inputSchema: {
        resetBudget: z
          .boolean()
          .optional()
          .describe("Reset search/detail page step budget for a new user-approved round"),
        maxDetailPages: z
          .number()
          .int()
          .min(1)
          .max(8)
          .optional()
          .describe("Detail page cap for this round (default 5, max 8)"),
      },
    },
    async ({ resetBudget, maxDetailPages }) => {
      try {
        if (resetBudget) {
          cdp.budget.reset(maxDetailPages);
        }
        const status = await cdp.checkStatus();
        return jsonResult(status as unknown as Record<string, unknown>);
      } catch (err) {
        return jsonResult({ error: String(err) }, true);
      }
    },
  );

  // 2. browser_sync_account
  server.registerTool(
    "browser_sync_account",
    {
      title: "同步实时卡券与购物车",
      description:
        "Sync live coupons/vouchers, membership (88VIP/JD PLUS), active campaign, and cart items from Shopping Chrome via CDP (180s TTL cache) into local SQLite. Pauses with NEED_HUMAN on login/CAPTCHA.",
      inputSchema: {
        platform: z.enum(["taobao", "tmall", "jd"]).describe("Target platform to sync"),
        forceRefresh: z.boolean().optional().default(false),
        fastMode: z.boolean().optional().default(true),
      },
    },
    async ({ platform, forceRefresh, fastMode }) => {
      try {
        const res = await syncAccountViaCdp(cdp, platform, { forceRefresh, fastMode });
        if (res.status === "OK") {
          if (res.wallet) {
            ledger.saveWalletSnapshot({
              ...res.wallet,
              platform: normalizeWalletPlatform(res.wallet.platform),
            });
          }
          if (res.cartItems && res.cartItems.length > 0) {
            ledger.saveCartSnapshot(normalizeWalletPlatform(platform), res.cartItems);
          }
        }
        return jsonResult(res as unknown as Record<string, unknown>);
      } catch (err) {
        return jsonResult({ error: String(err) }, true);
      }
    },
  );

  // 3. browser_search_funnel
  server.registerTool(
    "browser_search_funnel",
    {
      title: "漏斗式搜索初筛",
      description:
        "Run a 1-page search on Taobao/Tmall/JD via Shopping Chrome CDP (300s TTL cache) with 0-token deterministic funnel pruning (budget, banned keywords, T1-T4 store trust tier) before opening detail pages.",
      inputSchema: {
        platform: z.enum(["taobao", "tmall", "jd"]),
        query: z.string().min(1),
        minPriceCents: z.number().int().nonnegative().optional(),
        maxPriceCents: z.number().int().nonnegative().optional(),
        bannedKeywords: z.array(z.string()).optional(),
        minTrustTier: freshTrustTierSchema().optional().describe("Minimum trust tier: T1|T2|T3|T4"),
        maxResults: z.number().int().min(1).max(12).optional(),
        forceRefresh: z.boolean().optional().default(false),
        fastMode: z.boolean().optional().default(true),
      },
    },
    async (args) => {
      try {
        const res = await searchFunnelViaCdp(cdp, args);
        return jsonResult({
          ...res,
          budget: cdp.budget.snapshot(),
        });
      } catch (err) {
        return jsonResult({ error: String(err), budget: cdp.budget.snapshot() }, true);
      }
    },
  );

  // 4. browser_inspect_item
  server.registerTool(
    "browser_inspect_item",
    {
      title: "深挖单个候选详情页",
      description:
        "Inspect ONE finalist product detail page on Taobao/Tmall/JD via Shopping Chrome CDP under step-budget protection. Strictly enforces platform URL allowlist (incl. post-redirect check) and blocks checkout/payment URLs.",
      inputSchema: {
        url: z.string().url(),
        itemId: z.string().optional(),
        captureScreenshot: z.boolean().optional().default(true),
        forceRefresh: z.boolean().optional().default(false),
        fastMode: z.boolean().optional().default(true),
      },
    },
    async ({ url, itemId, captureScreenshot, forceRefresh, fastMode }) => {
      try {
        const res = await inspectItemViaCdp(cdp, {
          url,
          itemId,
          evidenceRootDir: evidenceDir,
          captureScreenshot,
          forceRefresh,
          fastMode,
        });
        return jsonResult({
          ...res,
          budget: cdp.budget.snapshot(),
        });
      } catch (err) {
        return jsonResult({ error: String(err), budget: cdp.budget.snapshot() }, true);
      }
    },
  );
}
