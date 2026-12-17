import "./styles.css";
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

type ActiveTab = "compare" | "checkout" | "profiles";

interface WorkbenchState {
  activeTab: ActiveTab;
  loading: boolean;
  error?: string;
  notice?: string;
  groups: Array<{
    compareGroup: string;
    count: number;
    passCount: number;
    bestNetPriceCents: number;
  }>;
  selectedGroup?: string;
  candidates: Array<Record<string, any>>;
  wallets: Array<Record<string, any>>;
  // Multi-member profiles state
  profiles: Array<Record<string, any>>;
  activeProfileId: string;
  editingProfileId: string;
  creatingNewMember: boolean;
  // Checkout interactive solver state
  checkoutItems: Array<Record<string, any>>;
  checkedItemIds: Set<string>;
  walletPlatform: string;
  allowSplitOrders: boolean;
  thresholdMode: "before_cash_subsidy" | "after_cash_subsidy";
  checkoutPlan?: Record<string, any>;
}

const state: WorkbenchState = {
  activeTab: "profiles",
  loading: false,
  groups: [],
  candidates: [],
  wallets: [],
  profiles: [],
  activeProfileId: "me",
  editingProfileId: "me",
  creatingNewMember: false,
  checkoutItems: [],
  checkedItemIds: new Set<string>(),
  walletPlatform: "taobao",
  allowSplitOrders: true,
  thresholdMode: "before_cash_subsidy",
};

const app = new App({ name: "拾度 · Curato", version: "2.0.0" }, {});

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

function ingestPayload(payload: Record<string, any> | undefined): void {
  if (!payload || typeof payload !== "object") return;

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
  }
  if (payload.view === "profiles") {
    state.activeTab = "profiles";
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
    if (payload.view === "compare") {
      state.activeTab = "compare";
    }
  }
  if (payload.view === "workbench") {
    if (state.checkoutPlan) state.activeTab = "checkout";
    else if (state.candidates.length > 0) state.activeTab = "compare";
    else state.activeTab = "profiles";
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
      return JSON.parse(textBlock.text) as Record<string, any>;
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

async function loadGroup(group: string): Promise<void> {
  state.selectedGroup = group;
  const data = await callAppTool("app_workbench_state", { compareGroup: group });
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
    state.checkoutPlan = data.plan ?? data;
    render();
  }
}

function renderCompareTab(): string {
  const groupButtons =
    state.groups.length > 0
      ? `<div class="group-bar">${state.groups
          .map(
            (g) =>
              `<button class="btn ${state.selectedGroup === g.compareGroup ? "btn-primary" : ""}" data-group="${esc(g.compareGroup)}">${esc(g.compareGroup)} (${g.count} · PASS ${g.passCount})</button>`,
          )
          .join("")}</div>`
      : "";

  if (state.candidates.length === 0) {
    return `${groupButtons}<div class="empty">当前横评组暂无候选商品。运行 <code>audit_candidate</code> 入库后即可在此并排对比正版等级、材质成分、尺码匹配与视觉差异。</div>`;
  }

  const canOpenLinks = Boolean(app.getHostCapabilities()?.openLinks);

  const cards = state.candidates
    .map((c) => {
      const trustCls = `pill-${String(c.trustTier || "T4").toLowerCase()}`;
      const verdictCls = `pill-${String(c.verdict || "WARN").toLowerCase()}`;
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
                `<div class="callout ${f.severity === "block" ? "callout-bad" : "callout-warn"}">${esc(f.message)}</div>`,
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
        c.url && canOpenLinks
          ? `<button class="btn" data-open-url="${esc(c.url)}">打开商品页 ↗</button>`
          : "";

      return `
        <article class="card">
          <div class="card-head">
            <div class="chips">
              <span class="pill ${trustCls}">${esc(c.trustTier)}</span>
              <span class="pill ${verdictCls}">${esc(c.verdict)} · ${esc(c.score)}分</span>
              <span class="pill pill-neutral">${esc(String(c.platform || "").toUpperCase())}</span>
            </div>
            ${openBtn}
          </div>
          <div class="card-title">${esc(c.title)}</div>
          <div class="price-row">
            <span class="price">${esc(c.netPriceText || fmtCents(c.netPriceCents))}</span>
            <span class="meta">${esc(c.shopName)}${c.modelNo ? ` · 货号 ${esc(c.modelNo)}` : ""}</span>
          </div>
          ${c.sku ? `<div class="meta">规格：${esc(c.sku)}</div>` : ""}
          ${compChips || measChips ? `<div class="chips">${compChips}${measChips}</div>` : ""}
          ${visualHtml}
          ${missingHtml}
          ${flagsHtml}
        </article>
      `;
    })
    .join("");

  return `${groupButtons}<section class="card-grid">${cards}</section>`;
}

