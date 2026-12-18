import "./styles.css";
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

type ActiveTab = "missions" | "compare" | "checkout" | "profiles";

interface StaleErrorInfo {
  proposalId: string;
  message: string;
  reDiff: Array<Record<string, any>>;
}

interface WorkbenchState {
  activeTab: ActiveTab;
  userSelectedTab: boolean;
  hasExplicitView: boolean;
  loading: boolean;
  error?: string;
  notice?: string;
  // L2 Missions
  missions: Array<Record<string, any>>;
  selectedMissionId?: string;
  missionMemberFilter: string;
  // Compare groups
  compareMissionFilter: string; // "" = all, "__unfiled__" = legacy NULL, or missionId
  unfiledGroupCount: number;
  groups: Array<{
    compareGroup: string;
    count: number;
    passCount: number;
    bestNetPriceCents: number;
  }>;
  selectedGroup?: string;
  candidates: Array<Record<string, any>>;
  // L3 Wallets & checkout solver
  wallets: Array<Record<string, any>>;
  checkoutItems: Array<Record<string, any>>;
  checkedItemIds: Set<string>;
  walletPlatform: string;
  allowSplitOrders: boolean;
  thresholdMode: "before_cash_subsidy" | "after_cash_subsidy";
  checkoutPlan?: Record<string, any>;
  // L1 Multi-member profiles & proposals
  profiles: Array<Record<string, any>>;
  activeProfileId: string;
  editingProfileId: string;
  creatingNewMember: boolean;
  pendingProposals: Array<Record<string, any>>;
  staleProposalError?: StaleErrorInfo;
}

const state: WorkbenchState = {
  activeTab: "profiles",
  userSelectedTab: false,
  hasExplicitView: false,
  loading: false,
  missions: [],
  missionMemberFilter: "",
  compareMissionFilter: "",
  unfiledGroupCount: 0,
  groups: [],
  candidates: [],
  wallets: [],
  checkoutItems: [],
  checkedItemIds: new Set<string>(),
  walletPlatform: "taobao",
  allowSplitOrders: true,
  thresholdMode: "before_cash_subsidy",
  profiles: [],
  activeProfileId: "me",
  editingProfileId: "me",
  creatingNewMember: false,
  pendingProposals: [],
};

const app = new App({ name: "拾度 · Curato", version: "2.1.0" }, {});

const CURATO_LOGO_SVG = `<svg class="brand-logo" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none" aria-hidden="true"><defs><linearGradient id="cbg" x1="0" y1="0" x2="0" y2="128" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#E35D3C"/><stop offset="100%" stop-color="#C43526"/></linearGradient><linearGradient id="cgd" x1="66" y1="74" x2="90" y2="96" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#FCE08B"/><stop offset="100%" stop-color="#E4A93C"/></linearGradient></defs><rect width="128" height="128" rx="28" fill="url(#cbg)"/><path d="M51 44V35C51 28.9 56.8 24 64 24C71.2 24 77 28.9 77 35V44" stroke="#FFF8EE" stroke-width="7.5" stroke-linecap="round"/><path fill-rule="evenodd" clip-rule="evenodd" d="M44 43H84C86.8 43 89.2 45 89.7 47.8L95.5 89.5C95.8 92.2 94.8 94.9 92.8 96.7L88.5 100.5C87.3 101.5 85.8 102 84.2 102H66.5V93.5C78.9 92.3 88.5 82.6 89.6 70.2H93.2V66.5H85.8C84.5 55.6 75.2 47.2 64 47.2C51.8 47.2 42 57 42 69.2C42 80.5 50.5 89.8 61.5 91V102H43.8C42.2 102 40.7 101.5 39.5 100.5L35.2 96.7C33.2 94.9 32.2 92.2 32.5 89.5L38.3 47.8C38.8 45 41.2 43 44 43Z" fill="#FFF8EE"/><circle cx="64" cy="69.2" r="15.5" stroke="#FFF8EE" stroke-width="5.2"/><path d="M66.5 89.5C77 88.4 85.4 80 86.5 69.5" stroke="url(#cgd)" stroke-width="4.4" stroke-linecap="round"/><path d="M77.5 81.5L73.5 77.5" stroke="url(#cgd)" stroke-width="4.4" stroke-linecap="round"/></svg>`;

