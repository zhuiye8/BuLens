import { useMemo, useState } from 'react';
import { Calculator, Plus, ShieldAlert, Sparkles, Trash2 } from 'lucide-react';
import { api, ApiError } from '../api';
import type {
  AccountDocument,
  AuditRun,
  BasketCampaignPromo,
  BasketItemInput,
  BasketOptimizeResult,
} from '../types';
import {
  centsToYuanInput,
  isSample,
  lowestQuoteOf,
  membershipLabel,
  priceOf,
  titleOf,
  yuanInputToCents,
} from '../shop';
import { formatCents, GlassSelect, platformLabel } from './Primitives';

interface ManualRow {
  id: string;
  title: string;
  platform: string;
  shop_name: string;
  priceYuan: string;
  itemDiscYuan: string;
  storeCouponYuan: string;
  storeCouponMinYuan: string;
  qty: number;
  crossStore: boolean;
  memberEligible: boolean;
  uncertain: boolean;
}

const defaultCampaigns: BasketCampaignPromo[] = [
  {
    platform: 'taobao',
    name: '淘天跨店 每满300减50',
    threshold_cents: 30000,
    discount_cents: 5000,
    repeatable: true,
    enabled: true,
  },
  {
    platform: 'jd',
    name: '京东跨店 每满299减50',
    threshold_cents: 29900,
    discount_cents: 5000,
    repeatable: true,
    enabled: false,
  },
];

function runHasAnyPrice(r: AuditRun): boolean {
  if (r.account_quotes?.some((q) => q.observed_total_cents > 0)) return true;
  const p = r.report?.pricing;
  return Boolean(p && (p.observed_platform_total_cents != null || p.listed_price_cents > 0));
}

