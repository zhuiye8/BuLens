import "./styles.css";
import { applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { CURATO_LOGO_SVG, esc, isSafeHttpUrl, missionStatusLabel } from "./format.js";
import { buildPatchAndUnsetFromForm, captureProfileDraftFromForm } from "./profileForm.js";
import {
  app,
  callAppTool,
  loadCompareView,
  recalcCheckout,
  refreshWorkbench,
  setRenderHook,
  syncBusyUiInPlace,
} from "./rpc.js";
import {
  clearProfileDraftState,
  ingestPayload,
  isBusy,
  state,
  type ActiveTab,
} from "./state.js";
import { renderCheckoutTab } from "./tabs/checkout.js";
import { renderCompareTab } from "./tabs/compare.js";
import { renderMissionsTab } from "./tabs/missions.js";
import { renderProfilesTab } from "./tabs/profiles.js";

interface FocusSnapshot {
  id?: string;
  dataToggleItem?: string;
  dataTab?: string;
  name?: string;
  selectionStart?: number | null;
  selectionEnd?: number | null;
}

function captureFocus(root: HTMLElement): FocusSnapshot | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !root.contains(active)) return null;
  const snap: FocusSnapshot = {};
  if (active.id) snap.id = active.id;
  if (active.dataset.toggleItem) snap.dataToggleItem = active.dataset.toggleItem;
  if (active.dataset.tab) snap.dataTab = active.dataset.tab;
  if ("name" in active && typeof (active as HTMLInputElement).name === "string" && (active as HTMLInputElement).name) {
    snap.name = (active as HTMLInputElement).name;
  }
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
    try {
      snap.selectionStart = active.selectionStart;
      snap.selectionEnd = active.selectionEnd;
    } catch {
      // checkbox/number inputs may not support selectionStart
    }
  }
  return snap;
}

function restoreFocus(root: HTMLElement, snap: FocusSnapshot | null): void {
  if (!snap) return;
  let target: HTMLElement | null = null;
  if (snap.id) {
    target = root.querySelector<HTMLElement>(`#${CSS.escape(snap.id)}`);
  } else if (snap.dataToggleItem) {
    target = root.querySelector<HTMLElement>(
      `[data-toggle-item="${CSS.escape(snap.dataToggleItem)}"]`,
    );
  } else if (snap.dataTab) {
    target = root.querySelector<HTMLElement>(`[data-tab="${CSS.escape(snap.dataTab)}"]`);
  } else if (snap.name) {
    target = root.querySelector<HTMLElement>(`[name="${CSS.escape(snap.name)}"]`);
  }
  if (!target) return;
  target.focus({ preventScroll: true });
  if (
    (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) &&
    typeof snap.selectionStart === "number" &&
    typeof snap.selectionEnd === "number"
  ) {
    try {
      target.setSelectionRange(snap.selectionStart, snap.selectionEnd);
    } catch {
      // ignore inputs without text selection range
    }
  }
}

function captureOpenFolds(root: HTMLElement): void {
  root.querySelectorAll<HTMLDetailsElement>("details[data-fold]").forEach((el) => {
    const key = el.dataset.fold;
    if (!key) return;
    if (el.open) state.openFolds.add(key);
    else state.openFolds.delete(key);
  });
}

