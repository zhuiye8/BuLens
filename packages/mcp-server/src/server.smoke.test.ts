import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

/** Recursive check for Gemini-unsafe JSON Schema constructs (tuples, $ref, multi-type arrays). */
function findGeminiUnsafeSchemaNodes(node: unknown, p = "", out: string[] = []): string[] {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    node.forEach((v, i) => findGeminiUnsafeSchemaNodes(v, `${p}[${i}]`, out));
    return out;
  }
  const rec = node as Record<string, unknown>;
  if ("prefixItems" in rec) out.push(`${p}.prefixItems`);
  if ("items" in rec && Array.isArray(rec.items)) out.push(`${p}.items(array)`);
  if ("$ref" in rec) out.push(`${p}.$ref=${String(rec.$ref)}`);
  if ("type" in rec && Array.isArray(rec.type)) {
    out.push(`${p}.type=${JSON.stringify(rec.type)}`);
  }
  for (const [k, v] of Object.entries(rec)) {
    findGeminiUnsafeSchemaNodes(v, `${p}.${k}`, out);
  }
  return out;
}

describe("BuyLens v2 (Curato) MCP Server End-to-End Stdio Smoke Test", () => {
  it("exposes 8 model + 8 app tools with zero $ref/tuple/multi-type traps and passes full L1/L2/L3 + app-tool flows", async () => {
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
      { name: "buylens-smoke-client", version: "2.1.0" },
      { capabilities: {} },
    );

    const parseText = (res: Awaited<ReturnType<Client["callTool"]>>) =>
      JSON.parse((res.content as Array<{ text: string }>)[0]!.text);

    try {
      await client.connect(transport);

      const toolsResp = await client.listTools();
      const toolNames = toolsResp.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        "app_delete_profile",
        "app_import_jd_sizes",
        "app_recalc_checkout",
        "app_resolve_proposal",
        "app_save_profile",
        "app_set_active_profile",
        "app_set_mission_status",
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

      const appOnlyTools = toolsResp.tools.filter((t) => {
        const vis = (t as any)._meta?.ui?.visibility;
        return Array.isArray(vis) && vis.includes("app");
      });
      const modelTools = toolsResp.tools.filter((t) => {
        const vis = (t as any)._meta?.ui?.visibility;
        return !(Array.isArray(vis) && vis.includes("app"));
      });
      expect(modelTools.length).toBe(8);
      expect(appOnlyTools.length).toBe(8);

      // Guard ALL 16 tools against Gemini-unsafe tuple schemas, $ref pointers, and multi-type arrays
      for (const t of toolsResp.tools) {
        expect(findGeminiUnsafeSchemaNodes((t as any).inputSchema, t.name)).toEqual([]);
      }

      // Enforce serialized tools/list JSON byte budget
      const toolsListBytes = Buffer.byteLength(JSON.stringify(toolsResp.tools), "utf-8");
      const modelToolsBytes = Buffer.byteLength(JSON.stringify(modelTools), "utf-8");
      expect(toolsListBytes).toBeGreaterThan(5000);
      expect(toolsListBytes).toBeLessThan(39800);
      expect(modelToolsBytes).toBeLessThan(28500);

      const profileTool = toolsResp.tools.find((t) => t.name === "shopping_profile") as any;
      const profileSchemaStr = JSON.stringify(profileTool?.inputSchema ?? {});
      expect(profileSchemaStr).not.toContain("prefixItems");
      expect(profileSchemaStr).not.toContain('"$ref"');
      expect(profileSchemaStr).toContain('"budgetCentsRange":{"type":"array"');

      // Verify MCP App ui:// resource is registered and self-contained (zero external CDN scripts/styles)
      const resourcesResp = await client.listResources();
      const uiRes = resourcesResp.resources.find(
        (r) => r.uri === "ui://buylens/workbench.html",
      );
      expect(uiRes).toBeDefined();
      expect(uiRes?.mimeType).toBe("text/html;profile=mcp-app");
      const readRes = await client.readResource({ uri: "ui://buylens/workbench.html" });
      const htmlContent = (readRes.contents[0] as { text?: string })?.text || "";
      expect(htmlContent).toContain("拾度 · Curato");
      expect(htmlContent).toContain("服饰专项（可选）");
      expect(htmlContent).toContain("尺码与身体（可选）");
      expect(htmlContent).not.toMatch(/<(script|link)\b[^>]+https?:\/\//i);
      expect(htmlContent.length).toBeGreaterThan(2000);
      expect(htmlContent.length).toBeLessThan(10 * 1024 * 1024);

      const solveToolMeta = toolsResp.tools.find((t) => t.name === "solve_checkout_plan") as any;
      expect(solveToolMeta?._meta?.ui?.resourceUri).toBe("ui://buylens/workbench.html");

      // 1. Neutral seed bootstrap + compact member index (no fake 172/42, no full profiles leak)
      const profRes = await client.callTool({
        name: "shopping_profile",
        arguments: { action: "get" },
      });
      const profJson = parseText(profRes);
      expect(profJson.profile.id).toBe("me");
      expect(profJson.profile.displayName).toBe("我自己");
      expect(profJson.profile.demographics.heightCm).toBeUndefined();
      expect(profJson.profile.demographics.shoeSize).toBeUndefined();
      expect(profJson.members).toEqual([{ id: "me", displayName: "我自己", relation: "self" }]);
      expect(profJson.profiles).toBeUndefined();

      // 1b. shopping_profile(action: "list") & distill whitelist enforcement
      const listProfRes = await client.callTool({
        name: "shopping_profile",
        arguments: { action: "list" },
      });
      expect(listProfRes.isError).toBeFalsy();
      expect(parseText(listProfRes).members.length).toBe(1);

      const badDistillRes = await client.callTool({
        name: "shopping_profile",
        arguments: {
          action: "propose_update",
          source: "mission",
          patch: { notes: "不能从任务沉淀写入 notes" },
        },
      });
      expect(badDistillRes.isError).toBe(true);
      expect(parseText(badDistillRes).error).toContain("DISTILL_WHITELIST_VIOLATION");

      // 2. Strict proposal flow (D1=A): propose_update leaves YAML unchanged until app_resolve_proposal(accept:true)
      const propRes = await client.callTool({
        name: "shopping_profile",
        arguments: {
          action: "propose_update",
          patch: {
            principles: ["宁买耐用款不买廉价消耗品"],
            trustedBrands: ["松下", "迪卡侬"],
            globalRules: { avoidBrands: ["杂牌X"], minTrustTier: "T2" },
          },
        },
      });
      expect(propRes.isError).toBeFalsy();
      const propJson = parseText(propRes);
      expect(propJson.proposalCreated).toBe(true);
      expect(propJson.requiresHumanApproval).toBe(true);
      expect(propJson.pendingProposals.length).toBe(1);
      const proposalId = propJson.proposal.id as string;

      // Verify YAML still unchanged before human approval
      const beforeAcceptJson = parseText(
        await client.callTool({ name: "shopping_profile", arguments: { action: "get" } }),
      );
      expect(beforeAcceptJson.profile.trustedBrands).toBeUndefined();
      expect(beforeAcceptJson.pendingProposals.length).toBe(1);

      // Human click resolves proposal via app-only tool
      const resolveRes = await client.callTool({
        name: "app_resolve_proposal",
        arguments: { proposalId, accept: true },
      });
      expect(resolveRes.isError).toBeFalsy();
      const resolveJson = parseText(resolveRes);
      expect(resolveJson.resolved).toBe(true);
      expect(resolveJson.accepted).toBe(true);
      expect(resolveJson.appliedProfile.trustedBrands).toEqual(["松下", "迪卡侬"]);

      // Re-proposing identical values handles EMPTY_PROPOSAL_DIFF cleanly without queuing a no-op proposal
      const emptyDiffRes = await client.callTool({
        name: "shopping_profile",
        arguments: {
          action: "propose_update",
          patch: { trustedBrands: ["松下", "迪卡侬"] },
        },
      });
      expect(emptyDiffRes.isError).toBeFalsy();
      const emptyDiffJson = parseText(emptyDiffRes);
      expect(emptyDiffJson.proposalCreated).toBe(false);
      expect(emptyDiffJson.noChanges).toBe(true);
      expect(emptyDiffJson.code).toBe("EMPTY_PROPOSAL_DIFF");
      expect(emptyDiffJson.pendingProposals.length).toBe(0);

      // 2b. Deprecated `update` alias routes to propose_update + STALE_BASE_HASH guard via app_save_profile
      const aliasPropJson = parseText(
        await client.callTool({
          name: "shopping_profile",
          arguments: {
            action: "update",
            patch: { preferredChannels: ["京东自营"] },
          },
        }),
      );
      expect(aliasPropJson.proposalCreated).toBe(true);
      expect(aliasPropJson.deprecatedAlias).toBe(true);
      const stalePropId = aliasPropJson.proposal.id as string;

      // Modify profile via app_save_profile (patch + preserve notes) so proposal baseHash goes stale
      const saveRes = await client.callTool({
        name: "app_save_profile",
        arguments: {
          profileId: "me",
          patch: { notes: "对噪音敏感" },
        },
      });
      expect(saveRes.isError).toBeFalsy();
      const saveJson = parseText(saveRes);
      expect(saveJson.profile.notes).toBe("对噪音敏感");
      expect(saveJson.profile.trustedBrands).toEqual(["松下", "迪卡侬"]);

      const staleRes = await client.callTool({
        name: "app_resolve_proposal",
        arguments: { proposalId: stalePropId, accept: true },
      });
      expect(staleRes.isError).toBe(true);
      const staleJson = parseText(staleRes);
      expect(staleJson.code).toBe("STALE_BASE_HASH");
      expect(Array.isArray(staleJson.reDiff)).toBe(true);
      expect(staleJson.reDiff.length).toBeGreaterThan(0);

      // Cleanly reject the stale proposal
      const rejectRes = await client.callTool({
        name: "app_resolve_proposal",
        arguments: { proposalId: stalePropId, accept: false },
      });
      expect(rejectRes.isError).toBeFalsy();

      // 2c. app_save_profile(create + unset), app_set_active_profile, shopping_profile(set_active),
      //     and app_delete_profile cleaning up orphaned pending proposals
      const createMemberRes = await client.callTool({
        name: "app_save_profile",
        arguments: {
          profileId: "mom",
          create: { displayName: "妈妈", relation: "family" },
          patch: { demographics: { region: "上海", heightCm: 162 }, notes: "临时备注" },
          setActive: true,
        },
      });
      expect(createMemberRes.isError).toBeFalsy();
      const createMemberJson = parseText(createMemberRes);
      expect(createMemberJson.profile.id).toBe("mom");
      expect(createMemberJson.activeProfileId).toBe("mom");

      // Unset a whitelisted field via app_save_profile
      const unsetRes = await client.callTool({
        name: "app_save_profile",
        arguments: {
          profileId: "mom",
          unset: ["notes", "demographics.region"],
        },
      });
      expect(unsetRes.isError).toBeFalsy();
      const unsetJson = parseText(unsetRes);
      expect(unsetJson.profile.notes).toBeUndefined();
      expect(unsetJson.profile.demographics.region).toBeUndefined();
      expect(unsetJson.profile.demographics.heightCm).toBe(162);

      // Switch back via shopping_profile(set_active) and app_set_active_profile
      const setActiveModelRes = await client.callTool({
        name: "shopping_profile",
        arguments: { action: "set_active", profileId: "me" },
      });
      expect(setActiveModelRes.isError).toBeFalsy();
      expect(parseText(setActiveModelRes).activeProfileId).toBe("me");

      const setActiveAppRes = await client.callTool({
        name: "app_set_active_profile",
        arguments: { profileId: "mom" },
      });
      expect(setActiveAppRes.isError).toBeFalsy();
      expect(parseText(setActiveAppRes).activeProfileId).toBe("mom");

      // Create a pending proposal for "mom", then delete "mom" -> proposal must be auto-rejected
      const momPropRes = await client.callTool({
        name: "shopping_profile",
        arguments: {
          action: "propose_update",
          profileId: "mom",
          patch: { trustedBrands: ["飞利浦"] },
        },
      });
      expect(parseText(momPropRes).pendingProposals.length).toBe(1);

      const delMomRes = await client.callTool({
        name: "app_delete_profile",
        arguments: { profileId: "mom" },
      });
      expect(delMomRes.isError).toBeFalsy();
      const delMomJson = parseText(delMomRes);
      expect(delMomJson.deleted).toBe(true);
      expect(delMomJson.rejectedProposalsCount).toBe(1);
      expect(delMomJson.pendingProposals).toEqual([]);
      expect(delMomJson.activeProfileId).toBe("me");

      // 3. L2 Mission validation & lifecycle: reject "__unfiled__" and unknown memberId
      const badIdRes = await client.callTool({
        name: "compare_ledger",
        arguments: {
          action: "upsert_mission",
          mission: { id: "__unfiled__", title: "非法ID任务" },
        },
      });
      expect(badIdRes.isError).toBe(true);
      expect(parseText(badIdRes).error).toContain("RESERVED_MISSION_ID");

      const badMemberRes = await client.callTool({
        name: "compare_ledger",
        arguments: {
          action: "upsert_mission",
          mission: { id: "m_ghost", title: "未知成员任务", memberId: "ghost_member" },
        },
      });
      expect(badMemberRes.isError).toBe(true);
      expect(parseText(badMemberRes).error).toContain("MEMBER_NOT_FOUND");

      const nowMonth = new Date().toISOString().slice(0, 7);
      const upsertMissionRes = await client.callTool({
        name: "compare_ledger",
        arguments: {
          action: "upsert_mission",
          mission: {
            id: "m_fan_desk",
            title: "书房静音循环扇",
            scenario: "1.4m 书桌用，睡眠档噪音要低",
            anchors: [{ label: "1.4m 书桌", note: "底座不宜过大" }],
            budget: { maxCents: 40000 },
            categoryRules: {
              desk_fan: {
                label: "书房静音循环扇",
                minTrustTier: "T2",
                requiredSpecs: ["noise_db", "power_w"],
                numericRanges: {
                  noise_db: { max: 35, hardMax: 42, unit: "dB" },
                },
              },
            },
            research: {
              question: "300元内静音直流循环扇怎么选",
              generatedAt: new Date().toISOString(),
              leads: [
                {
                  name: "艾美特 FA18-AD21",
                  kind: "product",
                  claim: "直流变频电机，一档实测约 28dB",
                  sources: [
                    {
                      url: "https://post.smzdm.com/p/123456/",
                      publishedAt: nowMonth,
                      stance: "pro",
                      type: "measurement",
                    },
                    {
                      url: "https://www.zhihu.com/question/987654",
                      publishedAt: nowMonth,
                      stance: "neutral",
                      type: "forum_ugc",
                    },
                  ],
                  negativeCheck: {
                    query: "艾美特 FA18-AD21 翻车 异响 差评",
                    sourceUrls: ["https://www.zhihu.com/question/987654"],
                    verdict: "minor",
                    notes: "少数反馈摇头限位声音略响",
                  },
                },
              ],
              pitfalls: ["虚标静音分贝，注意区分交流电机与直流无刷"],
              platformQueries: ["艾美特 直流变频 循环扇 静音"],
            },
          },
        },
      });
      expect(upsertMissionRes.isError).toBeFalsy();
      const missionJson = parseText(upsertMissionRes);
      expect(missionJson.saved).toBe(true);
      expect(missionJson.mission.id).toBe("m_fan_desk");
      expect(missionJson.mission.research).toBeUndefined();
      expect(missionJson.mission.untrustedWebNotes.question).toContain("静音直流循环扇");
      expect(missionJson.mission.researchAssessment.counts.ready).toBe(1);
      // List summary in model text omits 16KB untrustedWebNotes fan-out
      expect(missionJson.missions[0].untrustedWebNotes).toBeUndefined();
      expect(missionJson.missions[0].researchSummary.counts.ready).toBe(1);

      // 3b. list_missions + get_mission (single mission returns untrustedWebNotes; list omits it)
      const listMissionsJson = parseText(
        await client.callTool({
          name: "compare_ledger",
          arguments: { action: "list_missions", status: "active" },
        }),
      );
      expect(listMissionsJson.count).toBe(1);
      expect(listMissionsJson.missions[0].untrustedWebNotes).toBeUndefined();
      expect(listMissionsJson.missions[0].hasResearchBrief).toBe(true);

      const getMissionJson = parseText(
        await client.callTool({
          name: "compare_ledger",
          arguments: { action: "get_mission", missionId: "m_fan_desk" },
        }),
      );
      expect(getMissionJson.mission.untrustedWebNotes.question).toContain("静音直流循环扇");

      // 4. compare_ledger({}) aux_pane launch returns compact missions + pendingProposals
      const wbJson = parseText(
        await client.callTool({ name: "compare_ledger", arguments: {} }),
      );
      expect(wbJson.view).toBe("workbench");
      expect(wbJson.missions.length).toBe(1);
      expect(wbJson.missions[0].untrustedWebNotes).toBeUndefined();
      expect(Array.isArray(wbJson.pendingProposals)).toBe(true);

      // 5. audit_candidate(missionId) with non-apparel specs + unitPrice + ruleSource
      const auditRes = await client.callTool({
        name: "audit_candidate",
        arguments: {
          missionId: "m_fan_desk",
          unitQuantity: 2.5,
          unit: "kg",
          candidate: {
            id: "fan_airmate_jd",
            compareGroup: "desk_fan",
            category: "desk_fan",
            platform: "jd",
            title: "艾美特直流变频空气循环扇 FA18-AD21",
            shopName: "艾美特京东自营官方旗舰店",
            shopBadges: ["京东自营"],
            listedPriceCents: 32900,
            netPriceCents: 25000,
            specs: { noise_db: 28, power_w: 24, motor: "直流无刷" },
          },
        },
      });
      expect(auditRes.isError).toBeFalsy();
      const auditJson = parseText(auditRes);
      expect(auditJson.audit.verdict).toBe("PASS");
      expect(auditJson.audit.trustTier).toBe("T1");
      expect(auditJson.audit.ruleSource).toBe("L2");
      expect(auditJson.audit.unitPrice.displayText).toBe("¥10.00/100g");

      const groupJson = parseText(
        await client.callTool({
          name: "compare_ledger",
          arguments: { action: "get_group", compareGroup: "desk_fan", missionId: "m_fan_desk" },
        }),
      );
      expect(groupJson.count).toBe(1);
      expect(groupJson.candidates[0].id).toBe("fan_airmate_jd");
      expect(groupJson.candidates[0].missionId).toBe("m_fan_desk");
      expect(groupJson.candidates[0].ruleSource).toBe("L2");
      expect(groupJson.candidates[0].specs.noise_db).toBe(28);
      expect(groupJson.candidates[0].unitPrice.displayText).toBe("¥10.00/100g");

      // Save an unfiled candidate -> query via missionId: "__unfiled__" -> verify app_workbench_state -> delete_candidate
      const unfiledAuditJson = parseText(
        await client.callTool({
          name: "audit_candidate",
          arguments: {
            saveToLedger: true,
            candidate: {
              id: "unfiled_demo",
              compareGroup: "misc",
              category: "misc",
              platform: "jd",
              title: "测试商品",
              shopName: "京东自营旗舰店",
              shopBadges: ["京东自营"],
              netPriceCents: 9900,
            },
          },
        }),
      );
      expect(unfiledAuditJson.missionHint).toContain("m_fan_desk");

      const unfiledGroupJson = parseText(
        await client.callTool({
          name: "compare_ledger",
          arguments: { action: "get_group", missionId: "__unfiled__" },
        }),
      );
      expect(unfiledGroupJson.count).toBe(1);
      expect(unfiledGroupJson.candidates[0].id).toBe("unfiled_demo");

      const wbAppStateRes = await client.callTool({
        name: "app_workbench_state",
        arguments: { missionId: "__unfiled__", walletPlatform: "tmall" },
      });
      expect(wbAppStateRes.isError).toBeFalsy();
      const wbAppStateJson = parseText(wbAppStateRes);
      expect(wbAppStateJson.unfiledGroupCount).toBe(1);
      expect(wbAppStateJson.walletPlatform).toBe("taobao");
      expect(wbAppStateJson.candidates[0].id).toBe("unfiled_demo");

      const delCandJson = parseText(
        await client.callTool({
          name: "compare_ledger",
          arguments: { action: "delete_candidate", candidateId: "unfiled_demo" },
        }),
      );
      expect(delCandJson.deleted).toBe(true);

      // 6. close_mission + app_set_mission_status (completed -> archived)
      const closeRes = await client.callTool({
        name: "compare_ledger",
        arguments: {
          action: "close_mission",
          missionId: "m_fan_desk",
          status: "completed",
          outcome: {
            summary: "最终选定艾美特京东自营款",
            chosenCandidateIds: ["fan_airmate_jd"],
          },
        },
      });
      expect(closeRes.isError).toBeFalsy();
      expect(parseText(closeRes).mission.status).toBe("completed");

      const archiveRes = await client.callTool({
        name: "app_set_mission_status",
        arguments: { missionId: "m_fan_desk", status: "archived" },
      });
      expect(archiveRes.isError).toBeFalsy();
      expect(parseText(archiveRes).mission.status).toBe("archived");

      // 7. save live wallet snapshots (incl. tmall -> taobao normalization) & verify checkout + app_recalc_checkout
      const staleJdRes = await client.callTool({
        name: "compare_ledger",
        arguments: {
          action: "save_wallet",
          wallet: {
            platform: "jd",
            membership: "jd_plus",
            memberDiscountRate: 1,
            vouchers: [],
            syncedAt: new Date(Date.now() - 180 * 60 * 1000).toISOString(),
          },
        },
      });
      expect(staleJdRes.isError).toBeFalsy();
      const staleSolveJson = parseText(
        await client.callTool({
          name: "solve_checkout_plan",
          arguments: {
            walletPlatform: "jd",
            items: [
              {
                id: "jd_test_item",
                title: "测试商品",
                platform: "jd",
                shopName: "京东自营",
                qty: 1,
                listedPriceCents: 10000,
              },
            ],
          },
        }),
      );
      expect(staleSolveJson.walletStale).toBe(true);
      expect(staleSolveJson.walletSyncedMinutesAgo).toBeGreaterThanOrEqual(179);
      expect(staleSolveJson.warnings.some((w: string) => w.includes("超过 120 分钟"))).toBe(true);

      // Save Taobao 88VIP wallet (using "tmall" to verify save_wallet normalizes to "taobao")
      const walletRes = await client.callTool({
        name: "compare_ledger",
        arguments: {
          action: "save_wallet",
          wallet: {
            platform: "tmall",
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
      expect(parseText(walletRes).wallet.platform).toBe("taobao");

      const listWalletsJson = parseText(
        await client.callTool({ name: "compare_ledger", arguments: { action: "list_wallets" } }),
      );
      expect(listWalletsJson.wallets.length).toBe(2);

      // Critical P0 regression: omit walletPlatform with a "tmall" item -> resolves saved "taobao" 88VIP wallet!
      const belleItem = {
        id: "belle_a2639am7",
        title: "百丽A2639AM7 杏色 42码",
        platform: "tmall" as const,
        shopName: "百丽男鞋旗舰店",
        qty: 1,
        listedPriceCents: 69900,
        storeDiscountCents: 26000,
        memberDiscountEligible: true,
        cashSubsidyCents: 3800,
        voucherEligible: true,
        voucherScope: "physical" as const,
      };
      const solveRes = await client.callTool({
        name: "solve_checkout_plan",
        arguments: {
          items: [belleItem],
        },
      });
      const solveJson = parseText(solveRes);
      expect(solveJson.totalPayCents).toBe(35405);
      expect(solveJson.totalPayText).toBe("¥354.05");
      expect(solveJson.walletStale).toBe(false);
      expect(solveJson.walletSyncedMinutesAgo).toBe(0);
      expect(solveJson.walletPlatform).toBe("taobao");
      // Model text payload stays compact (UI-only fields stay in structuredContent)
      expect(solveJson.inputItems).toBeUndefined();
      expect((solveRes as any).structuredContent?.inputItems?.length).toBe(1);

      // app_recalc_checkout with walletPlatform: "tmall" also resolves saved "taobao" 88VIP wallet
      const recalcRes = await client.callTool({
        name: "app_recalc_checkout",
        arguments: {
          walletPlatform: "tmall",
          items: [belleItem],
        },
      });
      expect(recalcRes.isError).toBeFalsy();
      const recalcJson = parseText(recalcRes);
      expect(recalcJson.plan.totalPayCents).toBe(35405);
      expect(recalcJson.walletPlatform).toBe("taobao");
      expect(recalcJson.walletStale).toBe(false);

      // 8. browser_status cleanly reports disconnected + launchHint without hanging
      const statusJson = parseText(
        await client.callTool({ name: "browser_status", arguments: {} }),
      );
      expect(statusJson.connected).toBe(false);
      expect(statusJson.launchHint).toContain("launch-shopping-chrome.ps1");
    } finally {
      await client.close().catch(() => {});
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    }
  }, 20000);

  it("exposes only the 8 model-visible tools when CURATO_DISABLE_APP_TOOLS=1 (DSH/headless mode)", async () => {
    const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "buylens-mcp-headless-"));
    const serverEntry = path.resolve(import.meta.dirname, "../dist/index.js");
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverEntry],
      env: {
        ...process.env,
        BUYLENS_DATA_DIR: tmpDataDir,
        BUYLENS_CDP_URL: "http://127.0.0.1:19334",
        CURATO_DISABLE_APP_TOOLS: "1",
      },
      stderr: "pipe",
    });
    const client = new Client({ name: "buylens-headless-smoke", version: "2.1.0" });
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name).sort();
      expect(names).toEqual([
        "audit_candidate",
        "browser_inspect_item",
        "browser_search_funnel",
        "browser_status",
        "browser_sync_account",
        "compare_ledger",
        "shopping_profile",
        "solve_checkout_plan",
      ]);
      expect(names.some((n) => n.startsWith("app_"))).toBe(false);
    } finally {
      await client.close().catch(() => {});
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    }
  }, 15000);
});
