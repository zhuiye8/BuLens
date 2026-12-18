import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  auditCandidate,
  formatYuan,
  isDirectProfileWriteAllowed,
  validateDistillPatch,
  type Mission,
  type ProfileStore,
  type ShoppingLedger,
} from "@buylens/core";
import { syncJdSizeCenterViaCdp, type ShoppingCdpClient } from "@buylens/browser-cdp";
import {
  decorateWallets,
  formatGroupCandidates,
  formatMissionForModel,
  formatMissionForUi,
  formatMissionSummaryForModel,
  jsonResult,
  normalizeWalletPlatform,
  RESERVED_MISSION_ID,
  resolveCheckoutWithWallet,
  resolveMissionFilter,
  WORKBENCH_APP_URI,
} from "../helpers.js";
import {
  createCandidateAuditInputSchema,
  freshCheckoutItemInputSchema,
  freshMissionOutcomeSchema,
  freshMissionPatchSchema,
  freshMissionStatusSchema,
  freshPlatformSchema,
  freshProfilePatchSchema,
  freshProfileUnsetPathSchema,
  freshProposalSourceSchema,
  freshThresholdBaselineModeSchema,
  freshWalletSnapshotSchema,
} from "../schemas.js";

export interface ShoppingToolsDeps {
  server: McpServer;
  profileStore: ProfileStore;
  ledger: ShoppingLedger;
  cdp: ShoppingCdpClient;
}