function render(): void {
  const root = document.getElementById("app");
  if (!root) return;

  captureOpenFolds(root);
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;
  const focusSnap = captureFocus(root);

  const activeProf = state.profiles.find((p) => p.id === state.activeProfileId);
  const activeBadge = activeProf
    ? `<span class="pill pill-pass">${esc(activeProf.displayName)}</span>`
    : "";

  const activeMissionCount = state.missions.filter((m) => m.status === "active").length;
  const proposalCount = state.pendingProposals.length;
  const busy = isBusy();

  root.innerHTML = `
    <div class="shell">
      <header class="topbar">
        <div class="topbar-row">
          <div class="brand">
            ${CURATO_LOGO_SVG}
            <span>拾度 · Curato</span>
            ${activeBadge}
          </div>
          <div class="topbar-actions">
            <span id="busy-indicator" class="pill pill-neutral ${busy ? "" : "hidden"}" aria-live="polite">处理中…</span>
            <button type="button" id="btn-refresh" class="btn btn-sm" data-busy-disable ${busy ? "disabled" : ""} title="刷新最新账本与档案数据" aria-label="刷新最新数据">↻ 刷新</button>
          </div>
        </div>
        <nav class="tabs" role="tablist" aria-label="拾度买手工作台标签页">
          <button type="button" role="tab" aria-selected="${state.activeTab === "missions"}" class="tab-btn ${state.activeTab === "missions" ? "active" : ""}" data-tab="missions">
            任务${activeMissionCount > 0 ? `<span class="tab-badge">${activeMissionCount}</span>` : ""}
          </button>
          <button type="button" role="tab" aria-selected="${state.activeTab === "compare"}" class="tab-btn ${state.activeTab === "compare" ? "active" : ""}" data-tab="compare">横评</button>
          <button type="button" role="tab" aria-selected="${state.activeTab === "checkout"}" class="tab-btn ${state.activeTab === "checkout" ? "active" : ""}" data-tab="checkout">凑单</button>
          <button type="button" role="tab" aria-selected="${state.activeTab === "profiles"}" class="tab-btn ${state.activeTab === "profiles" ? "active" : ""}" data-tab="profiles">
            成员${proposalCount > 0 ? `<span class="tab-badge tab-badge-warn">${proposalCount}</span>` : ""}
          </button>
        </nav>
      </header>
      ${state.error ? `<div class="callout callout-bad" role="alert">${esc(state.error)}</div>` : ""}
      ${state.notice ? `<div class="callout callout-ok" aria-live="polite">${esc(state.notice)}</div>` : ""}
      ${
        state.activeTab === "missions"
          ? renderMissionsTab()
          : state.activeTab === "compare"
            ? renderCompareTab()
            : state.activeTab === "checkout"
              ? renderCheckoutTab()
              : renderProfilesTab()
      }
    </div>
  `;

  window.scrollTo(scrollX, scrollY);
  restoreFocus(root, focusSnap);
}

function runWithDirtyCheck(actionLabel: string, fn: () => void): void {
  if (state.activeTab === "profiles" && state.isProfileDirty) {
    state.dirtyConfirmLabel = actionLabel;
    state.pendingDirtyAction = fn;
    render();
    return;
  }
  fn();
}

