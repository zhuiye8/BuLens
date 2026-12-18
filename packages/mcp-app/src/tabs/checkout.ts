import { esc, fmtCents } from "../format.js";
import { state } from "../state.js";

export function renderCheckoutTab(): string {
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
        <label class="toggle-label" for="select-wallet">
          平台钱包：
          <select id="select-wallet" class="btn select-fluid">
            <option value="taobao" ${state.walletPlatform === "taobao" || state.walletPlatform === "tmall" ? "selected" : ""}>淘宝/天猫 (88VIP)</option>
            <option value="jd" ${state.walletPlatform === "jd" ? "selected" : ""}>京东 (JD PLUS)</option>
          </select>
        </label>
        <label class="toggle-label" for="toggle-split">
          <input type="checkbox" id="toggle-split" ${state.allowSplitOrders ? "checked" : ""} />
          允许智能多单拆单
        </label>
        <label class="toggle-label" for="select-threshold">
          首单礼金口径：
          <select id="select-threshold" class="btn select-fluid">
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
                  <span class="item-title">${esc(it.title)}</span>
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
        <div class="kpi-value">${plan.strategy === "split_orders" ? `拆成 ${esc(plan.subOrders?.length ?? 0)} 单` : "合单 1 单"}</div>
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
            <td class="item-col">
              <div>${esc(a.title)}</div>
              ${a.returnSim?.note ? `<div class="meta sub-note">退货预估：${esc(a.returnSim.note)}</div>` : ""}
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
            <span class="card-title">第 ${esc(ord.orderIndex)} 单 · 实付 ${esc(ord.payTotalText)}</span>
            ${voucherPill}
          </div>
          ${mutexHtml}
          <div class="table-scroll">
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
          </div>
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