export function registerShoppingTools({
  server,
  profileStore,
  ledger,
  cdp,
}: ShoppingToolsDeps): void {
  // 5. shopping_profile (L1 global memory: target profile + compact member index; proposal-only writes by default)
  server.registerTool(
    "shopping_profile",
    {
      title: "成员与偏好档案面板",
      description:
        "Manage persistent multi-member L1 shopping profiles in cache-stable sorted YAML or import sizes from JD Size Center. Model writes use propose_update (alias: update) to queue a human-confirmed diff proposal without mutating YAML directly.",
      inputSchema: {
        action: z
          .enum(["get", "list", "set_active", "propose_update", "update", "import_jd_sizes"])
          .optional()
          .default("get"),
        profileId: z.string().max(64).optional().describe("Target member ID (defaults to active member)"),
        patch: freshProfilePatchSchema().optional().describe("Partial L1 profile fields to merge"),
        unset: z
          .array(freshProfileUnsetPathSchema())
          .max(50)
          .optional()
          .describe("Whitelisted dotted field paths to clear"),
        source: freshProposalSourceSchema()
          .optional()
          .default("chat")
          .describe("Origin of proposal: chat or mission (mission enforces distill whitelist)"),
        missionId: z.string().max(64).optional().describe("Optional mission ID when distilling"),
      },
      _meta: {
        ui: { resourceUri: WORKBENCH_APP_URI },
      },
    },
    async ({ action, profileId, patch, unset, source, missionId }) => {
      try {
        const wrapCompact = (extra: Record<string, unknown>) => {
          const { activeProfileId, members } = profileStore.listProfileSummaries();
          return jsonResult(
            {
              view: "profiles",
              activeProfileId,
              members,
              ...extra,
            },
            false,
            true,
          );
        };

        switch (action) {
          case "get": {
            const loaded = profileStore.getProfile(profileId);
            return wrapCompact({
              profile: loaded,
              pendingProposals: ledger.listPendingProposals(loaded.id),
            });
          }
          case "list": {
            return wrapCompact({
              pendingProposals: ledger.listPendingProposals(),
            });
          }
          case "set_active": {
            if (!profileId) {
              return jsonResult({ error: "profileId is required for set_active" }, true);
            }
            const active = profileStore.setActiveProfileId(profileId);
            return wrapCompact({
              switched: true,
              profile: active,
              pendingProposals: ledger.listPendingProposals(active.id),
            });
          }
          case "propose_update":
          case "update": {
            const safePatch = patch ?? {};
            const safeUnset = unset ?? [];
            if (Object.keys(safePatch).length === 0 && safeUnset.length === 0) {
              return jsonResult(
                { error: "patch or non-empty unset is required for propose_update" },
                true,
              );
            }
            const target = profileStore.getProfile(profileId);
            const deprecatedAlias = action === "update";

            if (isDirectProfileWriteAllowed()) {
              if (source === "mission") {
                const distillCheck = validateDistillPatch(safePatch, safeUnset);
                if (!distillCheck.ok) {
                  return jsonResult(
                    { error: `DISTILL_WHITELIST_VIOLATION: ${distillCheck.reason}` },
                    true,
                  );
                }
              }
              const applied = profileStore.patchProfile(target.id, safePatch, safeUnset);
              return wrapCompact({
                directWriteApplied: true,
                ...(deprecatedAlias ? { deprecatedAlias: true } : {}),
                profile: applied.profile,
                diff: applied.diff,
                pendingProposals: ledger.listPendingProposals(target.id),
              });
            }

            try {
              const proposal = ledger.createProfileProposal({
                memberId: target.id,
                currentProfile: target,
                patch: safePatch,
                unset: safeUnset,
                source,
                missionId,
              });
              const pendingProposals = ledger.listPendingProposals(target.id);
              return wrapCompact({
                proposalCreated: true,
                requiresHumanApproval: true,
                ...(deprecatedAlias ? { deprecatedAlias: true } : {}),
                profile: target,
                proposal,
                pendingProposals,
              });
            } catch (propErr) {
              const msg = String(propErr);
              if (msg.includes("EMPTY_PROPOSAL_DIFF")) {
                return wrapCompact({
                  proposalCreated: false,
                  noChanges: true,
                  code: "EMPTY_PROPOSAL_DIFF",
                  message: "Profile already matches the proposed fields; no proposal was created.",
                  ...(deprecatedAlias ? { deprecatedAlias: true } : {}),
                  profile: target,
                  pendingProposals: ledger.listPendingProposals(target.id),
                });
              }
              throw propErr;
            }
          }
          case "import_jd_sizes": {
            const res = await syncJdSizeCenterViaCdp(cdp);
            if (res.status !== "OK") {
              return jsonResult(res as unknown as Record<string, unknown>);
            }
            const merged = profileStore.mergeImportedProfiles(res.profiles);
            const loaded = profileStore.getProfile(profileId);
            return wrapCompact({
              profile: loaded,
              imported: res.profiles,
              merged,
              elapsedMs: res.elapsedMs,
              notes: res.notes,
              pendingProposals: ledger.listPendingProposals(loaded.id),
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
        "Run deterministic 0-token all-category audit (globalRules, L1/L2 merged category rules, T1-T4 trust, unit price, fabric/fit when required, Fail-Closed capping). Resolves profile via profileId > mission.memberId > active member.",
      inputSchema: {
        candidate: createCandidateAuditInputSchema(),
        profileId: z.string().max(64).optional().describe("Explicit member ID (overrides mission/active)"),
        missionId: z.string().min(1).max(64).optional().describe("Optional L2 mission ID"),
        unitQuantity: z.number().positive().optional().describe("Quantity for unit-price normalization"),
        unit: z.string().min(1).max(16).optional().describe("Unit (g/kg/斤/ml/L/片/抽/粒)"),
        saveToLedger: z.boolean().optional().default(true),
      },
    },
    async ({ candidate, profileId, missionId, unitQuantity, unit, saveToLedger }) => {
      try {
        const effectiveMissionId = missionId ?? candidate.missionId;
        let mission: Mission | undefined;
        if (effectiveMissionId) {
          const found = ledger.getMission(effectiveMissionId);
          if (!found) {
            return jsonResult(
              { error: `MISSION_NOT_FOUND: Mission "${effectiveMissionId}" does not exist.` },
              true,
            );
          }
          mission = found;
        }

        const resolvedProfileId = profileId ?? mission?.memberId;
        const profile = profileStore.getProfile(resolvedProfileId);

        const normalizedCandidate = {
          ...candidate,
          ...(effectiveMissionId ? { missionId: effectiveMissionId } : {}),
          ...(unitQuantity !== undefined ? { unitQuantity } : {}),
          ...(unit !== undefined ? { unit } : {}),
        };

        const audit = auditCandidate(normalizedCandidate, profile, mission);
        if (saveToLedger) {
          ledger.upsertCandidate(normalizedCandidate, audit, effectiveMissionId);
        }

        let missionHint: string | undefined;
        if (!effectiveMissionId) {
          const activeMissions = ledger.listMissions({ status: "active" });
          if (activeMissions.length > 0) {
            const preview = activeMissions
              .slice(0, 3)
              .map((m) => `${m.id}（${m.title}）`)
              .join("、");
            missionHint = `当前有 ${activeMissions.length} 个进行中购物任务（${preview}）；如需归档到任务，请显式传入 missionId。`;
          }
        }

        return jsonResult({
          savedToLedger: saveToLedger,
          ...(effectiveMissionId ? { missionId: effectiveMissionId } : {}),
          auditedForProfileId: profile.id,
          auditedForName: profile.displayName,
          netPriceText: formatYuan(normalizedCandidate.netPriceCents),
          audit,
          ...(missionHint ? { missionHint } : {}),
        });
      } catch (err) {
        return jsonResult({ error: String(err) }, true);
      }
    },
  );

  // 7. compare_ledger (L2 missions + compare groups + L3 wallets + aux_pane workbench entrypoint)
  server.registerTool(
    "compare_ledger",
    {
      title: "拾度 · Curato 任务与横评账本",
      description:
        "Manage L2 shopping missions (with Step 0 ResearchBrief), cross-store candidate compare groups, and live wallet snapshots in SQLite. Calling with `{}` opens the aux_pane Workbench.",
      inputSchema: {
        action: z
          .enum([
            "list_groups",
            "get_group",
            "delete_candidate",
            "list_wallets",
            "save_wallet",
            "list_missions",
            "get_mission",
            "upsert_mission",
            "close_mission",
          ])
          .optional()
          .default("list_groups"),
        compareGroup: z.string().max(64).optional(),
        missionId: z
          .string()
          .max(64)
          .optional()
          .describe("Mission ID filter or target (use '__unfiled__' for legacy rows)"),
        candidateId: z.string().max(64).optional(),
        wallet: freshWalletSnapshotSchema().optional(),
        mission: freshMissionPatchSchema()
          .optional()
          .describe("Mission fields to create or patch (for upsert_mission)"),
        status: freshMissionStatusSchema()
          .optional()
          .describe("Filter for list_missions or target status for close_mission"),
        memberId: z.string().max(64).optional().describe("Member ID filter for list_missions"),
        outcome: freshMissionOutcomeSchema()
          .optional()
          .describe("Closing summary & chosen candidate IDs"),
      },
      _meta: {
        ui: { resourceUri: WORKBENCH_APP_URI },
        "com.google.antigravity/ui": {
          entrypoints: [{ type: "aux_pane", title: "拾度 · Curato" }],
        },
      },
    },
    async ({
      action,
      compareGroup,
      missionId,
      candidateId,
      wallet,
      mission,
      status,
      memberId,
      outcome,
    }) => {
      try {
        const missionFilter = resolveMissionFilter(missionId);
        const wallets = decorateWallets(ledger.listWallets());

        switch (action) {
          case "list_groups": {
            const groups = ledger.listAllGroups(missionFilter);
            const allMissions = ledger.listMissions();
            const pendingProposals = ledger.listPendingProposals();
            const firstGroup = compareGroup || groups[0]?.compareGroup;
            const candidates = firstGroup
              ? formatGroupCandidates(ledger, firstGroup, missionFilter)
              : [];
            const base = {
              view: "workbench",
              ...(missionId ? { missionId } : {}),
              pendingProposals,
              groups,
              wallets,
              compareGroup: firstGroup,
              candidates,
            };
            return jsonResult(
              {
                ...base,
                missions: allMissions.map((m) => formatMissionSummaryForModel(ledger, m)),
              },
              false,
              {
                ...base,
                missions: allMissions.map((m) => formatMissionForUi(ledger, m)),
              },
            );
          }
          case "get_group": {
            const groups = ledger.listAllGroups(missionFilter);
            const target = compareGroup || groups[0]?.compareGroup;
            if (!target) {
              return jsonResult(
                {
                  view: "compare",
                  ...(missionId ? { missionId } : {}),
                  groups,
                  wallets,
                  count: 0,
                  candidates: [],
                },
                false,
                true,
              );
            }
            const candidates = formatGroupCandidates(ledger, target, missionFilter);
            return jsonResult(
              {
                view: "compare",
                ...(missionId ? { missionId } : {}),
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
          case "list_wallets": {
            const groups = ledger.listAllGroups(missionFilter);
            return jsonResult({ wallets, groups }, false, true);
          }
          case "save_wallet": {
            if (!wallet) {
              return jsonResult({ error: "wallet snapshot is required" }, true);
            }
            const saved = ledger.saveWalletSnapshot({
              ...wallet,
              platform: normalizeWalletPlatform(wallet.platform),
            });
            return jsonResult({ saved: true, wallet: saved });
          }
          case "list_missions": {
            const filtered = ledger.listMissions({ status, memberId });
            const pendingProposals = ledger.listPendingProposals(memberId);
            const groups = ledger.listAllGroups();
            return jsonResult(
              {
                view: "missions",
                count: filtered.length,
                missions: filtered.map((m) => formatMissionSummaryForModel(ledger, m)),
                pendingProposals,
                groups,
                wallets,
              },
              false,
              {
                view: "missions",
                count: filtered.length,
                missions: filtered.map((m) => formatMissionForUi(ledger, m)),
                pendingProposals,
                groups,
                wallets,
              },
            );
          }
          case "get_mission": {
            if (!missionId) {
              return jsonResult({ error: "missionId is required for get_mission" }, true);
            }
            const found = ledger.getMission(missionId);
            if (!found) {
              return jsonResult(
                { error: `MISSION_NOT_FOUND: Mission "${missionId}" does not exist.` },
                true,
              );
            }
            const allMissions = ledger.listMissions();
            const groups = ledger.listAllGroups(found.id);
            const pendingProposals = ledger.listPendingProposals(found.memberId);
            return jsonResult(
              {
                view: "missions",
                mission: formatMissionForModel(ledger, found),
                missions: allMissions.map((m) => formatMissionSummaryForModel(ledger, m)),
                groups,
                pendingProposals,
                wallets,
              },
              false,
              {
                view: "missions",
                mission: formatMissionForUi(ledger, found),
                missions: allMissions.map((m) => formatMissionForUi(ledger, m)),
                groups,
                pendingProposals,
                wallets,
              },
            );
          }
          case "upsert_mission": {
            if (!mission) {
              return jsonResult({ error: "mission object is required for upsert_mission" }, true);
            }
            const patchId = mission.id ?? missionId;
            if (patchId === RESERVED_MISSION_ID) {
              return jsonResult(
                {
                  error: `RESERVED_MISSION_ID: Mission ID "${RESERVED_MISSION_ID}" is reserved for unfiled records.`,
                },
                true,
              );
            }
            const existing = patchId ? ledger.getMission(patchId) : null;
            const targetMemberId =
              mission.memberId ?? existing?.memberId ?? profileStore.getActiveProfileId();
            let resolvedProfile;
            try {
              resolvedProfile = profileStore.getProfile(targetMemberId);
            } catch {
              return jsonResult(
                {
                  error: `MEMBER_NOT_FOUND: Member profile "${targetMemberId}" does not exist. Use shopping_profile(action:"list") to inspect valid member IDs.`,
                },
                true,
              );
            }
            const patchToSave = {
              ...mission,
              ...(patchId ? { id: patchId } : {}),
              memberId: resolvedProfile.id,
            };
            const saved = ledger.upsertMission(patchToSave);
            const allMissions = ledger.listMissions();
            const groups = ledger.listAllGroups(saved.id);
            return jsonResult(
              {
                view: "missions",
                saved: true,
                mission: formatMissionForModel(ledger, saved),
                missions: allMissions.map((m) => formatMissionSummaryForModel(ledger, m)),
                groups,
                wallets,
              },
              false,
              {
                view: "missions",
                saved: true,
                mission: formatMissionForUi(ledger, saved),
                missions: allMissions.map((m) => formatMissionForUi(ledger, m)),
                groups,
                wallets,
              },
            );
          }
          case "close_mission": {
            if (!missionId) {
              return jsonResult({ error: "missionId is required for close_mission" }, true);
            }
            if (status === "active") {
              return jsonResult(
                { error: 'close_mission requires status "completed" or "archived"' },
                true,
              );
            }
            const closeStatus: "completed" | "archived" =
              status === "archived" ? "archived" : "completed";
            const closed = ledger.closeMission(missionId, closeStatus, outcome);
            const allMissions = ledger.listMissions();
            return jsonResult(
              {
                view: "missions",
                closed: true,
                mission: formatMissionSummaryForModel(ledger, closed),
                missions: allMissions.map((m) => formatMissionSummaryForModel(ledger, m)),
                wallets,
              },
              false,
              {
                view: "missions",
                closed: true,
                mission: formatMissionForUi(ledger, closed),
                missions: allMissions.map((m) => formatMissionForUi(ledger, m)),
                wallets,
              },
            );
          }
        }
      } catch (err) {
        return jsonResult({ error: String(err) }, true);
      }
    },
  );

  // 8. solve_checkout_plan (MCP App enabled — interactive checkout/split calculator + wallet freshness)
  server.registerTool(
    "solve_checkout_plan",
    {
      title: "凑单与拆单精算",
      description:
        "0-token deterministic integer-cent 5-layer checkout, multi-order optimal voucher splitting (88VIP & JD PLUS mutex), gap hints, filler optimization, dual-mode threshold check, and return simulation.",
      inputSchema: {
        items: z.array(freshCheckoutItemInputSchema()).min(1).max(10),
        walletPlatform: freshPlatformSchema()
          .optional()
          .describe("Load latest saved wallet for this platform"),
        wallet: freshWalletSnapshotSchema().optional().describe("Inline real-time wallet snapshot"),
        fillerPool: z.array(freshCheckoutItemInputSchema()).optional(),
        thresholdMode: freshThresholdBaselineModeSchema().optional().default("before_cash_subsidy"),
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
        const { plan, walletPlatform: resolvedPlatform, freshness } = resolveCheckoutWithWallet(
          ledger,
          {
            items,
            walletPlatform,
            wallet,
            fillerPool,
            thresholdMode,
            allowSplitOrders,
            maxSubOrders,
          },
        );

        const modelPayload = {
          ...plan,
          walletSyncedMinutesAgo: freshness.walletSyncedMinutesAgo,
          walletStale: freshness.walletStale,
          walletPlatform: resolvedPlatform,
          allowSplitOrders,
          thresholdMode,
        };

        const uiPayload = {
          ...modelPayload,
          view: "checkout",
          inputItems: items,
          wallets: decorateWallets(ledger.listWallets()),
          groups: ledger.listAllGroups(),
        };

        return jsonResult(modelPayload, false, uiPayload);
      } catch (err) {
        return jsonResult({ error: String(err) }, true);
      }
    },
  );
}
