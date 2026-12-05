import { useMemo, useState } from 'react';
import { Button, Progress, SearchField, SegmentedControl } from 'glisse';
import {
  ChevronRight,
  Columns3,
  ExternalLink,
  FilterX,
  FlaskConical,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  ScanSearch,
  StopCircle,
  WashingMachine,
} from 'lucide-react';
import { isTerminalStatus, sliceImageURL } from '../api';
import type { AuditRun, Verdict } from '../types';
import { CompareTable } from './CompareTable';
import {
  StatusPill,
  VerdictStamp,
  categoryLabel,
  formatDuration,
  formatTime,
  materialPartLabel,
  platformLabel,
  quoteStageLabel,
  quoteStageTone,
  stageProgressValue,
} from './Primitives';

type FilterMode = 'ALL' | Verdict | 'RUNNING';

export function AuditBoardView({
  runs,
  activeProfileName,
  onOpenNewAudit,
  onLoadDemoBatch,
  demoLoading,
  onInspect,
  onTogglePin,
  onAbort,
  onRetry,
  onOpenSettings,
}: {
  runs: AuditRun[];
  activeProfileName: string;
  onOpenNewAudit: () => void;
  onLoadDemoBatch: () => void;
  demoLoading: boolean;
  onInspect: (run: AuditRun) => void;
  onTogglePin: (run: AuditRun) => void;
  onAbort: (run: AuditRun) => void;
  onRetry: (run: AuditRun, providerOverride?: string) => void;
  onOpenSettings: () => void;
}) {
  const [filter, setFilter] = useState<FilterMode>('ALL');
  const [query, setQuery] = useState('');
  const [compareOpen, setCompareOpen] = useState(true);

  const counts = useMemo(() => {
    let pass = 0;
    let warn = 0;
    let reject = 0;
    let running = 0;
    let pinned = 0;
    for (const r of runs) {
      if (r.pinned) pinned++;
      if (!isTerminalStatus(r.status)) {
        running++;
      } else if (r.report?.verdict === 'PASS') {
        pass++;
      } else if (r.report?.verdict === 'WARN') {
        warn++;
      } else if (r.report?.verdict === 'REJECT') {
        reject++;
      }
    }
    return { total: runs.length, pass, warn, reject, running, pinned };
  }, [runs]);

  const pinnedRuns = useMemo(() => runs.filter((r) => r.pinned), [runs]);

  const filteredRuns = useMemo(() => {
    const q = query.trim().toLowerCase();
    return runs.filter((r) => {
      if (filter === 'RUNNING' && isTerminalStatus(r.status)) return false;
      if (filter !== 'ALL' && filter !== 'RUNNING' && r.report?.verdict !== filter) return false;
      if (!q) return true;
      const haystack = [
        r.report?.title,
        r.input.title,
        r.report?.color_or_sku,
        r.input.selected_sku,
        r.report?.platform,
        r.input.platform,
        platformLabel(r.report?.platform || r.input.platform),
        categoryLabel(r.report?.category || r.input.category_hint),
        r.profile_name,
        ...(r.report?.material_summary?.items ?? []).map((m) => m.name),
        r.report?.material_summary?.upper_material,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [runs, filter, query]);

  const segmentedItems = useMemo(
    () => [
      { value: 'ALL', label: `全部 ${counts.total}` },
      { value: 'PASS', label: `PASS ${counts.pass}` },
      { value: 'WARN', label: `WARN ${counts.warn}` },
      { value: 'REJECT', label: `REJECT ${counts.reject}` },
    ],
    [counts.total, counts.pass, counts.warn, counts.reject],
  );

  const hasActiveFilter = filter !== 'ALL' || query.trim() !== '';

  return (
    <div className="space-y-6">
      {/* Archival summary rail — solid matte surface, clickable verdict metrics, zero card-in-card */}
      <section
        aria-label="审计概览统计"
        className="bl-panel grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x overflow-hidden"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <MetricCell
          label="累计审计"
          value={counts.total}
          sub={`当前目标：${activeProfileName}`}
          active={filter === 'ALL'}
          onClick={() => setFilter('ALL')}
        />
        <MetricCell
          label="PASS 通过"
          value={counts.pass}
          color="var(--pass-fg)"
          dotColor="var(--pass-solid)"
          active={filter === 'PASS'}
          onClick={() => setFilter(filter === 'PASS' ? 'ALL' : 'PASS')}
        />
        <MetricCell
          label="WARN 待核实"
          value={counts.warn}
          color="var(--warn-fg)"
          dotColor="var(--warn-solid)"
          active={filter === 'WARN'}
          onClick={() => setFilter(filter === 'WARN' ? 'ALL' : 'WARN')}
        />
        <MetricCell
          label="REJECT 劝退"
          value={counts.reject}
          color="var(--reject-fg)"
          dotColor="var(--reject-solid)"
          active={filter === 'REJECT'}
          onClick={() => setFilter(filter === 'REJECT' ? 'ALL' : 'REJECT')}
        />
        <MetricCell
          label="已固定对比"
          value={counts.pinned}
          color={counts.pinned > 0 ? 'var(--info-fg)' : 'var(--fg-secondary)'}
          sub={counts.running > 0 ? `${counts.running}\u00A0个进行中…` : pinnedRuns.length >= 2 ? '点击切换展开' : '固定 2 件即可对比'}
          onClick={pinnedRuns.length >= 2 ? () => setCompareOpen((v) => !v) : undefined}
          className="col-span-2 sm:col-span-1"
        />
      </section>

      {/* Side-by-side pinned comparison ledger */}
      {pinnedRuns.length >= 2 && compareOpen && (
        <CompareTable runs={pinnedRuns} onInspect={onInspect} onUnpin={onTogglePin} />
      )}

      {/* Filter & Search Toolbar powered by Glisse SegmentedControl + SearchField */}
      {runs.length > 0 && (
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <div className="shrink-0">
              <SegmentedControl
                aria-label="按结论筛选"
                size="md"
                className="bl-filter-segmented"
                items={segmentedItems}
                value={filter === 'RUNNING' ? null : filter}
                onValueChange={(v) => setFilter(v as FilterMode)}
              />
            </div>
            {counts.running > 0 && (
              <Button
                type="button"
                size="sm"
                tint={filter === 'RUNNING' ? 'var(--info-solid)' : undefined}
                aria-pressed={filter === 'RUNNING'}
                onClick={() => setFilter(filter === 'RUNNING' ? 'ALL' : 'RUNNING')}
              >
                进行中 ({counts.running})
              </Button>
            )}
          </div>

          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
            <SearchField
              size="md"
              value={query}
              onValueChange={setQuery}
              placeholder="搜标题 / SKU / 材质…"
              aria-label="按商品名、SKU 或材质搜索"
              className="bl-search-field"
            />
            {pinnedRuns.length >= 2 && (
              <Button
                type="button"
                size="sm"
                tint={compareOpen ? 'var(--info-fg)' : undefined}
                icon={<Columns3 strokeWidth={1.8} aria-hidden="true" />}
                onClick={() => setCompareOpen((v) => !v)}
              >
                {compareOpen ? '收起对比表' : `对比表 (${pinnedRuns.length})`}
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              loading={demoLoading}
              icon={<FlaskConical strokeWidth={1.8} aria-hidden="true" />}
              onClick={onLoadDemoBatch}
            >
              插入 Mock 演示
            </Button>
          </div>
        </div>
      )}

      {/* Empty State (4-element pattern) */}
      {runs.length === 0 ? (
        <section className="bl-panel px-6 py-16 text-center flex flex-col items-center">
          <ScanSearch
            size={32}
            strokeWidth={1.4}
            aria-hidden="true"
            style={{ color: 'var(--fg-muted)' }}
          />
          <h2 className="mt-4 text-lg font-semibold">还没有商品审计记录</h2>
          <p className="mt-2 text-sm max-w-md leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
            在淘宝、天猫或京东商品页打开 Chrome / Edge 侧边栏扩展一键采集，或直接粘贴拼多多手机端原图截图，5&nbsp;秒核验真实成分、平铺尺码与净价。
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Button
              type="button"
              variant="filled"
              size="lg"
              icon={<Plus strokeWidth={2.1} aria-hidden="true" />}
              onClick={onOpenNewAudit}
            >
              上传或粘贴截图审计
            </Button>
            <Button
              type="button"
              size="lg"
              loading={demoLoading}
              icon={<FlaskConical strokeWidth={1.8} aria-hidden="true" />}
              onClick={onLoadDemoBatch}
            >
              加载 3&nbsp;条离线示例
            </Button>
          </div>
        </section>
      ) : filteredRuns.length === 0 ? (
        <section className="bl-panel px-6 py-12 text-center flex flex-col items-center">
          <FilterX size={26} strokeWidth={1.5} aria-hidden="true" style={{ color: 'var(--fg-muted)' }} />
          <h3 className="mt-3 text-sm font-semibold">当前筛选条件下没有匹配的商品</h3>
          <p className="mt-1 text-xs" style={{ color: 'var(--fg-muted)' }}>
            {query.trim() ? `未找到包含「${query.trim()}」的审计记录。` : '该结论分类下暂无商品。'}
          </p>
          {hasActiveFilter && (
            <div className="mt-4">
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setFilter('ALL');
                  setQuery('');
                }}
              >
                清空筛选条件
              </Button>
            </div>
          )}
        </section>
      ) : (
        /* 5-Second Verdict Ledger */
        <section
          aria-label="商品审计列表"
          className="bl-panel divide-y overflow-hidden"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          {filteredRuns.map((run) => {
            const rep = run.report;
            const running = !isTerminalStatus(run.status);
            const runSlices = run.slices ?? [];
            const firstSlice = runSlices[0];
            const runStages = run.stages ?? [];
            const latestStage = runStages[runStages.length - 1];
            const noDryerAlert = (rep?.laundry_alerts ?? []).find((a) => a.severity === 'warn');
            const matItems = rep?.material_summary.items ?? [];
            const topMat = matItems[0]
              ? matItems
                  .slice(0, 2)
                  .map((m) => {
                    const p = materialPartLabel(m.part);
                    return `${p ? `[${p}]` : ''}${m.name}\u00A0${m.percent}%`;
                  })
                  .join(' / ')
              : rep?.material_summary.upper_material || '';
            const stageCode = rep?.pricing?.quote_stage || run.input.quote_stage;
            const stageText = quoteStageLabel(stageCode, rep?.pricing?.quote_stage_label);
            const stageColors = quoteStageTone(stageCode);
            const skuText = rep?.color_or_sku || rep?.pricing?.selected_sku || run.input.selected_sku || '';
            const memberCount = Object.keys(run.member_reports ?? {}).length;

            return (
              <article
                key={run.id}
                className="ledger-row px-4 sm:px-5 py-4 flex flex-col lg:flex-row lg:items-center gap-3.5 lg:gap-5"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {/* Optional real evidence thumbnail (only when slices exist; zero fake placeholders) */}
                {firstSlice && (
                  <button
                    type="button"
                    onClick={() => onInspect(run)}
                    aria-label={`查看「${rep?.title || run.input.title}」证据切片`}
                    className="hidden sm:block shrink-0 w-14 h-14 rounded-[12px] overflow-hidden border cursor-pointer btn-press"
                    style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-subtle)' }}
                  >
                    <img
                      src={sliceImageURL(run.id, firstSlice.filename)}
                      alt=""
                      width={56}
                      height={56}
                      loading="lazy"
                      data-glisse-backdrop
                      className="w-full h-full object-cover object-top evidence-img"
                    />
                  </button>
                )}

                {/* Left: Verdict stamp + quiet metadata + Title + 1-line rationale */}
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {rep ? (
                      <VerdictStamp verdict={rep.verdict} size="md" />
                    ) : (
                      <StatusPill status={run.status} />
                    )}
                    {stageText && (
                      <span
                        className="text-[11px] font-medium px-2 py-0.5 rounded-full border"
                        style={{
                          backgroundColor: stageColors.bg,
                          borderColor: stageColors.border,
                          color: stageColors.fg,
                        }}
                      >
                        {stageText}
                      </span>
                    )}
                    {skuText && (
                      <span
                        className="text-[11px] px-2 py-0.5 rounded-full truncate max-w-[168px]"
                        style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--fg-primary)' }}
                        title={skuText}
                      >
                        {skuText}
                      </span>
                    )}
                    <span className="text-xs tabular flex items-center flex-wrap gap-x-1.5" style={{ color: 'var(--fg-muted)' }}>
                      <span>{platformLabel(rep?.platform || run.input.platform)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{categoryLabel(rep?.category || run.input.category_hint)}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        给&nbsp;<strong className="font-medium" style={{ color: 'var(--fg-secondary)' }}>{run.profile_name}</strong>
                        {memberCount > 1 ? ` 等 ${memberCount}\u00A0人` : ''}
                      </span>
                      <span aria-hidden="true">·</span>
                      <time dateTime={run.created_at}>{formatTime(run.created_at)}</time>
                    </span>
                  </div>

                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => onInspect(run)}
                      className="text-left text-[15px] font-semibold tracking-[-0.005em] truncate max-w-full hover:underline cursor-pointer block"
                      style={{ color: 'var(--fg-primary)' }}
                      title={rep?.title || run.input.title}
                    >
                      {rep?.title || run.input.title}
                    </button>
                  </div>

                  {rep ? (
                    <>
                      <p className="text-[13px] leading-relaxed line-clamp-2 max-w-[68ch]" style={{ color: 'var(--fg-secondary)' }}>
                        {rep.verdict_reason}
                      </p>
                      <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs tabular pt-0.5" style={{ color: 'var(--fg-muted)' }}>
                        {topMat && <span>成分：{topMat}</span>}
                        {rep.material_summary.fabric_weight_gsm != null && (
                          <span>克重：{rep.material_summary.fabric_weight_gsm}&nbsp;g</span>
                        )}
                        {rep.size_advice.recommended_size && (
                          <span style={{ color: 'var(--fg-primary)' }}>
                            推荐：<strong className="font-semibold">{rep.size_advice.recommended_size}&nbsp;码</strong>
                          </span>
                        )}
                        {rep.return_check.summary && <span>{rep.return_check.summary}</span>}
                        {noDryerAlert && (
                          <span className="inline-flex items-center gap-1 font-medium" style={{ color: 'var(--warn-fg)' }}>
                            <WashingMachine size={12} aria-hidden="true" />
                            {noDryerAlert.title}
                          </span>
                        )}
                      </div>
                    </>
                  ) : running ? (
                    <div className="space-y-1.5 pt-0.5 max-w-md">
                      <div className="text-xs tabular flex flex-wrap items-center gap-2" style={{ color: 'var(--info-fg)' }}>
                        <span>{latestStage?.message || '正在处理…'}</span>
                        {runSlices.length > 0 && (
                          <span style={{ color: 'var(--fg-muted)' }}>· {runSlices.length}&nbsp;张切片</span>
                        )}
                      </div>
                      <Progress
                        value={stageProgressValue(run.status)}
                        max={100}
                        aria-label="审计进度"
                      />
                    </div>
                  ) : (
                    <div className="space-y-0.5">
                      <p className="text-xs break-words" style={{ color: run.status === 'failed' ? 'var(--reject-fg)' : 'var(--fg-muted)' }}>
                        {run.error || '任务未完成'}
                      </p>
                      {run.error_hint && (
                        <p className="text-xs" style={{ color: 'var(--fg-muted)' }}>
                          {run.error_hint}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* Middle: Dual Net-Price Readout (tabular-nums, truth-first) */}
                <div
                  className="flex lg:flex-col items-baseline lg:items-end justify-between gap-1.5 shrink-0 lg:w-48 tabular border-t lg:border-t-0 pt-2.5 lg:pt-0"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  {rep ? (
                    <>
                      <div className="lg:text-right">
                        <div
                          className="text-[11px]"
                          style={{ color: rep.pricing.observed_mismatch ? 'var(--warn-fg)' : 'var(--fg-muted)' }}
                        >
                          {rep.pricing.observed_mismatch ? '平台实测总价 · 有差额' : '单件直买'}
                        </div>
                        <div className="text-[20px] font-semibold tracking-tight leading-tight">
                          {rep.pricing.observed_mismatch && rep.pricing.observed_platform_total_text
                            ? rep.pricing.observed_platform_total_text
                            : rep.pricing.direct_net_price_text}
                        </div>
                      </div>
                      {rep.pricing.bundle_applicable ? (
                        <div className="lg:text-right">
                          <span className="text-xs font-semibold" style={{ color: 'var(--pass-fg)' }}>
                            实篮&nbsp;{rep.pricing.bundle_net_price_text}
                          </span>
                          {rep.pricing.bundle_addon_needed_text && (
                            <span className="ml-1 text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                              (补&nbsp;{rep.pricing.bundle_addon_needed_text})
                            </span>
                          )}
                        </div>
                      ) : rep.pricing.theoretical_bundle_hidden ? (
                        <div className="text-[11px] lg:text-right" style={{ color: 'var(--fg-muted)' }}>
                          有待核实凑单活动（默认收起）
                        </div>
                      ) : (
                        <div className="text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                          无额外凑单价
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="text-xs" style={{ color: 'var(--fg-muted)' }}>
                      {run.duration_ms ? formatDuration(run.duration_ms) : '等待算价…'}
                    </div>
                  )}
                </div>

                {/* Right: Glisse Actions */}
                <div className="flex items-center justify-end gap-1.5 shrink-0">
                  {running ? (
                    <Button
                      type="button"
                      size="sm"
                      destructive
                      icon={<StopCircle strokeWidth={1.9} aria-hidden="true" />}
                      onClick={() => onAbort(run)}
                    >
                      停止
                    </Button>
                  ) : run.status === 'failed' || run.status === 'canceled' ? (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        icon={<RefreshCw strokeWidth={1.9} aria-hidden="true" />}
                        onClick={() => onRetry(run)}
                      >
                        重试
                      </Button>
                      <Button type="button" size="sm" onClick={onOpenSettings}>
                        切模型
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        tint={run.pinned ? 'var(--info-fg)' : undefined}
                        aria-label={run.pinned ? '取消固定对比' : '固定到横向对比表'}
                        aria-pressed={run.pinned}
                        icon={
                          run.pinned ? (
                            <PinOff strokeWidth={1.9} aria-hidden="true" />
                          ) : (
                            <Pin strokeWidth={1.9} aria-hidden="true" />
                          )
                        }
                        onClick={() => onTogglePin(run)}
                      >
                        <span className="hidden sm:inline">{run.pinned ? '已对比' : '对比'}</span>
                      </Button>
                      {(rep?.product_url || run.input.url) && (
                        <a
                          href={rep?.product_url || run.input.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label="打开原商品链接"
                          title="打开原商品链接"
                          className="btn-press w-7 h-7 rounded-full border inline-flex items-center justify-center"
                          style={{
                            borderColor: 'var(--border-default)',
                            backgroundColor: 'var(--lg-field-glass)',
                            color: 'var(--info-fg)',
                          }}
                        >
                          <ExternalLink size={13} strokeWidth={1.9} aria-hidden="true" />
                        </a>
                      )}
                    </>
                  )}
                  <Button type="button" size="sm" onClick={() => onInspect(run)}>
                    <span>详情</span>
                    <ChevronRight size={13} strokeWidth={2} aria-hidden="true" className="-mr-1 opacity-75" />
                  </Button>
                </div>
              </article>
            );
          })}
        </section>
      )}
    </div>
  );
}

function MetricCell({
  label,
  value,
  color,
  dotColor,
  sub,
  active,
  onClick,
  className = '',
}: {
  label: string;
  value: number;
  color?: string;
  dotColor?: string;
  sub?: string;
  active?: boolean;
  onClick?: () => void;
  className?: string;
}) {
  const inner = (
    <>
      <div className="flex items-center justify-between gap-2 text-xs" style={{ color: 'var(--fg-muted)' }}>
        <span className="inline-flex items-center gap-1.5">
          {dotColor && (
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{ backgroundColor: dotColor }}
              aria-hidden="true"
            />
          )}
          <span>{label}</span>
        </span>
        {active && (
          <span
            className="text-[10px] font-medium px-1.5 py-px rounded-full"
            style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--fg-secondary)' }}
          >
            筛选中
          </span>
        )}
      </div>
      <div
        className="mt-1.5 text-[28px] font-semibold tabular tracking-tight leading-none"
        style={{ color: color || 'var(--fg-primary)' }}
      >
        {value}
      </div>
      {sub && (
        <div className="mt-1.5 text-[11px] truncate" style={{ color: 'var(--fg-muted)' }}>
          {sub}
        </div>
      )}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-pressed={active}
        className={`bl-metric-btn text-left px-4 sm:px-5 py-3.5 cursor-pointer w-full ${className}`}
        style={{
          borderColor: 'var(--border-subtle)',
          backgroundColor: active ? 'color-mix(in srgb, var(--bg-subtle) 55%, transparent)' : undefined,
        }}
      >
        {inner}
      </button>
    );
  }

  return (
    <div className={`px-4 sm:px-5 py-3.5 ${className}`} style={{ borderColor: 'var(--border-subtle)' }}>
      {inner}
    </div>
  );
}
