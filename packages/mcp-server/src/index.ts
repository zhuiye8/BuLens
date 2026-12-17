#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  auditCandidate,
  CandidateAuditInputSchema,
  CheckoutItemInputSchema,
  formatYuan,
  PlatformSchema,
  ProfileStore,
  ShoppingLedger,
  ShoppingProfileSchema,
  solveCheckoutPlan,
  ThresholdBaselineModeSchema,
  TrustTierSchema,
  WalletSnapshotSchema,
} from "@buylens/core";
import {
  inspectItemViaCdp,
  searchFunnelViaCdp,
  ShoppingCdpClient,
  syncAccountViaCdp,
  syncJdSizeCenterViaCdp,
} from "@buylens/browser-cdp";

const DATA_DIR = path.resolve(
  process.env.BUYLENS_DATA_DIR || path.join(process.cwd(), "data"),
);
const LEDGER_DB_PATH = path.join(DATA_DIR, "ledger.db");
const EVIDENCE_DIR = path.join(DATA_DIR, "evidence");

const WORKBENCH_APP_URI = "ui://buylens/workbench.html";
const WORKBENCH_HTML_PATH = path.resolve(
  process.env.BUYLENS_APP_HTML ||
    path.join(import.meta.dirname, "../assets/workbench.html"),
);

const profileStore = new ProfileStore(DATA_DIR);
const ledger = new ShoppingLedger(LEDGER_DB_PATH);
const cdp = new ShoppingCdpClient(process.env.BUYLENS_CDP_URL || "http://127.0.0.1:9333");

