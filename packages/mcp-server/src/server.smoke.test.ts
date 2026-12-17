import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

describe("BuyLens v2 MCP Server End-to-End Stdio Smoke Test", () => {
  it("spawns buylens-mcp over stdio, exposes 8 tools, and runs profile + wallet + solver + audit + browser_status", async () => {
    const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "buylens-mcp-smoke-"));
    const serverEntry = path.resolve(import.meta.dirname, "../dist/index.js");
    expect(fs.existsSync(serverEntry)).toBe(true);

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverEntry],
      env: {
        ...process.env,
        BUYLENS_DATA_DIR: tmpDataDir,
        BUYLENS_CDP_URL: "http://127.0.0.1:19333",
      },
    });

    const client = new Client(
      { name: "buylens-smoke-client", version: "1.0.0" },
      { capabilities: {} },
    );

    try {
      await client.connect(transport);

      const toolsResp = await client.listTools();
      const toolNames = toolsResp.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        "app_delete_profile",
        "app_import_jd_sizes",
        "app_recalc_checkout",
        "app_save_profile",
        "app_set_active_profile",
        "app_workbench_state",
        "audit_candidate",
        "browser_inspect_item",
        "browser_search_funnel",
        "browser_status",
        "browser_sync_account",
        "compare_ledger",
        "shopping_profile",
        "solve_checkout_plan",
      ]);

      // Verify MCP App ui:// resource is registered and returns self-contained HTML
      const resourcesResp = await client.listResources();
      const uiRes = resourcesResp.resources.find(
        (r) => r.uri === "ui://buylens/workbench.html",
      );
      expect(uiRes).toBeDefined();
      expect(uiRes?.mimeType).toBe("text/html;profile=mcp-app");
      const readRes = await client.readResource({ uri: "ui://buylens/workbench.html" });
      const htmlContent = (readRes.contents[0] as { text?: string })?.text || "";
      expect(htmlContent).toContain("BuyLens 买手工作台");
      expect(htmlContent.length).toBeGreaterThan(2000);
      expect(htmlContent.length).toBeLessThan(10 * 1024 * 1024);

      const solveToolMeta = toolsResp.tools.find((t) => t.name === "solve_checkout_plan") as any;
      expect(solveToolMeta?._meta?.ui?.resourceUri).toBe("ui://buylens/workbench.html");

      // Regression check: shopping_profile inputSchema must NOT emit array-form tuple items / prefixItems
      const profileTool = toolsResp.tools.find((t) => t.name === "shopping_profile") as any;
      const profileSchemaStr = JSON.stringify(profileTool?.inputSchema ?? {});
      expect(profileSchemaStr).not.toContain("prefixItems");
      expect(profileSchemaStr).toContain('"budgetCentsRange":{"type":"array"');

      // 1. shopping_profile
      const profRes = await client.callTool({
        name: "shopping_profile",
        arguments: { action: "get" },
      });
      const profText = (profRes.content as Array<{ text: string }>)[0]!.text;
      const profJson = JSON.parse(profText);
      expect(profJson.profile.demographics.heightCm).toBe(172);
      expect(profJson.profile.demographics.shoeSize).toBe("42");

      // 2. save live wallet snapshot & run solve_checkout_plan against it
      const walletRes = await client.callTool({
        name: "compare_ledger",
        arguments: {
          action: "save_wallet",
          wallet: {
            platform: "taobao",
            campaignName: "双旦礼遇季",
            campaignEndsAt: "2026-12-19 23:59:59",
            membership: "88vip",
            memberDiscountRate: 0.95,
            hasReturnFreight: true,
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
            ],
          },
        },
      });
      expect(walletRes.isError).toBeFalsy();

      const solveRes = await client.callTool({
        name: "solve_checkout_plan",
        arguments: {
          walletPlatform: "taobao",
          items: [
            {
              id: "belle_a2639am7",
              title: "百丽A2639AM7 杏色 42码",
              platform: "tmall",
              shopName: "百丽男鞋旗舰店",
              qty: 1,
              listedPriceCents: 69900,
              storeDiscountCents: 26000,
              memberDiscountEligible: true,
              cashSubsidyCents: 3800,
              voucherEligible: true,
              voucherScope: "physical",
            },
          ],
        },
      });
      const solveJson = JSON.parse((solveRes.content as Array<{ text: string }>)[0]!.text);
      expect(solveJson.totalPayCents).toBe(35405);
      expect(solveJson.totalPayText).toBe("¥354.05");

      // 3. audit_candidate + compare_ledger get_group
      const auditRes = await client.callTool({
        name: "audit_candidate",
        arguments: {
          candidate: {
            id: "insole_demo",
            compareGroup: "insole",
            category: "insole",
            platform: "jd",
            title: "全掌透气1.5cm增高鞋垫",
            shopName: "迪卡侬京东自营官方旗舰店",
            shopBadges: ["京东自营"],
            listedPriceCents: 5900,
            netPriceCents: 4900,
            specs: { full_length: true, material: "轻质EVA+透气网面", height_cm: 1.5 },
          },
        },
      });
      const auditJson = JSON.parse((auditRes.content as Array<{ text: string }>)[0]!.text);
      expect(auditJson.audit.verdict).toBe("PASS");
      expect(auditJson.audit.trustTier).toBe("T1");

      const groupRes = await client.callTool({
        name: "compare_ledger",
        arguments: { action: "get_group", compareGroup: "insole" },
      });
      const groupJson = JSON.parse((groupRes.content as Array<{ text: string }>)[0]!.text);
      expect(groupJson.count).toBe(1);
      expect(groupJson.candidates[0].id).toBe("insole_demo");

      // 4. browser_status cleanly reports disconnected + launchHint without hanging
      const statusRes = await client.callTool({
        name: "browser_status",
        arguments: {},
      });
      const statusJson = JSON.parse((statusRes.content as Array<{ text: string }>)[0]!.text);
      expect(statusJson.connected).toBe(false);
      expect(statusJson.launchHint).toContain("launch-shopping-chrome.ps1");
    } finally {
      await client.close().catch(() => {});
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    }
  }, 15000);
});
