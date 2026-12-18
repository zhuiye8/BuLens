import { App } from "@modelcontextprotocol/ext-apps";
import { ingestPayload, isBusy, state } from "./state.js";

export const app = new App({ name: "拾度 · Curato", version: "2.1.0" }, {});

let renderFn: () => void = () => {};

export function setRenderHook(fn: () => void): void {
  renderFn = fn;
}

/**
 * Updates the lightweight topbar loading indicator & action button disabled states in-place
 * without destroying DOM / wiping form inputs or losing focus during RPC flights.
 */
export function syncBusyUiInPlace(): void {
  const busy = isBusy();
  const badge = document.getElementById("busy-indicator");
  if (badge) {
    badge.classList.toggle("hidden", !busy);
  }
  document.querySelectorAll<HTMLButtonElement>("[data-busy-disable]").forEach((btn) => {
    btn.disabled = busy;
  });
}

export async function callAppTool(
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, any> | null> {
  state.pendingCalls += 1;
  state.error = undefined;
  syncBusyUiInPlace();
  let hadError = false;
  try {
    const res = await app.callServerTool({ name, arguments: args });
    const isErr = Boolean((res as any).isError);
    const sc = (res as any).structuredContent;
    if (!isErr && sc && typeof sc === "object") {
      return sc as Record<string, any>;
    }
    const textBlock = (res.content as Array<{ type: string; text?: string }> | undefined)?.find(
      (b) => b.type === "text" && b.text,
    );
    if (textBlock?.text) {
      try {
        const parsed = JSON.parse(textBlock.text) as Record<string, any>;
        if (isErr) {
          if (parsed.code === "STALE_BASE_HASH") {
            return parsed;
          }
          state.error = String(parsed.error || textBlock.text);
          hadError = true;
          return null;
        }
        return parsed;
      } catch {
        if (isErr) {
          state.error = textBlock.text;
          hadError = true;
          return null;
        }
      }
    }
    if (isErr) {
      state.error = `工具 ${name} 调用失败`;
      hadError = true;
    }
    return null;
  } catch (err) {
    state.error = String(err);
    hadError = true;
    return null;
  } finally {
    state.pendingCalls = Math.max(0, state.pendingCalls - 1);
    syncBusyUiInPlace();
    if (hadError) {
      renderFn();
    }
  }
}

export async function loadCompareView(compareGroup?: string, missionId?: string): Promise<void> {
  const effectiveMission = missionId !== undefined ? missionId : state.compareMissionFilter;
  state.compareMissionFilter = effectiveMission;
  state.selectedGroup = compareGroup;
  const seq = ++state.compareSeq;
  const args: Record<string, unknown> = { walletPlatform: state.walletPlatform };
  if (compareGroup) args.compareGroup = compareGroup;
  if (effectiveMission) args.missionId = effectiveMission;
  const data = await callAppTool("app_workbench_state", args);
  if (seq !== state.compareSeq) return;
  if (data) {
    ingestPayload(data);
    renderFn();
  }
}

export async function refreshWorkbench(isInitialBoot = false): Promise<void> {
  const seq = ++state.compareSeq;
  const args: Record<string, unknown> = { walletPlatform: state.walletPlatform };
  if (state.selectedGroup) args.compareGroup = state.selectedGroup;
  if (state.compareMissionFilter) args.missionId = state.compareMissionFilter;
  const data = await callAppTool("app_workbench_state", args);
  if (seq !== state.compareSeq) return;
  if (data) {
    ingestPayload(data, isInitialBoot);
    renderFn();
  }
}

export async function recalcCheckout(): Promise<void> {
  const activeItems = state.checkoutItems.filter((it) =>
    state.checkedItemIds.has(String(it.id)),
  );
  if (activeItems.length === 0) {
    state.checkoutSeq += 1;
    state.checkoutPlan = undefined;
    renderFn();
    return;
  }
  const seq = ++state.checkoutSeq;
  const data = await callAppTool("app_recalc_checkout", {
    items: activeItems,
    walletPlatform: state.walletPlatform,
    allowSplitOrders: state.allowSplitOrders,
    thresholdMode: state.thresholdMode,
  });
  if (seq !== state.checkoutSeq) return;
  if (data?.plan) {
    if (Array.isArray(data.wallets)) state.wallets = data.wallets;
    state.checkoutPlan = data.plan;
    renderFn();
  }
}
