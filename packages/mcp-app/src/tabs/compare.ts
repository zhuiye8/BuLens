import {
  esc,
  fmtCents,
  isSafeHttpUrl,
  missionStatusLabel,
  ruleSourceLabel,
  trustTierPillClass,
  verdictPillClass,
} from "../format.js";
import { app } from "../rpc.js";
import { state } from "../state.js";

export function renderCompareTab(): string {
  const missionOpts = state.missions
    .map(
      (m) =>
        `<option value="${esc(m.id)}" ${state.compareMissionFilter === m.id ? "selected" : ""}>${esc(m.title)}（${esc(missionStatusLabel(m.status))}）</option>`,
    )
    .join("");

  const missionSelector = `
    <div class="controls">
      <label class="toggle-label flex-1" for="select-compare-mission">
        归属任务：
        <select id="select-compare-mission" class="btn select-fluid">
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
              `<button type="button" class="btn ${state.selectedGroup === g.compareGroup ? "btn-primary" : ""}" data-group="${esc(g.compareGroup)}">${esc(g.compareGroup)} (${esc(g.count)} · PASS ${esc(g.passCount)})</button>`,
          )
          .join("")}</div>`
      : "";

  if (state.candidates.length === 0) {
    return `${missionSelector}${groupButtons}<div class="empty">当前筛选条件下暂无候选商品。运行 <code>audit_candidate</code> 入库后点击右上角 ↻ 刷新，即可在此并排对比正版等级、核心规格、单价与防坑审计结论。</div>`;
  }

  const canOpenLinks = Boolean(app.getHostCapabilities()?.openLinks);

  const cards = state.candidates
    .map((c) => {
      const trustCls = trustTierPillClass(c.trustTier);
      const verdictCls = verdictPillClass(c.verdict);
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
      const reviewRisksHtml =
        Array.isArray(c.buyerReviewRisks) && c.buyerReviewRisks.length > 0
          ? `<div class="callout callout-warn"><strong>买家评价风险：</strong>${esc(c.buyerReviewRisks.join("；"))}</div>`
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
          ${reviewRisksHtml}
          ${missingHtml}
          ${flagsHtml}
        </article>
      `;
    })
    .join("");

  return `${missionSelector}${groupButtons}<section class="card-grid">${cards}</section>`;
}
