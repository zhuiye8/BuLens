import { useEffect, useRef, useState } from 'react';
import {
  ExternalLink,
  ImagePlus,
  Plus,
  Sparkles,
  Tag,
  Trash2,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import { api, isTerminalStatus, sliceImageURL } from '../api';
import type {
  AccountDocument,
  AuditCouponLookupResult,
  AuditRun,
  DiscoveryCandidate,
  ProfileDocument,
  TraceRecord,
} from '../types';
import {
  bundle,
  categoryLabelOf,
  isApparel,
  isFastPath,
  isHouseholdProfile,
  isSample,
  lowestQuoteOf,
  priceOf,
  reason,
  titleOf,
} from '../shop';
import {
  formatCents,
  GlassSelect,
  materialPartLabel,
  platformLabel,
  sliceRoleLabel,
  StatusPill,
  VerdictStamp,
} from './Primitives';
import { FactEditor } from './FactEditor';

const checkStatusLabel: Record<string, string> = {
  verified: '已核实',
  missing: '待补图',
  risk: '有风险',
  info: '提示',
};

const stageLabels: Record<string, string> = {
  checkout_preview: '结算待付价',
  cart_subtotal: '购物车小计',
  promo_popup: '优惠弹窗价',
  detail_display: '详情展示价',
  paid_actual: '订单实付',
};

export function AuditDetailDrawer({
  run,
  profiles,
  accounts,
  onClose,
  onRunUpdated,
  onRequestDelete,
  onToast,
}: {
  run: AuditRun;
  profiles: ProfileDocument[];
  accounts: AccountDocument[];
  onClose: () => void;
  onRunUpdated: (r: AuditRun, subscribe?: boolean) => void;
  onRequestDelete: (r: AuditRun) => void;
  onToast: (tone: 'info' | 'pass' | 'warn' | 'reject', title: string, detail?: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [role, setRole] = useState('region_crop');
  const [traces, setTraces] = useState<TraceRecord[]>([]);
  const [feedback, setFeedback] = useState('');
  const [zoom, setZoom] = useState('');

  // Inline multi-account quote form
  const [showQuoteForm, setShowQuoteForm] = useState(false);
  const [qAccId, setQAccId] = useState(() => accounts[0]?.account.id || 'public');
  const [qChannel, setQChannel] = useState('普通搜索');
  const [qStage, setQStage] = useState('checkout_preview');
  const [qPrice, setQPrice] = useState('');
  const [qCoupon, setQCoupon] = useState('');
  const [qRebate, setQRebate] = useState('');
  const [qNote, setQNote] = useState('');
  const [lookupBusy, setLookupBusy] = useState(false);
  const [couponLookup, setCouponLookup] = useState<AuditCouponLookupResult | null>(null);

  const working = !isTerminalStatus(run.status);
  const rep = run.status === 'completed' ? run.report : undefined;
  const apparel = isApparel(rep);
  const fastLink = isFastPath(run);
  const link = rep?.product_url || run.input?.url;
  const quotes = run.account_quotes ?? [];
  const cheapestQ = lowestQuoteOf(run);

  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);

  async function action(fn: () => Promise<{ run: AuditRun }>, stream = false) {
    setBusy(true);
    setFeedback('');
    try {
      const r = await fn();
      onRunUpdated(r.run, stream);
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : '操作失败，请重试');
    } finally {
      setBusy(false);
    }
  }

  function supplement(files: File[]) {
    if (working || busy || !files.length) return;
    if (files.some((f) => !['image/png', 'image/jpeg', 'image/webp'].includes(f.type))) {
      setFeedback('请选择 PNG、JPG 或 WebP 截图');
      return;
    }
    void action(
      () =>
        api.reauditFull(run.id, {
          files,
          imageRoles: files.map(() => role),
          profileId: run.profile_id,
          providerOverride: isSample(run) ? 'mock' : undefined,
        }),
      true,
    );
  }

  async function handleLookupCoupons() {
    setLookupBusy(true);
    setFeedback('');
    try {
      const res = await api.lookupAuditCoupons(run.id);
      setCouponLookup(res);
      if (!res.configured) {
        onToast('info', '尚未配置联盟 API', res.hint);
      } else if (res.matches.length === 0) {
        onToast('info', '推广池未命中该商品', '很多小众店铺不投联盟推广，建议直接核对结算页实付价。');
      } else {
        onToast('pass', `查到 ${res.matches.length} 条公开券与返利参考`);
      }
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : '查公开隐藏券失败');
    } finally {
      setLookupBusy(false);
    }
  }

  async function applyCouponMatch(c: DiscoveryCandidate) {
    const net = c.net_estimate_cents || c.price_cents;
    if (!net) return;
    setBusy(true);
    try {
      const res = await api.addAuditQuote(run.id, {
        account_id: 'public',
        account_label: c.channel_entry || '联盟公开查券',
        platform: c.platform,
        channel_entry: '联盟隐藏券',
        quote_stage: 'detail_display',
        observed_total_yuan: (net / 100).toFixed(2),
        public_coupon_yuan: c.coupon_cents ? (c.coupon_cents / 100).toFixed(2) : '',
        rebate_estimate_yuan: c.rebate_estimate_cents
          ? (c.rebate_estimate_cents / 100).toFixed(2)
          : '',
        note: `${c.shop_name || ''} · 公开参考（非个人实付）`.replace(/^ · /, ''),
      });
      onRunUpdated(res.run);
      onToast('pass', '已写入公开券后参考价');
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : '写入比价失败');
    } finally {
      setBusy(false);
    }
  }

  async function saveQuote() {
    if (!qPrice.trim()) {
      setFeedback('请填写该账号看到的实付或券后金额');
      return;
    }
    setBusy(true);
    setFeedback('');
    try {
      const matched = accounts.find((a) => a.account.id === qAccId)?.account;
      const res = await api.addAuditQuote(run.id, {
        account_id: qAccId,
        account_label: matched?.label || '公开基准价',
        platform: matched?.platform || rep?.platform || run.input?.platform,
        channel_entry: qChannel,
        quote_stage: qStage,
        observed_total_yuan: qPrice.trim(),
        public_coupon_yuan: qCoupon.trim(),
        rebate_estimate_yuan: qRebate.trim(),
        note: qNote.trim(),
      });
      onRunUpdated(res.run);
      setQPrice('');
      setQCoupon('');
      setQRebate('');
      setQNote('');
      setShowQuoteForm(false);
      onToast('pass', `已记录「${res.quote.account_label}」报价`);
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : '保存账号报价失败');
    } finally {
      setBusy(false);
    }
  }

  const headerContext = isHouseholdProfile(run.profile_id)
    ? '家里通用'
    : `给${run.profile_name}看`;

  const supplementRoleOptions = apparel
    ? [
        ['region_crop', '局部截图'],
        ['tag', '水洗标'],
        ['size_chart', '尺码表'],
        ['promo', '结算价'],
      ]
    : [
        ['region_crop', '局部截图'],
        ['tag', '参数/配料表'],
        ['size_chart', '尺寸/规格图'],
        ['promo', '结算价'],
      ];

  const nonApparelReturnWarnings = (rep?.warnings ?? []).filter((w) =>
    [
      'RETURN_BULKY_FREIGHT_WARN',
      'RETURN_PERISHABLE_NOTE',
      'RETURN_ACTIVATION_LIMIT',
      'RETURN_OPENED_LIMIT',
    ].includes(w.code),
  );

  return (
    <dialog
      ref={dialog}
      className="shopping-dialog"
      aria-labelledby="product-title"
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === dialog.current) onClose();
      }}
      onPaste={(e) => {
        if (e.clipboardData.files.length) {
          e.preventDefault();
          supplement(Array.from(e.clipboardData.files));
        }
      }}
    >
      <div className="detail-body">
        <div className="section-head">
          <small>
            {isSample(run) ? '离线示例 · ' : ''}
            {rep ? `${categoryLabelOf(rep.category, rep.subcategory)} · ` : ''}
            {headerContext}
          </small>
          <button className="icon-button" aria-label="关闭商品详情" autoFocus onClick={onClose}>
            <X />
          </button>
        </div>
        {feedback && (
          <p role="alert" className="notice">
            {feedback}
          </p>
        )}
        <h1 id="product-title">{titleOf(run)}</h1>

        {fastLink && rep && (
          <div className="worksheet">
            <div className="inline-flex items-center gap-1.5 font-semibold mb-1">
              <Zap size={16} /> 纯链接秒级分流 · 已跳过大模型（0 消耗）
            </div>
            <p className="text-sm">{rep.buyer_note}</p>
            <div className="actions">
              {link && /^https?:\/\//i.test(link) && (
                <a className="primary" href={link} target="_blank" rel="noreferrer">
                  <ExternalLink size={15} /> 打开原链接（再用侧栏一键抓）
                </a>
              )}
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() =>
                  void action(async () => {
                    const r = await api.generateAuditChecklist(run.id);
                    onToast('pass', '已由 AI 生成该商品专属避坑清单');
                    return r;
                  })
                }
              >
                <Sparkles size={15} /> 让 AI 生成专属避坑清单
              </button>
            </div>
          </div>
        )}

        {rep ? (
          <>
            <div className="result-lead">
              <VerdictStamp verdict={rep.verdict} size="lg" />
              <p>{reason(rep)}</p>
            </div>
            <dl className="answers">
              <dt>这件多少钱？</dt>
              <dd>
                <strong>{priceOf(rep)}</strong>{' '}
                <small>
                  {rep.pricing?.observed_platform_total_cents != null
                    ? rep.pricing.quote_stage_label
                    : rep.pricing?.listed_price_cents > 0
                      ? '按现有优惠估算'
                      : '待补报价'}
                </small>
                {rep.unit_price && (
                  <p>
                    折合单价 <b>{rep.unit_price.unit_price_text}</b>
                    {rep.unit_price.alt_price_text ? `（${rep.unit_price.alt_price_text}）` : ''} ·
                    总量 {rep.unit_price.total_label}
                  </p>
                )}
                {rep.pricing?.observed_mismatch && <p>页面金额与优惠明细有出入，采用页面金额。</p>}
                {rep.pricing?.basket_base_text && (
                  <p>
                    参加满减的金额合计 {rep.pricing.basket_base_text}
                    {rep.pricing.basket_gap_text && '，还差 ' + rep.pricing.basket_gap_text}
                  </p>
                )}
                {bundle(rep) && <p>凑单分摊估算 {bundle(rep)}</p>}
              </dd>

              {apparel ? (
                <>
                  <dt>用料怎么样？</dt>
                  <dd>
                    {rep.material_summary?.items
                      ?.map((m) =>
                        [materialPartLabel(m.part), m.name, m.percent + '%']
                          .filter(Boolean)
                          .join(' '),
                      )
                      .join('，') ||
                      rep.material_summary?.upper_material ||
                      '还缺清晰的标签或材质说明。'}
                    {rep.material_summary?.down_cluster_pct != null && (
                      <p>标明绒子含量 {rep.material_summary.down_cluster_pct}%</p>
                    )}
                  </dd>
                  <dt>穿哪码？</dt>
                  <dd>
                    {rep.size_advice?.recommended_size && (
                      <strong>{rep.size_advice.recommended_size}　</strong>
                    )}
                    {rep.size_advice?.summary || '请补一张尺码表。'}
                  </dd>
                  <dt>怎么洗、好退吗？</dt>
                  <dd>
                    {rep.laundry_alerts?.map((a) => (
                      <p key={a.title}>
                        {a.title}。{a.detail}
                      </p>
                    ))}
                    {rep.return_check?.summary || '退换条件待核实。'}
                  </dd>
                </>
              ) : (
                <>
                  <dt>参数与材质</dt>
                  <dd>
                    {rep.key_specs?.length ? (
                      <ul className="spec-list">
                        {rep.key_specs.map((s, i) => (
                          <li key={i}>
                            <b>{s.key}</b>：{s.value}
                            {s.unit ? ` ${s.unit}` : ''}
                          </li>
                        ))}
                      </ul>
                    ) : rep.material_summary?.items?.length ? (
                      rep.material_summary.items
                        .map((m) => `${m.name} ${m.percent}%`)
                        .join('，')
                    ) : (
                      '还缺清晰的参数表、配料表或材质说明。'
                    )}
                  </dd>
                  <dt>重点避坑检查</dt>
                  <dd>
                    {rep.domain_checks?.length ? (
                      <ul className="domain-check-list">
                        {rep.domain_checks.map((dc, i) => (
                          <li key={i} className={`dc-${dc.status}`}>
                            <span className="dc-badge">
                              {checkStatusLabel[dc.status] || '提示'}
                            </span>
                            <div>
                              <b>{dc.item}</b>
                              {dc.detail && <small className="block">{dc.detail}</small>}
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      '补传详情参数图后，会自动列出该品类的关键避坑项。'
                    )}
                    {!working && !fastLink && (
                      <div className="actions" style={{ marginTop: 8, marginBottom: 0 }}>
                        <button
                          type="button"
                          className="text-action"
                          style={{ minHeight: 28, fontSize: 13 }}
                          disabled={busy}
                          onClick={() =>
                            void action(async () => {
                              const r = await api.generateAuditChecklist(run.id);
                              onToast('pass', '已更新 AI 专属避坑清单');
                              return r;
                            })
                          }
                        >
                          <Sparkles size={14} /> 按商品名实时生成专属检查项（轻量文本调用）
                        </button>
                      </div>
                    )}
                  </dd>
                  <dt>售后与退货</dt>
                  <dd>
                    {nonApparelReturnWarnings.map((w) => (
                      <p key={w.code} className="notice" style={{ marginTop: 0, marginBottom: 6 }}>
                        <b>{w.title}</b>：{w.detail}
                      </p>
                    ))}
                    {rep.return_check?.summary || '退换条件待核实。'}
                  </dd>
                </>
              )}
            </dl>
          </>
        ) : (
          <div className="worksheet">
            <StatusPill status={run.status} />
            <p role="status">
              {run.error_hint ||
                (working ? '完成后会在这里显示结果。' : '可以重新识别，或补一张更清楚的图。')}
            </p>
            <button
              className="secondary"
              disabled={busy}
              onClick={() =>
                action(
                  () =>
                    working
                      ? api.abortAudit(run.id)
                      : api.reauditFull(run.id, {
                          providerOverride: isSample(run) ? 'mock' : undefined,
                        }),
                  !working,
                )
              }
            >
              {working ? '停止查看' : '重新识别'}
            </button>
          </div>
        )}

        {/* Same-item multi-account quote comparison */}
        {!working && (
          <section className="section">
            <div className="section-head" style={{ marginBottom: 8 }}>
              <h3 className="inline-flex items-center gap-1.5">
                <Wallet size={17} /> 各账号实付比价（{quotes.length}）
              </h3>
              <div className="actions" style={{ margin: 0, gap: 6 }}>
                <button
                  type="button"
                  className="secondary"
                  disabled={lookupBusy || busy}
                  onClick={() => void handleLookupCoupons()}
                >
                  <Tag size={14} /> {lookupBusy ? '查券中…' : '查公开隐藏券与返利'}
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setShowQuoteForm((v) => !v)}
                >
                  <Plus size={15} /> {showQuoteForm ? '收起' : '记一条账号价'}
                </button>
              </div>
            </div>
            {couponLookup && (
              <div className="worksheet" style={{ marginTop: 6, marginBottom: 10 }}>
                {!couponLookup.configured ? (
                  <p className="text-sm">{couponLookup.hint}</p>
                ) : couponLookup.matches.length === 0 ? (
                  <p className="text-sm">
                    当前配置的联盟推广池未命中该商品（非推广小众店属正常现象）。
                  </p>
                ) : (
                  <div className="quote-list">
                    {couponLookup.note && <small className="block">{couponLookup.note}</small>}
                    {couponLookup.matches.slice(0, 4).map((m, i) => (
                      <div key={m.id || i} className="quote-row">
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <b className="block truncate">{m.title}</b>
                          <small>
                            {platformLabel(m.platform)}
                            {m.shop_name ? ` · ${m.shop_name}` : ''}
                            {m.coupon_text ? ` · 公开隐藏券 -${m.coupon_text}` : ''}
                            {m.rebate_estimate_text
                              ? ` · 返利另计 ${m.rebate_estimate_text}${m.self_purchase_risk ? '（拼多多慎自买）' : ''}`
                              : ''}
                          </small>
                        </div>
                        <div className="inline-flex items-center gap-2 shrink-0">
                          <strong>{m.net_estimate_text || m.price_text}</strong>
                          <button
                            type="button"
                            className="secondary"
                            style={{ minHeight: 32, padding: '4px 9px', fontSize: 12 }}
                            disabled={busy}
                            onClick={() => void applyCouponMatch(m)}
                          >
                            写入比价
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {quotes.length === 0 && !showQuoteForm && (
              <p className="text-sm opacity-75">
                同一件商品，家里不同账号（88VIP / PLUS / 拼多多白号）或不同入口价格可能差很多。各自截图/看结算页后记在这里，去「凑单算价」会自动选最便宜的号。
              </p>
            )}
            {quotes.length > 0 && (
              <div className="quote-list">
                {quotes.map((q) => {
                  const isBest = cheapestQ?.id === q.id && quotes.length > 1;
                  return (
                    <div key={q.id} className={'quote-row' + (isBest ? ' best' : '')}>
                      <div>
                        <b>{q.account_label || q.account_id}</b>
                        {isBest && <span className="winner-label ml-2">当前最低</span>}
                        <small className="block">
                          {platformLabel(q.platform)} · {q.channel_entry || '普通搜索'} ·{' '}
                          {stageLabels[q.quote_stage] || '实测价'}
                          {q.public_coupon_cents
                            ? ` · 含隐藏券 ${formatCents(q.public_coupon_cents)}`
                            : ''}
                          {q.note ? ` · ${q.note}` : ''}
                        </small>
                        {q.rebate_estimate_cents ? (
                          <small className="block">
                            返利预估（另计，未抵扣实付）：{formatCents(q.rebate_estimate_cents)}
                            {q.self_purchase_risk ? ' · 拼多多慎自买返利防黑号' : ''}
                          </small>
                        ) : null}
                      </div>
                      <div className="inline-flex items-center gap-2 shrink-0">
                        <strong style={{ fontSize: 18 }}>
                          {formatCents(q.observed_total_cents)}
                        </strong>
                        <button
                          type="button"
                          aria-label="删除这条账号报价"
                          className="text-action"
                          disabled={busy}
                          onClick={() => action(() => api.deleteAuditQuote(run.id, q.id))}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {showQuoteForm && (
              <div className="voucher-card" style={{ marginTop: 10 }}>
                <div className="field-grid">
                  <label>
                    下单账号
                    <GlassSelect
                      ariaLabel="选择下单账号"
                      value={qAccId}
                      onValueChange={setQAccId}
                      options={[
                        ...accounts.map((a) => ({
                          value: a.account.id,
                          label: a.account.label,
                        })),
                        { value: 'public', label: '公开基准 / 联盟券后价' },
                      ]}
                    />
                  </label>
                  <label>
                    入口渠道
                    <GlassSelect
                      ariaLabel="入口渠道"
                      value={qChannel}
                      onValueChange={setQChannel}
                      options={[
                        '普通搜索',
                        '百亿补贴',
                        '超级加倍补',
                        '直播间',
                        '联盟隐藏券',
                        '秒杀频道',
                        '首单礼金',
                      ].map((v) => ({ value: v, label: v }))}
                    />
                  </label>
                  <label>
                    价格阶段
                    <GlassSelect
                      ariaLabel="价格阶段"
                      value={qStage}
                      onValueChange={setQStage}
                      options={Object.entries(stageLabels).map(([value, label]) => ({
                        value,
                        label,
                      }))}
                    />
                  </label>
                  <label>
                    该号实付 / 券后价（元）
                    <input
                      inputMode="decimal"
                      value={qPrice}
                      placeholder="例如 158.00"
                      onChange={(e) => setQPrice(e.target.value)}
                    />
                  </label>
                  <label>
                    公开隐藏券（元，可选）
                    <input
                      inputMode="decimal"
                      value={qCoupon}
                      placeholder="0"
                      onChange={(e) => setQCoupon(e.target.value)}
                    />
                  </label>
                  <label>
                    预估返利（元，单列）
                    <input
                      inputMode="decimal"
                      value={qRebate}
                      placeholder="0"
                      onChange={(e) => setQRebate(e.target.value)}
                    />
                  </label>
                </div>
                <label>
                  备注（可选，如规格/赠品）
                  <input
                    value={qNote}
                    placeholder="例如：含防溅板+站棍，不含底轮"
                    onChange={(e) => setQNote(e.target.value)}
                  />
                </label>
                <div className="actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => void saveQuote()}
                  >
                    保存账号报价
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {!working && (
          <section
            className="supplement"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              supplement(Array.from(e.dataTransfer.files));
            }}
          >
            <h3>给这件商品补图</h3>
            <p>
              {rep?.next_screenshot_hints?.join(' ') ||
                '打开商品页，截下价格、参数表或想核对的部分，再贴到这里。'}
            </p>
            <div className="actions">
              <GlassSelect
                ariaLabel="补图内容"
                value={role}
                onValueChange={setRole}
                options={supplementRoleOptions.map(([value, label]) => ({ value, label }))}
              />
              <button className="secondary" disabled={busy} onClick={() => picker.current?.click()}>
                <ImagePlus size={16} />
                选图补充
              </button>
              <kbd>Ctrl + V</kbd>
            </div>
            <input
              hidden
              ref={picker}
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp"
              onChange={(e) => {
                supplement(Array.from(e.target.files ?? []));
                e.target.value = '';
              }}
            />
          </section>
        )}
        {rep && (
          <>
            {run.extracted && (
              <details className="section">
                <summary>核对结算价 / 改识别数字</summary>
                <FactEditor
                  key={run.updated_at}
                  run={run}
                  onSaved={(r) => {
                    onRunUpdated(r);
                    onToast('pass', '已保存，价格和购买建议已更新');
                  }}
                />
              </details>
            )}
            <details className="section">
              <summary>换个购买对象 / 场景看看</summary>
              <div className="actions">
                {profiles.map((d) => (
                  <button
                    key={d.profile.profile_meta.id}
                    disabled={busy}
                    className="secondary"
                    aria-pressed={run.profile_id === d.profile.profile_meta.id}
                    onClick={() =>
                      action(() => api.reauditSwitchProfile(run.id, d.profile.profile_meta.id))
                    }
                  >
                    {d.profile.profile_meta.display_name}
                  </button>
                ))}
              </div>
            </details>
            <details className="section">
              <summary>查看依据与价格明细</summary>
              {!isSample(run) && !fastLink && rep.buyer_note && <p>{rep.buyer_note}</p>}
              {[...(rep.red_flags ?? []), ...(rep.warnings ?? []), ...(rep.passes ?? [])].map(
                (f, i) => (
                  <p key={i}>
                    <b>{f.title}</b>　{f.detail}
                  </p>
                ),
              )}
              {rep.pricing?.direct_steps?.map((s, i) => (
                <p key={i}>
                  {s.label}　{formatCents(s.result_cents)}
                </p>
              ))}
              {apparel &&
                rep.size_advice?.evaluated_rows?.map((row) => (
                  <p key={row.size}>
                    <b>{row.size}</b>　
                    {row.metrics?.map((m) => m.label + ' ' + (m.actual ?? '—') + m.unit).join(' · ')}
                  </p>
                ))}
            </details>
          </>
        )}
        {!!run.slices?.length && (
          <details className="section">
            <summary>查看商品原图（{run.slices.length}）</summary>
            <div className="evidence">
              {run.slices.map((s) => (
                <button
                  key={s.filename}
                  onClick={() => setZoom(zoom === s.filename ? '' : s.filename)}
                >
                  <img
                    width={100}
                    height={100}
                    src={sliceImageURL(run.id, s.filename)}
                    alt={sliceRoleLabel(s.role)}
                  />
                </button>
              ))}
            </div>
            {zoom && (
              <img className="zoomed" src={sliceImageURL(run.id, zoom)} alt="放大的商品证据" />
            )}
          </details>
        )}
        <details
          className="section"
          onToggle={(e) => {
            if (e.currentTarget.open)
              api
                .listTraces(run.id)
                .then((v) => setTraces(v.traces))
                .catch(() => setTraces([]));
          }}
        >
          <summary>高级详情与诊断</summary>
          <pre>
            {JSON.stringify(
              { stages: run.stages, extracted: run.extracted, report: rep, traces },
              null,
              2,
            )}
          </pre>
        </details>
        <div className="actions detail-footer">
          {link && /^https?:\/\//i.test(link) && (
            <a href={link} target="_blank" rel="noreferrer">
              回商品页
            </a>
          )}
          <button
            className="text-action"
            disabled={working}
            onClick={() => {
              onClose();
              onRequestDelete(run);
            }}
          >
            删除这条记录
          </button>
        </div>
      </div>
    </dialog>
  );
}