function renderCheckoutTab(): string {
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
    return `${pickerHtml}<div class="empty">勾选商品或运行 <code>solve_checkout_plan</code> 后，将在此展示最优拆单、满减差额与退货分摊试算。</div>`;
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

  return `${pickerHtml}${kpis}${warningsHtml}${subOrdersHtml}${fillersHtml}`;
}

function parseOptNum(raw: string): number | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function splitTags(raw: string): string[] {
  return raw
    .split(/[,，、;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function relationLabel(rel?: string): string {
  if (rel === "self") return "本人";
  if (rel === "family") return "家人";
  if (rel === "friend") return "朋友";
  return "成员";
}

function renderProfilesTab(): string {
  const memberPills = state.profiles
    .map((p) => {
      const isActive = p.id === state.activeProfileId;
      const isEditing = !state.creatingNewMember && p.id === state.editingProfileId;
      const hw = `${p.demographics?.heightCm ?? "?"}cm/${p.demographics?.weightKg ?? "?"}kg`;
      return `<button class="btn ${isEditing ? "btn-primary" : ""}" data-select-profile="${esc(p.id)}">${esc(p.displayName)}（${relationLabel(p.relation)} · ${hw}）${isActive ? " ★当前" : ""}</button>`;
    })
    .join("");

  const current: Record<string, any> = state.creatingNewMember
    ? {
        id: "",
        displayName: "",
        relation: "family",
        demographics: {
          gender: "女",
          heightCm: 165,
          weightKg: 55,
          bodyType: "",
        },
        style: {
          targetVibe: "",
          existingWardrobe: [],
          preferredColors: [],
          avoidStyleTags: [],
        },
        laundry: {
          machineWashOnly: true,
          usesDryer: false,
          notes: "",
        },
        categoryRules: {},
        notes: "",
      }
    : state.profiles.find((p) => p.id === state.editingProfileId) || state.profiles[0] || {};

  const demo = current.demographics || {};
  const style = current.style || {};
  const laundry = current.laundry || {};
  const isNew = state.creatingNewMember;
  const isMe = !isNew && current.id === "me";
  const isActive = !isNew && current.id === state.activeProfileId;

  return `
    <div class="controls">
      <div class="group-bar" style="flex:1">
        ${memberPills}
        <button class="btn ${isNew ? "btn-primary" : ""}" id="btn-new-member">+ 新建家人/朋友</button>
      </div>
      <button class="btn" id="btn-import-jd">↓ 从京东尺码中心同步</button>
    </div>

    <form id="profile-form" class="card" autocomplete="off">
      <div class="card-head">
        <span class="card-title">${isNew ? "新建成员档案（家人 / 朋友）" : `编辑档案：${esc(current.displayName || current.id)}`}</span>
        <div class="chips">
          ${isActive ? `<span class="pill pill-pass">当前选品生效中</span>` : ""}
          <span class="pill pill-neutral">本地 YAML · 0 Token 落盘</span>
        </div>
      </div>

      <div class="meta"><strong>一、基础信息与身体数据</strong></div>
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
            <option value="男" ${demo.gender === "男" ? "selected" : ""}>男</option>
            <option value="女" ${demo.gender === "女" ? "selected" : ""}>女</option>
          </select>
        </div>
        <div class="field">
          <label>年龄</label>
          <input name="age" type="number" min="1" max="120" value="${esc(demo.age ?? "")}" placeholder="26" />
        </div>
        <div class="field">
          <label>所在地区/气候</label>
          <input name="region" value="${esc(demo.region ?? "")}" placeholder="如：江苏（冬季湿冷）" />
        </div>
      </div>

      <div class="form-grid">
        <div class="field">
          <label>身高 (cm) *</label>
          <input name="heightCm" type="number" step="0.5" value="${esc(demo.heightCm ?? "")}" required />
        </div>
        <div class="field">
          <label>体重 (kg) *</label>
          <input name="weightKg" type="number" step="0.5" value="${esc(demo.weightKg ?? "")}" required />
        </div>
        <div class="field">
          <label>鞋码</label>
          <input name="shoeSize" value="${esc(demo.shoeSize ?? "")}" placeholder="如：42 / 37" />
        </div>
        <div class="field">
          <label>脚长 (cm)</label>
          <input name="footLengthCm" type="number" step="0.1" value="${esc(demo.footLengthCm ?? "")}" placeholder="如：26.0" />
        </div>
        <div class="field">
          <label>脚型</label>
          <input name="footType" value="${esc(demo.footType ?? "")}" placeholder="正常/宽脚/高脚背" />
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
          <input name="pantsLengthCm" type="number" step="0.5" value="${esc(demo.pantsLengthCm ?? "")}" placeholder="如：100" />
        </div>
      </div>

      <div class="field">
        <label>体型特征与痛点 *</label>
        <input name="bodyType" value="${esc(demo.bodyType ?? "")}" placeholder="如：上半身偏瘦，下半身偏壮（腿围较粗）" required />
      </div>

      <div class="meta" style="margin-top:4px;"><strong>二、风格喜好、已有衣柜与洗护习惯</strong></div>
      <div class="field">
        <label>风格定位与诉求 *</label>
        <input name="targetVibe" value="${esc(style.targetVibe ?? "")}" placeholder="如：Clean Fit 极简利落、显高显年轻" required />
      </div>

      <div class="form-grid-2">
        <div class="field">
          <label>偏好色系（逗号或顿号分隔）</label>
          <input name="preferredColors" value="${esc((style.preferredColors || []).join("、"))}" placeholder="燕麦白、暖米白、深藏青、炭黑" />
        </div>
        <div class="field">
          <label>拒绝风格 / 避坑雷区（逗号分隔）</label>
          <input name="avoidStyleTags" value="${esc((style.avoidStyleTags || []).join("、"))}" placeholder="大LOGO、印花、冷惨白、破洞" />
        </div>
      </div>

      <div class="form-grid-2">
        <div class="field">
          <label>已有搭配锚点衣柜（每行一件）</label>
          <textarea name="existingWardrobe" placeholder="深炭灰过膝毛呢大衣&#10;百丽浅杏平底鞋">${esc((style.existingWardrobe || []).join("\n"))}</textarea>
        </div>
        <div class="field">
          <label>洗护与补充备注</label>
          <textarea name="laundryNotes" placeholder="如：仅机洗、羊毛自然晾干">${esc(laundry.notes ?? "")}</textarea>
          <div class="chips" style="margin-top:4px;">
            <label class="toggle-label"><input type="checkbox" name="machineWashOnly" ${laundry.machineWashOnly !== false ? "checked" : ""} /> 偏好机洗</label>
            <label class="toggle-label"><input type="checkbox" name="usesDryer" ${laundry.usesDryer ? "checked" : ""} /> 使用烘干机</label>
          </div>
        </div>
      </div>

      <div class="actions-row" style="margin-top:6px;">
        <div class="chips">
          <button type="submit" class="btn btn-primary">保存档案</button>
          ${!isNew && !isActive ? `<button type="button" class="btn" id="btn-set-active">设为当前选品成员</button>` : ""}
          ${isNew ? `<label class="toggle-label"><input type="checkbox" name="setActiveOnCreate" checked /> 创建后立即设为当前成员</label>` : ""}
        </div>
        ${!isNew && !isMe ? `<button type="button" class="btn btn-danger" id="btn-delete-member">删除此成员</button>` : ""}
      </div>
    </form>
  `;
}

function render(): void {
  const root = document.getElementById("app");
  if (!root) return;

  const activeProf = state.profiles.find((p) => p.id === state.activeProfileId);
  const activeBadge = activeProf
    ? `<span class="pill pill-pass">当前成员：${esc(activeProf.displayName)}</span>`
    : "";

  const walletBadges = state.wallets
    .map(
      (w) =>
        `<span class="pill pill-info">${esc(String(w.platform || "").toUpperCase())} ${esc(String(w.membership || "").toUpperCase())} · ${Array.isArray(w.vouchers) ? w.vouchers.length : 0}券</span>`,
    )
    .join("");

  root.innerHTML = `
    <div class="shell">
      <header class="topbar">
        <div class="brand">
          ${CURATO_LOGO_SVG}
          <span>拾度 · Curato</span>
          ${activeBadge}
          ${state.loading ? `<span class="pill pill-neutral">处理中…</span>` : ""}
        </div>
        <div class="chips">${walletBadges}</div>
        <div class="tabs">
          <button class="tab-btn ${state.activeTab === "profiles" ? "active" : ""}" data-tab="profiles">成员与偏好档案</button>
          <button class="tab-btn ${state.activeTab === "compare" ? "active" : ""}" data-tab="compare">同款横评证据卡</button>
          <button class="tab-btn ${state.activeTab === "checkout" ? "active" : ""}" data-tab="checkout">凑单拆单试算台</button>
        </div>
      </header>
      ${state.error ? `<div class="callout callout-bad">${esc(state.error)}</div>` : ""}
      ${state.notice ? `<div class="callout callout-ok">${esc(state.notice)}</div>` : ""}
      ${
        state.activeTab === "profiles"
          ? renderProfilesTab()
          : state.activeTab === "compare"
            ? renderCompareTab()
            : renderCheckoutTab()
      }
    </div>
  `;

  // Wire event listeners
  root.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((btn) => {
    btn.onclick = () => {
      const t = btn.dataset.tab;
      state.activeTab =
        t === "checkout" ? "checkout" : t === "compare" ? "compare" : "profiles";
      state.notice = undefined;
      render();
    };
  });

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
      const existing = state.creatingNewMember
        ? undefined
        : state.profiles.find((p) => p.id === state.editingProfileId);

      const displayName = String(fd.get("displayName") || "").trim();
      const heightCm = Number(fd.get("heightCm"));
      const weightKg = Number(fd.get("weightKg"));
      if (!displayName || !Number.isFinite(heightCm) || !Number.isFinite(weightKg)) {
        state.error = "请填写称呼、有效身高和体重。";
        render();
        return;
      }

      const profilePayload = {
        id: existing?.id || displayName,
        displayName,
        relation: String(fd.get("relation") || "family"),
        demographics: {
          age: parseOptNum(String(fd.get("age") || "")),
          gender: String(fd.get("gender") || "男"),
          region: String(fd.get("region") || "").trim() || undefined,
          heightCm,
          weightKg,
          shoeSize: String(fd.get("shoeSize") || "").trim() || undefined,
          footLengthCm: parseOptNum(String(fd.get("footLengthCm") || "")),
          footType: String(fd.get("footType") || "").trim() || undefined,
          shoulderCm: parseOptNum(String(fd.get("shoulderCm") || "")),
          chestCm: parseOptNum(String(fd.get("chestCm") || "")),
          waistCm: parseOptNum(String(fd.get("waistCm") || "")),
          hipCm: parseOptNum(String(fd.get("hipCm") || "")),
          pantsLengthCm: parseOptNum(String(fd.get("pantsLengthCm") || "")),
          bodyType: String(fd.get("bodyType") || "").trim(),
        },
        style: {
          targetVibe: String(fd.get("targetVibe") || "").trim(),
          existingWardrobe: String(fd.get("existingWardrobe") || "")
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean),
          preferredColors: splitTags(String(fd.get("preferredColors") || "")),
          avoidStyleTags: splitTags(String(fd.get("avoidStyleTags") || "")),
        },
        laundry: {
          machineWashOnly: fd.get("machineWashOnly") === "on",
          usesDryer: fd.get("usesDryer") === "on",
          notes: String(fd.get("laundryNotes") || "").trim() || undefined,
        },
        categoryRules: existing?.categoryRules || {},
      };

      const setActive = state.creatingNewMember && fd.get("setActiveOnCreate") === "on";
      const res = await callAppTool("app_save_profile", {
        profile: profilePayload,
        setActive,
      });
      if (res && res.saved) {
        state.creatingNewMember = false;
        state.editingProfileId = res.profile?.id || state.editingProfileId;
        ingestPayload(res);
        state.notice = `档案「${displayName}」已保存落盘！`;
        render();
      }
    };
  }

  root.querySelectorAll<HTMLButtonElement>("[data-group]").forEach((btn) => {
    btn.onclick = () => {
      const g = btn.dataset.group;
      if (g) void loadGroup(g);
    };
  });

  root.querySelectorAll<HTMLButtonElement>("[data-open-url]").forEach((btn) => {
    btn.onclick = () => {
      const url = btn.dataset.openUrl;
      if (url) void app.openLink({ url });
    };
  });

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

  // Pull initial saved ledger groups/wallets so side-pane launch always shows rich data
  const initial = await callAppTool("app_workbench_state", {});
  if (initial) {
    ingestPayload(initial);
    render();
  }
}

void boot();