function jsonResult(data: Record<string, unknown>, isError = false, includeStructured = false) {
  const base = {
    isError,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
  if (includeStructured && !isError) {
    return {
      ...base,
      structuredContent: data,
    };
  }
  return base;
}

function formatGroupCandidates(compareGroup: string) {
  const records = ledger.listCompareGroup(compareGroup);
  return records.map((r) => ({
    id: r.id,
    title: r.title,
    shopName: r.shopName,
    platform: r.platform,
    trustTier: r.trustTier,
    verdict: r.verdict,
    score: r.score,
    netPriceCents: r.netPriceCents,
    netPriceText: formatYuan(r.netPriceCents),
    url: r.url,
    sku: r.input.sku,
    modelNo: r.input.modelNo,
    composition: r.input.composition,
    flatMeasurements: r.input.flatMeasurements,
    visualNotes: r.input.visualNotes,
    buyerReviewRisks: r.input.buyerReviewRisks,
    evidenceImages: r.input.evidenceImages,
    flags: r.audit.flags,
    missingFields: r.audit.missingFields,
  }));
}

const server = new McpServer({
  name: "buylens-shopping",
  version: "2.0.0",
});

// UI Resource for MCP Apps (Antigravity & Goose compatible SEP-1865)
server.registerResource(
  "拾度 · Curato 买手工作台",
  WORKBENCH_APP_URI,
  {
    title: "拾度 · Curato",
    description: "多成员身体/风格档案、同款跨店证据横评卡与 0-Token 凑单拆单试算面板",
    mimeType: "text/html;profile=mcp-app",
    _meta: {
      ui: { prefersBorder: false },
    },
  },
  async () => {
    const html = fs.existsSync(WORKBENCH_HTML_PATH)
      ? fs.readFileSync(WORKBENCH_HTML_PATH, "utf-8")
      : "<!doctype html><html><body><p>BuyLens Workbench UI not built yet. Run pnpm --filter @buylens/mcp-app build.</p></body></html>";
    return {
      contents: [
        {
          uri: WORKBENCH_APP_URI,
          mimeType: "text/html;profile=mcp-app",
          text: html,
        },
      ],
    };
  },
);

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
        .describe("Set true to reset search/detail page step budget for a new user-approved round"),
      maxDetailPages: z
        .number()
        .int()
        .min(1)
        .max(8)
        .optional()
        .describe("Optional detail page cap for this round (default 5, hard max 8)"),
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
      "Sync live coupons/vouchers, membership (88VIP/JD PLUS), active campaign, and cart items from the logged-in Shopping Chrome via CDP (with 180s sub-millisecond TTL cache; set forceRefresh=true to bypass), and save the snapshot into local SQLite ledger. Pauses with NEED_HUMAN on login or CAPTCHA.",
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
          ledger.saveWalletSnapshot(res.wallet);
        }
        if (res.cartItems && res.cartItems.length > 0) {
          ledger.saveCartSnapshot(platform === "tmall" ? "taobao" : platform, res.cartItems);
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
      "Run a 1-page search on Taobao/Tmall/JD via Shopping Chrome CDP (with 300s sub-millisecond TTL cache) and apply 0-token deterministic funnel pruning (budget, banned keywords, T1-T4 store trust tier) BEFORE opening any detail page.",
    inputSchema: {
      platform: z.enum(["taobao", "tmall", "jd"]),
      query: z.string().min(1),
      minPriceCents: z.number().int().nonnegative().optional(),
      maxPriceCents: z.number().int().nonnegative().optional(),
      bannedKeywords: z.array(z.string()).optional(),
      minTrustTier: TrustTierSchema.optional().describe(
        "Minimum store trust tier to keep: T1 (official flagship/JD self-op), T2 (authorized), T3 (indie brand), T4 (all)",
      ),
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
      "Inspect ONE finalist product detail page via Shopping Chrome CDP under hard step-budget protection (with 300s sub-millisecond TTL cache). Extracts specs, promo tags, trust tier, size chart, review snippets, image URLs, and optional local evidence screenshot. Strictly blocks checkout/payment URLs.",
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
        evidenceRootDir: EVIDENCE_DIR,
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

// 5. shopping_profile (multi-member: self, family, friends + JD Size Center import + visual editor panel)
server.registerTool(
  "shopping_profile",
  {
    title: "成员与偏好档案面板",
    description:
      "Manage persistent multi-member shopping profiles (self, family, friends — body measurements, shoe size, wardrobe, style preferences, laundry habits, category hard rules) in cache-stable sorted YAML, or import body measurements from JD Size Center. Renders the interactive profile editor panel.",
    inputSchema: {
      action: z
        .enum(["get", "list", "set_active", "update", "delete", "import_jd_sizes"])
        .optional()
        .default("get"),
      profileId: z
        .string()
        .optional()
        .describe("Optional member profile ID (defaults to currently active member)"),
      profile: ShoppingProfileSchema.optional().describe(
        "Full validated profile object (required when action is 'update')",
      ),
    },
    _meta: {
      ui: { resourceUri: WORKBENCH_APP_URI },
    },
  },
  async ({ action, profileId, profile }) => {
    try {
      const wrapWithStore = (extra: Record<string, unknown>) => {
        const { activeProfileId, profiles } = profileStore.listProfiles();
        return jsonResult(
          {
            view: "profiles",
            activeProfileId,
            profiles,
            ...extra,
          },
          false,
          true,
        );
      };

      switch (action) {
        case "get": {
          const loaded = profileStore.getProfile(profileId);
          return wrapWithStore({ profile: loaded });
        }
        case "list": {
          return wrapWithStore({});
        }
        case "set_active": {
          if (!profileId) {
            return jsonResult({ error: "profileId is required for set_active" }, true);
          }
          const active = profileStore.setActiveProfileId(profileId);
          return wrapWithStore({ switched: true, profile: active });
        }
        case "update": {
          if (!profile) {
            return jsonResult(
              { error: "profile object is required when action is 'update'" },
              true,
            );
          }
          const saved = profileStore.saveProfile(profile);
          return wrapWithStore({ saved: true, profile: saved });
        }
        case "delete": {
          if (!profileId) {
            return jsonResult({ error: "profileId is required for delete" }, true);
          }
          const deleted = profileStore.deleteProfile(profileId);
          return wrapWithStore({ deleted });
        }
        case "import_jd_sizes": {
          const res = await syncJdSizeCenterViaCdp(cdp);
          if (res.status !== "OK") {
            return jsonResult(res as unknown as Record<string, unknown>);
          }
          const merged = profileStore.mergeImportedProfiles(res.profiles);
          return wrapWithStore({
            imported: res.profiles,
            merged,
            elapsedMs: res.elapsedMs,
            notes: res.notes,
          });
        }
      }
    } catch (err) {
      return jsonResult({ error: String(err) }, true);
    }
  },
);

// 6. audit_candidate
server.registerTool(
  "audit_candidate",
  {
    title: "审校候选商品防坑",
    description:
      "Run deterministic 0-token authenticity, fabric (<15% concept trap), laundry, and flat-lay fit audit with Fail-Closed verdict capping against the active (or specified) member's shopping profile. Optionally saves directly into the cross-store compare ledger.",
    inputSchema: {
      candidate: CandidateAuditInputSchema,
      profileId: z.string().optional().describe("Optional member profile ID to audit against (defaults to active member)"),
      saveToLedger: z.boolean().optional().default(true),
    },
  },
  async ({ candidate, profileId, saveToLedger }) => {
    try {
      const profile = profileStore.getProfile(profileId);
      const audit = auditCandidate(candidate, profile);
      if (saveToLedger) {
        ledger.upsertCandidate(candidate, audit);
      }
      return jsonResult({
        savedToLedger: saveToLedger,
        auditedForProfileId: profile.id,
        auditedForName: profile.displayName,
        netPriceText: formatYuan(candidate.netPriceCents),
        audit,
      });
    } catch (err) {
      return jsonResult({ error: String(err) }, true);
    }
  },
);

// 7. compare_ledger (MCP App enabled — also supports side-pane launch with `{}`!)
server.registerTool(
  "compare_ledger",
  {
    title: "BuyLens 横评账本",
    description:
      "Query or manage cross-store candidate comparison groups and saved real-time wallet/coupon snapshots in local SQLite. Renders interactive evidence comparison cards via MCP App.",
    inputSchema: {
      action: z
        .enum([
          "list_groups",
          "get_group",
          "delete_candidate",
          "list_wallets",
          "save_wallet",
        ])
        .optional()
        .default("list_groups"),
      compareGroup: z.string().optional(),
      candidateId: z.string().optional(),
      wallet: WalletSnapshotSchema.optional(),
    },
    _meta: {
      ui: { resourceUri: WORKBENCH_APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "拾度 · Curato" },
        ],
      },
    },
  },
  async ({ action, compareGroup, candidateId, wallet }) => {
    try {
      const groups = ledger.listAllGroups();
      const wallets = ledger.listWallets();

      switch (action) {
        case "list_groups": {
          const firstGroup = compareGroup || groups[0]?.compareGroup;
          return jsonResult(
            {
              view: "workbench",
              groups,
              wallets,
              compareGroup: firstGroup,
              candidates: firstGroup ? formatGroupCandidates(firstGroup) : [],
            },
            false,
            true,
          );
        }
        case "get_group": {
          const target = compareGroup || groups[0]?.compareGroup;
          if (!target) {
            return jsonResult(
              { view: "compare", groups, wallets, count: 0, candidates: [] },
              false,
              true,
            );
          }
          const candidates = formatGroupCandidates(target);
          return jsonResult(
            {
              view: "compare",
              groups,
              wallets,
              compareGroup: target,
              count: candidates.length,
              candidates,
            },
            false,
            true,
          );
        }
        case "delete_candidate": {
          if (!candidateId) {
            return jsonResult({ error: "candidateId is required" }, true);
          }
          return jsonResult({ deleted: ledger.deleteCandidate(candidateId) });
        }
        case "list_wallets":
          return jsonResult({ wallets, groups }, false, true);
        case "save_wallet": {
          if (!wallet) {
            return jsonResult({ error: "wallet snapshot is required" }, true);
          }
          const saved = ledger.saveWalletSnapshot(wallet);
          return jsonResult({ saved: true, wallet: saved });
        }
      }
    } catch (err) {
      return jsonResult({ error: String(err) }, true);
    }
  },
);