function esc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtCents(cents: number | undefined): string {
  if (typeof cents !== "number" || !Number.isFinite(cents)) return "—";
  const neg = cents < 0;
  const abs = Math.abs(cents);
  return `${neg ? "-" : ""}¥${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function fmtValue(val: unknown): string {
  if (val === undefined) return "（空）";
  if (val === null) return "（空）";
  if (typeof val === "boolean") return val ? "是" : "否";
  if (Array.isArray(val)) return val.length === 0 ? "[]" : val.join("、");
  if (typeof val === "object") return JSON.stringify(val);
  return String(val);
}

function isSafeHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function extractHostLite(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, "");
  } catch {
    return rawUrl;
  }
}

function relationLabel(rel?: string): string {
  if (rel === "self") return "本人";
  if (rel === "family") return "家人";
  if (rel === "friend") return "朋友";
  return "成员";
}

function missionStatusLabel(status?: string): string {
  if (status === "active") return "进行中";
  if (status === "completed") return "已完成";
  if (status === "archived") return "已归档";
  return String(status || "");
}

function missionStatusPillClass(status?: string): string {
  if (status === "active") return "pill-pass";
  if (status === "completed") return "pill-info";
  return "pill-neutral";
}

function ruleSourceLabel(src?: string): string {
  if (src === "L1") return "L1长期规则";
  if (src === "L2") return "L2任务规则";
  if (src === "merged") return "L1+L2合并";
  if (src === "none") return "无品类规则";
  return src ? String(src) : "";
}

function memberDisplayName(memberId?: string): string {
  if (!memberId) return "未知成员";
  const found = state.profiles.find((p) => p.id === memberId);
  return found?.displayName ? String(found.displayName) : memberId;
}

function pickDefaultLandingTab(): ActiveTab {
  const hasActiveMission = state.missions.some((m) => m.status === "active");
  if (hasActiveMission) return "missions";
  if (state.checkoutPlan) return "checkout";
  if (state.candidates.length > 0) return "compare";
  return "profiles";
}

function ingestPayload(payload: Record<string, any> | undefined, isInitialBoot = false): void {
  if (!payload || typeof payload !== "object") return;

  if (Array.isArray(payload.missions)) {
    state.missions = payload.missions;
    if (
      !state.selectedMissionId ||
      !state.missions.some((m) => m.id === state.selectedMissionId)
    ) {
      state.selectedMissionId =
        state.missions.find((m) => m.status === "active")?.id ?? state.missions[0]?.id;
    }
  }
  if (payload.mission && typeof payload.mission === "object" && payload.mission.id) {
    const id = String(payload.mission.id);
    const idx = state.missions.findIndex((m) => m.id === id);
    if (idx >= 0) state.missions[idx] = payload.mission;
    else state.missions = [payload.mission, ...state.missions];
    state.selectedMissionId = id;
  }

  if (Array.isArray(payload.pendingProposals)) {
    state.pendingProposals = payload.pendingProposals;
  }

  if (typeof payload.unfiledGroupCount === "number") {
    state.unfiledGroupCount = payload.unfiledGroupCount;
  }

  if (payload.view === "checkout" || payload.subOrders) {
    const plan = payload.plan ?? payload;
    state.checkoutPlan = plan;
    if (Array.isArray(payload.inputItems) && payload.inputItems.length > 0) {
      state.checkoutItems = payload.inputItems;
      state.checkedItemIds = new Set(payload.inputItems.map((x: any) => String(x.id)));
    }
    if (payload.walletPlatform) state.walletPlatform = String(payload.walletPlatform);
    if (typeof payload.allowSplitOrders === "boolean") {
      state.allowSplitOrders = payload.allowSplitOrders;
    }
    if (payload.thresholdMode) state.thresholdMode = payload.thresholdMode;
    state.activeTab = "checkout";
    state.hasExplicitView = true;
  }

  if (Array.isArray(payload.profiles)) {
    state.profiles = payload.profiles;
    if (payload.activeProfileId) {
      state.activeProfileId = String(payload.activeProfileId);
    }
    if (!state.creatingNewMember) {
      const stillExists = state.profiles.some((p) => p.id === state.editingProfileId);
      if (!stillExists) {
        state.editingProfileId = state.activeProfileId || state.profiles[0]?.id || "me";
      }
    }
  } else if (payload.profile && typeof payload.profile === "object" && payload.profile.id) {
    // Compact shopping_profile response: merge target profile into local profiles list
    const target = payload.profile;
    const idx = state.profiles.findIndex((p) => p.id === target.id);
    if (idx >= 0) state.profiles[idx] = target;
    else state.profiles = [...state.profiles, target];
    if (payload.activeProfileId) state.activeProfileId = String(payload.activeProfileId);
  }

  if (payload.view === "profiles") {
    state.activeTab = "profiles";
    state.hasExplicitView = true;
    if (payload.profile?.id) {
      state.editingProfileId = String(payload.profile.id);
      state.creatingNewMember = false;
    }
  }

  if (Array.isArray(payload.groups)) {
    state.groups = payload.groups;
  }
  if (Array.isArray(payload.wallets)) {
    state.wallets = payload.wallets;
  }
  if (
    state.checkoutItems.length === 0 &&
    Array.isArray(payload.savedCartItems) &&
    payload.savedCartItems.length > 0
  ) {
    state.checkoutItems = payload.savedCartItems;
    state.checkedItemIds = new Set(
      payload.savedCartItems.slice(0, 3).map((x: any) => String(x.id)),
    );
    if (payload.walletPlatform) state.walletPlatform = String(payload.walletPlatform);
  }
  if (Array.isArray(payload.candidates)) {
    state.candidates = payload.candidates;
    if (payload.compareGroup) state.selectedGroup = String(payload.compareGroup);
  }
  if (payload.view === "compare") {
    state.activeTab = "compare";
    state.hasExplicitView = true;
  }

  if (payload.view === "missions") {
    state.activeTab = "missions";
    state.hasExplicitView = true;
  } else if (payload.view === "workbench") {
    state.activeTab = pickDefaultLandingTab();
  } else if (isInitialBoot && !state.userSelectedTab && !state.hasExplicitView) {
    state.activeTab = pickDefaultLandingTab();
  }
}

async function callAppTool(
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, any> | null> {
  try {
    state.loading = true;
    state.error = undefined;
    render();
    const res = await app.callServerTool({ name, arguments: args });
    const sc = (res as any).structuredContent;
    if (sc && typeof sc === "object") {
      return sc as Record<string, any>;
    }
    const textBlock = (res.content as Array<{ type: string; text?: string }> | undefined)?.find(
      (b) => b.type === "text" && b.text,
    );
    if (textBlock?.text) {
      try {
        const parsed = JSON.parse(textBlock.text) as Record<string, any>;
        if ((res as any).isError && parsed.error && parsed.code !== "STALE_BASE_HASH") {
          state.error = String(parsed.error);
        }
        return parsed;
      } catch {
        if ((res as any).isError) state.error = textBlock.text;
      }
    }
    return null;
  } catch (err) {
    state.error = String(err);
    return null;
  } finally {
    state.loading = false;
    render();
  }
}

async function loadCompareView(compareGroup?: string, missionId?: string): Promise<void> {
  const effectiveMission = missionId !== undefined ? missionId : state.compareMissionFilter;
  state.compareMissionFilter = effectiveMission;
  state.selectedGroup = compareGroup;
  const args: Record<string, unknown> = {};
  if (compareGroup) args.compareGroup = compareGroup;
  if (effectiveMission) args.missionId = effectiveMission;
  const data = await callAppTool("app_workbench_state", args);
  if (data) {
    ingestPayload(data);
    render();
  }
}

async function recalcCheckout(): Promise<void> {
  const activeItems = state.checkoutItems.filter((it) =>
    state.checkedItemIds.has(String(it.id)),
  );
  if (activeItems.length === 0) {
    state.checkoutPlan = undefined;
    render();
    return;
  }
  const data = await callAppTool("app_recalc_checkout", {
    items: activeItems,
    walletPlatform: state.walletPlatform,
    allowSplitOrders: state.allowSplitOrders,
    thresholdMode: state.thresholdMode,
  });
  if (data) {
    if (Array.isArray(data.wallets)) state.wallets = data.wallets;
    state.checkoutPlan = data.plan ?? data;
    render();
  }
}

function renderResearchCard(mission: Record<string, any>): string {
  const research = mission.research ?? mission.untrustedWebNotes;
  if (!research || typeof research !== "object") return "";

  const assessment = mission.researchAssessment;
  const assessedLeads: Array<Record<string, any>> = Array.isArray(assessment?.leads)
    ? assessment.leads
    : [];
  const counts = assessment?.counts;
  const leads: Array<Record<string, any>> = Array.isArray(research.leads) ? research.leads : [];
  const pitfalls: string[] = Array.isArray(research.pitfalls) ? research.pitfalls : [];
  const queries: string[] = Array.isArray(research.platformQueries) ? research.platformQueries : [];
  const canOpenLinks = Boolean(app.getHostCapabilities()?.openLinks);

  const countPills = counts
    ? `
      <div class="chips">
        <span class="pill pill-pass">✅ ${counts.ready ?? 0}</span>
        <span class="pill pill-warn">⚠ ${counts.needs_check ?? 0}</span>
        <span class="pill pill-block">⛔ ${counts.rejected ?? 0}</span>
      </div>
    `
    : "";

  const leadsHtml = leads
    .map((lead, idx) => {
      const a = assessedLeads[idx];
      const status = a?.status || "needs_check";
      const badge =
        status === "ready"
          ? `<span class="pill pill-pass">✅已交叉验证</span>`
          : status === "rejected"
            ? `<span class="pill pill-block">⛔疑似软文</span>`
            : `<span class="pill pill-warn">⚠待核实</span>`;

      const sourcesHtml = Array.isArray(lead.sources)
        ? lead.sources
            .map((s: any, sIdx: number) => {
              const domain = a?.sourceDomains?.[sIdx] || extractHostLite(String(s.url || ""));
              const dateStr = s.publishedAt ? String(s.publishedAt) : "日期未知";
              const stanceStr = String(s.stance || "neutral");
              const typeStr = s.type ? ` · ${s.type}` : "";
              const label = `${domain} · ${dateStr} · ${stanceStr}${typeStr}`;
              const linkEl =
                isSafeHttpUrl(s.url) && canOpenLinks
                  ? `<button type="button" class="link-btn" data-open-url="${esc(s.url)}">${esc(label)} ↗</button>`
                  : `<span>${esc(label)}</span>`;
              return `<div class="source-row">${linkEl}</div>`;
            })
            .join("")
        : "";

      const negHtml = lead.negativeCheck
        ? `<div class="meta">反向排雷（${esc(lead.negativeCheck.verdict)}）：<code>${esc(lead.negativeCheck.query)}</code>${lead.negativeCheck.notes ? ` — ${esc(lead.negativeCheck.notes)}` : ""}</div>`
        : "";

      const reasonsHtml =
        Array.isArray(a?.reasons) && a.reasons.length > 0
          ? `<div class="callout ${status === "rejected" ? "callout-bad" : "callout-warn"}">${esc(a.reasons.join("；"))}</div>`
          : "";

      return `
        <div class="lead-card">
          <div class="card-head">
            <span class="card-title">${esc(lead.name)}</span>
            <div class="chips">
              <span class="pill pill-neutral">${esc(lead.kind)}</span>
              ${badge}
            </div>
          </div>
          <div class="meta">${esc(lead.claim)}</div>
          ${sourcesHtml ? `<div class="source-list">${sourcesHtml}</div>` : ""}
          ${negHtml}
          ${reasonsHtml}
        </div>
      `;
    })
    .join("");

  const pitfallsHtml =
    pitfalls.length > 0
      ? `<div><div class="meta"><strong>避坑清单：</strong></div><div class="chips" style="margin-top:4px;">${pitfalls
          .map((p) => `<span class="chip">⚠ ${esc(p)}</span>`)
          .join("")}</div></div>`
      : "";

  const queriesHtml =
    queries.length > 0
      ? `<div><div class="meta"><strong>站内检索词：</strong></div><div class="chips" style="margin-top:4px;">${queries
          .map((q) => `<span class="chip">🔍 ${esc(q)}</span>`)
          .join("")}</div></div>`
      : "";

  return `
    <section class="research-card">
      <div class="card-head">
        <span class="card-title">Step 0 全网探索简报</span>
        ${countPills}
      </div>
      <div class="meta">${esc(research.question)}${research.generatedAt ? ` · ${esc(research.generatedAt)}` : ""}</div>
      ${leadsHtml || `<div class="meta">暂无线索条目</div>`}
      ${pitfallsHtml}
      ${queriesHtml}
    </section>
  `;
}

function renderMissionsTab(): string {
  const memberOptions = state.profiles
    .map(
      (p) =>
        `<option value="${esc(p.id)}" ${state.missionMemberFilter === p.id ? "selected" : ""}>${esc(p.displayName)}（${relationLabel(p.relation)}）</option>`,
    )
    .join("");

  const filtered = state.missionMemberFilter
    ? state.missions.filter((m) => m.memberId === state.missionMemberFilter)
    : state.missions;

  const filterBar = `
    <div class="controls">
      <label class="toggle-label" style="flex:1;">
        成员筛选：
        <select id="select-mission-member" class="btn">
          <option value="">全部成员 (${state.missions.length})</option>
          ${memberOptions}
        </select>
      </label>
      <span class="meta">进行中 ${state.missions.filter((m) => m.status === "active").length} · 总计 ${state.missions.length}</span>
    </div>
  `;

  if (filtered.length === 0) {
    return `${filterBar}<div class="empty">暂无购物任务。在对话中提出选品需求时，模型会通过 <code>compare_ledger(action="upsert_mission")</code> 创建任务并记录 Step 0 调研简报与搭配锚点。</div>`;
  }

  const selected =
    filtered.find((m) => m.id === state.selectedMissionId) || filtered[0];

  const listHtml = `
    <div class="mission-list">
      ${filtered
        .map((m) => {
          const isSel = selected && m.id === selected.id;
          const budgetText = m.budget
            ? m.budget.minCents && m.budget.maxCents
              ? `${fmtCents(m.budget.minCents)}–${fmtCents(m.budget.maxCents)}`
              : m.budget.maxCents
                ? `≤ ${fmtCents(m.budget.maxCents)}`
                : m.budget.minCents
                  ? `≥ ${fmtCents(m.budget.minCents)}`
                  : ""
            : "";
          return `
            <button type="button" class="mission-item ${isSel ? "selected" : ""}" data-select-mission="${esc(m.id)}">
              <div class="card-head">
                <span class="card-title">${esc(m.title)}</span>
                <div class="chips">
                  <span class="pill ${missionStatusPillClass(m.status)}">${missionStatusLabel(m.status)}</span>
                  <span class="pill pill-neutral">${esc(memberDisplayName(m.memberId))}</span>
                </div>
              </div>
              <div class="meta">${budgetText ? `预算 ${esc(budgetText)} · ` : ""}${esc(m.scenario || "暂无场景说明")}</div>
            </button>
          `;
        })
        .join("")}
    </div>
  `;

  if (!selected) return `${filterBar}${listHtml}`;

  const budgetLine = selected.budget
    ? selected.budget.minCents && selected.budget.maxCents
      ? `${fmtCents(selected.budget.minCents)} – ${fmtCents(selected.budget.maxCents)}`
      : selected.budget.maxCents
        ? `上限 ${fmtCents(selected.budget.maxCents)}`
        : selected.budget.minCents
          ? `下限 ${fmtCents(selected.budget.minCents)}`
          : "未设预算"
    : "未设预算";

  const anchorsHtml =
    Array.isArray(selected.anchors) && selected.anchors.length > 0
      ? `<div><div class="meta"><strong>现有锚点 / 约束物：</strong></div><div class="chips" style="margin-top:4px;">${selected.anchors
          .map(
            (a: any) =>
              `<span class="chip">⚓ ${esc(a.label)}${a.note ? `（${esc(a.note)}）` : ""}</span>`,
          )
          .join("")}</div></div>`
      : "";

  const missionGroups: Array<Record<string, any>> = Array.isArray(selected.compareGroups)
    ? selected.compareGroups
    : [];
  const jumpHtml =
    missionGroups.length > 0
      ? `<div><div class="meta"><strong>任务内横评槽位（点击跳转横评）：</strong></div><div class="group-bar" style="margin-top:4px;">${missionGroups
          .map(
            (g) =>
              `<button type="button" class="btn btn-sm" data-jump-mission="${esc(selected.id)}" data-jump-group="${esc(g.compareGroup)}">${esc(g.compareGroup)} (${g.count} · PASS ${g.passCount}) →</button>`,
          )
          .join("")}</div></div>`
      : "";

  const outcomeHtml = selected.outcome
    ? `<div class="callout callout-ok"><strong>结项结论：</strong>${esc(selected.outcome.summary)}${Array.isArray(selected.outcome.chosenCandidateIds) && selected.outcome.chosenCandidateIds.length > 0 ? `（入选：${esc(selected.outcome.chosenCandidateIds.join("、"))}）` : ""}</div>`
    : "";

  const statusActions =
    selected.status === "active"
      ? `
        <button type="button" class="btn btn-sm btn-ok" data-mission-status="completed" data-mission-id="${esc(selected.id)}">✓ 标记完成</button>
        <button type="button" class="btn btn-sm" data-mission-status="archived" data-mission-id="${esc(selected.id)}">归档</button>
      `
      : selected.status === "completed"
        ? `<button type="button" class="btn btn-sm" data-mission-status="archived" data-mission-id="${esc(selected.id)}">归档</button>`
        : `<button type="button" class="btn btn-sm btn-primary" data-mission-status="active" data-mission-id="${esc(selected.id)}">重新激活</button>`;

  const detailHtml = `
    <article class="card">
      <div class="card-head">
        <span class="card-title">${esc(selected.title)}</span>
        <span class="pill ${missionStatusPillClass(selected.status)}">${missionStatusLabel(selected.status)}</span>
      </div>
      <div class="chips">
        <span class="pill pill-info">成员：${esc(memberDisplayName(selected.memberId))}</span>
        <span class="pill pill-neutral">预算：${esc(budgetLine)}</span>
        <span class="pill pill-neutral">ID: ${esc(selected.id)}</span>
      </div>
      ${selected.scenario ? `<div class="meta">${esc(selected.scenario)}</div>` : ""}
      ${anchorsHtml}
      ${jumpHtml}
      ${outcomeHtml}
      ${renderResearchCard(selected)}
      <div class="actions-row" style="margin-top:2px;">
        <span class="meta">${selected.updatedAt ? `更新：${esc(String(selected.updatedAt).slice(0, 16).replace("T", " "))}` : ""}</span>
        <div class="chips">${statusActions}</div>
      </div>
    </article>
  `;

  return `${filterBar}${listHtml}${detailHtml}`;
}

function renderCompareTab(): string {
  const missionOpts = state.missions
    .map(
      (m) =>
        `<option value="${esc(m.id)}" ${state.compareMissionFilter === m.id ? "selected" : ""}>${esc(m.title)}（${missionStatusLabel(m.status)}）</option>`,
    )
    .join("");

  const missionSelector = `
    <div class="controls">
      <label class="toggle-label" style="flex:1;">
        归属任务：
        <select id="select-compare-mission" class="btn" style="max-width:260px;">
          <option value="" ${state.compareMissionFilter === "" ? "selected" : ""}>全部任务</option>
          ${missionOpts}
          <option value="__unfiled__" ${state.compareMissionFilter === "__unfiled__" ? "selected" : ""}>未归档（历史记录${state.unfiledGroupCount > 0 ? ` · ${state.unfiledGroupCount}组` : ""}）</option>
        </select>
      </label>
    </div>
  `;

  const groupButtons =
    state.groups.length > 0
      ? `<div class="group-bar">${state.groups
          .map(
            (g) =>
              `<button type="button" class="btn ${state.selectedGroup === g.compareGroup ? "btn-primary" : ""}" data-group="${esc(g.compareGroup)}">${esc(g.compareGroup)} (${g.count} · PASS ${g.passCount})</button>`,
          )
          .join("")}</div>`
      : "";

  if (state.candidates.length === 0) {
    return `${missionSelector}${groupButtons}<div class="empty">当前筛选条件下暂无候选商品。运行 <code>audit_candidate</code> 入库后即可在此并排对比正版等级、核心规格、单价与防坑审计结论。</div>`;
  }

  const canOpenLinks = Boolean(app.getHostCapabilities()?.openLinks);

  const cards = state.candidates
    .map((c) => {
      const trustCls = `pill-${String(c.trustTier || "T4").toLowerCase()}`;
      const verdictCls = `pill-${String(c.verdict || "WARN").toLowerCase()}`;
      const ruleSrcText = ruleSourceLabel(c.ruleSource);
      const ruleSrcPill = ruleSrcText
        ? `<span class="pill ${c.ruleSource === "none" ? "pill-warn" : "pill-info"}">${esc(ruleSrcText)}</span>`
        : "";
      const unitPriceBadge = c.unitPrice?.displayText
        ? `<span class="pill pill-info">${esc(c.unitPrice.displayText)}</span>`
        : "";

      const specsEntries =
        c.specs && typeof c.specs === "object" ? Object.entries(c.specs) : [];
      const specsHtml =
        specsEntries.length > 0
          ? `<table class="specs-table"><tbody>${specsEntries
              .map(
                ([k, v]) =>
                  `<tr><td>${esc(k)}</td><td>${esc(typeof v === "boolean" ? (v ? "是" : "否") : v)}</td></tr>`,
              )
              .join("")}</tbody></table>`
          : "";

      const compChips = Array.isArray(c.composition)
        ? c.composition
            .map((f: any) => `<span class="chip">${esc(f.material)} ${esc(f.percent)}%</span>`)
            .join("")
        : "";
      const measChips =
        c.flatMeasurements && typeof c.flatMeasurements === "object"
          ? Object.entries(c.flatMeasurements)
              .map(([k, v]) => `<span class="chip">${esc(k)}: ${esc(v)}</span>`)
              .join("")
          : "";
      const flagsHtml = Array.isArray(c.flags)
        ? c.flags
            .map(
              (f: any) =>
                `<div class="callout ${f.severity === "block" ? "callout-bad" : f.severity === "info" ? "callout-info" : "callout-warn"}">${esc(f.message)}</div>`,
            )
            .join("")
        : "";
      const missingHtml =
        Array.isArray(c.missingFields) && c.missingFields.length > 0
          ? `<div class="callout callout-warn">Fail-Closed 缺项：${esc(c.missingFields.join("、"))}</div>`
          : "";
      const visualHtml = c.visualNotes
        ? `<div class="callout callout-info"><strong>视觉/实拍对比：</strong>${esc(c.visualNotes)}</div>`
        : "";
      const openBtn =
        isSafeHttpUrl(c.url) && canOpenLinks
          ? `<button type="button" class="btn btn-sm" data-open-url="${esc(c.url)}">打开商品页 ↗</button>`
          : "";

      return `
        <article class="card">
          <div class="card-head">
            <div class="chips">
              <span class="pill ${trustCls}">${esc(c.trustTier)}</span>
              <span class="pill ${verdictCls}">${esc(c.verdict)} · ${esc(c.score)}分</span>
              <span class="pill pill-neutral">${esc(String(c.platform || "").toUpperCase())}</span>
              ${ruleSrcPill}
            </div>
            ${openBtn}
          </div>
          <div class="card-title">${esc(c.title)}</div>
          <div class="price-row">
            <div class="price-group">
              <span class="price">${esc(c.netPriceText || fmtCents(c.netPriceCents))}</span>
              ${unitPriceBadge}
            </div>
            <span class="meta">${esc(c.shopName)}${c.modelNo ? ` · 货号 ${esc(c.modelNo)}` : ""}</span>
          </div>
          ${c.sku ? `<div class="meta">规格：${esc(c.sku)}</div>` : ""}
          ${specsHtml}
          ${compChips || measChips ? `<div class="chips">${compChips}${measChips}</div>` : ""}
          ${visualHtml}
          ${missingHtml}
          ${flagsHtml}
        </article>
      `;
    })
    .join("");

  return `${missionSelector}${groupButtons}<section class="card-grid">${cards}</section>`;
}

function renderCheckoutTab(): string {
  const walletBadges =
    state.wallets.length > 0
      ? state.wallets
          .map((w) => {
            const stale = Boolean(w.walletStale);
            const ageText =
              typeof w.walletSyncedMinutesAgo === "number"
                ? w.walletSyncedMinutesAgo < 1
                  ? "刚刚"
                  : `${w.walletSyncedMinutesAgo}分钟前`
                : "未同步";
            return `<span class="pill ${stale ? "pill-warn" : "pill-info"}">${esc(String(w.platform || "").toUpperCase())} ${esc(String(w.membership || "").toUpperCase())} · ${Array.isArray(w.vouchers) ? w.vouchers.length : 0}券 · ${esc(ageText)}</span>`;
          })
          .join("")
      : `<span class="pill pill-warn">尚未同步实时卡券快照</span>`;

  const selectedWallet = state.wallets.find(
    (w) =>
      w.platform === state.walletPlatform ||
      (state.walletPlatform === "tmall" && w.platform === "taobao"),
  );
  const isStale =
    Boolean(state.checkoutPlan?.walletStale) ||
    !selectedWallet ||
    Boolean(selectedWallet.walletStale);
  const staleMinutes =
    state.checkoutPlan?.walletSyncedMinutesAgo ?? selectedWallet?.walletSyncedMinutesAgo;

  const staleBanner = isStale
    ? `<div class="callout callout-warn">⚠ ${
        selectedWallet
          ? `${esc(state.walletPlatform.toUpperCase())} 卡券快照已同步 ${esc(staleMinutes ?? ">120")} 分钟，可能已过期，建议重新运行 <code>browser_sync_account</code> 刷新。`
          : `当前尚未同步 ${esc(state.walletPlatform.toUpperCase())} 实时卡券快照，请先运行 <code>browser_sync_account</code> 获取最新满减与会员折扣。`
      }</div>`
    : "";

  const walletBar = `<div class="controls"><div class="chips">${walletBadges}</div></div>${staleBanner}`;

  const pickerHtml =
    state.checkoutItems.length > 0
      ? `
      <div class="controls">
        <label class="toggle-label">
          平台钱包：
          <select id="select-wallet" class="btn">
            <option value="taobao" ${state.walletPlatform === "taobao" || state.walletPlatform === "tmall" ? "selected" : ""}>淘宝/天猫 (88VIP)</option>
            <option value="jd" ${state.walletPlatform === "jd" ? "selected" : ""}>京东 (JD PLUS)</option>
          </select>
        </label>
        <label class="toggle-label">
          <input type="checkbox" id="toggle-split" ${state.allowSplitOrders ? "checked" : ""} />
          允许智能多单拆单
        </label>
        <label class="toggle-label">
          首单礼金口径：
          <select id="select-threshold" class="btn">
            <option value="before_cash_subsidy" ${state.thresholdMode === "before_cash_subsidy" ? "selected" : ""}>扣礼金前算门槛（乐观）</option>
            <option value="after_cash_subsidy" ${state.thresholdMode === "after_cash_subsidy" ? "selected" : ""}>扣礼金后算门槛（保守）</option>
          </select>
        </label>
      </div>
      <div class="item-picker">
        <div class="meta"><strong>勾选参与试算的商品（0 Token 毫秒重算）：</strong></div>
        ${state.checkoutItems
          .map((it) => {
            const id = String(it.id);
            const checked = state.checkedItemIds.has(id);
            const postStore = Math.max(0, (it.listedPriceCents || 0) - (it.storeDiscountCents || 0));
            return `
              <div class="item-row">
                <label>
                  <input type="checkbox" data-toggle-item="${esc(id)}" ${checked ? "checked" : ""} />
                  <span>${esc(it.title)}</span>
                </label>
                <span class="meta num">${fmtCents(postStore)}</span>
              </div>
            `;
          })
          .join("")}
      </div>
    `
      : "";

  const plan = state.checkoutPlan;
  if (!plan) {
    return `${walletBar}${pickerHtml}<div class="empty">勾选商品或运行 <code>solve_checkout_plan</code> 后，将在此展示最优拆单、满减差额与退货分摊试算。</div>`;
  }

  const kpis = `
    <section class="kpi-grid">
      <div class="kpi">
        <div class="kpi-label">最优实付总计</div>
        <div class="kpi-value">${esc(plan.totalPayText)}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">累计总优惠</div>
        <div class="kpi-value ok">${esc(plan.totalDiscountText)}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">下单策略</div>
        <div class="kpi-value">${plan.strategy === "split_orders" ? `拆成 ${plan.subOrders?.length ?? 0} 单` : "合单 1 单"}</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">相比合单多省</div>
        <div class="kpi-value ${plan.savedVsSingleOrderCents > 0 ? "ok" : ""}">${esc(plan.savedVsSingleOrderText)}</div>
      </div>
    </section>
  `;

  const warningsHtml =
    Array.isArray(plan.warnings) && plan.warnings.length > 0
      ? plan.warnings.map((w: string) => `<div class="callout callout-warn">${esc(w)}</div>`).join("")
      : "";

  const subOrdersHtml = (plan.subOrders || [])
    .map((ord: any) => {
      const voucherPill = ord.appliedVoucher
        ? `<span class="pill pill-pass">用券：${esc(ord.appliedVoucher.name)}（-${fmtCents(ord.appliedVoucher.discountCents)}）</span>`
        : `<span class="pill pill-neutral">未使用平台消费券</span>`;
      const mutexHtml = (ord.mutexNotes || [])
        .map((m: string) => `<div class="callout callout-info">${esc(m)}</div>`)
        .join("");
      const gapsHtml = (ord.gapHints || [])
        .slice(0, 2)
        .map((g: any) => `<div class="callout callout-ok">凑单提示：${esc(g.message)}</div>`)
        .join("");
      const rows = (ord.allocations || [])
        .map(
          (a: any) => `
          <tr>
            <td>
              <div>${esc(a.title)}</div>
              ${a.returnSim?.note ? `<div class="meta" style="font-size:11px;margin-top:2px;">退货预估：${esc(a.returnSim.note)}</div>` : ""}
            </td>
            <td class="num">${esc(a.grossText)}</td>
            <td class="num">${a.memberDiscountCents ? `-${fmtCents(a.memberDiscountCents)}` : "—"}</td>
            <td class="num">${a.proratedVoucherCents ? `-${fmtCents(a.proratedVoucherCents)}` : "—"}</td>
            <td class="num"><strong>${esc(a.netPayText)}</strong></td>
          </tr>
        `,
        )
        .join("");

      return `
        <article class="card">
          <div class="card-head">
            <span class="card-title">第 ${ord.orderIndex} 单 · 实付 ${esc(ord.payTotalText)}</span>
            ${voucherPill}
          </div>
          ${mutexHtml}
          <table class="suborder-table">
            <thead>
              <tr>
                <th>商品</th>
                <th class="num">标价</th>
                <th class="num">会员折</th>
                <th class="num">分摊券</th>
                <th class="num">实付到手</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
          ${gapsHtml}
        </article>
      `;
    })
    .join("");

  const fillersHtml =
    Array.isArray(plan.fillerSuggestions) && plan.fillerSuggestions.length > 0
      ? `<article class="card"><div class="card-title">刚需凑单建议</div>${plan.fillerSuggestions
          .map((f: any) => `<div class="callout callout-ok">${esc(f.summary)}</div>`)
          .join("")}</article>`
      : "";

  return `${walletBar}${pickerHtml}${kpis}${warningsHtml}${subOrdersHtml}${fillersHtml}`;
}

function parseOptNum(raw: string): number | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function splitTags(raw: string): string[] {
  return raw
    .split(/[,，、;\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function splitLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function renderDiffEntries(diff: Array<Record<string, any>>): string {
  if (!Array.isArray(diff) || diff.length === 0) {
    return `<div class="meta">（无实际字段变更）</div>`;
  }
  return `<div class="diff-list">${diff
    .map(
      (d) =>
        `<div class="diff-line"><strong>${esc(d.path)}</strong>: <span class="diff-before">${esc(fmtValue(d.before))}</span> → <span class="diff-after">${esc(fmtValue(d.after))}</span></div>`,
    )
    .join("")}</div>`;
}

function renderProposalsBanner(): string {
  if (state.pendingProposals.length === 0 && !state.staleProposalError) return "";

  const staleHtml = state.staleProposalError
    ? `
      <div class="callout callout-bad">
        <div><strong>档案已变动（STALE_BASE_HASH）：</strong>该提议基于旧版档案，已拒绝直接写入。请拒绝旧提议并在对话中重新提议，最新差异预览如下：</div>
        ${renderDiffEntries(state.staleProposalError.reDiff)}
      </div>
    `
    : "";

  const cards = state.pendingProposals
    .map((p) => {
      const srcLabel = p.source === "mission" ? `任务沉淀${p.missionId ? ` (${p.missionId})` : ""}` : "对话提议";
      return `
        <div class="proposal-card">
          <div class="card-head">
            <span class="card-title">待确认档案修改 · ${esc(memberDisplayName(p.memberId))}</span>
            <span class="pill pill-warn">${esc(srcLabel)}</span>
          </div>
          ${renderDiffEntries(p.diff || [])}
          <div class="actions-row">
            <span class="meta">ID: ${esc(p.id)}</span>
            <div class="chips">
              <button type="button" class="btn btn-sm btn-primary" data-resolve-proposal="${esc(p.id)}" data-accept="true">✓ 确认写入</button>
              <button type="button" class="btn btn-sm btn-danger" data-resolve-proposal="${esc(p.id)}" data-accept="false">✕ 拒绝</button>
            </div>
          </div>
        </div>
      `;
    })
    .join("");

  return `
    <section class="proposal-banner">
      <div class="card-head">
        <strong>待人工确认的档案修改提议（${state.pendingProposals.length}）</strong>
        <span class="meta">人工点击后才写入本地 YAML</span>
      </div>
      ${staleHtml}
      ${cards}
    </section>
  `;
}

function renderCategoryRulesReadonly(categoryRules: Record<string, any>): string {
  const entries = Object.entries(categoryRules || {});
  if (entries.length === 0) {
    return `<div class="meta">暂无长期品类规则。可在对话中提议沉淀常用选品标准（经人工确认后写入）。</div>`;
  }
  return entries
    .map(([key, rule]) => {
      const budget =
        Array.isArray(rule.budgetCentsRange) && rule.budgetCentsRange.length === 2
          ? `${fmtCents(rule.budgetCentsRange[0])}–${fmtCents(rule.budgetCentsRange[1])}`
          : "";
      const ranges =
        rule.numericRanges && typeof rule.numericRanges === "object"
          ? Object.entries(rule.numericRanges)
              .map(([mk, mv]: [string, any]) => {
                const parts: string[] = [];
                if (mv.min !== undefined) parts.push(`≥${mv.min}`);
                if (mv.max !== undefined) parts.push(`≤${mv.max}`);
                return `${mk}: ${parts.join("~")}${mv.unit || ""}`;
              })
              .join("；")
          : "";
      return `
        <div class="rule-item">
          <div class="card-head">
            <strong>${esc(rule.label || key)}</strong>
            <div class="chips">
              <span class="pill pill-neutral">${esc(key)}</span>
              ${rule.minTrustTier ? `<span class="pill pill-info">最低 ${esc(rule.minTrustTier)}</span>` : ""}
              ${budget ? `<span class="pill pill-neutral">${esc(budget)}</span>` : ""}
            </div>
          </div>
          ${Array.isArray(rule.requiredSpecs) && rule.requiredSpecs.length > 0 ? `<div class="meta">必查规格：${esc(rule.requiredSpecs.join("、"))}</div>` : ""}
          ${Array.isArray(rule.bannedKeywords) && rule.bannedKeywords.length > 0 ? `<div class="meta">排除词：${esc(rule.bannedKeywords.join("、"))}</div>` : ""}
          ${ranges ? `<div class="meta">数值区间：${esc(ranges)}</div>` : ""}
          ${rule.notes ? `<div class="meta">${esc(rule.notes)}</div>` : ""}
        </div>
      `;
    })
    .join("");
}

function renderProfilesTab(): string {
  const memberPills = state.profiles
    .map((p) => {
      const isActive = p.id === state.activeProfileId;
      const isEditing = !state.creatingNewMember && p.id === state.editingProfileId;
      const hwParts: string[] = [];
      if (p.demographics?.heightCm) hwParts.push(`${p.demographics.heightCm}cm`);
      if (p.demographics?.weightKg) hwParts.push(`${p.demographics.weightKg}kg`);
      const hwSuffix = hwParts.length > 0 ? ` · ${hwParts.join("/")}` : "";
      return `<button type="button" class="btn btn-sm ${isEditing ? "btn-primary" : ""}" data-select-profile="${esc(p.id)}">${esc(p.displayName)}（${relationLabel(p.relation)}${hwSuffix}）${isActive ? " ★" : ""}</button>`;
    })
    .join("");

  const current: Record<string, any> = state.creatingNewMember
    ? {
        id: "",
        displayName: "",
        relation: "family",
        demographics: {},
        principles: [],
        preferredChannels: [],
        trustedBrands: [],
        globalRules: {},
        style: {},
        laundry: {},
        categoryRules: {},
        notes: "",
      }
    : state.profiles.find((p) => p.id === state.editingProfileId) || state.profiles[0] || {};

  const demo = current.demographics || {};
  const style = current.style || {};
  const laundry = current.laundry || {};
  const globalRules = current.globalRules || {};
  const isNew = state.creatingNewMember;
  const isMe = !isNew && current.id === "me";
  const isActive = !isNew && current.id === state.activeProfileId;
  const catRuleCount = Object.keys(current.categoryRules || {}).length;

  return `
    ${renderProposalsBanner()}

    <div class="controls">
      <div class="group-bar" style="flex:1">
        ${memberPills}
        <button type="button" class="btn btn-sm ${isNew ? "btn-primary" : ""}" id="btn-new-member">+ 新建成员</button>
      </div>
    </div>

    <form id="profile-form" class="card" autocomplete="off">
      <div class="card-head">
        <span class="card-title">${isNew ? "新建成员档案（仅称呼必填）" : `编辑档案：${esc(current.displayName || current.id)}`}</span>
        <div class="chips">
          ${isActive ? `<span class="pill pill-pass">当前生效</span>` : ""}
          <span class="pill pill-neutral">本地 YAML</span>
        </div>
      </div>

      <div class="form-grid">
        <div class="field">
          <label>称呼 *</label>
          <input name="displayName" value="${esc(current.displayName || "")}" placeholder="如：我自己 / 妈妈 / 伴侣" required />
        </div>
        <div class="field">
          <label>关系</label>
          <select name="relation">
            <option value="self" ${current.relation === "self" ? "selected" : ""}>本人</option>
            <option value="family" ${current.relation === "family" ? "selected" : ""}>家人</option>
            <option value="friend" ${current.relation === "friend" ? "selected" : ""}>朋友</option>
          </select>
        </div>
        <div class="field">
          <label>性别</label>
          <select name="gender">
            <option value="" ${!demo.gender ? "selected" : ""}>未填</option>
            <option value="男" ${demo.gender === "男" ? "selected" : ""}>男</option>
            <option value="女" ${demo.gender === "女" ? "selected" : ""}>女</option>
          </select>
        </div>
        <div class="field">
          <label>年龄</label>
          <input name="age" type="number" min="0" max="130" value="${esc(demo.age ?? "")}" placeholder="可选" />
        </div>
        <div class="field">
          <label>地区/气候</label>
          <input name="region" value="${esc(demo.region ?? "")}" placeholder="如：上海 / 江苏湿冷" />
        </div>
      </div>

      <div class="field">
        <label>通用选品原则（每行一条，适用于全品类）</label>
        <textarea name="principles" placeholder="如：宁可多花钱买省心耐用的，不买廉价消耗品&#10;家电数码优先看真实拆解与长期售后">${esc((current.principles || []).join("\n"))}</textarea>
      </div>

      <div class="form-grid-2">
        <div class="field">
          <label>偏好渠道（逗号或顿号分隔）</label>
          <input name="preferredChannels" value="${esc((current.preferredChannels || []).join("、"))}" placeholder="京东自营、天猫官方旗舰店" />
        </div>
        <div class="field">
          <label>信任品牌（逗号或顿号分隔）</label>
          <input name="trustedBrands" value="${esc((current.trustedBrands || []).join("、"))}" placeholder="如：松下、迪卡侬、优衣库" />
        </div>
      </div>

      <div class="form-grid-2">
        <div class="field">
          <label>拉黑品牌（硬拦截 BLOCK）</label>
          <input name="avoidBrands" value="${esc((globalRules.avoidBrands || []).join("、"))}" placeholder="出现即触发红牌拦截" />
        </div>
        <div class="field">
          <label>全局红线排除词（硬拦截 BLOCK）</label>
          <input name="bannedKeywords" value="${esc((globalRules.bannedKeywords || []).join("、"))}" placeholder="如：杂牌、贴牌、微瑕" />
        </div>
      </div>

      <div class="form-grid">
        <div class="field">
          <label>全局最低店铺信任</label>
          <select name="minTrustTier">
            <option value="" ${!globalRules.minTrustTier ? "selected" : ""}>不限</option>
            <option value="T1" ${globalRules.minTrustTier === "T1" ? "selected" : ""}>T1 官方旗舰 / 自营</option>
            <option value="T2" ${globalRules.minTrustTier === "T2" ? "selected" : ""}>T2 品牌授权 / 专卖</option>
            <option value="T3" ${globalRules.minTrustTier === "T3" ? "selected" : ""}>T3 独立 / 严选店</option>
            <option value="T4" ${globalRules.minTrustTier === "T4" ? "selected" : ""}>T4 全部店铺</option>
          </select>
        </div>
        <div class="field">
          <label>偏好色系（逗号/顿号分隔）</label>
          <input name="preferredColors" value="${esc((style.preferredColors || []).join("、"))}" placeholder="燕麦白、深藏青、炭黑" />
        </div>
        <div class="field">
          <label>避坑风格标签（逗号/顿号分隔）</label>
          <input name="avoidStyleTags" value="${esc((style.avoidStyleTags || []).join("、"))}" placeholder="大LOGO、花哨印花" />
        </div>
      </div>

      <div class="field">
        <label>个人习惯与补充备注</label>
        <textarea name="notes" placeholder="如：对噪音敏感、租房不打孔、送礼需正规礼盒发票等">${esc(current.notes ?? "")}</textarea>
      </div>

      <details class="fold">
        <summary>尺码与身体（可选）</summary>
        <div class="fold-body">
          <div class="actions-row">
            <span class="meta">仅买鞋服时需要，留空不影响其他品类</span>
            <button type="button" class="btn btn-sm" id="btn-import-jd">↓ 从京东尺码中心同步</button>
          </div>
          <div class="form-grid">
            <div class="field">
              <label>身高 (cm)</label>
              <input name="heightCm" type="number" step="0.5" value="${esc(demo.heightCm ?? "")}" />
            </div>
            <div class="field">
              <label>体重 (kg)</label>
              <input name="weightKg" type="number" step="0.5" value="${esc(demo.weightKg ?? "")}" />
            </div>
            <div class="field">
              <label>鞋码</label>
              <input name="shoeSize" value="${esc(demo.shoeSize ?? "")}" placeholder="如：42 / 37" />
            </div>
            <div class="field">
              <label>脚长 (cm)</label>
              <input name="footLengthCm" type="number" step="0.1" value="${esc(demo.footLengthCm ?? "")}" />
            </div>
            <div class="field">
              <label>脚型</label>
              <input name="footType" value="${esc(demo.footType ?? "")}" placeholder="正常/宽脚" />
            </div>
          </div>
          <div class="form-grid">
            <div class="field">
              <label>肩宽 (cm)</label>
              <input name="shoulderCm" type="number" step="0.5" value="${esc(demo.shoulderCm ?? "")}" />
            </div>
            <div class="field">
              <label>胸围 (cm)</label>
              <input name="chestCm" type="number" step="0.5" value="${esc(demo.chestCm ?? "")}" />
            </div>
            <div class="field">
              <label>腰围 (cm)</label>
              <input name="waistCm" type="number" step="0.5" value="${esc(demo.waistCm ?? "")}" />
            </div>
            <div class="field">
              <label>臀围 (cm)</label>
              <input name="hipCm" type="number" step="0.5" value="${esc(demo.hipCm ?? "")}" />
            </div>
            <div class="field">
              <label>习惯裤长 (cm)</label>
              <input name="pantsLengthCm" type="number" step="0.5" value="${esc(demo.pantsLengthCm ?? "")}" />
            </div>
          </div>
          <div class="field">
            <label>体型特征与痛点</label>
            <input name="bodyType" value="${esc(demo.bodyType ?? "")}" placeholder="如：溜肩、大腿围偏粗等" />
          </div>
        </div>
      </details>

      <details class="fold">
        <summary>服饰专项（可选）</summary>
        <div class="fold-body">
          <div class="field">
            <label>穿搭风格定位（targetVibe）</label>
            <input name="targetVibe" value="${esc(style.targetVibe ?? "")}" placeholder="如：Clean Fit 极简利落、通勤耐看" />
          </div>
          <div class="field">
            <label>已有搭配锚点衣柜（每行一件）</label>
            <textarea name="existingWardrobe" placeholder="如：深炭灰过膝毛呢大衣&#10;浅杏色极简平底鞋">${esc((style.existingWardrobe || []).join("\n"))}</textarea>
          </div>
          <div class="chips">
            <label class="toggle-label"><input type="checkbox" name="machineWashOnly" ${laundry.machineWashOnly === true ? "checked" : ""} /> 偏好机洗（防干洗坑）</label>
            <label class="toggle-label"><input type="checkbox" name="usesDryer" ${laundry.usesDryer === true ? "checked" : ""} /> 使用烘干机</label>
          </div>
          <div class="field">
            <label>洗护补充说明</label>
            <textarea name="laundryNotes" placeholder="如：冷水轻柔机洗、羊毛自然晾干">${esc(laundry.notes ?? "")}</textarea>
          </div>
        </div>
      </details>

      <details class="fold">
        <summary>长期品类规则（只读 · ${catRuleCount} 条）</summary>
        <div class="fold-body">
          ${renderCategoryRulesReadonly(current.categoryRules || {})}
        </div>
      </details>

      <div class="actions-row" style="margin-top:4px;">
        <div class="chips">
          <button type="submit" class="btn btn-primary">保存档案</button>
          ${!isNew && !isActive ? `<button type="button" class="btn" id="btn-set-active">设为当前成员</button>` : ""}
          ${isNew ? `<label class="toggle-label"><input type="checkbox" name="setActiveOnCreate" checked /> 创建后设为当前成员</label>` : ""}
        </div>
        ${!isNew && !isMe ? `<button type="button" class="btn btn-danger" id="btn-delete-member">删除成员</button>` : ""}
      </div>
    </form>
  `;
}

function buildPatchAndUnsetFromForm(
  fd: FormData,
  existing: Record<string, any> | undefined,
): { patch: Record<string, any>; unset: string[] } {
  const patch: Record<string, any> = {};
  const unset: string[] = [];

  const setOrUnsetScalar = (
    containerKey: string | null,
    fieldKey: string,
    newVal: string | number | undefined,
    oldVal: unknown,
  ) => {
    const dotted = containerKey ? `${containerKey}.${fieldKey}` : fieldKey;
    if (newVal === undefined || newVal === "") {
      if (oldVal !== undefined && oldVal !== "") {
        unset.push(dotted);
      }
      return;
    }
    if (newVal !== oldVal) {
      if (containerKey) {
        patch[containerKey] = patch[containerKey] || {};
        patch[containerKey][fieldKey] = newVal;
      } else {
        patch[fieldKey] = newVal;
      }
    }
  };

  const setOrUnsetArray = (
    containerKey: string | null,
    fieldKey: string,
    newArr: string[],
    oldArr: unknown,
  ) => {
    const dotted = containerKey ? `${containerKey}.${fieldKey}` : fieldKey;
    const prev = Array.isArray(oldArr) ? oldArr : undefined;
    if (newArr.length === 0) {
      if (prev && prev.length > 0) {
        unset.push(dotted);
      }
      return;
    }
    if (JSON.stringify(newArr) !== JSON.stringify(prev ?? [])) {
      if (containerKey) {
        patch[containerKey] = patch[containerKey] || {};
        patch[containerKey][fieldKey] = newArr;
      } else {
        patch[fieldKey] = newArr;
      }
    }
  };

  const displayName = String(fd.get("displayName") || "").trim();
  const relation = String(fd.get("relation") || "family");
  if (!existing || displayName !== existing.displayName) patch.displayName = displayName;
  if (!existing || relation !== existing.relation) patch.relation = relation;

  const prevDemo = existing?.demographics || {};
  const ageRaw = String(fd.get("age") || "").trim();
  const ageNum = ageRaw !== "" && Number.isFinite(Number(ageRaw)) && Number(ageRaw) >= 0 ? Math.trunc(Number(ageRaw)) : undefined;
  setOrUnsetScalar("demographics", "age", ageNum, prevDemo.age);
  setOrUnsetScalar("demographics", "gender", String(fd.get("gender") || "").trim() || undefined, prevDemo.gender);
  setOrUnsetScalar("demographics", "region", String(fd.get("region") || "").trim() || undefined, prevDemo.region);
  setOrUnsetScalar("demographics", "heightCm", parseOptNum(String(fd.get("heightCm") || "")), prevDemo.heightCm);
  setOrUnsetScalar("demographics", "weightKg", parseOptNum(String(fd.get("weightKg") || "")), prevDemo.weightKg);
  setOrUnsetScalar("demographics", "shoeSize", String(fd.get("shoeSize") || "").trim() || undefined, prevDemo.shoeSize);
  setOrUnsetScalar("demographics", "footLengthCm", parseOptNum(String(fd.get("footLengthCm") || "")), prevDemo.footLengthCm);
  setOrUnsetScalar("demographics", "footType", String(fd.get("footType") || "").trim() || undefined, prevDemo.footType);
  setOrUnsetScalar("demographics", "shoulderCm", parseOptNum(String(fd.get("shoulderCm") || "")), prevDemo.shoulderCm);
  setOrUnsetScalar("demographics", "chestCm", parseOptNum(String(fd.get("chestCm") || "")), prevDemo.chestCm);
  setOrUnsetScalar("demographics", "waistCm", parseOptNum(String(fd.get("waistCm") || "")), prevDemo.waistCm);
  setOrUnsetScalar("demographics", "hipCm", parseOptNum(String(fd.get("hipCm") || "")), prevDemo.hipCm);
  setOrUnsetScalar("demographics", "pantsLengthCm", parseOptNum(String(fd.get("pantsLengthCm") || "")), prevDemo.pantsLengthCm);
  setOrUnsetScalar("demographics", "bodyType", String(fd.get("bodyType") || "").trim() || undefined, prevDemo.bodyType);

  setOrUnsetArray(null, "principles", splitLines(String(fd.get("principles") || "")), existing?.principles);
  setOrUnsetArray(null, "preferredChannels", splitTags(String(fd.get("preferredChannels") || "")), existing?.preferredChannels);
  setOrUnsetArray(null, "trustedBrands", splitTags(String(fd.get("trustedBrands") || "")), existing?.trustedBrands);

  const prevGlobal = existing?.globalRules || {};
  setOrUnsetArray("globalRules", "avoidBrands", splitTags(String(fd.get("avoidBrands") || "")), prevGlobal.avoidBrands);
  setOrUnsetArray("globalRules", "bannedKeywords", splitTags(String(fd.get("bannedKeywords") || "")), prevGlobal.bannedKeywords);
  setOrUnsetScalar("globalRules", "minTrustTier", String(fd.get("minTrustTier") || "").trim() || undefined, prevGlobal.minTrustTier);

  const prevStyle = existing?.style || {};
  setOrUnsetScalar("style", "targetVibe", String(fd.get("targetVibe") || "").trim() || undefined, prevStyle.targetVibe);
  setOrUnsetArray("style", "existingWardrobe", splitLines(String(fd.get("existingWardrobe") || "")), prevStyle.existingWardrobe);
  setOrUnsetArray("style", "preferredColors", splitTags(String(fd.get("preferredColors") || "")), prevStyle.preferredColors);
  setOrUnsetArray("style", "avoidStyleTags", splitTags(String(fd.get("avoidStyleTags") || "")), prevStyle.avoidStyleTags);

  const prevLaundry = existing?.laundry;
  const machineWashChecked = fd.get("machineWashOnly") === "on";
  const usesDryerChecked = fd.get("usesDryer") === "on";
  const laundryNotes = String(fd.get("laundryNotes") || "").trim() || undefined;
  const hasAnyLaundryInput = machineWashChecked || usesDryerChecked || Boolean(laundryNotes);
  if (prevLaundry || hasAnyLaundryInput) {
    if (machineWashChecked !== Boolean(prevLaundry?.machineWashOnly)) {
      patch.laundry = patch.laundry || {};
      patch.laundry.machineWashOnly = machineWashChecked;
    }
    if (usesDryerChecked !== Boolean(prevLaundry?.usesDryer)) {
      patch.laundry = patch.laundry || {};
      patch.laundry.usesDryer = usesDryerChecked;
    }
    setOrUnsetScalar("laundry", "notes", laundryNotes, prevLaundry?.notes);
  }

  setOrUnsetScalar(null, "notes", String(fd.get("notes") || "").trim() || undefined, existing?.notes);

  return { patch, unset };
}

function render(): void {
  const root = document.getElementById("app");
  if (!root) return;

  const activeProf = state.profiles.find((p) => p.id === state.activeProfileId);
  const activeBadge = activeProf
    ? `<span class="pill pill-pass">${esc(activeProf.displayName)}</span>`
    : "";

  const activeMissionCount = state.missions.filter((m) => m.status === "active").length;
  const proposalCount = state.pendingProposals.length;

  root.innerHTML = `
    <div class="shell">
      <header class="topbar">
        <div class="topbar-row">
          <div class="brand">
            ${CURATO_LOGO_SVG}
            <span>拾度 · Curato</span>
            ${activeBadge}
          </div>
          ${state.loading ? `<span class="pill pill-neutral">处理中…</span>` : ""}
        </div>
        <nav class="tabs" role="tablist">
          <button type="button" class="tab-btn ${state.activeTab === "missions" ? "active" : ""}" data-tab="missions">
            任务${activeMissionCount > 0 ? `<span class="tab-badge">${activeMissionCount}</span>` : ""}
          </button>
          <button type="button" class="tab-btn ${state.activeTab === "compare" ? "active" : ""}" data-tab="compare">横评</button>
          <button type="button" class="tab-btn ${state.activeTab === "checkout" ? "active" : ""}" data-tab="checkout">凑单</button>
          <button type="button" class="tab-btn ${state.activeTab === "profiles" ? "active" : ""}" data-tab="profiles">
            成员${proposalCount > 0 ? `<span class="tab-badge tab-badge-warn">${proposalCount}</span>` : ""}
          </button>
        </nav>
      </header>
      ${state.error ? `<div class="callout callout-bad">${esc(state.error)}</div>` : ""}
      ${state.notice ? `<div class="callout callout-ok">${esc(state.notice)}</div>` : ""}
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

  // Tab navigation
  root.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((btn) => {
    btn.onclick = () => {
      const t = btn.dataset.tab as ActiveTab | undefined;
      if (!t) return;
      state.activeTab = t;
      state.userSelectedTab = true;
      state.notice = undefined;
      render();
    };
  });

  // Mission tab events
  const missionMemberSel = root.querySelector<HTMLSelectElement>("#select-mission-member");
  if (missionMemberSel) {
    missionMemberSel.onchange = () => {
      state.missionMemberFilter = missionMemberSel.value;
      render();
    };
  }

  root.querySelectorAll<HTMLButtonElement>("[data-select-mission]").forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.selectMission;
      if (!id) return;
      state.selectedMissionId = id;
      state.notice = undefined;
      render();
    };
  });

  root.querySelectorAll<HTMLButtonElement>("[data-jump-group]").forEach((btn) => {
    btn.onclick = () => {
      const mId = btn.dataset.jumpMission || "";
      const grp = btn.dataset.jumpGroup;
      state.activeTab = "compare";
      state.userSelectedTab = true;
      void loadCompareView(grp, mId);
    };
  });

  root.querySelectorAll<HTMLButtonElement>("[data-mission-status]").forEach((btn) => {
    btn.onclick = async () => {
      const missionId = btn.dataset.missionId;
      const status = btn.dataset.missionStatus;
      if (!missionId || !status) return;
      const res = await callAppTool("app_set_mission_status", { missionId, status });
      if (res && res.updated) {
        ingestPayload(res);
        state.notice = `任务状态已更新为「${missionStatusLabel(status)}」。`;
        render();
      }
    };
  });

  // Compare tab events
  const compareMissionSel = root.querySelector<HTMLSelectElement>("#select-compare-mission");
  if (compareMissionSel) {
    compareMissionSel.onchange = () => {
      void loadCompareView(undefined, compareMissionSel.value);
    };
  }

  root.querySelectorAll<HTMLButtonElement>("[data-group]").forEach((btn) => {
    btn.onclick = () => {
      const g = btn.dataset.group;
      if (g) void loadCompareView(g);
    };
  });

  root.querySelectorAll<HTMLButtonElement>("[data-open-url]").forEach((btn) => {
    btn.onclick = () => {
      const url = btn.dataset.openUrl;
      if (isSafeHttpUrl(url)) void app.openLink({ url });
    };
  });

  // Proposal resolve buttons
  root.querySelectorAll<HTMLButtonElement>("[data-resolve-proposal]").forEach((btn) => {
    btn.onclick = async () => {
      const proposalId = btn.dataset.resolveProposal;
      const accept = btn.dataset.accept === "true";
      if (!proposalId) return;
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
    };
  });

  // Profile tab events
  root.querySelectorAll<HTMLButtonElement>("[data-select-profile]").forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.selectProfile;
      if (!id) return;
      state.editingProfileId = id;
      state.creatingNewMember = false;
      state.notice = undefined;
      render();
    };
  });

  const newBtn = root.querySelector<HTMLButtonElement>("#btn-new-member");
  if (newBtn) {
    newBtn.onclick = () => {
      state.creatingNewMember = true;
      state.notice = undefined;
      render();
    };
  }

  const importJdBtn = root.querySelector<HTMLButtonElement>("#btn-import-jd");
  if (importJdBtn) {
    importJdBtn.onclick = async () => {
      state.notice = undefined;
      const res = await callAppTool("app_import_jd_sizes", {});
      if (res && res.status === "OK") {
        ingestPayload(res);
        const names = (res.imported || []).map((x: any) => x.name).join("、");
        state.notice = `已从京东尺码中心同步 ${res.imported?.length ?? 0} 位成员（${names || "无"}），耗时 ${res.elapsedMs ?? 0}ms。`;
        render();
      }
    };
  }

  const setActiveBtn = root.querySelector<HTMLButtonElement>("#btn-set-active");
  if (setActiveBtn) {
    setActiveBtn.onclick = async () => {
      const res = await callAppTool("app_set_active_profile", {
        profileId: state.editingProfileId,
      });
      if (res) {
        ingestPayload(res);
        state.notice = `已切换当前选品成员为「${res.active?.displayName || state.editingProfileId}」。`;
        render();
      }
    };
  }

  const delBtn = root.querySelector<HTMLButtonElement>("#btn-delete-member");
  if (delBtn) {
    delBtn.onclick = async () => {
      const res = await callAppTool("app_delete_profile", {
        profileId: state.editingProfileId,
      });
      if (res) {
        ingestPayload(res);
        state.editingProfileId = state.activeProfileId;
        state.notice = "已删除该成员档案。";
        render();
      }
    };
  }

  const form = root.querySelector<HTMLFormElement>("#profile-form");
  if (form) {
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      const fd = new FormData(form);
      const displayName = String(fd.get("displayName") || "").trim();
      if (!displayName) {
        state.error = "请填写成员称呼。";
        render();
        return;
      }

      const existing = state.creatingNewMember
        ? undefined
        : state.profiles.find((p) => p.id === state.editingProfileId);

      const { patch, unset } = buildPatchAndUnsetFromForm(fd, existing);
      const setActive = state.creatingNewMember && fd.get("setActiveOnCreate") === "on";

      const args: Record<string, unknown> = state.creatingNewMember
        ? {
            create: {
              displayName,
              relation: String(fd.get("relation") || "family"),
            },
            patch,
            setActive,
          }
        : {
            profileId: existing?.id || state.editingProfileId,
            patch,
            unset,
          };

      const res = await callAppTool("app_save_profile", args);
      if (res && res.saved) {
        state.creatingNewMember = false;
        state.editingProfileId = res.profile?.id || state.editingProfileId;
        ingestPayload(res);
        state.notice = `档案「${displayName}」已安全合并保存！`;
        render();
      }
    };
  }

  // Checkout tab events
  const walletSel = root.querySelector<HTMLSelectElement>("#select-wallet");
  if (walletSel) {
    walletSel.onchange = () => {
      state.walletPlatform = walletSel.value === "jd" ? "jd" : "taobao";
      void recalcCheckout();
    };
  }

  const splitEl = root.querySelector<HTMLInputElement>("#toggle-split");
  if (splitEl) {
    splitEl.onchange = () => {
      state.allowSplitOrders = splitEl.checked;
      void recalcCheckout();
    };
  }

  const threshEl = root.querySelector<HTMLSelectElement>("#select-threshold");
  if (threshEl) {
    threshEl.onchange = () => {
      state.thresholdMode =
        threshEl.value === "after_cash_subsidy"
          ? "after_cash_subsidy"
          : "before_cash_subsidy";
      void recalcCheckout();
    };
  }

  root.querySelectorAll<HTMLInputElement>("[data-toggle-item]").forEach((chk) => {
    chk.onchange = () => {
      const id = chk.dataset.toggleItem;
      if (!id) return;
      if (chk.checked) state.checkedItemIds.add(id);
      else state.checkedItemIds.delete(id);
      void recalcCheckout();
    };
  });
}

// Register handlers BEFORE connect() so initial tool payloads are never missed
app.ontoolinput = () => {
  state.loading = true;
  render();
};

app.ontoolresult = (result) => {
  state.loading = false;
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
  render();
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

  // Pull full initial state (missions, pending proposals, full profiles, compare groups, wallets)
  const initial = await callAppTool("app_workbench_state", {});
  if (initial) {
    ingestPayload(initial, true);
    render();
  }
}

void boot();
