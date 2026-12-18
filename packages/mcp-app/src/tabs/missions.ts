import {
  esc,
  extractHostLite,
  fmtCents,
  isSafeHttpUrl,
  missionStatusLabel,
  missionStatusPillClass,
  relationLabel,
} from "../format.js";
import { app } from "../rpc.js";
import { isBusy, memberDisplayName, state } from "../state.js";

export function renderResearchCard(mission: Record<string, any>): string {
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
        <span class="pill pill-pass">✅ ${esc(counts.ready ?? 0)}</span>
        <span class="pill pill-warn">⚠ ${esc(counts.needs_check ?? 0)}</span>
        <span class="pill pill-block">⛔ ${esc(counts.rejected ?? 0)}</span>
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
      ? `<div><div class="meta"><strong>避坑清单：</strong></div><div class="chips mt-1">${pitfalls
          .map((p) => `<span class="chip">⚠ ${esc(p)}</span>`)
          .join("")}</div></div>`
      : "";

  const queriesHtml =
    queries.length > 0
      ? `<div><div class="meta"><strong>站内检索词：</strong></div><div class="chips mt-1">${queries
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

export function renderMissionsTab(): string {
  const busy = isBusy();
  const memberOptions = state.profiles
    .map(
      (p) =>
        `<option value="${esc(p.id)}" ${state.missionMemberFilter === p.id ? "selected" : ""}>${esc(p.displayName)}（${esc(relationLabel(p.relation))}）</option>`,
    )
    .join("");

  const filtered = state.missionMemberFilter
    ? state.missions.filter((m) => m.memberId === state.missionMemberFilter)
    : state.missions;

  const filterBar = `
    <div class="controls">
      <label class="toggle-label flex-1" for="select-mission-member">
        成员筛选：
        <select id="select-mission-member" class="btn select-fluid">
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
                  <span class="pill ${missionStatusPillClass(m.status)}">${esc(missionStatusLabel(m.status))}</span>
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
      ? `<div><div class="meta"><strong>现有锚点 / 约束物：</strong></div><div class="chips mt-1">${selected.anchors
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
      ? `<div><div class="meta"><strong>任务内横评槽位（点击跳转横评）：</strong></div><div class="group-bar mt-1">${missionGroups
          .map(
            (g) =>
              `<button type="button" class="btn btn-sm" data-jump-mission="${esc(selected.id)}" data-jump-group="${esc(g.compareGroup)}">${esc(g.compareGroup)} (${esc(g.count)} · PASS ${esc(g.passCount)}) →</button>`,
          )
          .join("")}</div></div>`
      : "";

  const outcomeHtml = selected.outcome
    ? `<div class="callout callout-ok"><strong>结项结论：</strong>${esc(selected.outcome.summary)}${Array.isArray(selected.outcome.chosenCandidateIds) && selected.outcome.chosenCandidateIds.length > 0 ? `（入选：${esc(selected.outcome.chosenCandidateIds.join("、"))}）` : ""}</div>`
    : "";

  const disAttr = busy ? "disabled" : "";
  const statusActions =
    selected.status === "active"
      ? `
        <button type="button" class="btn btn-sm btn-ok" data-busy-disable ${disAttr} data-mission-status="completed" data-mission-id="${esc(selected.id)}">✓ 标记完成</button>
        <button type="button" class="btn btn-sm" data-busy-disable ${disAttr} data-mission-status="archived" data-mission-id="${esc(selected.id)}">归档</button>
      `
      : selected.status === "completed"
        ? `<button type="button" class="btn btn-sm" data-busy-disable ${disAttr} data-mission-status="archived" data-mission-id="${esc(selected.id)}">归档</button>`
        : `<button type="button" class="btn btn-sm btn-primary" data-busy-disable ${disAttr} data-mission-status="active" data-mission-id="${esc(selected.id)}">重新激活</button>`;

  const detailHtml = `
    <article class="card">
      <div class="card-head">
        <span class="card-title">${esc(selected.title)}</span>
        <span class="pill ${missionStatusPillClass(selected.status)}">${esc(missionStatusLabel(selected.status))}</span>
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
      <div class="actions-row mt-xs">
        <span class="meta">${selected.updatedAt ? `更新：${esc(String(selected.updatedAt).slice(0, 16).replace("T", " "))}` : ""}</span>
        <div class="chips">${statusActions}</div>
      </div>
    </article>
  `;

  return `${filterBar}${listHtml}${detailHtml}`;
}