export function BasketView({
  runs,
  accounts,
  showSamples,
  onSamples,
  onGoAccounts,
}: {
  runs: AuditRun[];
  accounts: AccountDocument[];
  showSamples: boolean;
  onSamples: (v: boolean) => void;
  onGoAccounts: () => void;
}) {
  const candidates = useMemo(
    () => runs.filter((r) => r.status === 'completed' && (showSamples || !isSample(r))),
    [runs, showSamples],
  );
  const [selectedRunIds, setSelectedRunIds] = useState<string[]>([]);
  const [uncertainRunIds, setUncertainRunIds] = useState<Record<string, boolean>>({});
  const [manualRows, setManualRows] = useState<ManualRow[]>([]);
  const [selectedAccIds, setSelectedAccIds] = useState<string[]>(() =>
    accounts.map((a) => a.account.id),
  );
  const [campaigns, setCampaigns] = useState<BasketCampaignPromo[]>(defaultCampaigns);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<BasketOptimizeResult | null>(null);
  const [activePlanKey, setActivePlanKey] = useState<string>('cheapest');
  const [simItemId, setSimItemId] = useState<string>('');

  const effectiveAccIds = useMemo(() => {
    const valid = selectedAccIds.filter((id) => accounts.some((a) => a.account.id === id));
    return valid.length ? valid : accounts.map((a) => a.account.id);
  }, [selectedAccIds, accounts]);

  function toggleRun(id: string) {
    setSelectedRunIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }

  function toggleAcc(id: string) {
    setSelectedAccIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }

  function addManualRow() {
    setManualRows((prev) => [
      ...prev,
      {
        id: 'm_' + Math.random().toString(36).slice(2, 7),
        title: '',
        platform: 'taobao',
        shop_name: '',
        priceYuan: '',
        itemDiscYuan: '',
        storeCouponYuan: '',
        storeCouponMinYuan: '',
        qty: 1,
        crossStore: true,
        memberEligible: false,
        uncertain: false,
      },
    ]);
  }

  function loadQuickDemoBasket() {
    setSelectedRunIds([]);
    setManualRows([
      {
        id: 'demo_cage',
        title: '玄凤鹦鹉防溅别墅鸟笼 60cm',
        platform: 'tmall',
        shop_name: '萌宠鸟具旗舰店',
        priceYuan: '600',
        itemDiscYuan: '0',
        storeCouponYuan: '0',
        storeCouponMinYuan: '0',
        qty: 1,
        crossStore: true,
        memberEligible: false,
        uncertain: false,
      },
      {
        id: 'demo_filter',
        title: '空气净化器原装滤芯（两支装）',
        platform: 'tmall',
        shop_name: '家居电器店',
        priceYuan: '600',
        itemDiscYuan: '0',
        storeCouponYuan: '0',
        storeCouponMinYuan: '0',
        qty: 1,
        crossStore: true,
        memberEligible: false,
        uncertain: false,
      },
      {
        id: 'demo_coat',
        title: '拿不准尺码的秋冬外套（可能退）',
        platform: 'taobao',
        shop_name: '基础男装店',
        priceYuan: '300',
        itemDiscYuan: '0',
        storeCouponYuan: '0',
        storeCouponMinYuan: '0',
        qty: 1,
        crossStore: true,
        memberEligible: false,
        uncertain: true,
      },
    ]);
    setCampaigns(
      defaultCampaigns.map((c) => ({ ...c, enabled: c.platform === 'taobao' })),
    );
    setError('');
  }

  async function runOptimize() {
    setBusy(true);
    setError('');
    try {
      const items: BasketItemInput[] = [];
      for (const rid of selectedRunIds) {
        const r = runs.find((x) => x.id === rid);
        if (!r) continue;
        const p = r.report?.pricing;
        const unitCents =
          (p && p.listed_price_cents > 0 ? p.listed_price_cents : p?.direct_net_price_cents) || 0;
        const hasOverrides = (r.account_quotes?.length ?? 0) > 0;
        if (unitCents <= 0 && !hasOverrides) {
          setError(`「${titleOf(r)}」还没有价格，请先在商品详情核对价格或添加账号报价。`);
          setBusy(false);
          return;
        }
        items.push({
          id: r.id,
          run_id: r.id,
          title: titleOf(r),
          platform: r.report?.platform || r.input.platform || 'generic',
          shop_name: r.report?.shop_name || '',
          sku: r.report?.color_or_sku || r.input.selected_sku || '',
          qty: 1,
          unit_price_cents: unitCents,
          cross_store_eligible: true,
          verdict: r.report?.verdict,
          return_uncertain:
            uncertainRunIds[r.id] !== undefined
              ? uncertainRunIds[r.id]
              : r.report?.verdict === 'WARN',
          account_overrides: r.account_quotes?.map((q) => ({
            account_id: q.account_id,
            platform: q.platform,
            channel_entry: q.channel_entry,
            quote_stage: q.quote_stage,
            observed_total_cents: q.observed_total_cents,
            shipping_cents: q.shipping_cents,
            public_coupon_cents: q.public_coupon_cents,
            rebate_estimate_cents: q.rebate_estimate_cents,
          })),
        });
      }
      for (const m of manualRows) {
        const cents = yuanInputToCents(m.priceYuan);
        if (cents <= 0) {
          setError(`请给手动商品「${m.title || '未命名'}」填写大于 0 的单价。`);
          setBusy(false);
          return;
        }
        items.push({
          id: m.id,
          title: m.title.trim() || '手动商品',
          platform: m.platform,
          shop_name: m.shop_name.trim(),
          qty: Math.max(1, m.qty || 1),
          unit_price_cents: cents,
          item_discount_cents: yuanInputToCents(m.itemDiscYuan),
          store_coupon_cents: yuanInputToCents(m.storeCouponYuan),
          store_coupon_min_spend_cents: yuanInputToCents(m.storeCouponMinYuan),
          cross_store_eligible: m.crossStore,
          member_discount_eligible: m.memberEligible,
          return_uncertain: m.uncertain,
        });
      }
      if (items.length === 0) {
        setError('先勾选至少 1 件已看商品，或点「手动加一件」再算。');
        setBusy(false);
        return;
      }
      const res = await api.optimizeBasket({
        items,
        account_ids: effectiveAccIds,
        campaigns,
      });
      setResult(res);
      setActivePlanKey(res.plans[0]?.key || 'cheapest');
      setSimItemId('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '计算失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  }

  const activePlan = result?.plans.find((p) => p.key === activePlanKey) ?? result?.plans[0];

  return (
    <section className="family basket-view">
      <div className="section-head">
        <div>
          <h1>凑单算价</h1>
          <p>
            纯确定性分位精算（0 消耗）· 同时对比家里多个账号、互斥优惠与单件退货倒扣风险。
          </p>
        </div>
        <button type="button" className="secondary" onClick={loadQuickDemoBasket}>
          <Sparkles size={15} /> 填一组示例试试
        </button>
      </div>

      <div className="profile-editor">
        <div className="section-head">
          <h3>1. 选择要买的商品（最多 12 件）</h3>
          <div className="actions" style={{ margin: 0 }}>
            <label className="check">
              <input
                type="checkbox"
                checked={showSamples}
                onChange={(e) => onSamples(e.target.checked)}
              />
              显示示例
            </label>
            <button type="button" className="secondary" onClick={addManualRow}>
              <Plus size={15} /> 手动加一件
            </button>
          </div>
        </div>

        {candidates.length > 0 && (
          <div className="basket-pick-list">
            {candidates.map((r) => {
              const checked = selectedRunIds.includes(r.id);
              const hasPrice = runHasAnyPrice(r);
              const bestQ = lowestQuoteOf(r);
              const unc =
                uncertainRunIds[r.id] !== undefined
                  ? uncertainRunIds[r.id]
                  : r.report?.verdict === 'WARN';
              return (
                <div key={r.id} className={'basket-pick-row' + (checked ? ' selected' : '')}>
                  <label className="check" style={{ flex: 1, minWidth: 0 }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!hasPrice}
                      onChange={() => toggleRun(r.id)}
                    />
                    <span className="min-w-0">
                      <b className="block truncate">{titleOf(r)}</b>
                      <small>
                        {platformLabel(r.report?.platform || r.input.platform)} ·{' '}
                        {hasPrice ? priceOf(r.report) : '暂无报价（先补价）'}
                        {bestQ
                          ? ` · 最低账号价 ${formatCents(bestQ.observed_total_cents)} (${bestQ.account_label})`
                          : ''}
                      </small>
                    </span>
                  </label>
                  {checked && (
                    <label className="check shrink-0">
                      <input
                        type="checkbox"
                        checked={unc}
                        onChange={(e) =>
                          setUncertainRunIds((prev) => ({ ...prev, [r.id]: e.target.checked }))
                        }
                      />
                      <small>可能退货</small>
                    </label>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {manualRows.length > 0 && (
          <div className="voucher-list" style={{ marginTop: 12 }}>
            {manualRows.map((m, i) => (
              <div key={m.id} className="voucher-card">
                <div className="section-head" style={{ marginBottom: 6 }}>
                  <b>手动商品 #{i + 1}</b>
                  <button
                    type="button"
                    className="text-action"
                    onClick={() => setManualRows((prev) => prev.filter((x) => x.id !== m.id))}
                  >
                    <Trash2 size={14} /> 移除
                  </button>
                </div>
                <div className="field-grid">
                  <label>
                    商品名称
                    <input
                      value={m.title}
                      placeholder="例如：玄凤鸟笼 / 牛奶整箱"
                      onChange={(e) =>
                        setManualRows((prev) =>
                          prev.map((x) => (x.id === m.id ? { ...x, title: e.target.value } : x)),
                        )
                      }
                    />
                  </label>
                  <label>
                    平台
                    <GlassSelect
                      ariaLabel="商品平台"
                      value={m.platform}
                      onValueChange={(v) =>
                        setManualRows((prev) =>
                          prev.map((x) => (x.id === m.id ? { ...x, platform: v } : x)),
                        )
                      }
                      options={[
                        { value: 'taobao', label: '淘宝' },
                        { value: 'tmall', label: '天猫' },
                        { value: 'jd', label: '京东' },
                        { value: 'pdd', label: '拼多多' },
                      ]}
                    />
                  </label>
                  <label>
                    店铺名（同店凑券用）
                    <input
                      value={m.shop_name}
                      placeholder="可选"
                      onChange={(e) =>
                        setManualRows((prev) =>
                          prev.map((x) => (x.id === m.id ? { ...x, shop_name: e.target.value } : x)),
                        )
                      }
                    />
                  </label>
                  <label>
                    单价（元）
                    <input
                      inputMode="decimal"
                      value={m.priceYuan}
                      placeholder="199.00"
                      onChange={(e) =>
                        setManualRows((prev) =>
                          prev.map((x) => (x.id === m.id ? { ...x, priceYuan: e.target.value } : x)),
                        )
                      }
                    />
                  </label>
                  <label>
                    数量
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={m.qty}
                      onChange={(e) =>
                        setManualRows((prev) =>
                          prev.map((x) =>
                            x.id === m.id ? { ...x, qty: Math.max(1, Number(e.target.value) || 1) } : x,
                          ),
                        )
                      }
                    />
                  </label>
                  <label>
                    单品立减（元）
                    <input
                      inputMode="decimal"
                      value={m.itemDiscYuan}
                      placeholder="0"
                      onChange={(e) =>
                        setManualRows((prev) =>
                          prev.map((x) =>
                            x.id === m.id ? { ...x, itemDiscYuan: e.target.value } : x,
                          ),
                        )
                      }
                    />
                  </label>
                  <label>
                    店铺券减（元）
                    <input
                      inputMode="decimal"
                      value={m.storeCouponYuan}
                      placeholder="0"
                      onChange={(e) =>
                        setManualRows((prev) =>
                          prev.map((x) =>
                            x.id === m.id ? { ...x, storeCouponYuan: e.target.value } : x,
                          ),
                        )
                      }
                    />
                  </label>
                  <label>
                    店铺券门槛（元）
                    <input
                      inputMode="decimal"
                      value={m.storeCouponMinYuan}
                      placeholder="0"
                      onChange={(e) =>
                        setManualRows((prev) =>
                          prev.map((x) =>
                            x.id === m.id ? { ...x, storeCouponMinYuan: e.target.value } : x,
                          ),
                        )
                      }
                    />
                  </label>
                </div>
                <div className="actions">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={m.crossStore}
                      onChange={(e) =>
                        setManualRows((prev) =>
                          prev.map((x) =>
                            x.id === m.id ? { ...x, crossStore: e.target.checked } : x,
                          ),
                        )
                      }
                    />
                    参加跨店满减
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={m.memberEligible}
                      onChange={(e) =>
                        setManualRows((prev) =>
                          prev.map((x) =>
                            x.id === m.id ? { ...x, memberEligible: e.target.checked } : x,
                          ),
                        )
                      }
                    />
                    支持 88VIP 95折
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={m.uncertain}
                      onChange={(e) =>
                        setManualRows((prev) =>
                          prev.map((x) =>
                            x.id === m.id ? { ...x, uncertain: e.target.checked } : x,
                          ),
                        )
                      }
                    />
                    可能退货（试算防作废券）
                  </label>
                </div>
              </div>
            ))}
          </div>
        )}

        {candidates.length === 0 && manualRows.length === 0 && (
          <p className="text-sm opacity-75">
            购物清单里还没有已报价商品。可以点「手动加一件」直接算，或点右上角「填一组示例试试」。
          </p>
        )}

        <h3>2. 参与对比的家庭账号</h3>
        <div className="actions">
          {accounts.map((doc) => {
            const a = doc.account;
            const on = effectiveAccIds.includes(a.id);
            return (
              <button
                key={a.id}
                type="button"
                className="secondary"
                aria-pressed={on}
                onClick={() => toggleAcc(a.id)}
              >
                {a.label} · {membershipLabel(a.membership)}
              </button>
            );
          })}
          <button type="button" className="text-action" onClick={onGoAccounts}>
            管理账号与优惠券 →
          </button>
        </div>

        <h3>3. 当前大促跨店满减（按需开关或改门槛）</h3>
        <div className="voucher-list">
          {campaigns.map((c, idx) => (
            <div key={c.platform + '_' + idx} className="basket-campaign-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={c.enabled}
                  onChange={(e) =>
                    setCampaigns((prev) =>
                      prev.map((x, i) => (i === idx ? { ...x, enabled: e.target.checked } : x)),
                    )
                  }
                />
                <b>{c.name}</b>
              </label>
              <div className="inline-flex items-center gap-2 text-sm flex-wrap">
                <span>每满</span>
                <input
                  style={{ width: 84, padding: '6px 8px' }}
                  inputMode="decimal"
                  aria-label={c.name + '门槛'}
                  value={centsToYuanInput(c.threshold_cents)}
                  onChange={(e) =>
                    setCampaigns((prev) =>
                      prev.map((x, i) =>
                        i === idx
                          ? { ...x, threshold_cents: yuanInputToCents(e.target.value) }
                          : x,
                      ),
                    )
                  }
                />
                <span>减</span>
                <input
                  style={{ width: 72, padding: '6px 8px' }}
                  inputMode="decimal"
                  aria-label={c.name + '减额'}
                  value={centsToYuanInput(c.discount_cents)}
                  onChange={(e) =>
                    setCampaigns((prev) =>
                      prev.map((x, i) =>
                        i === idx
                          ? { ...x, discount_cents: yuanInputToCents(e.target.value) }
                          : x,
                      ),
                    )
                  }
                />
                <span>元</span>
              </div>
            </div>
          ))}
        </div>

        {error && (
          <p role="alert" className="notice">
            {error}
          </p>
        )}

        <div className="actions" style={{ marginTop: 18 }}>
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => void runOptimize()}
          >
            <Calculator size={16} />
            {busy ? '正在精算…' : '算最优凑单 / 拆单方案'}
          </button>
        </div>
      </div>

      {result && activePlan && (
        <div className="basket-results">
          <div className="comparison">
            <h3>买手结论</h3>
            <p style={{ fontSize: 16, fontWeight: 600, color: 'var(--shop-ink)' }}>
              {result.summary}
            </p>
            <small>
              单件裸买基线 {result.direct_baseline_text} · 最低合计 {result.best_pay_text}
              {result.savings_vs_direct_cents > 0 ? ` · 最多省 ${result.savings_vs_direct_text}` : ''}
              {result.expired_vouchers_count
                ? ` · 已自动忽略 ${result.expired_vouchers_count} 张过期券`
                : ''}
            </small>
            {result.rebate_disclaimer && (
              <p className="mt-2 text-xs">{result.rebate_disclaimer}</p>
            )}
          </div>

          <div className="plan-cards" role="tablist" aria-label="对比方案">
            {result.plans.map((pl) => (
              <button
                key={pl.key}
                type="button"
                role="tab"
                aria-selected={activePlan.key === pl.key}
                className={'plan-card' + (activePlan.key === pl.key ? ' active' : '')}
                onClick={() => {
                  setActivePlanKey(pl.key);
                  setSimItemId('');
                }}
              >
                <div className="section-head" style={{ marginBottom: 4 }}>
                  <b>{pl.label}</b>
                  <small>
                    {pl.account_count} 账号 · {pl.order_count} 单
                  </small>
                </div>
                <strong>{pl.total_pay_text}</strong>
                <small>
                  {pl.delta_vs_cheapest_cents > 0
                    ? `比最低多 ${pl.delta_vs_cheapest_text}`
                    : pl.savings_vs_direct_cents > 0
                      ? `比裸买省 ${pl.savings_vs_direct_text}`
                      : '当前最低'}
                  {pl.total_rebate_estimate_text
                    ? ` · 返利另计约 ${pl.total_rebate_estimate_text}`
                    : ''}
                </small>
                <p>{pl.tagline}</p>
              </button>
            ))}
          </div>

          {!!activePlan.warnings?.length && (
            <div className="worksheet">
              <div className="inline-flex items-center gap-1.5 font-semibold mb-1">
                <ShieldAlert size={16} /> 风险提醒
              </div>
              {activePlan.warnings.map((w, i) => (
                <p key={i} className="text-sm">
                  • {w}
                </p>
              ))}
            </div>
          )}

          {activePlan.orders.map((o) => (
            <article key={o.order_index} className="profile-editor">
              <div className="section-head">
                <div>
                  <h3>
                    第 {o.order_index} 单 · {o.account_label}
                  </h3>
                  <small>
                    {platformLabel(o.platform)} · {membershipLabel(o.membership)}
                    {o.used_observed_quote ? ' · 已按结算实付真值覆写' : ''}
                  </small>
                </div>
                <div className="text-right">
                  <strong style={{ fontSize: 22 }}>{o.pay_total_text}</strong>
                  {o.total_discount_cents > 0 && (
                    <small className="block">共减 {o.total_discount_text}</small>
                  )}
                  {o.rebate_estimate_text && (
                    <small className="block">
                      预估返利（另计）{o.rebate_estimate_text}
                      {o.self_purchase_risk ? ' · 慎自买' : ''}
                    </small>
                  )}
                </div>
              </div>

              {o.applied_promos.length > 0 && (
                <ul className="chips">
                  {o.applied_promos.map((p, i) => (
                    <li key={i}>
                      <b>{p.name}</b> {p.discount_text}
                      {p.note ? `（${p.note}）` : ''}
                    </li>
                  ))}
                </ul>
              )}

              {o.mutex_notes?.map((n, i) => (
                <p key={i} className="text-xs opacity-80 my-1">
                  互斥择优：{n}
                </p>
              ))}

              {o.gap_hints?.map((g, i) => (
                <p key={i} className="notice text-sm">
                  凑单提示：{g.message}
                </p>
              ))}

              <div className="basket-alloc-list">
                {o.allocations.map((al) => {
                  const key = `${o.order_index}_${al.item_id}`;
                  const showing = simItemId === key;
                  return (
                    <div key={key} className="basket-alloc-item">
                      <div className="section-head" style={{ marginBottom: 2 }}>
                        <span>
                          <b>{al.title}</b>
                          {al.qty > 1 ? ` ×${al.qty}` : ''}
                          {al.return_uncertain && <small> · 可能退货</small>}
                          {al.channel_entry && <small> · {al.channel_entry}</small>}
                        </span>
                        <span>
                          <small className="line-through mr-2">
                            {al.discount_cents > 0 ? al.gross_text : ''}
                          </small>
                          <b>{al.net_text}</b>
                        </span>
                      </div>
                      {al.return_sim && (
                        <div>
                          <button
                            type="button"
                            className="text-action"
                            style={{ minHeight: 28, padding: '2px 0', fontSize: 13 }}
                            onClick={() => setSimItemId(showing ? '' : key)}
                          >
                            {showing ? '收起退货试算' : '如果单独退掉这件会怎样？'}
                          </button>
                          {showing && (
                            <p className="text-sm mt-1 p-2.5 rounded-lg" style={{ background: 'var(--bg-subtle)' }}>
                              {al.return_sim.note}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
