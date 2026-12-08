import { useCallback, useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Copy,
  ExternalLink,
  Plug,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api, ApiError } from '../api';
import type {
  AccountDocument,
  AuditRun,
  DiscoverySession,
  DiscoverySourceRunReport,
  DiscoverySourceStatus,
} from '../types';
import { categoryLabelOf, isHouseholdProfile } from '../shop';
import { ConfirmDialog, formatTime, GlassSelect, platformLabel } from './Primitives';

const quickPrompts = [
  '200 以内防溅鸟笼，适合玄凤和虎皮，好清理',
  '150 以内 V60 手冲咖啡陶瓷滤杯，耐热易洗',
  '400 以内 75 配列三模机械键盘，静音办公',
  '50 以内全脂纯牛奶整箱，只要生牛乳',
];

const allPlatforms: Array<{ id: string; label: string }> = [
  { id: 'taobao', label: '淘宝' },
  { id: 'tmall', label: '天猫' },
  { id: 'jd', label: '京东' },
  { id: 'pdd', label: '拼多多' },
];

export function DiscoveryView({
  profileId,
  profileName,
  accounts,
  offline,
  onPromoted,
  onToast,
}: {
  profileId: string;
  profileName: string;
  accounts: AccountDocument[];
  offline: boolean;
  onPromoted: (run: AuditRun) => void;
  onToast: (tone: 'info' | 'pass' | 'warn' | 'reject', title: string, detail?: string) => void;
}) {
  const [prompt, setPrompt] = useState('');
  const [budget, setBudget] = useState('');
  const [platforms, setPlatforms] = useState<string[]>(['taobao', 'jd', 'pdd']);
  const [sessions, setSessions] = useState<DiscoverySession[]>([]);
  const [sources, setSources] = useState<DiscoverySourceStatus[]>([]);
  const [activeId, setActiveId] = useState('');
  const [busyPlan, setBusyPlan] = useState(false);
  const [busyAutoSearch, setBusyAutoSearch] = useState(false);
  const [busyIngest, setBusyIngest] = useState(false);
  const [busyPromoteId, setBusyPromoteId] = useState('');
  const [testingSrcId, setTestingSrcId] = useState('');
  const [srcReports, setSrcReports] = useState<Record<string, DiscoverySourceRunReport>>({});
  const [lastSearchReports, setLastSearchReports] = useState<DiscoverySourceRunReport[]>([]);
  const [error, setError] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [pasteAccId, setPasteAccId] = useState(() => accounts[0]?.account.id || 'public');
  const [useAIRerank, setUseAIRerank] = useState(true);
  const [rankFilter, setRankFilter] = useState<'all' | 'shortlist' | 'maybe' | 'filtered'>(
    'shortlist',
  );
  const [copiedKey, setCopiedKey] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<DiscoverySession | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [sessRes, srcRes] = await Promise.all([
        api.listDiscoverySessions(),
        api.listDiscoverySources(),
      ]);
      const list = sessRes.sessions ?? [];
      setSessions(list);
      setSources(srcRes.sources ?? []);
      setActiveId((prev) => (prev && list.some((s) => s.id === prev) ? prev : list[0]?.id || ''));
    } catch {
      // silent
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Poll gently for side-panel scanned candidates while viewing this tab.
  useEffect(() => {
    const timer = window.setInterval(async () => {
      if (document.hidden) return;
      try {
        const res = await api.listDiscoverySessions();
        const next = res.sessions ?? [];
        setSessions((prev) => {
          if (
            prev.length === next.length &&
            prev.every((s, i) => s.id === next[i]?.id && s.updated_at === next[i]?.updated_at)
          ) {
            return prev;
          }
          return next;
        });
      } catch {
        // silent
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, []);

  const active = sessions.find((s) => s.id === activeId) ?? sessions[0] ?? null;

  function togglePlatform(id: string) {
    setPlatforms((prev) => {
      if (prev.includes(id)) {
        return prev.length > 1 ? prev.filter((x) => x !== id) : prev;
      }
      return [...prev, id];
    });
  }

  async function handlePlan() {
    if (!prompt.trim()) {
      setError('先写一句想买什么，比如“200 以内防溅玄凤鸟笼”。');
      return;
    }
    setBusyPlan(true);
    setError('');
    try {
      const res = await api.planDiscovery({
        prompt: prompt.trim(),
        profile_id: profileId,
        budget_max_yuan: budget.trim(),
        platforms,
      });
      setSessions((prev) => [res.session, ...prev.filter((s) => s.id !== res.session.id)]);
      setActiveId(res.session.id);
      setPrompt('');
      setBudget('');
      setRankFilter('shortlist');
      onToast('pass', '已生成去套路搜品方案', '打开搜索页后，可用浏览器侧栏一键扫页挑 Top 5。');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '生成方案失败，请重试');
    } finally {
      setBusyPlan(false);
    }
  }

  async function handleAutoSearch(queryIndex?: number) {
    if (!active) return;
    setBusyAutoSearch(true);
    setError('');
    try {
      const res = await api.autoSearchDiscovery(active.id, {
        query_index: queryIndex,
        platforms: active.platforms,
        use_ai_rerank: useAIRerank,
      });
      setSessions((prev) => prev.map((s) => (s.id === res.session.id ? res.session : s)));
      setLastSearchReports(res.reports ?? []);
      setRankFilter('shortlist');
      onToast(
        'pass',
        `联盟 API 自动拉回完成（新增 ${res.added_count} 件）`,
        '已按预算与排雷词排序，点开优先候选即可补图精审。',
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '自动查券搜品失败，请检查数据源配置');
    } finally {
      setBusyAutoSearch(false);
    }
  }

  async function handleTestSource(srcId: string) {
    setTestingSrcId(srcId);
    try {
      const rep = await api.testDiscoverySource(srcId);
      setSrcReports((prev) => ({ ...prev, [srcId]: rep }));
      if (rep.ok) {
        onToast('pass', `${rep.source_name || srcId} 连通正常`, `耗时 ${rep.latency_ms} ms，试探返回 ${rep.count} 条`);
      } else {
        onToast('warn', `${rep.source_name || srcId} 未就绪`, rep.error);
      }
    } catch (err) {
      onToast('reject', err instanceof ApiError ? err.message : '探测数据源失败');
    } finally {
      setTestingSrcId('');
    }
  }

  async function handleManualIngest() {
    if (!active) return;
    if (!pasteText.trim()) {
      setError('请粘贴至少一行候选商品（如“玄凤鸟笼 60cm ¥169 京东 https://...”）。');
      return;
    }
    setBusyIngest(true);
    setError('');
    try {
      const res = await api.ingestDiscovery(active.id, {
        account_id: pasteAccId,
        raw_text: pasteText.trim(),
        use_ai_rerank: useAIRerank,
      });
      setSessions((prev) => prev.map((s) => (s.id === res.session.id ? res.session : s)));
      setPasteText('');
      setRankFilter('all');
      onToast('pass', `已粗筛完成（新增 ${res.added_count} 件候选）`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '粗筛失败，请重试');
    } finally {
      setBusyIngest(false);
    }
  }

  async function handlePromote(candidateId: string) {
    if (!active) return;
    setBusyPromoteId(candidateId);
    try {
      const res = await api.promoteDiscoveryCandidate(active.id, candidateId, active.profile_id);
      setSessions((prev) => prev.map((s) => (s.id === res.session.id ? res.session : s)));
      onPromoted(res.run);
      onToast(
        'pass',
        res.existing ? '已打开关联的精审记录' : '已送入购物清单精审',
        '打开原链接用侧栏抓取，或粘贴详情参数与结算页截图即可完成核验。',
      );
    } catch (err) {
      onToast('reject', err instanceof ApiError ? err.message : '送入精审失败');
    } finally {
      setBusyPromoteId('');
    }
  }

  async function handleDeleteConfirmed() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      await api.deleteDiscoverySession(target.id);
      const rest = sessions.filter((s) => s.id !== target.id);
      setSessions(rest);
      if (activeId === target.id) setActiveId(rest[0]?.id || '');
      onToast('info', '已删除找品方案');
    } catch (err) {
      onToast('reject', err instanceof ApiError ? err.message : '删除失败');
    }
  }

  async function copyQuery(key: string, q: string) {
    try {
      await navigator.clipboard.writeText(q);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(''), 1800);
      onToast('info', '已复制搜品词', q);
    } catch {
      onToast('warn', '复制失败，请手动选中复制');
    }
  }

  const ranked = active?.ranked ?? [];
  const shortCount = ranked.filter((r) => r.status === 'shortlist').length;
  const maybeCount = ranked.filter((r) => r.status === 'maybe').length;
  const filtCount = ranked.filter((r) => r.status === 'filtered').length;
  const visibleRanked =
    rankFilter === 'all' ? ranked : ranked.filter((r) => r.status === rankFilter);

  const remoteReadyCount = sources.filter((s) => s.kind !== 'browser_scan' && s.configured).length;
  const scopeText = isHouseholdProfile(profileId) ? '家里通用（全品类）' : `结合 ${profileName}`;

  return (
    <section className="family discovery-view">
      <div className="capture" style={{ marginTop: 6 }}>
        <div className="capture-intro">
          <div className="brand-glyph">
            <Search size={25} />
          </div>
          <h1>想找什么好东西？</h1>
          <p>
            {scopeText} · 说清用途和预算，AI 动态拆解<strong>去套路搜索词</strong>、
            <strong>排雷词</strong>与<strong>行家必查清单</strong>，配合侧栏只读扫页挑出 Top 5。
          </p>
        </div>

        <div className="capture-input">
          <label htmlFor="discover-prompt">用一句话描述需求</label>
          <textarea
            id="discover-prompt"
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="例如：200 以内防溅鸟笼，适合玄凤和虎皮，栅距安全好清洗…"
          />
          <div className="actions" style={{ margin: '6px 0' }}>
            {quickPrompts.map((qp) => (
              <button
                key={qp}
                type="button"
                className="sub-action"
                style={{ minHeight: 28, fontSize: 12 }}
                onClick={() => setPrompt(qp)}
              >
                {qp.slice(0, 14)}…
              </button>
            ))}
          </div>
          <div className="discover-meta-row" style={{ marginTop: 10 }}>
            <label>
              预算上限（元，可选）
              <input
                inputMode="decimal"
                value={budget}
                placeholder="例如 200"
                onChange={(e) => setBudget(e.target.value)}
              />
            </label>
            <div>
              <small className="block mb-1.5">目标平台</small>
              <div className="actions" style={{ margin: 0, gap: 6 }}>
                {allPlatforms.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="secondary"
                    style={{ minHeight: 36, padding: '4px 10px' }}
                    aria-pressed={platforms.includes(p.id)}
                    onClick={() => togglePlatform(p.id)}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="capture-actions" style={{ marginTop: 12 }}>
            {offline && <small>当前为离线示例模式，可在设置切换真实模型。</small>}
            <button
              type="button"
              className="primary"
              disabled={busyPlan}
              onClick={() => void handlePlan()}
            >
              <Sparkles size={16} />
              {busyPlan ? '正在拆解需求…' : '生成搜品方案'}
            </button>
          </div>
          {error && (
            <p role="alert" className="notice">
              {error}
            </p>
          )}
        </div>
      </div>

      {sessions.length > 0 && (
        <div className="members" role="group" aria-label="历史找品方案">
          {sessions.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={active?.id === s.id}
              onClick={() => setActiveId(s.id)}
            >
              <span>
                <b>{s.prompt.slice(0, 18)}{s.prompt.length > 18 ? '…' : ''}</b>
                <small>
                  {categoryLabelOf(s.plan.category, s.plan.subcategory)} ·{' '}
                  {s.candidates.length} 候选 · {formatTime(s.updated_at)}
                </small>
              </span>
            </button>
          ))}
        </div>
      )}

      {active && (
        <div className="profile-editor">
          <div className="section-head">
            <div>
              <small>
                {categoryLabelOf(active.plan.category, active.plan.subcategory)} ·{' '}
                {active.profile_name}
                {active.plan.budget_max_yuan
                  ? ` · 预算上限 ¥${active.plan.budget_max_yuan}`
                  : ''}
              </small>
              <h2>{active.plan.intent_summary}</h2>
            </div>
            <button
              type="button"
              className="text-action"
              onClick={() => setDeleteTarget(active)}
            >
              <Trash2 size={15} /> 删除方案
            </button>
          </div>

          <div className="section-head" style={{ marginTop: 18 }}>
            <h3 style={{ margin: 0 }}>1. 去套路搜索词 & 一键自动拉券搜品</h3>
            <button
              type="button"
              className="primary"
              disabled={busyAutoSearch || remoteReadyCount === 0}
              title={
                remoteReadyCount === 0
                  ? '请先在 .env 配置京东联盟 / 多多进宝 / 淘宝联盟 / MCP 凭证后重启服务'
                  : '并发调用已配置的官方联盟 API 拉回真实商品、隐藏券与返利预估'
              }
              onClick={() => void handleAutoSearch()}
            >
              <Sparkles size={15} />
              {busyAutoSearch
                ? '正在调联盟接口搜品…'
                : remoteReadyCount > 0
                  ? `一键全网自动查券搜品（${remoteReadyCount} 源已通）`
                  : '一键自动搜品（需先在 .env 配联盟 Key）'}
            </button>
          </div>
          {lastSearchReports.length > 0 && (
            <ul className="chips" style={{ marginTop: 8 }}>
              {lastSearchReports.map((rep, i) => (
                <li key={i}>
                  <b>{rep.source_name || rep.source_id}</b>：
                  {rep.ok ? `返回 ${rep.count} 条 (${rep.latency_ms}ms)` : `失败 · ${rep.error}`}
                </li>
              ))}
            </ul>
          )}
          <div className="query-grid">
            {active.plan.queries.map((q, idx) => (
              <article key={idx} className="voucher-card">
                <div className="section-head" style={{ marginBottom: 6 }}>
                  <span className="dc-badge">{q.angle}</span>
                  <button
                    type="button"
                    className="text-action"
                    style={{ minHeight: 28, fontSize: 12 }}
                    onClick={() => void copyQuery(`q_${idx}`, q.query)}
                  >
                    {copiedKey === `q_${idx}` ? <Check size={13} /> : <Copy size={13} />}
                    {copiedKey === `q_${idx}` ? '已复制' : '复制词'}
                  </button>
                </div>
                <strong style={{ fontSize: 16, display: 'block', marginBottom: 4 }}>
                  {q.query}
                </strong>
                {q.filter_tip && <small className="block mb-2">筛选建议：{q.filter_tip}</small>}
                <div className="actions" style={{ margin: '6px 0 0', gap: 6 }}>
                  {q.links?.map((lk) =>
                    lk.copy_only ? (
                      <button
                        key={lk.platform}
                        type="button"
                        className="secondary"
                        style={{ minHeight: 34, padding: '4px 10px', fontSize: 13 }}
                        title={lk.hint}
                        onClick={() => void copyQuery(`pdd_${idx}`, q.query)}
                      >
                        <Copy size={13} /> {lk.label}
                      </button>
                    ) : (
                      <a
                        key={lk.platform}
                        href={lk.url}
                        target="_blank"
                        rel="noreferrer"
                        className="secondary"
                        style={{ minHeight: 34, padding: '4px 10px', fontSize: 13 }}
                      >
                        <ExternalLink size={13} /> {lk.label}
                      </a>
                    ),
                  )}
                </div>
              </article>
            ))}
          </div>

          {(active.plan.must_have.length > 0 || active.plan.avoid_keywords.length > 0) && (
            <div className="actions" style={{ marginTop: 14 }}>
              {active.plan.must_have.map((m) => (
                <span key={m} className="dc-badge" style={{ background: 'var(--pass-bg)', color: 'var(--pass-fg)', borderColor: 'var(--pass-border)' }}>
                  要：{m}
                </span>
              ))}
              {active.plan.avoid_keywords.map((a) => (
                <span key={a} className="dc-badge" style={{ background: 'var(--reject-bg)', color: 'var(--reject-fg)', borderColor: 'var(--reject-border)' }}>
                  排雷：{a}
                </span>
              ))}
            </div>
          )}

          {active.plan.checklist.length > 0 && (
            <>
              <h3>2. 该品类行家必查清单（AI 实时生成）</h3>
              <ul className="domain-check-list">
                {active.plan.checklist.map((c, i) => (
                  <li key={i} className="dc-info">
                    <span className="dc-badge">#{i + 1}</span>
                    <div>
                      <b>{c.item}</b>
                      <small className="block">
                        {c.why}
                        {c.target ? ` · 参考：${c.target}` : ''}
                      </small>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}

          <h3>3. 粗筛候选清单（{ranked.length} 件）</h3>
          <p className="text-sm opacity-80">
            {active.triage_summary ||
              '在浏览器打开上面的淘宝/天猫/京东搜索页，点 BuyLens 侧栏里的「扫这一页挑 Top 5」，候选会自动出现在这里（也可直接展开下方手动粘贴）。'}
          </p>

          <details className="section" open={ranked.length === 0}>
            <summary>没装扩展？直接粘贴几行标题 + 价格也能粗筛</summary>
            <p className="text-xs opacity-75 my-2">
              每行 1 件商品，例：<code>有田烧 V60 陶瓷滤杯 ¥89 京东 https://item.jd.com/...</code>
            </p>
            <textarea
              rows={4}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={'每行粘贴 1 条候选标题和价格（可选链接）…'}
            />
            <div className="actions">
              <GlassSelect
                ariaLabel="报价所属账号"
                value={pasteAccId}
                onValueChange={setPasteAccId}
                options={[
                  ...accounts.map((a) => ({ value: a.account.id, label: a.account.label })),
                  { value: 'public', label: '公开 / 未区分账号' },
                ]}
              />
              <label className="check">
                <input
                  type="checkbox"
                  checked={useAIRerank}
                  onChange={(e) => setUseAIRerank(e.target.checked)}
                />
                轻量 AI 补写推荐与避坑理由
              </label>
              <button
                type="button"
                className="primary"
                disabled={busyIngest}
                onClick={() => void handleManualIngest()}
              >
                {busyIngest ? '正在粗筛…' : '导入并粗筛'}
              </button>
            </div>
          </details>

          {ranked.length > 0 && (
            <>
              <div className="filter-row" style={{ marginTop: 10 }}>
                {(
                  [
                    ['shortlist', `优先看 (${shortCount})`],
                    ['maybe', `备选 (${maybeCount})`],
                    ['filtered', `已过滤 (${filtCount})`],
                    ['all', `全部 (${ranked.length})`],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={rankFilter === k}
                    onClick={() => setRankFilter(k)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              {visibleRanked.length === 0 ? (
                <p className="text-sm opacity-75 py-4">这一分组里暂时没有商品，切换其他标签看看。</p>
              ) : (
                <div>
                  {visibleRanked.map((rc) => {
                    const c = rc.candidate;
                    const priceLabel = c.net_estimate_text || c.price_text || '待看价';
                    const badgeText =
                      rc.status === 'shortlist'
                        ? '优先看'
                        : rc.status === 'maybe'
                          ? '备选'
                          : '已过滤';
                    const badgeClass =
                      rc.status === 'shortlist'
                        ? 'dc-verified'
                        : rc.status === 'maybe'
                          ? 'dc-missing'
                          : 'dc-risk';
                    return (
                      <article key={c.id} className="shop-row">
                        <span className={badgeClass}>
                          <span className="dc-badge">{badgeText}</span>
                        </span>
                        <div className="row-main">
                          <small>
                            {platformLabel(c.platform)}
                            {c.shop_name ? ` · ${c.shop_name}` : ''}
                            {c.sales_text ? ` · ${c.sales_text}` : ''}
                            {c.account_label ? ` · ${c.account_label}视角` : ''}
                          </small>
                          {c.url && /^https?:\/\//i.test(c.url) ? (
                            <a
                              href={c.url}
                              target="_blank"
                              rel="noreferrer"
                              className="row-title"
                            >
                              {c.title} <ArrowUpRight size={14} />
                            </a>
                          ) : (
                            <div className="row-title">{c.title}</div>
                          )}
                          <p>{rc.reasons.join(' · ')}</p>
                          {rc.risk_note && <small className="notice">留意：{rc.risk_note}</small>}
                        </div>
                        <div className="row-price">
                          <strong>{priceLabel}</strong>
                          {c.coupon_text && <small>券 -{c.coupon_text}</small>}
                          {c.rebate_estimate_text && (
                            <small>
                              返利另计 {c.rebate_estimate_text}
                              {c.self_purchase_risk ? ' · 慎自买' : ''}
                            </small>
                          )}
                        </div>
                        <button
                          type="button"
                          className="secondary"
                          disabled={busyPromoteId === c.id}
                          onClick={() => void handlePromote(c.id)}
                        >
                          {busyPromoteId === c.id
                            ? '处理中…'
                            : rc.linked_run_id
                              ? '打开精审'
                              : '送入精审'}
                        </button>
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}

      <details className="section" open={remoteReadyCount === 0}>
        <summary>
          <Plug size={15} style={{ display: 'inline', verticalAlign: '-2px' }} /> 选品数据源与联盟 API 接口状态（{sources.filter((s) => s.configured).length}/{sources.length} 已就绪）
        </summary>
        <p className="text-xs opacity-75 my-2">
          所有联盟密钥严格保存在本地 <code>.env</code>（重启服务生效，绝不上传前端或日志）；没填 Key 时仍可用浏览器侧栏「扫页」或手动粘贴粗筛。
        </p>
        <div className="voucher-list" style={{ marginTop: 10 }}>
          {sources.map((src) => {
            const testRep = srcReports[src.id];
            return (
              <div key={src.id} className="quote-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <b>{src.name}</b>{' '}
                  <span className={src.configured ? 'dc-verified' : 'dc-missing'}>
                    <span className="dc-badge">{src.configured ? '已就绪' : '待填 .env'}</span>
                  </span>
                  <small className="block">{src.status_hint}</small>
                  {!!src.env_vars?.length && (
                    <small className="block">
                      环境变量：<code>{src.env_vars.join(' / ')}</code>
                    </small>
                  )}
                  {src.risk_warning && <small className="notice">{src.risk_warning}</small>}
                  {testRep && (
                    <small className="block" style={{ color: testRep.ok ? 'var(--pass-fg)' : 'var(--warn-fg)' }}>
                      {testRep.ok
                        ? `探测成功：返回 ${testRep.count} 条（${testRep.latency_ms} ms）`
                        : `探测结果：${testRep.error}`}
                    </small>
                  )}
                </div>
                <div className="inline-flex items-center gap-2 shrink-0">
                  <small>{src.platforms.map((p) => platformLabel(p)).join(' / ')}</small>
                  {src.kind !== 'browser_scan' && (
                    <button
                      type="button"
                      className="secondary"
                      style={{ minHeight: 34, padding: '4px 10px', fontSize: 13 }}
                      disabled={testingSrcId === src.id}
                      onClick={() => void handleTestSource(src.id)}
                    >
                      {testingSrcId === src.id ? '测试中…' : '测试连接'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </details>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="删除这个找品方案？"
        description={`将移除「${deleteTarget?.prompt || ''}」及其搜索页候选记录（已送入购物清单的精审记录不会被删除）。`}
        confirmLabel="删除方案"
        onConfirm={() => void handleDeleteConfirmed()}
        onCancel={() => setDeleteTarget(null)}
      />
    </section>
  );
}