// 8. solve_checkout_plan (MCP App enabled — renders interactive checkout/split calculator!)
server.registerTool(
  "solve_checkout_plan",
  {
    title: "凑单与拆单精算",
    description:
      "0-token deterministic integer-cent 5-layer checkout, multi-order optimal voucher splitting (Taobao 88VIP & JD PLUS mutex auto-pick & percentage vouchers), gap-to-next-tier hints, filler-pool bundle optimization, dual-mode threshold verification, and single-item return simulation.",
    inputSchema: {
      items: z.array(CheckoutItemInputSchema).min(1).max(10),
      walletPlatform: PlatformSchema.optional().describe(
        "Load the latest saved wallet snapshot for this platform if inline wallet is omitted",
      ),
      wallet: WalletSnapshotSchema.optional().describe(
        "Inline real-time wallet snapshot (overrides saved snapshot if provided)",
      ),
      fillerPool: z.array(CheckoutItemInputSchema).optional(),
      thresholdMode: ThresholdBaselineModeSchema.optional().default("before_cash_subsidy"),
      allowSplitOrders: z.boolean().optional().default(true),
      maxSubOrders: z.number().int().min(1).max(4).optional().default(3),
    },
    _meta: {
      ui: { resourceUri: WORKBENCH_APP_URI },
    },
  },
  async ({
    items,
    walletPlatform,
    wallet,
    fillerPool,
    thresholdMode,
    allowSplitOrders,
    maxSubOrders,
  }) => {
    try {
      const targetPlatform = walletPlatform ?? items[0]?.platform ?? "taobao";
      const resolvedWallet =
        wallet ??
        ledger.getLatestWallet(targetPlatform) ??
        WalletSnapshotSchema.parse({
          platform: targetPlatform,
          membership: "none",
          memberDiscountRate: 1,
          vouchers: [],
        });

      const plan = solveCheckoutPlan({
        items,
        wallet: resolvedWallet,
        fillerPool,
        thresholdMode,
        allowSplitOrders,
        maxSubOrders,
      });

      const payload = {
        ...plan,
        view: "checkout",
        walletPlatform: resolvedWallet.platform,
        allowSplitOrders,
        inputItems: items,
        wallets: ledger.listWallets(),
        groups: ledger.listAllGroups(),
      };
      return jsonResult(payload, false, true);
    } catch (err) {
      return jsonResult({ error: String(err) }, true);
    }
  },
);