function bindDelegatedEvents(root: HTMLElement): void {
  // Track open <details> toggles immediately
  root.addEventListener(
    "toggle",
    (ev) => {
      const target = ev.target;
      if (target instanceof HTMLDetailsElement && target.dataset.fold) {
        if (target.open) state.openFolds.add(target.dataset.fold);
        else state.openFolds.delete(target.dataset.fold);
      }
    },
    true,
  );

  // Track unsaved edits in #profile-form without re-rendering on every keystroke
  const markProfileDirty = (ev: Event) => {
    const form = root.querySelector<HTMLFormElement>("#profile-form");
    if (!form || !(ev.target instanceof Node) || !form.contains(ev.target)) return;
    state.profileDraft = captureProfileDraftFromForm(form);
    if (!state.isProfileDirty) {
      state.isProfileDirty = true;
    }
  };
  root.addEventListener("input", markProfileDirty);

  // Change events for selects & checkboxes
  root.addEventListener("change", (ev) => {
    const target = ev.target;
    if (!(target instanceof HTMLElement)) return;

    const form = root.querySelector<HTMLFormElement>("#profile-form");
    if (form && form.contains(target)) {
      markProfileDirty(ev);
      return;
    }

    if (target instanceof HTMLSelectElement) {
      if (target.id === "select-mission-member") {
        state.missionMemberFilter = target.value;
        render();
        return;
      }
      if (target.id === "select-compare-mission") {
        void loadCompareView(undefined, target.value);
        return;
      }
      if (target.id === "select-wallet") {
        state.walletPlatform = target.value === "jd" ? "jd" : "taobao";
        void recalcCheckout();
        return;
      }
      if (target.id === "select-threshold") {
        state.thresholdMode =
          target.value === "after_cash_subsidy"
            ? "after_cash_subsidy"
            : "before_cash_subsidy";
        void recalcCheckout();
        return;
      }
    }

    if (target instanceof HTMLInputElement) {
      if (target.id === "toggle-split") {
        state.allowSplitOrders = target.checked;
        void recalcCheckout();
        return;
      }
      const itemId = target.dataset.toggleItem;
      if (itemId) {
        if (target.checked) state.checkedItemIds.add(itemId);
        else state.checkedItemIds.delete(itemId);
        void recalcCheckout();
      }
    }
  });

  // Delegated click router
  root.addEventListener("click", (ev) => {
    const el = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>("button");
    if (!el || el.disabled) return;

    if (el.id === "btn-refresh") {
      state.notice = undefined;
      void refreshWorkbench(false);
      return;
    }

    if (el.id === "btn-dirty-discard") {
      const action = state.pendingDirtyAction;
      clearProfileDraftState();
      if (action) action();
      else render();
      return;
    }

    if (el.id === "btn-dirty-cancel") {
      state.dirtyConfirmLabel = undefined;
      state.pendingDirtyAction = null;
      render();
      return;
    }

    const tab = el.dataset.tab as ActiveTab | undefined;
    if (tab) {
      if (tab === state.activeTab) return;
      runWithDirtyCheck(`切换到「${el.textContent?.trim() || tab}」`, () => {
        state.activeTab = tab;
        state.userSelectedTab = true;
        state.notice = undefined;
        state.confirmDeleteId = null;
        render();
      });
      return;
    }

    const missionId = el.dataset.selectMission;
    if (missionId) {
      state.selectedMissionId = missionId;
      state.notice = undefined;
      render();
      return;
    }

    const jumpGroup = el.dataset.jumpGroup;
    if (jumpGroup) {
      const mId = el.dataset.jumpMission || "";
      state.activeTab = "compare";
      state.userSelectedTab = true;
      void loadCompareView(jumpGroup, mId);
      return;
    }

    const missionStatus = el.dataset.missionStatus;
    if (missionStatus && el.dataset.missionId) {
      const mId = el.dataset.missionId;
      void (async () => {
        const res = await callAppTool("app_set_mission_status", {
          missionId: mId,
          status: missionStatus,
        });
        if (res?.updated) {
          ingestPayload(res);
          state.notice = `任务状态已更新为「${missionStatusLabel(missionStatus)}」。`;
          render();
        }
      })();
      return;
    }

    const group = el.dataset.group;
    if (group) {
      void loadCompareView(group);
      return;
    }

    const openUrl = el.dataset.openUrl;
    if (openUrl && isSafeHttpUrl(openUrl)) {
      void app.openLink({ url: openUrl });
      return;
    }

    const proposalId = el.dataset.resolveProposal;
    if (proposalId) {
      const accept = el.dataset.accept === "true";
      void (async () => {
        state.notice = undefined;
        state.staleProposalError = undefined;
        const res = await callAppTool("app_resolve_proposal", { proposalId, accept });
        if (!res) return;
        if (res.code === "STALE_BASE_HASH") {
          state.staleProposalError = {
            proposalId,
            message: String(res.error || "STALE_BASE_HASH"),
            reDiff: Array.isArray(res.reDiff) ? res.reDiff : [],
          };
          if (Array.isArray(res.pendingProposals)) {
            state.pendingProposals = res.pendingProposals;
          }
          render();
          return;
        }
        if (res.resolved) {
          ingestPayload(res);
          state.notice = accept ? "已确认写入成员档案 YAML！" : "已拒绝该修改提议。";
          render();
        }
      })();
      return;
    }

    const selectProfileId = el.dataset.selectProfile;
    if (selectProfileId) {
      if (!state.creatingNewMember && selectProfileId === state.editingProfileId) return;
      runWithDirtyCheck(`切换成员「${el.textContent?.trim() || selectProfileId}」`, () => {
        clearProfileDraftState();
        state.editingProfileId = selectProfileId;
        state.creatingNewMember = false;
        state.confirmDeleteId = null;
        state.notice = undefined;
        render();
      });
      return;
    }

    if (el.id === "btn-new-member") {
      if (state.creatingNewMember) return;
      runWithDirtyCheck("新建成员", () => {
        clearProfileDraftState();
        state.creatingNewMember = true;
        state.confirmDeleteId = null;
        state.notice = undefined;
        render();
      });
      return;
    }

    if (el.id === "btn-import-jd") {
      void (async () => {
        state.notice = undefined;
        const res = await callAppTool("app_import_jd_sizes", {});
        if (res?.status === "OK") {
          clearProfileDraftState();
          ingestPayload(res);
          const names = (res.imported || []).map((x: any) => x.name).join("、");
          state.notice = `已从京东尺码中心同步 ${res.imported?.length ?? 0} 位成员（${names || "无"}），耗时 ${res.elapsedMs ?? 0}ms。`;
          render();
        }
      })();
      return;
    }

    if (el.id === "btn-set-active") {
      void (async () => {
        const res = await callAppTool("app_set_active_profile", {
          profileId: state.editingProfileId,
        });
        if (res?.active) {
          ingestPayload(res);
          state.notice = `已切换当前选品成员为「${res.active.displayName || state.editingProfileId}」。`;
          render();
        }
      })();
      return;
    }

    if (el.id === "btn-delete-member") {
      state.confirmDeleteId = state.editingProfileId;
      state.notice = undefined;
      render();
      return;
    }

    if (el.id === "btn-cancel-delete-member") {
      state.confirmDeleteId = null;
      render();
      return;
    }

    if (el.id === "btn-confirm-delete-member") {
      const targetId = state.editingProfileId;
      void (async () => {
        const res = await callAppTool("app_delete_profile", {
          profileId: targetId,
        });
        if (res?.deleted) {
          clearProfileDraftState();
          state.confirmDeleteId = null;
          ingestPayload(res);
          state.editingProfileId = state.activeProfileId;
          const rejected = Number(res.rejectedProposalsCount || 0);
          state.notice =
            rejected > 0
              ? `已删除该成员档案，并自动清理 ${rejected} 条待确认提议。`
              : "已删除该成员档案。";
          render();
        }
      })();
    }
  });

  // Delegated submit handler for #profile-form
  root.addEventListener("submit", (ev) => {
    const form = ev.target;
    if (!(form instanceof HTMLFormElement) || form.id !== "profile-form") return;
    ev.preventDefault();
    if (isBusy()) return;

    state.profileDraft = captureProfileDraftFromForm(form);
    const fd = new FormData(form);
    const existing = state.creatingNewMember
      ? undefined
      : state.profiles.find((p) => p.id === state.editingProfileId);

    const built = buildPatchAndUnsetFromForm(fd, existing);
    if (!built.ok) {
      state.error = built.error;
      render();
      return;
    }

    const displayName = String(fd.get("displayName") || "").trim();
    const setActive = state.creatingNewMember && fd.get("setActiveOnCreate") === "on";
    const args: Record<string, unknown> = state.creatingNewMember
      ? {
          create: {
            displayName,
            relation: String(fd.get("relation") || "family"),
          },
          patch: built.patch,
          setActive,
        }
      : {
          profileId: existing?.id || state.editingProfileId,
          patch: built.patch,
          unset: built.unset,
        };

    void (async () => {
      const res = await callAppTool("app_save_profile", args);
      if (res?.saved) {
        clearProfileDraftState();
        state.creatingNewMember = false;
        state.confirmDeleteId = null;
        state.staleProposalError = undefined;
        state.editingProfileId = res.profile?.id || state.editingProfileId;
        ingestPayload(res);
        state.notice = `档案「${displayName}」已安全合并保存！`;
        render();
      }
    })();
  });
}

setRenderHook(render);

// Register handlers BEFORE connect() so initial tool payloads are never missed
app.ontoolinput = () => {
  state.hostToolRunning = true;
  // Never wipe active #profile-form on incoming tool input — update indicator in-place!
  syncBusyUiInPlace();
};

app.ontoolresult = (result) => {
  state.hostToolRunning = false;
  const sc = (result as any).structuredContent;
  if (sc && typeof sc === "object") {
    ingestPayload(sc as Record<string, any>);
  } else {
    const textBlock = (result.content as Array<{ type: string; text?: string }> | undefined)?.find(
      (b) => b.type === "text" && b.text,
    );
    if (textBlock?.text) {
      try {
        ingestPayload(JSON.parse(textBlock.text) as Record<string, any>);
      } catch {
        // ignore non-JSON text
      }
    }
  }
  render();
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function boot(): Promise<void> {
  const root = document.getElementById("app");
  if (root) {
    bindDelegatedEvents(root);
  }
  render();
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

  // Pull full initial state while preserving any group/mission delivered by ontoolresult
  await refreshWorkbench(true);
}

void boot();
