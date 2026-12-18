import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  sanitizeProfileId,
  StaleProposalError,
  type ProfileStore,
  type ShoppingLedger,
} from "@buylens/core";
import { syncJdSizeCenterViaCdp, type ShoppingCdpClient } from "@buylens/browser-cdp";
import {
  decorateWallets,
  formatGroupCandidates,
  formatMissionForUi,
  jsonResult,
  normalizeWalletPlatform,
  resolveCheckoutWithWallet,
  resolveMissionFilter,
} from "../helpers.js";
import {
  freshCheckoutItemInputSchema,
  freshMemberRelationSchema,
  freshMissionStatusSchema,
  freshPlatformSchema,
  freshProfilePatchSchema,
  freshProfileUnsetPathSchema,
  freshThresholdBaselineModeSchema,
} from "../schemas.js";

export interface AppToolsDeps {
  server: McpServer;
  profileStore: ProfileStore;
  ledger: ShoppingLedger;
  cdp: ShoppingCdpClient;
}

export function registerAppTools({ server, profileStore, ledger, cdp }: AppToolsDeps): void {
  // App-only 1: load workbench state (missions, proposals, full profiles, compare groups, candidates, wallets, cart)
  server.registerTool(
    "app_workbench_state",
    {
      title: "Workbench State",
      description:
        "App-only tool to load missions, pending proposals, compare groups, candidates, wallets, saved cart, and full member profiles.",
      inputSchema: {
        compareGroup: z.string().max(64).optional(),
        missionId: z.string().max(64).optional(),
        walletPlatform: freshPlatformSchema().optional(),
      },
      _meta: {
        ui: { visibility: ["app"] },
      },
    },
    async ({ compareGroup, missionId, walletPlatform }) => {
      try {
        const missionFilter = resolveMissionFilter(missionId);
        const missions = ledger.listMissions().map((m) => formatMissionForUi(ledger, m));
        const pendingProposals = ledger.listPendingProposals();
        const groups = ledger.listAllGroups(missionFilter);
        const unfiledGroupCount = ledger.listAllGroups(null).length;
        const wallets = decorateWallets(ledger.listWallets());
        const { activeProfileId, profiles } = profileStore.listProfiles();
        const selected = compareGroup || groups[0]?.compareGroup;
        const rawPlat = walletPlatform || wallets[0]?.platform || "taobao";
        const plat = normalizeWalletPlatform(rawPlat);
        const savedCart = ledger.getLatestCart(plat).slice(0, 10);
        return jsonResult(
          {
            missionId,
            missions,
            pendingProposals,
            groups,
            unfiledGroupCount,
            wallets,
            activeProfileId,
            profiles,
            compareGroup: selected,
            candidates: selected ? formatGroupCandidates(ledger, selected, missionFilter) : [],
            walletPlatform: plat,
            savedCartItems: savedCart,
          },
          false,
          true,
        );
      } catch (err) {
        return jsonResult({ error: String(err) }, true);
      }
    },
  );

  // App-only 2: patch or create a member profile safely on the server (never wipes untouched fields)
  server.registerTool(
    "app_save_profile",
    {
      title: "Save Member Profile",
      description: "App-only tool to create or patch a member profile via server-side merge + unset.",
      inputSchema: {
        profileId: z.string().min(1).max(64).optional(),
        create: z
          .object({
            displayName: z.string().min(1).max(60),
            relation: freshMemberRelationSchema().optional().default("family"),
          })
          .optional(),
        patch: freshProfilePatchSchema().optional(),
        unset: z.array(freshProfileUnsetPathSchema()).max(50).optional(),
        setActive: z.boolean().optional().default(false),
      },
      _meta: {
        ui: { visibility: ["app"] },
      },
    },
    async ({ profileId, create, patch, unset, setActive }) => {
      try {
        let saved;
        let diff;
        if (create) {
          saved = profileStore.createProfile({
            id: profileId,
            displayName: create.displayName,
            relation: create.relation,
            patch,
          });
        } else {
          const targetId = profileId ?? profileStore.getActiveProfileId();
          const patched = profileStore.patchProfile(targetId, patch ?? {}, unset ?? []);
          saved = patched.profile;
          diff = patched.diff;
        }
        if (setActive) {
          profileStore.setActiveProfileId(saved.id);
        }
        const { activeProfileId, profiles } = profileStore.listProfiles();
        return jsonResult(
          {
            saved: true,
            profile: saved,
            ...(diff ? { diff } : {}),
            activeProfileId,
            profiles,
            pendingProposals: ledger.listPendingProposals(),
          },
          false,
          true,
        );
      } catch (err) {
        return jsonResult({ error: String(err) }, true);
      }
    },
  );

  // App-only 3: switch active member profile from the UI
  server.registerTool(
    "app_set_active_profile",
    {
      title: "Set Active Member Profile",
      description: "App-only tool to switch the active member profile.",
      inputSchema: {
        profileId: z.string().min(1).max(64),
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

  // App-only 4: delete a non-primary member profile from the UI (also rejects orphaned pending proposals)
  server.registerTool(
    "app_delete_profile",
    {
      title: "Delete Member Profile",
      description: "App-only tool to delete a family/friend profile.",
      inputSchema: {
        profileId: z.string().min(1).max(64),
      },
      _meta: {
        ui: { visibility: ["app"] },
      },
    },
    async ({ profileId }) => {
      try {
        const safeId = sanitizeProfileId(profileId);
        const deleted = profileStore.deleteProfile(safeId);
        const rejectedProposalsCount = deleted
          ? ledger.rejectMemberPendingProposals(safeId)
          : 0;
        const { activeProfileId, profiles } = profileStore.listProfiles();
        return jsonResult(
          {
            deleted,
            rejectedProposalsCount,
            activeProfileId,
            profiles,
            pendingProposals: ledger.listPendingProposals(),
          },
          false,
          true,
        );
      } catch (err) {
        return jsonResult({ error: String(err) }, true);
      }
    },
  );

  // App-only 5: one-click import body sizes from JD Size Center via CDP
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
            pendingProposals: ledger.listPendingProposals(),
          },
          false,
          true,
        );
      } catch (err) {
        return jsonResult({ error: String(err) }, true);
      }
    },
  );

  // App-only 6: live 0-token checkout recalculation when user toggles checkboxes in UI
  server.registerTool(
    "app_recalc_checkout",
    {
      title: "Recalculate Checkout Plan",
      description: "App-only 0-token recalculation triggered by interactive checkboxes.",
      inputSchema: {
        items: z.array(freshCheckoutItemInputSchema()).min(1).max(10),
        walletPlatform: freshPlatformSchema().optional().default("taobao"),
        allowSplitOrders: z.boolean().optional().default(true),
        thresholdMode: freshThresholdBaselineModeSchema().optional().default("before_cash_subsidy"),
      },
      _meta: {
        ui: { visibility: ["app"] },
      },
    },
    async ({ items, walletPlatform, allowSplitOrders, thresholdMode }) => {
      try {
        const { plan, walletPlatform: resolvedPlatform, freshness } = resolveCheckoutWithWallet(
          ledger,
          {
            items,
            walletPlatform,
            allowSplitOrders,
            thresholdMode,
          },
        );
        return jsonResult(
          {
            plan: {
              ...plan,
              walletSyncedMinutesAgo: freshness.walletSyncedMinutesAgo,
              walletStale: freshness.walletStale,
            },
            walletPlatform: resolvedPlatform,
            allowSplitOrders,
            thresholdMode,
            walletSyncedMinutesAgo: freshness.walletSyncedMinutesAgo,
            walletStale: freshness.walletStale,
            wallets: decorateWallets(ledger.listWallets()),
          },
          false,
          true,
        );
      } catch (err) {
        return jsonResult({ error: String(err) }, true);
      }
    },
  );

  // App-only 7: human click to accept or reject a pending L1 profile proposal (baseHash-guarded)
  server.registerTool(
    "app_resolve_proposal",
    {
      title: "Resolve Profile Proposal",
      description:
        "App-only tool for human confirmation or rejection of a pending L1 profile update proposal.",
      inputSchema: {
        proposalId: z.string().min(1).max(64),
        accept: z.boolean(),
      },
      _meta: {
        ui: { visibility: ["app"] },
      },
    },
    async ({ proposalId, accept }) => {
      try {
        const result = ledger.resolveProposal(
          proposalId,
          accept ? "accept" : "reject",
          profileStore,
        );
        const { activeProfileId, profiles } = profileStore.listProfiles();
        return jsonResult(
          {
            resolved: true,
            accepted: accept,
            proposal: result.proposal,
            appliedProfile: result.appliedProfile,
            diff: result.diff,
            activeProfileId,
            profiles,
            pendingProposals: ledger.listPendingProposals(),
          },
          false,
          true,
        );
      } catch (err) {
        if (err instanceof StaleProposalError) {
          return jsonResult(
            {
              resolved: false,
              code: "STALE_BASE_HASH",
              error: err.message,
              proposalId: err.proposalId,
              memberId: err.memberId,
              expectedHash: err.expectedHash,
              actualHash: err.actualHash,
              reDiff: err.reDiff,
              pendingProposals: ledger.listPendingProposals(),
            },
            true,
          );
        }
        return jsonResult({ error: String(err) }, true);
      }
    },
  );

  // App-only 8: transition mission lifecycle status (active / completed / archived)
  server.registerTool(
    "app_set_mission_status",
    {
      title: "Set Mission Status",
      description: "App-only tool to complete, archive, or reactivate an L2 shopping mission.",
      inputSchema: {
        missionId: z.string().min(1).max(64),
        status: freshMissionStatusSchema(),
      },
      _meta: {
        ui: { visibility: ["app"] },
      },
    },
    async ({ missionId, status }) => {
      try {
        const updated = ledger.setMissionStatus(missionId, status);
        const missions = ledger.listMissions().map((m) => formatMissionForUi(ledger, m));
        return jsonResult(
          {
            updated: true,
            mission: formatMissionForUi(ledger, updated),
            missions,
          },
          false,
          true,
        );
      } catch (err) {
        return jsonResult({ error: String(err) }, true);
      }
    },
  );
}