// App-only helper 1: load workbench groups/candidates/wallets/saved-cart/profiles (hidden from LLM -> 0 prompt tokens)
server.registerTool(
  "app_workbench_state",
  {
    title: "Workbench State",
    description:
      "App-only tool to load compare groups, candidates, wallets, saved cart, and multi-member profiles.",
    inputSchema: {
      compareGroup: z.string().optional(),
      walletPlatform: PlatformSchema.optional(),
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async ({ compareGroup, walletPlatform }) => {
    const groups = ledger.listAllGroups();
    const wallets = ledger.listWallets();
    const { activeProfileId, profiles } = profileStore.listProfiles();
    const selected = compareGroup || groups[0]?.compareGroup;
    const plat = walletPlatform || wallets[0]?.platform || "taobao";
    const savedCart = ledger.getLatestCart(plat).slice(0, 10);
    return jsonResult(
      {
        groups,
        wallets,
        activeProfileId,
        profiles,
        compareGroup: selected,
        candidates: selected ? formatGroupCandidates(selected) : [],
        walletPlatform: plat,
        savedCartItems: savedCart,
      },
      false,
      true,
    );
  },
);

// App-only helper 3: save or create a member profile from the UI form
server.registerTool(
  "app_save_profile",
  {
    title: "Save Member Profile",
    description: "App-only tool to create or update a self/family/friend profile.",
    inputSchema: {
      profile: ShoppingProfileSchema,
      setActive: z.boolean().optional().default(false),
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async ({ profile, setActive }) => {
    try {
      const saved = profileStore.saveProfile(profile);
      if (setActive) {
        profileStore.setActiveProfileId(saved.id);
      }
      const { activeProfileId, profiles } = profileStore.listProfiles();
      return jsonResult({ saved: true, profile: saved, activeProfileId, profiles }, false, true);
    } catch (err) {
      return jsonResult({ error: String(err) }, true);
    }
  },
);

// App-only helper 4: switch active member profile from the UI
server.registerTool(
  "app_set_active_profile",
  {
    title: "Set Active Member Profile",
    description: "App-only tool to switch the active member profile.",
    inputSchema: {
      profileId: z.string().min(1),
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async ({ profileId }) => {
    try {
      const active = profileStore.setActiveProfileId(profileId);
      const { activeProfileId, profiles } = profileStore.listProfiles();
      return jsonResult({ active, activeProfileId, profiles }, false, true);
    } catch (err) {
      return jsonResult({ error: String(err) }, true);
    }
  },
);

// App-only helper 5: delete a non-primary member profile from the UI
server.registerTool(
  "app_delete_profile",
  {
    title: "Delete Member Profile",
    description: "App-only tool to delete a family/friend profile.",
    inputSchema: {
      profileId: z.string().min(1),
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async ({ profileId }) => {
    try {
      const deleted = profileStore.deleteProfile(profileId);
      const { activeProfileId, profiles } = profileStore.listProfiles();
      return jsonResult({ deleted, activeProfileId, profiles }, false, true);
    } catch (err) {
      return jsonResult({ error: String(err) }, true);
    }
  },
);

// App-only helper 6: one-click import body sizes from JD Size Center via CDP
server.registerTool(
  "app_import_jd_sizes",
  {
    title: "Import JD Size Center",
    description: "App-only tool to import self/family body measurements from JD Size Center.",
    inputSchema: {},
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async () => {
    try {
      const res = await syncJdSizeCenterViaCdp(cdp);
      if (res.status !== "OK") {
        return jsonResult(
          {
            status: res.status,
            error: res.humanActionRequired || "京东需要登录验证，请先在购物 Chrome 登录。",
          },
          true,
        );
      }
      const merged = profileStore.mergeImportedProfiles(res.profiles);
      const { activeProfileId, profiles } = profileStore.listProfiles();
      return jsonResult(
        {
          status: "OK",
          imported: res.profiles,
          merged,
          notes: res.notes,
          elapsedMs: res.elapsedMs,
          activeProfileId,
          profiles,
        },
        false,
        true,
      );
    } catch (err) {
      return jsonResult({ error: String(err) }, true);
    }
  },
);

// App-only helper 2: live 0-token checkout recalculation when user toggles checkboxes in UI
server.registerTool(
  "app_recalc_checkout",
  {
    title: "Recalculate Checkout Plan",
    description: "App-only 0-token recalculation triggered by interactive checkboxes.",
    inputSchema: {
      items: z.array(CheckoutItemInputSchema).min(1).max(10),
      walletPlatform: PlatformSchema.optional().default("taobao"),
      allowSplitOrders: z.boolean().optional().default(true),
      thresholdMode: ThresholdBaselineModeSchema.optional().default("before_cash_subsidy"),
    },
    _meta: {
      ui: { visibility: ["app"] },
    },
  },
  async ({ items, walletPlatform, allowSplitOrders, thresholdMode }) => {
    const resolvedWallet =
      ledger.getLatestWallet(walletPlatform) ??
      WalletSnapshotSchema.parse({
        platform: walletPlatform,
        membership: "none",
        memberDiscountRate: 1,
        vouchers: [],
      });
    const plan = solveCheckoutPlan({
      items,
      wallet: resolvedWallet,
      allowSplitOrders,
      thresholdMode,
    });
    return jsonResult(
      {
        plan,
        walletPlatform,
        allowSplitOrders,
        thresholdMode,
      },
      false,
      true,
    );
  },
);

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `[buylens-mcp v2.0.0] Stdio server connected (dataDir=${DATA_DIR}, cdp=${cdp.cdpUrl})`,
  );
}

process.on("SIGINT", () => {
  void cdp.dispose().finally(() => {
    ledger.close();
    process.exit(0);
  });
});
process.on("SIGTERM", () => {
  void cdp.dispose().finally(() => {
    ledger.close();
    process.exit(0);
  });
});

main().catch((err) => {
  console.error("[buylens-mcp] Fatal startup error:", err);
  ledger.close();
  process.exit(1);
});
