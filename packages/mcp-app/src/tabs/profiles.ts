import { esc, fmtCents, fmtValue, relationLabel } from "../format.js";
import { isBusy, memberDisplayName, state } from "../state.js";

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

export function renderProposalsBanner(): string {
  if (state.pendingProposals.length === 0 && !state.staleProposalError) return "";
  const busy = isBusy();
  const disAttr = busy ? "disabled" : "";

  const staleHtml = state.staleProposalError
    ? `
      <div class="callout callout-bad" role="alert">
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
              <button type="button" class="btn btn-sm btn-primary" data-busy-disable ${disAttr} data-resolve-proposal="${esc(p.id)}" data-accept="true">✓ 确认写入</button>
              <button type="button" class="btn btn-sm btn-danger" data-busy-disable ${disAttr} data-resolve-proposal="${esc(p.id)}" data-accept="false">✕ 拒绝</button>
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

export function renderProfilesTab(): string {
  const busy = isBusy();
  const disAttr = busy ? "disabled" : "";

  const memberPills = state.profiles
    .map((p) => {
      const isActive = p.id === state.activeProfileId;
      const isEditing = !state.creatingNewMember && p.id === state.editingProfileId;
      const hwParts: string[] = [];
      if (p.demographics?.heightCm) hwParts.push(`${p.demographics.heightCm}cm`);
      if (p.demographics?.weightKg) hwParts.push(`${p.demographics.weightKg}kg`);
      const hwSuffix = hwParts.length > 0 ? ` · ${hwParts.join("/")}` : "";
      return `<button type="button" class="btn btn-sm ${isEditing ? "btn-primary" : ""}" data-select-profile="${esc(p.id)}">${esc(p.displayName)}（${esc(relationLabel(p.relation))}${esc(hwSuffix)}）${isActive ? " ★" : ""}</button>`;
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

  const draft = state.profileDraft;
  const demo = current.demographics || {};
  const style = current.style || {};
  const laundry = current.laundry || {};
  const globalRules = current.globalRules || {};

  // Form field values prefer in-progress draft so errors/renders never wipe user input
  const vDisplayName = draft ? draft.displayName : String(current.displayName || "");
  const vRelation = draft ? draft.relation : String(current.relation || "family");
  const vGender = draft ? draft.demographics.gender : String(demo.gender ?? "");
  const vAge = draft ? draft.demographics.age : String(demo.age ?? "");
  const vRegion = draft ? draft.demographics.region : String(demo.region ?? "");
  const vHeightCm = draft ? draft.demographics.heightCm : String(demo.heightCm ?? "");
  const vWeightKg = draft ? draft.demographics.weightKg : String(demo.weightKg ?? "");
  const vShoeSize = draft ? draft.demographics.shoeSize : String(demo.shoeSize ?? "");
  const vFootLengthCm = draft ? draft.demographics.footLengthCm : String(demo.footLengthCm ?? "");
  const vFootType = draft ? draft.demographics.footType : String(demo.footType ?? "");
  const vShoulderCm = draft ? draft.demographics.shoulderCm : String(demo.shoulderCm ?? "");
  const vChestCm = draft ? draft.demographics.chestCm : String(demo.chestCm ?? "");
  const vWaistCm = draft ? draft.demographics.waistCm : String(demo.waistCm ?? "");
  const vHipCm = draft ? draft.demographics.hipCm : String(demo.hipCm ?? "");
  const vPantsLengthCm = draft ? draft.demographics.pantsLengthCm : String(demo.pantsLengthCm ?? "");
  const vBodyType = draft ? draft.demographics.bodyType : String(demo.bodyType ?? "");

  const vPrinciples = draft ? draft.principlesText : (current.principles || []).join("\n");
  const vPreferredChannels = draft ? draft.preferredChannelsText : (current.preferredChannels || []).join("、");
  const vTrustedBrands = draft ? draft.trustedBrandsText : (current.trustedBrands || []).join("、");
  const vAvoidBrands = draft ? draft.globalRules.avoidBrandsText : (globalRules.avoidBrands || []).join("、");
  const vBannedKeywords = draft ? draft.globalRules.bannedKeywordsText : (globalRules.bannedKeywords || []).join("、");
  const vMinTrustTier = draft ? draft.globalRules.minTrustTier : String(globalRules.minTrustTier ?? "");
  const vPreferredColors = draft ? draft.style.preferredColorsText : (style.preferredColors || []).join("、");
  const vAvoidStyleTags = draft ? draft.style.avoidStyleTagsText : (style.avoidStyleTags || []).join("、");
  const vTargetVibe = draft ? draft.style.targetVibe : String(style.targetVibe ?? "");
  const vExistingWardrobe = draft ? draft.style.existingWardrobeText : (style.existingWardrobe || []).join("\n");
  const vMachineWash = draft ? draft.laundry.machineWashOnly : laundry.machineWashOnly === true;
  const vUsesDryer = draft ? draft.laundry.usesDryer : laundry.usesDryer === true;
  const vLaundryNotes = draft ? draft.laundry.notes : String(laundry.notes ?? "");
  const vNotes = draft ? draft.notes : String(current.notes ?? "");
  const vSetActiveOnCreate = draft ? draft.setActiveOnCreate : true;

  // Preserve any non-standard gender stored in YAML/JD so saving unrelated fields never wipes it
  const hasCustomGender = vGender !== "" && vGender !== "男" && vGender !== "女";

  const isNew = state.creatingNewMember;
  const isMe = !isNew && current.id === "me";
  const isActive = !isNew && current.id === state.activeProfileId;
  const isConfirmingDelete = !isNew && !isMe && state.confirmDeleteId === current.id;
  const catRuleCount = Object.keys(current.categoryRules || {}).length;

  const dirtyConfirmBanner = state.dirtyConfirmLabel
    ? `
      <div class="callout callout-warn actions-row" role="alert">
        <span>当前档案有未保存修改，确定放弃并「${esc(state.dirtyConfirmLabel)}」？</span>
        <div class="chips">
          <button type="button" class="btn btn-sm btn-danger" id="btn-dirty-discard">放弃并继续</button>
          <button type="button" class="btn btn-sm" id="btn-dirty-cancel">留在当前编辑</button>
        </div>
      </div>
    `
    : "";

  const deleteControls =
    !isNew && !isMe
      ? isConfirmingDelete
        ? `<div class="chips">
             <button type="button" class="btn btn-sm btn-danger" data-busy-disable ${disAttr} id="btn-confirm-delete-member">确认删除「${esc(current.displayName || current.id)}」</button>
             <button type="button" class="btn btn-sm" id="btn-cancel-delete-member">取消</button>
           </div>`
        : `<button type="button" class="btn btn-danger" data-busy-disable ${disAttr} id="btn-delete-member">删除成员</button>`
      : "";

  return `
    ${renderProposalsBanner()}
    ${dirtyConfirmBanner}

    <div class="controls">
      <div class="group-bar flex-1">
        ${memberPills}
        <button type="button" class="btn btn-sm ${isNew ? "btn-primary" : ""}" id="btn-new-member">+ 新建成员</button>
      </div>
    </div>

    <form id="profile-form" class="card" autocomplete="off">
      <div class="card-head">
        <span class="card-title">${isNew ? "新建成员档案（仅称呼必填）" : `编辑档案：${esc(current.displayName || current.id)}`}</span>
        <div class="chips">
          ${state.isProfileDirty ? `<span class="pill pill-warn">未保存</span>` : ""}
          ${isActive ? `<span class="pill pill-pass">当前生效</span>` : ""}
          <span class="pill pill-neutral">本地 YAML</span>
        </div>
      </div>

      <div class="form-grid">
        <div class="field">
          <label for="pf-displayName">称呼 *</label>
          <input id="pf-displayName" name="displayName" maxlength="60" value="${esc(vDisplayName)}" placeholder="如：我自己 / 妈妈 / 伴侣" required />
        </div>
        <div class="field">
          <label for="pf-relation">关系</label>
          <select id="pf-relation" name="relation">
            <option value="self" ${vRelation === "self" ? "selected" : ""}>本人</option>
            <option value="family" ${vRelation === "family" ? "selected" : ""}>家人</option>
            <option value="friend" ${vRelation === "friend" ? "selected" : ""}>朋友</option>
          </select>
        </div>
        <div class="field">
          <label for="pf-gender">性别</label>
          <select id="pf-gender" name="gender">
            <option value="" ${vGender === "" ? "selected" : ""}>未填</option>
            <option value="男" ${vGender === "男" ? "selected" : ""}>男</option>
            <option value="女" ${vGender === "女" ? "selected" : ""}>女</option>
            ${hasCustomGender ? `<option value="${esc(vGender)}" selected>${esc(vGender)}</option>` : ""}
          </select>
        </div>
        <div class="field">
          <label for="pf-age">年龄</label>
          <input id="pf-age" name="age" type="number" min="0" max="130" step="1" value="${esc(vAge)}" placeholder="可选" />
        </div>
        <div class="field">
          <label for="pf-region">地区/气候</label>
          <input id="pf-region" name="region" maxlength="100" value="${esc(vRegion)}" placeholder="如：上海 / 江苏湿冷" />
        </div>
      </div>

      <div class="field">
        <label for="pf-principles">通用选品原则（每行一条，适用于全品类）</label>
        <textarea id="pf-principles" name="principles" placeholder="如：宁可多花钱买省心耐用的，不买廉价消耗品&#10;家电数码优先看真实拆解与长期售后">${esc(vPrinciples)}</textarea>
      </div>

      <div class="form-grid-2">
        <div class="field">
          <label for="pf-preferredChannels">偏好渠道（逗号或顿号分隔）</label>
          <input id="pf-preferredChannels" name="preferredChannels" value="${esc(vPreferredChannels)}" placeholder="京东自营、天猫官方旗舰店" />
        </div>
        <div class="field">
          <label for="pf-trustedBrands">信任品牌（逗号或顿号分隔）</label>
          <input id="pf-trustedBrands" name="trustedBrands" value="${esc(vTrustedBrands)}" placeholder="如：松下、迪卡侬、优衣库" />
        </div>
      </div>

      <div class="form-grid-2">
        <div class="field">
          <label for="pf-avoidBrands">拉黑品牌（硬拦截 BLOCK）</label>
          <input id="pf-avoidBrands" name="avoidBrands" value="${esc(vAvoidBrands)}" placeholder="出现即触发红牌拦截" />
        </div>
        <div class="field">
          <label for="pf-bannedKeywords">全局红线排除词（硬拦截 BLOCK）</label>
          <input id="pf-bannedKeywords" name="bannedKeywords" value="${esc(vBannedKeywords)}" placeholder="如：杂牌、贴牌、微瑕" />
        </div>
      </div>

      <div class="form-grid">
        <div class="field">
          <label for="pf-minTrustTier">全局最低店铺信任</label>
          <select id="pf-minTrustTier" name="minTrustTier">
            <option value="" ${!vMinTrustTier ? "selected" : ""}>不限</option>
            <option value="T1" ${vMinTrustTier === "T1" ? "selected" : ""}>T1 官方旗舰 / 自营</option>
            <option value="T2" ${vMinTrustTier === "T2" ? "selected" : ""}>T2 品牌授权 / 专卖</option>
            <option value="T3" ${vMinTrustTier === "T3" ? "selected" : ""}>T3 独立 / 严选店</option>
            <option value="T4" ${vMinTrustTier === "T4" ? "selected" : ""}>T4 全部店铺</option>
          </select>
        </div>
        <div class="field">
          <label for="pf-preferredColors">偏好色系（逗号/顿号分隔）</label>
          <input id="pf-preferredColors" name="preferredColors" value="${esc(vPreferredColors)}" placeholder="燕麦白、深藏青、炭黑" />
        </div>
        <div class="field">
          <label for="pf-avoidStyleTags">避坑风格标签（逗号/顿号分隔）</label>
          <input id="pf-avoidStyleTags" name="avoidStyleTags" value="${esc(vAvoidStyleTags)}" placeholder="大LOGO、花哨印花" />
        </div>
      </div>

      <div class="field">
        <label for="pf-notes">个人习惯与补充备注</label>
        <textarea id="pf-notes" name="notes" maxlength="1000" placeholder="如：对噪音敏感、租房不打孔、送礼需正规礼盒发票等">${esc(vNotes)}</textarea>
      </div>

      <details class="fold" data-fold="sizes" ${state.openFolds.has("sizes") ? "open" : ""}>
        <summary>尺码与身体（可选）</summary>
        <div class="fold-body">
          <div class="actions-row">
            <span class="meta">仅买鞋服时需要，留空不影响其他品类</span>
            <button type="button" class="btn btn-sm" data-busy-disable ${disAttr} id="btn-import-jd">↓ 从京东尺码中心同步</button>
          </div>
          <div class="form-grid">
            <div class="field">
              <label for="pf-heightCm">身高 (cm)</label>
              <input id="pf-heightCm" name="heightCm" type="number" min="1" max="260" step="0.5" value="${esc(vHeightCm)}" />
            </div>
            <div class="field">
              <label for="pf-weightKg">体重 (kg)</label>
              <input id="pf-weightKg" name="weightKg" type="number" min="1" max="300" step="0.5" value="${esc(vWeightKg)}" />
            </div>
            <div class="field">
              <label for="pf-shoeSize">鞋码</label>
              <input id="pf-shoeSize" name="shoeSize" maxlength="20" value="${esc(vShoeSize)}" placeholder="如：42 / 37" />
            </div>
            <div class="field">
              <label for="pf-footLengthCm">脚长 (cm)</label>
              <input id="pf-footLengthCm" name="footLengthCm" type="number" min="1" max="45" step="0.1" value="${esc(vFootLengthCm)}" />
            </div>
            <div class="field">
              <label for="pf-footType">脚型</label>
              <input id="pf-footType" name="footType" maxlength="60" value="${esc(vFootType)}" placeholder="正常/宽脚" />
            </div>
          </div>
          <div class="form-grid">
            <div class="field">
              <label for="pf-shoulderCm">肩宽 (cm)</label>
              <input id="pf-shoulderCm" name="shoulderCm" type="number" min="1" max="100" step="0.5" value="${esc(vShoulderCm)}" />
            </div>
            <div class="field">
              <label for="pf-chestCm">胸围 (cm)</label>
              <input id="pf-chestCm" name="chestCm" type="number" min="1" max="200" step="0.5" value="${esc(vChestCm)}" />
            </div>
            <div class="field">
              <label for="pf-waistCm">腰围 (cm)</label>
              <input id="pf-waistCm" name="waistCm" type="number" min="1" max="200" step="0.5" value="${esc(vWaistCm)}" />
            </div>
            <div class="field">
              <label for="pf-hipCm">臀围 (cm)</label>
              <input id="pf-hipCm" name="hipCm" type="number" min="1" max="200" step="0.5" value="${esc(vHipCm)}" />
            </div>
            <div class="field">
              <label for="pf-pantsLengthCm">习惯裤长 (cm)</label>
              <input id="pf-pantsLengthCm" name="pantsLengthCm" type="number" min="1" max="160" step="0.5" value="${esc(vPantsLengthCm)}" />
            </div>
          </div>
          <div class="field">
            <label for="pf-bodyType">体型特征与痛点</label>
            <input id="pf-bodyType" name="bodyType" maxlength="200" value="${esc(vBodyType)}" placeholder="如：溜肩、大腿围偏粗等" />
          </div>
        </div>
      </details>

      <details class="fold" data-fold="apparel" ${state.openFolds.has("apparel") ? "open" : ""}>
        <summary>服饰专项（可选）</summary>
        <div class="fold-body">
          <div class="field">
            <label for="pf-targetVibe">穿搭风格定位（targetVibe）</label>
            <input id="pf-targetVibe" name="targetVibe" maxlength="300" value="${esc(vTargetVibe)}" placeholder="如：Clean Fit 极简利落、通勤耐看" />
          </div>
          <div class="field">
            <label for="pf-existingWardrobe">已有搭配锚点衣柜（每行一件）</label>
            <textarea id="pf-existingWardrobe" name="existingWardrobe" placeholder="如：深炭灰过膝毛呢大衣&#10;浅杏色极简平底鞋">${esc(vExistingWardrobe)}</textarea>
          </div>
          <div class="chips">
            <label class="toggle-label" for="pf-machineWashOnly"><input id="pf-machineWashOnly" type="checkbox" name="machineWashOnly" ${vMachineWash ? "checked" : ""} /> 偏好机洗（防干洗坑）</label>
            <label class="toggle-label" for="pf-usesDryer"><input id="pf-usesDryer" type="checkbox" name="usesDryer" ${vUsesDryer ? "checked" : ""} /> 使用烘干机</label>
          </div>
          <div class="field">
            <label for="pf-laundryNotes">洗护补充说明</label>
            <textarea id="pf-laundryNotes" name="laundryNotes" maxlength="300" placeholder="如：冷水轻柔机洗、羊毛自然晾干">${esc(vLaundryNotes)}</textarea>
          </div>
        </div>
      </details>

      <details class="fold" data-fold="rules" ${state.openFolds.has("rules") ? "open" : ""}>
        <summary>长期品类规则（只读 · ${catRuleCount} 条）</summary>
        <div class="fold-body">
          ${renderCategoryRulesReadonly(current.categoryRules || {})}
        </div>
      </details>

      <div class="actions-row mt-1">
        <div class="chips">
          <button type="submit" class="btn btn-primary" data-busy-disable ${disAttr}>保存档案</button>
          ${!isNew && !isActive ? `<button type="button" class="btn" data-busy-disable ${disAttr} id="btn-set-active">设为当前成员</button>` : ""}
          ${isNew ? `<label class="toggle-label" for="pf-setActiveOnCreate"><input id="pf-setActiveOnCreate" type="checkbox" name="setActiveOnCreate" ${vSetActiveOnCreate ? "checked" : ""} /> 创建后设为当前成员</label>` : ""}
        </div>
        ${deleteControls}
      </div>
    </form>
  `;
}
