import { useEffect, useRef, useState } from 'react';
import { Button, Glass, Progress } from 'glisse';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  ImagePlus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  StopCircle,
  Tag,
  Trash2,
  Users,
  WashingMachine,
  X,
  XOctagon,
} from 'lucide-react';
import { api, ApiError, isTerminalStatus, sliceImageURL } from '../api';
import type { AuditReport, AuditRun, ImageRole, ProfileDocument, TraceRecord } from '../types';
import {
  GlassSelect,
  StatusPill,
  VerdictStamp,
  categoryLabel,
  formatCents,
  formatDuration,
  formatTime,
  materialPartLabel,
  platformLabel,
  quoteStageLabel,
  quoteStageTone,
  sliceRoleLabel,
  stageProgressValue,
} from './Primitives';

interface SupplementItem {
  file: File;
  role: ImageRole;
}

const ROLE_OPTIONS: Array<{ value: ImageRole; label: string }> = [
  { value: 'tag', label: '洗标/成分' },
  { value: 'size_chart', label: '尺码表' },
  { value: 'promo', label: '优惠/结算' },
  { value: 'region_crop', label: '框选局部' },
  { value: 'detail', label: '通用详情' },
];

const FOCUSABLE_SELECTOR =
  'a[href], button:not(:disabled), textarea:not(:disabled), input:not(:disabled), select:not(:disabled), summary, [tabindex]:not([tabindex="-1"])';

export function AuditDetailDrawer({
  run,
  profiles,
  onClose,
  onRunUpdated,
  onRequestDelete,
  onToast,
}: {
  run: AuditRun | null;
  profiles: ProfileDocument[];
  onClose: () => void;
  onRunUpdated: (run: AuditRun, subscribe?: boolean) => void;
  onRequestDelete: (run: AuditRun) => void;
  onToast: (tone: 'info' | 'pass' | 'warn' | 'reject', title: string, detail?: string) => void;
}) {
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [evalAllLoading, setEvalAllLoading] = useState(false);
  const [viewingProfileId, setViewingProfileId] = useState<string>('');
  const [showTrace, setShowTrace] = useState(false);
  const [traces, setTraces] = useState<TraceRecord[]>([]);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [supplementFiles, setSupplementFiles] = useState<SupplementItem[]>([]);
  const [reextracting, setReextracting] = useState(false);

  const fileRef = useRef<HTMLInputElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!run) return;
    setViewingProfileId(run.profile_id);
    setShowTrace(false);
    setTraces([]);
    setLightboxIdx(null);
    setSupplementFiles([]);
  }, [run?.id]);

  useEffect(() => {
    if (!run) return;
    if (!viewingProfileId) {
      setViewingProfileId(run.profile_id);
    }
  }, [run?.profile_id, viewingProfileId]);

  // Lock body scroll, move focus into drawer, and restore focus to opener on close.
  const isOpen = run !== null;
  useEffect(() => {
    if (!isOpen) return;
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const focusTimer = window.setTimeout(() => closeBtnRef.current?.focus(), 20);
    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = prevOverflow;
      openerRef.current?.focus?.();
    };
  }, [isOpen]);

  // Keyboard: Esc (closes lightbox first), Lightbox ←/→ arrows, Tab focus trap, and Ctrl+V paste.
  useEffect(() => {
    if (!run) return;
    const sliceLen = (run.slices ?? []).length;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (lightboxIdx !== null) {
          e.preventDefault();
          setLightboxIdx(null);
        } else {
          e.preventDefault();
          onClose();
        }
        return;
      }
      if (lightboxIdx !== null) {
        if (e.key === 'ArrowLeft' && lightboxIdx > 0) {
          e.preventDefault();
          setLightboxIdx(lightboxIdx - 1);
        } else if (e.key === 'ArrowRight' && lightboxIdx < sliceLen - 1) {
          e.preventDefault();
          setLightboxIdx(lightboxIdx + 1);
        }
        return;
      }
      if (e.key === 'Tab' && drawerRef.current) {
        const focusables = Array.from(
          drawerRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (!first || !last) return;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    const onPaste = (e: ClipboardEvent) => {
      if (!isTerminalStatus(run.status)) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      const added: SupplementItem[] = [];
      for (const it of Array.from(items)) {
        if (it.type.startsWith('image/')) {
          const f = it.getAsFile();
          if (f) {
            added.push({
              file: new File([f], `supplement_${Date.now()}.png`, { type: f.type || 'image/png' }),
              role: 'tag',
            });
          }
        }
      }
      if (added.length > 0) {
        setSupplementFiles((prev) => [...prev, ...added]);
        onToast('info', `已粘贴 ${added.length}\u00A0张补充截图`, '可调整图片类型后点击「补图重审」合并切片');
      }
    };

    window.addEventListener('keydown', onKey);
    window.addEventListener('paste', onPaste);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('paste', onPaste);
    };
  }, [run, lightboxIdx, onClose, onToast]);

  useEffect(() => {
    if (!run || !showTrace) return;
    api
      .listTraces(run.id, 10)
      .then((res) => setTraces(res.traces ?? []))
      .catch(() => {});
  }, [run?.id, run?.status, showTrace]);

  if (!run) return null;

  // Non-destructive parallel member reports map (backward-compatible with legacy Phase 1 runs).
  const memberReportsMap: Record<string, AuditReport> = { ...(run.member_reports ?? {}) };
  if (run.report && run.profile_id && !memberReportsMap[run.profile_id]) {
    memberReportsMap[run.profile_id] = run.report;
  }
  const activeViewId =
    (viewingProfileId && memberReportsMap[viewingProfileId] ? viewingProfileId : '') ||
    (run.profile_id && memberReportsMap[run.profile_id] ? run.profile_id : '') ||
    run.profile_id;
  const rep = memberReportsMap[activeViewId] ?? run.report;
  const computedMemberCount = Object.keys(memberReportsMap).length;

  const slices = run.slices ?? [];
  const stages = run.stages ?? [];
  const redFlags = rep?.red_flags ?? [];
  const warnings = rep?.warnings ?? [];
  const passes = rep?.passes ?? [];
  const missingFields = rep?.missing_fields ?? [];
  const nextHints = rep?.next_screenshot_hints ?? [];
  const laundryAlerts = rep?.laundry_alerts ?? [];
  const active = !isTerminalStatus(run.status);

  const stageCode = rep?.pricing?.quote_stage || run.input.quote_stage;
  const stageText = quoteStageLabel(stageCode, rep?.pricing?.quote_stage_label);
  const stageColors = quoteStageTone(stageCode);
  const selectedSKU = rep?.color_or_sku || rep?.pricing?.selected_sku || run.input.selected_sku || '';
  const channelEntry = rep?.channel_entry || rep?.pricing?.channel_entry || run.input.channel_entry || '';

  const handleSelectOrComputeMember = async (targetProfileId: string) => {
    if (active) return;
    if (memberReportsMap[targetProfileId]) {
      setViewingProfileId(targetProfileId);
      return;
    }
    if (!run.extracted) return;
    setSwitchingId(targetProfileId);
    try {
      const res = await api.reauditSwitchProfile(run.id, targetProfileId);
      onRunUpdated(res.run, !res.instant);
      setViewingProfileId(targetProfileId);
      onToast(
        'pass',
        `已为「${res.run.profile_name}」追加判定`,
        res.instant ? '保留其他家人结果 · 零 Token 消耗' : '已重新入队抽取',
      );
    } catch (err) {
      onToast('reject', err instanceof ApiError ? err.message : '追加成员判定失败');
    } finally {
      setSwitchingId(null);
    }
  };

  const handleEvaluateAllMembers = async () => {
    if (active || !run.extracted || profiles.length <= 1) return;
    setEvalAllLoading(true);
    try {
      const res = await api.reauditAllMembers(run.id, activeViewId);
      onRunUpdated(res.run, !res.instant);
      onToast('pass', `已完成全部 ${profiles.length}\u00A0位家人并行判定`, '复用同一份证据 · 零 Token 消耗');
    } catch (err) {
      onToast('reject', err instanceof ApiError ? err.message : '全部家人判定失败');
    } finally {
      setEvalAllLoading(false);
    }
  };

  const handleReextract = async (providerOverride?: string) => {
    setReextracting(true);
    try {
      const res = await api.reauditFull(run.id, {
        profileId: activeViewId || run.profile_id,
        providerOverride,
        files: supplementFiles.map((s) => s.file),
        imageRoles: supplementFiles.map((s) => s.role),
      });
      setSupplementFiles([]);
      onRunUpdated(res.run, true);
      onToast('info', '已开始重新审计', '正在实时接收 SSE 阶段进度…');
    } catch (err) {
      onToast('reject', err instanceof ApiError ? err.message : '重审提交失败');
    } finally {
      setReextracting(false);
    }
  };

  const handleAbort = async () => {
    try {
      const res = await api.abortAudit(run.id);
      onRunUpdated(res.run, false);
      onToast('warn', '已停止当前审计');
    } catch (err) {
      onToast('reject', err instanceof ApiError ? err.message : '停止失败');
    }
  };

  const jumpToSlice = (idx: number) => {
    const pos = slices.findIndex((s) => s.index === idx);
    if (pos >= 0) setLightboxIdx(pos);
  };

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end sm:p-3 animate-backdrop"
      style={{ backgroundColor: 'rgba(13, 15, 18, 0.34)', overscrollBehavior: 'contain' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-label="商品审计详情"
        className="bl-drawer-shell animate-drawer w-full max-w-2xl h-full sm:rounded-[22px] flex flex-col overflow-hidden"
      >
        {/* Frosted sticky header bar */}
        <header className="bl-drawer-header px-5 py-4 flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {rep ? <VerdictStamp verdict={rep.verdict} size="md" /> : <StatusPill status={run.status} />}
              {stageText && (
                <span
                  className="text-[11px] px-2 py-0.5 rounded-full border font-medium"
                  style={{
                    backgroundColor: stageColors.bg,
                    borderColor: stageColors.border,
                    color: stageColors.fg,
                  }}
                >
                  {stageText}
                </span>
              )}
              {selectedSKU && (
                <span
                  className="text-[11px] px-2 py-0.5 rounded-full border inline-flex items-center gap-1"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--fg-primary)',
                  }}
                >
                  <Tag size={10.5} aria-hidden="true" />
                  {selectedSKU}
                </span>
              )}
              {rep?.fail_closed_capped && (
                <span
                  className="text-[11px] px-2 py-0.5 rounded-full border font-medium"
                  style={{ backgroundColor: 'var(--warn-bg)', borderColor: 'var(--warn-border)', color: 'var(--warn-fg)' }}
                >
                  Fail-Closed 封顶
                </span>
              )}
            </div>
            <h2 className="mt-2.5 text-[18px] font-semibold tracking-[-0.01em] leading-snug break-words">
              {rep?.title || run.input.title}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular" style={{ color: 'var(--fg-muted)' }}>
              <span>{platformLabel(rep?.platform || run.input.platform)} · {categoryLabel(rep?.category || run.input.category_hint)}</span>
              {channelEntry && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>入口：{channelEntry}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <time dateTime={run.created_at}>{formatTime(run.created_at)}</time>
              {run.duration_ms ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>耗时 {formatDuration(run.duration_ms)}</span>
                </>
              ) : null}
              {run.model_used && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-code text-[11px]">{run.model_used}</span>
                </>
              )}
              {rep && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>核对 {rep.rule_checks_count}&nbsp;条规则</span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {(rep?.product_url || run.input.url) && (
              <a
                href={rep?.product_url || run.input.url}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-press h-7 px-2.5 rounded-full border inline-flex items-center gap-1 text-xs font-medium"
                style={{
                  borderColor: 'var(--info-border)',
                  backgroundColor: 'var(--info-bg)',
                  color: 'var(--info-fg)',
                }}
              >
                <ExternalLink size={12} strokeWidth={2} aria-hidden="true" />
                <span className="hidden sm:inline">去商品页</span>
              </a>
            )}
            <Button
              type="button"
              size="sm"
              onClick={() => onRequestDelete(run)}
              aria-label="删除此条审计记录"
              title="删除记录"
              icon={<Trash2 strokeWidth={1.85} aria-hidden="true" />}
            />
            <Button
              ref={closeBtnRef}
              type="button"
              size="sm"
              onClick={onClose}
              aria-label="关闭详情抽屉"
              title="关闭 (Esc)"
              icon={<X strokeWidth={2} aria-hidden="true" />}
            />
          </div>
        </header>

        {/* Scrollable body — flat hairline sections (zero card-in-card!) */}
        <div
          className="flex-1 overflow-y-auto divide-y bl-thin-scroll"
          style={{ borderColor: 'var(--border-subtle)', overscrollBehavior: 'contain' }}
        >
          {/* Parallel multi-member verdict strip (non-destructive, 0 Token) */}
          <div
            className="px-5 py-3.5 flex flex-col gap-2.5"
            style={{ backgroundColor: 'color-mix(in srgb, var(--bg-subtle) 58%, transparent)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1.5 text-xs font-medium" style={{ color: 'var(--fg-secondary)' }}>
                <Users size={13} aria-hidden="true" />
                <span>家人并行判定（共享证据 · 0&nbsp;Token · 不覆盖他人）</span>
                {computedMemberCount > 1 && (
                  <span className="font-code text-[11px] tabular" style={{ color: 'var(--fg-muted)' }}>
                    {computedMemberCount}/{profiles.length || computedMemberCount}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {!active && run.extracted && profiles.length > 1 && (
                  <Button
                    type="button"
                    size="sm"
                    tint="var(--info-fg)"
                    loading={evalAllLoading}
                    disabled={switchingId !== null}
                    icon={<Users strokeWidth={1.8} aria-hidden="true" />}
                    onClick={handleEvaluateAllMembers}
                  >
                    全部家人判定 (0 Token)
                  </Button>
                )}
                {active ? (
                  <Button
                    type="button"
                    size="sm"
                    destructive
                    icon={<StopCircle strokeWidth={1.9} aria-hidden="true" />}
                    onClick={handleAbort}
                  >
                    停止审计
                  </Button>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    loading={reextracting}
                    icon={<RefreshCw strokeWidth={1.85} aria-hidden="true" />}
                    onClick={() => handleReextract()}
                  >
                    重新抽取
                  </Button>
                )}
              </div>
            </div>

            {profiles.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="切换查看家人判定">
                {profiles.map((d) => {
                  const pid = d.profile.profile_meta.id;
                  const pName = d.profile.profile_meta.display_name;
                  const mRep = memberReportsMap[pid];
                  const isCurrent = pid === activeViewId;
                  const isBusy = switchingId === pid;
                  const verdictColor = mRep
                    ? mRep.verdict === 'PASS'
                      ? 'var(--pass-fg)'
                      : mRep.verdict === 'WARN'
                        ? 'var(--warn-fg)'
                        : 'var(--reject-fg)'
                    : 'var(--fg-muted)';
                  const dotColor = mRep
                    ? mRep.verdict === 'PASS'
                      ? 'var(--pass-solid)'
                      : mRep.verdict === 'WARN'
                        ? 'var(--warn-solid)'
                        : 'var(--reject-solid)'
                    : 'var(--border-strong)';
                  return (
                    <button
                      key={pid}
                      type="button"
                      role="tab"
                      aria-selected={isCurrent}
                      disabled={active || isBusy || (!mRep && !run.extracted)}
                      onClick={() => handleSelectOrComputeMember(pid)}
                      title={`${pName}（${d.profile.demographics.height_cm}cm / ${d.profile.demographics.weight_kg}kg）${mRep ? ` · ${mRep.verdict}` : ' · 点击瞬时追加判定'}`}
                      className="btn-press h-7 px-3 rounded-full border inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer disabled:opacity-50"
                      style={{
                        backgroundColor: isCurrent ? 'var(--bg-surface)' : 'transparent',
                        borderColor: isCurrent ? 'var(--border-strong)' : 'var(--border-subtle)',
                        color: isCurrent ? 'var(--fg-primary)' : 'var(--fg-secondary)',
                        boxShadow: isCurrent ? 'var(--shadow-sm)' : undefined,
                      }}
                    >
                      <span
                        className="w-1.5 h-1.5 rounded-full shrink-0"
                        style={{ backgroundColor: dotColor }}
                        aria-hidden="true"
                      />
                      <span>{mRep ? pName : `+ ${pName}`}</span>
                      {isBusy ? (
                        <span style={{ color: 'var(--fg-muted)' }}>计算中…</span>
                      ) : mRep ? (
                        <span className="font-code text-[10.5px] font-semibold" style={{ color: verdictColor }}>
                          {mRep.verdict}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
                {profiles.length === 1 && (
                  <span className="text-[11px] pl-1" style={{ color: 'var(--fg-muted)' }}>
                    在「家人档案」新增成员后，可一键复用本条证据并行判定
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Live stage rail when active or failed */}
          {(active || run.status === 'failed' || run.status === 'canceled') && (
            <section className="px-5 py-4 space-y-3" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--fg-muted)' }}>
                  执行进度轨迹
                </h3>
                {active && (
                  <span className="text-xs font-code tabular" style={{ color: 'var(--info-fg)' }}>
                    {stageProgressValue(run.status)}%
                  </span>
                )}
              </div>
              {active && <Progress value={stageProgressValue(run.status)} max={100} aria-label="审计进度" />}
              <ol className="space-y-1.5 text-xs tabular">
                {stages.map((st, idx) => (
                  <li key={idx} className="flex items-baseline justify-between gap-3">
                    <span className="inline-flex items-baseline gap-2 min-w-0">
                      <span
                        className="w-1.5 h-1.5 rounded-full shrink-0 self-center"
                        style={{ backgroundColor: idx === stages.length - 1 && active ? 'var(--info-solid)' : 'var(--border-strong)' }}
                        aria-hidden="true"
                      />
                      <span style={{ color: 'var(--fg-primary)' }}>{st.message}</span>
                    </span>
                    <span className="shrink-0 font-code text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                      {st.duration_ms ? formatDuration(st.duration_ms) : ''}
                    </span>
                  </li>
                ))}
              </ol>
              {run.error && (
                <div
                  role="alert"
                  className="rounded-[var(--radius-md)] border px-3.5 py-3 text-xs space-y-1.5"
                  style={{
                    backgroundColor: 'var(--reject-bg)',
                    borderColor: 'var(--reject-border)',
                    color: 'var(--reject-fg)',
                  }}
                >
                  <div className="font-semibold break-words">{run.error}</div>
                  {run.error_hint && <div className="opacity-90 leading-relaxed">{run.error_hint}</div>}
                  <div className="pt-1.5 flex flex-wrap gap-2">
                    <Button type="button" size="sm" onClick={() => handleReextract()}>
                      重试抽取
                    </Button>
                    <Button type="button" size="sm" onClick={() => handleReextract('mock')}>
                      用离线 Mock 演示
                    </Button>
                  </div>
                </div>
              )}
            </section>
          )}

          {rep && (
            <>
              {/* Summary + AI buyer note */}
              <section className="px-5 py-4 space-y-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
                <p className="text-[14.5px] font-medium leading-relaxed max-w-[65ch]">{rep.verdict_reason}</p>
                {(rep.buyer_note || rep.style_match_note) && (
                  <div
                    className="rounded-[var(--radius-md)] px-3.5 py-2.5 text-xs leading-relaxed space-y-1"
                    style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--fg-secondary)' }}
                  >
                    {rep.buyer_note && (
                      <div className="flex items-start gap-2">
                        <Sparkles size={13} className="mt-0.5 shrink-0" style={{ color: 'var(--info-fg)' }} aria-hidden="true" />
                        <span>{rep.buyer_note}</span>
                      </div>
                    )}
                    {rep.style_match_note && (
                      <div className="pl-5" style={{ color: 'var(--fg-muted)' }}>
                        搭配参考：{rep.style_match_note}
                      </div>
                    )}
                  </div>
                )}
              </section>

              {/* Red flags, warnings, missing fields (Fail-Closed) */}
              <section className="px-5 py-4 space-y-3" style={{ borderColor: 'var(--border-subtle)' }}>
                <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--fg-muted)' }}>
                  排雷与规则核验详情
                </h3>
                {redFlags.length > 0 && (
                  <ul className="space-y-2">
                    {redFlags.map((f, i) => (
                      <li
                        key={i}
                        className="rounded-[var(--radius-md)] border px-3.5 py-2.5 text-xs"
                        style={{
                          backgroundColor: 'var(--reject-bg)',
                          borderColor: 'var(--reject-border)',
                          color: 'var(--reject-fg)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-2 font-semibold">
                          <span className="inline-flex items-center gap-1.5">
                            <XOctagon size={13} aria-hidden="true" />
                            {f.title}
                          </span>
                          <span className="font-code text-[10.5px] opacity-75">{f.code}</span>
                        </div>
                        <p className="mt-1 leading-relaxed opacity-95">{f.detail}</p>
                        {f.evidence_slices && f.evidence_slices.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {f.evidence_slices.map((si) => (
                              <button
                                key={si}
                                type="button"
                                onClick={() => jumpToSlice(si)}
                                className="btn-press font-code text-[11px] px-2 py-0.5 rounded-full border cursor-pointer"
                                style={{ borderColor: 'var(--reject-border)' }}
                              >
                                查看证据 #{si}
                              </button>
                            ))}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}

                {warnings.length > 0 && (
                  <ul className="space-y-2">
                    {warnings.map((f, i) => (
                      <li
                        key={i}
                        className="rounded-[var(--radius-md)] border px-3.5 py-2.5 text-xs"
                        style={{
                          backgroundColor: 'var(--warn-bg)',
                          borderColor: 'var(--warn-border)',
                          color: 'var(--warn-fg)',
                        }}
                      >
                        <div className="flex items-center justify-between gap-2 font-semibold">
                          <span className="inline-flex items-center gap-1.5">
                            <AlertTriangle size={13} aria-hidden="true" />
                            {f.title}
                          </span>
                          <span className="font-code text-[10.5px] opacity-75">{f.code}</span>
                        </div>
                        <p className="mt-1 leading-relaxed opacity-95">{f.detail}</p>
                      </li>
                    ))}
                  </ul>
                )}

                {passes.length > 0 && (
                  <ul className="space-y-1.5">
                    {passes.map((f, i) => (
                      <li key={i} className="flex items-start gap-2 text-xs leading-relaxed" style={{ color: 'var(--pass-fg)' }}>
                        <CheckCircle2 size={13.5} className="mt-0.5 shrink-0" aria-hidden="true" />
                        <span>
                          <strong className="font-semibold">{f.title}</strong> — {f.detail}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                {missingFields.length > 0 && (
                  <div
                    className="rounded-[var(--radius-md)] border px-3.5 py-2.5 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--fg-secondary)',
                    }}
                  >
                    <div className="font-medium inline-flex items-center gap-1.5" style={{ color: 'var(--fg-primary)' }}>
                      <ShieldAlert size={13} aria-hidden="true" />
                      待补图核实项（Fail-Closed 拒猜）
                    </div>
                    <ul className="mt-1 list-disc pl-5 space-y-0.5">
                      {missingFields.map((m, i) => (
                        <li key={i}>{m}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>

              {/* Pricing worksheet (truth-first + exact integer cents) */}
              <section className="px-5 py-4 space-y-3" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--fg-muted)' }}>
                    真实净价拆解（整型分精确算术）
                  </h3>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    {stageText && (
                      <span
                        className="px-2 py-0.5 rounded-full border font-medium"
                        style={{
                          backgroundColor: stageColors.bg,
                          borderColor: stageColors.border,
                          color: stageColors.fg,
                        }}
                      >
                        {stageText}
                      </span>
                    )}
                    {selectedSKU && (
                      <span style={{ color: 'var(--fg-muted)' }}>SKU：{selectedSKU}</span>
                    )}
                  </div>
                </div>

                {rep.pricing.observed_platform_total_text && (
                  <div
                    role={rep.pricing.observed_mismatch ? 'alert' : undefined}
                    className="rounded-[var(--radius-md)] border px-3.5 py-2 text-xs tabular flex flex-wrap items-center justify-between gap-2"
                    style={{
                      backgroundColor: rep.pricing.observed_mismatch ? 'var(--warn-bg)' : 'var(--bg-subtle)',
                      borderColor: rep.pricing.observed_mismatch ? 'var(--warn-border)' : 'var(--border-subtle)',
                      color: rep.pricing.observed_mismatch ? 'var(--warn-fg)' : 'var(--fg-secondary)',
                    }}
                  >
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      {rep.pricing.observed_mismatch && <AlertTriangle size={13} className="shrink-0" aria-hidden="true" />}
                      平台页面当场实测总价：
                      <strong className="font-semibold" style={{ color: rep.pricing.observed_mismatch ? 'var(--warn-fg)' : 'var(--fg-primary)' }}>
                        {rep.pricing.observed_platform_total_text}
                      </strong>
                    </span>
                    <span className="font-code text-[11px]">
                      {rep.pricing.observed_mismatch
                        ? `与公式差 ${formatCents(rep.pricing.observed_delta_cents ?? 0)} · 以平台页为准`
                        : '与公式精算一致'}
                    </span>
                  </div>
                )}

                {rep.pricing.store_promo_conflict_note && (
                  <p
                    className="text-xs px-3 py-2 rounded-[var(--radius-sm)] border"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--fg-secondary)',
                    }}
                  >
                    {rep.pricing.store_promo_conflict_note}
                  </p>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                  <div className="space-y-2">
                    <div className="text-xs" style={{ color: 'var(--fg-muted)' }}>
                      单件直接买净价（不凑单）
                    </div>
                    <div className="text-[28px] font-semibold tracking-tight leading-none tabular">
                      {rep.pricing.direct_net_price_text}
                      {rep.pricing.strike_price_text && (
                        <span className="ml-2 text-xs font-normal line-through" style={{ color: 'var(--fg-muted)' }}>
                          原标 {rep.pricing.strike_price_text}
                        </span>
                      )}
                    </div>
                    <ul className="pt-2 space-y-1 text-xs tabular border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                      {(rep.pricing.direct_steps ?? []).map((st, i) => (
                        <li key={i} className="flex justify-between gap-2" style={{ color: 'var(--fg-secondary)' }}>
                          <span className="truncate" title={st.note || st.label}>
                            {st.label}
                          </span>
                          <span className="shrink-0 font-code">
                            {i === 0 ? formatCents(st.result_cents) : formatCents(st.delta_cents)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="space-y-2">
                    <div className="text-xs" style={{ color: 'var(--fg-muted)' }}>
                      {rep.pricing.bundle_applicable
                        ? '真实购物篮凑单净价（含退款凭据）'
                        : '凑单满减参考'}
                    </div>
                    {rep.pricing.bundle_applicable ? (
                      <>
                        <div className="text-[28px] font-semibold tracking-tight leading-none tabular" style={{ color: 'var(--pass-fg)' }}>
                          {rep.pricing.bundle_net_price_text}
                          {rep.pricing.savings_vs_direct_text && (
                            <span className="ml-2 text-xs font-medium">省&nbsp;{rep.pricing.savings_vs_direct_text}</span>
                          )}
                        </div>
                        <p className="font-code text-[11px] leading-relaxed break-words" style={{ color: 'var(--fg-secondary)' }}>
                          {rep.pricing.bundle_formula}
                        </p>
                        <ul className="pt-2 space-y-1 text-xs tabular border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                          {(rep.pricing.bundle_steps ?? []).map((st, i) => (
                            <li key={i} className="flex justify-between gap-2" style={{ color: 'var(--fg-secondary)' }}>
                              <span className="truncate" title={st.note || st.label}>
                                {st.label}
                              </span>
                              <span className="shrink-0 font-code">
                                {i === 0 ? formatCents(st.result_cents) : formatCents(st.delta_cents)}
                              </span>
                            </li>
                          ))}
                        </ul>
                        {rep.pricing.refund_accounting_note && (
                          <p className="text-[11px] leading-relaxed" style={{ color: 'var(--fg-muted)' }}>
                            {rep.pricing.refund_accounting_note}
                          </p>
                        )}
                      </>
                    ) : rep.pricing.theoretical_bundle_hidden ? (
                      <div className="space-y-2">
                        <div className="text-[15px] font-medium tabular pt-1" style={{ color: 'var(--fg-muted)' }}>
                          待核实 · 默认不展示退后省额
                        </div>
                        <details
                          className="bl-disclosure rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
                          style={{
                            backgroundColor: 'var(--bg-subtle)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--fg-secondary)',
                          }}
                        >
                          <summary className="cursor-pointer font-medium select-none flex items-center gap-1.5">
                            <ChevronRight size={13} className="bl-chevron shrink-0 opacity-75" aria-hidden="true" />
                            <span>理论满减试算（缺真实篮子与退款凭据，默认收起）</span>
                          </summary>
                          <div className="mt-2 pt-2 border-t space-y-1.5 tabular" style={{ borderColor: 'var(--border-subtle)' }}>
                            {rep.pricing.theoretical_bundle_text && (
                              <div>
                                理论极限折算：
                                <strong className="font-code">{rep.pricing.theoretical_bundle_text}</strong>
                                {rep.pricing.bundle_addon_needed_text && (
                                  <span className="ml-1.5 text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                                    (需另凑&nbsp;{rep.pricing.bundle_addon_needed_text})
                                  </span>
                                )}
                              </div>
                            )}
                            {rep.pricing.theoretical_bundle_note && (
                              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--fg-muted)' }}>
                                {rep.pricing.theoretical_bundle_note}
                              </p>
                            )}
                            {rep.pricing.bundle_formula && (
                              <p className="font-code text-[11px] break-words">{rep.pricing.bundle_formula}</p>
                            )}
                            {(rep.pricing.bundle_steps ?? []).length > 0 && (
                              <ul className="space-y-1 text-[11px] pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                                {(rep.pricing.bundle_steps ?? []).map((st, i) => (
                                  <li key={i} className="flex justify-between gap-2">
                                    <span className="truncate">{st.label}</span>
                                    <span className="shrink-0 font-code">
                                      {i === 0 ? formatCents(st.result_cents) : formatCents(st.delta_cents)}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            )}
                            {rep.pricing.refund_accounting_note && (
                              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--warn-fg)' }}>
                                {rep.pricing.refund_accounting_note}
                              </p>
                            )}
                          </div>
                        </details>
                      </div>
                    ) : (
                      <>
                        <div className="text-[22px] font-semibold tracking-tight leading-none pt-1 tabular" style={{ color: 'var(--fg-muted)' }}>
                          同直买价
                        </div>
                        <p className="text-xs pt-2 border-t" style={{ borderColor: 'var(--border-subtle)', color: 'var(--fg-muted)' }}>
                          当前未检出可进一步压低单价的跨店满减 / 多件折 / 店铺满额券规则。
                        </p>
                      </>
                    )}
                  </div>
                </div>
              </section>

              {/* Material & composition */}
              <section className="px-5 py-4 space-y-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--fg-muted)' }}>
                    真实材质与面料参数
                  </h3>
                  <span className="text-[11px] font-code" style={{ color: 'var(--fg-muted)' }}>
                    confidence: {rep.material_summary.confidence}
                  </span>
                </div>
                {rep.material_summary.items && rep.material_summary.items.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {rep.material_summary.items.map((it, i) => {
                      const partTxt = materialPartLabel(it.part);
                      return (
                        <span
                          key={i}
                          className="px-2.5 py-1 rounded-[var(--radius-sm)] border text-xs tabular inline-flex items-center gap-1.5"
                          style={{
                            backgroundColor: 'var(--bg-subtle)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          {partTxt && (
                            <span
                              className="text-[10px] font-medium px-1.5 py-px rounded-full"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                color: 'var(--fg-muted)',
                              }}
                            >
                              [{partTxt}]
                            </span>
                          )}
                          <span>{it.name}</span>
                          <strong>{it.percent}%</strong>
                        </span>
                      );
                    })}
                  </div>
                ) : rep.material_summary.upper_material ? (
                  <div className="text-sm">
                    鞋面帮面材质（定性核验）：<strong>{rep.material_summary.upper_material}</strong>
                  </div>
                ) : (
                  <div className="text-xs" style={{ color: 'var(--fg-muted)' }}>
                    暂无成分明细，请在下方补传水洗标照片。
                  </div>
                )}

                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs tabular" style={{ color: 'var(--fg-secondary)' }}>
                  {rep.material_summary.standard_code && (
                    <span>执行标准：<strong className="font-code">{rep.material_summary.standard_code}</strong></span>
                  )}
                  {rep.material_summary.down_type && (
                    <span>绒种：<strong>{rep.material_summary.down_type}</strong></span>
                  )}
                  {rep.material_summary.fabric_weight_gsm != null && (
                    <span>克重：<strong>{rep.material_summary.fabric_weight_gsm}&nbsp;g/m²</strong></span>
                  )}
                  {rep.material_summary.fabric_weight_oz != null && (
                    <span>盎司：<strong>{rep.material_summary.fabric_weight_oz}&nbsp;oz</strong></span>
                  )}
                  {rep.material_summary.down_cluster_pct != null && (
                    <span>绒子含量：<strong>{rep.material_summary.down_cluster_pct}%</strong></span>
                  )}
                  {rep.material_summary.down_fill_weight_g != null && (
                    <span>充绒量：<strong>{rep.material_summary.down_fill_weight_g}&nbsp;g</strong></span>
                  )}
                  {rep.material_summary.sole_thickness_cm != null && (
                    <span>鞋底厚度：<strong>{rep.material_summary.sole_thickness_cm}&nbsp;cm</strong></span>
                  )}
                </div>

                {(rep.material_summary.claimed_high_value ?? []).length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5 text-[11px] tabular">
                    {(rep.material_summary.claimed_high_value ?? []).map((cl, i) => {
                      const ok = cl.status === 'pass';
                      const bad = cl.status === 'concept_addition' || cl.status === 'imitation';
                      const partTxt = materialPartLabel(cl.part_evaluated);
                      const valTxt =
                        cl.actual_pct != null
                          ? `${cl.actual_pct}% / 要求≥${cl.min_required_pct}%`
                          : cl.verified_material_name
                            ? `定性核验：${cl.verified_material_name}`
                            : cl.status === 'ambiguous'
                              ? '表述待明确（如缺绒子含量）'
                              : '待水洗标核实';
                      return (
                        <span
                          key={i}
                          className="px-2.5 py-0.5 rounded-full border font-medium"
                          style={{
                            backgroundColor: ok ? 'var(--pass-bg)' : bad ? 'var(--reject-bg)' : 'var(--warn-bg)',
                            borderColor: ok ? 'var(--pass-border)' : bad ? 'var(--reject-border)' : 'var(--warn-border)',
                            color: ok ? 'var(--pass-fg)' : bad ? 'var(--reject-fg)' : 'var(--warn-fg)',
                          }}
                        >
                          宣称「{cl.display_name}」{partTxt ? `(${partTxt})` : ''}：{valTxt}
                        </span>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* Size advice matrix */}
              <section className="px-5 py-4 space-y-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--fg-muted)' }}>
                    尺码匹配（{rep.profile_display_name}）
                  </h3>
                  {rep.size_advice.recommended_size && (
                    <span
                      className="text-xs font-semibold px-2.5 py-0.5 rounded-full border"
                      style={{
                        backgroundColor: 'var(--pass-bg)',
                        borderColor: 'var(--pass-border)',
                        color: 'var(--pass-fg)',
                      }}
                    >
                      推荐 {rep.size_advice.recommended_size}&nbsp;码
                    </span>
                  )}
                </div>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
                  {rep.size_advice.summary}
                </p>
                {rep.size_advice.evaluated_rows && rep.size_advice.evaluated_rows.length > 0 && (
                  <div
                    className="overflow-x-auto border rounded-[var(--radius-md)]"
                    style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface)' }}
                  >
                    <table className="w-full text-xs text-left border-collapse tabular">
                      <thead>
                        <tr
                          className="border-b"
                          style={{
                            borderColor: 'var(--border-subtle)',
                            backgroundColor: 'color-mix(in srgb, var(--bg-subtle) 65%, transparent)',
                            color: 'var(--fg-secondary)',
                          }}
                        >
                          <th className="py-2 px-3 font-medium">尺码</th>
                          {rep.size_advice.evaluated_rows[0].metrics.map((m) => (
                            <th key={m.key} className="py-2 px-3 font-medium">
                              <div>{m.label}</div>
                              {m.target_min != null && m.target_max != null && (
                                <div className="font-normal text-[10.5px]" style={{ color: 'var(--fg-muted)' }}>
                                  目标 {m.target_min}–{m.target_max}&nbsp;{m.unit}
                                  {m.hard_min != null ? ` (死线≥${m.hard_min})` : ''}
                                </div>
                              )}
                            </th>
                          ))}
                          <th className="py-2 px-3 text-right font-medium">判定</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rep.size_advice.evaluated_rows.map((row) => (
                          <tr
                            key={row.size}
                            className="border-b last:border-b-0"
                            style={{
                              borderColor: 'var(--border-subtle)',
                              backgroundColor: row.recommended ? 'var(--pass-bg)' : undefined,
                            }}
                          >
                            <td className="py-2 px-3 font-semibold">
                              {row.size}
                              {row.recommended && (
                                <span className="ml-1.5 text-[10px] font-semibold" style={{ color: 'var(--pass-fg)' }}>
                                  推荐
                                </span>
                              )}
                            </td>
                            {row.metrics.map((m) => {
                              const col =
                                m.status === 'fail'
                                  ? 'var(--reject-fg)'
                                  : m.status === 'borderline'
                                    ? 'var(--warn-fg)'
                                    : m.status === 'ok'
                                      ? 'var(--pass-fg)'
                                      : 'var(--fg-muted)';
                              return (
                                <td key={m.key} className="py-2 px-3" style={{ color: col }}>
                                  {m.actual != null ? `${m.actual}\u00A0${m.unit}` : '—'}
                                  {m.note && <span className="ml-1 text-[10px] opacity-85">({m.note})</span>}
                                </td>
                              );
                            })}
                            <td className="py-2 px-3 text-right font-medium">
                              {row.status === 'match' ? '达标' : row.status === 'borderline' ? '临界' : '淘汰'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {/* Laundry & return policy */}
              <section className="px-5 py-4 space-y-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
                <h3 className="text-xs font-semibold uppercase tracking-wider flex items-center gap-1.5" style={{ color: 'var(--fg-muted)' }}>
                  <WashingMachine size={13} aria-hidden="true" />
                  洗护预警 &amp; 退换保障
                </h3>
                <div className="text-xs" style={{ color: 'var(--fg-secondary)' }}>
                  售后保障：<strong style={{ color: 'var(--fg-primary)' }}>{rep.return_check.summary || '未识别'}</strong>
                </div>
                <ul className="space-y-1.5">
                  {laundryAlerts.map((a, i) => (
                    <li
                      key={i}
                      className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs leading-relaxed"
                      style={{
                        backgroundColor: a.severity === 'warn' ? 'var(--warn-bg)' : 'var(--bg-subtle)',
                        borderColor: a.severity === 'warn' ? 'var(--warn-border)' : 'var(--border-subtle)',
                        color: a.severity === 'warn' ? 'var(--warn-fg)' : 'var(--fg-secondary)',
                      }}
                    >
                      <strong className="font-semibold">{a.title}</strong>：{a.detail}
                    </li>
                  ))}
                </ul>
              </section>
            </>
          )}

          {/* Evidence image slices & supplemental screenshot re-audit */}
          <section className="px-5 py-4 space-y-3" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--fg-muted)' }}>
                证据切片（<span className="tabular">{slices.length}</span>&nbsp;张）
              </h3>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                multiple
                className="sr-only"
                onChange={(e) => {
                  if (e.target.files?.length) {
                    const added: SupplementItem[] = Array.from(e.target.files).map((file) => ({
                      file,
                      role: 'tag',
                    }));
                    setSupplementFiles((prev) => [...prev, ...added]);
                  }
                  e.target.value = '';
                }}
              />
              {!active && (
                <Button
                  type="button"
                  size="sm"
                  icon={<ImagePlus strokeWidth={1.85} aria-hidden="true" />}
                  onClick={() => fileRef.current?.click()}
                >
                  补传水洗标/尺码截图
                </Button>
              )}
            </div>

            {nextHints.length > 0 && (
              <div
                className="rounded-[var(--radius-md)] border px-3.5 py-2.5 text-xs space-y-1"
                style={{
                  backgroundColor: 'var(--warn-bg)',
                  borderColor: 'var(--warn-border)',
                  color: 'var(--warn-fg)',
                }}
              >
                <div className="font-semibold inline-flex items-center gap-1.5">
                  <Camera size={13} aria-hidden="true" />
                  下一张该截哪里（补图后自动优先保留切片预算）
                </div>
                <ol className="list-decimal pl-5 space-y-0.5 leading-relaxed">
                  {nextHints.map((h, i) => (
                    <li key={i}>{h}</li>
                  ))}
                </ol>
              </div>
            )}

            {((run.image_stats?.skipped_avif ?? 0) > 0 || (run.image_stats?.truncated_slices ?? 0) > 0) && (
              <div className="text-[11px] tabular" style={{ color: 'var(--fg-muted)' }}>
                {(run.image_stats?.skipped_avif ?? 0) > 0 && (
                  <span>已跳过 {run.image_stats.skipped_avif}&nbsp;张 AVIF 原图（建议使用 Side Panel 扩展自动本地转码）。</span>
                )}
                {(run.image_stats?.truncated_slices ?? 0) > 0 && (
                  <span>按优先级（框选→洗标→尺码表→优惠→详情）截断 {run.image_stats.truncated_slices}&nbsp;张低优先级切片。</span>
                )}
              </div>
            )}

            {supplementFiles.length > 0 && (
              <div
                className="rounded-[var(--radius-md)] border px-3.5 py-2.5 space-y-2 text-xs"
                style={{ backgroundColor: 'var(--info-bg)', borderColor: 'var(--info-border)', color: 'var(--info-fg)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">
                    待补充 {supplementFiles.length}&nbsp;张截图（支持直接 Ctrl+V 继续粘贴）
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button type="button" size="sm" onClick={() => setSupplementFiles([])}>
                      清空
                    </Button>
                    <Button
                      type="button"
                      variant="filled"
                      size="sm"
                      loading={reextracting}
                      onClick={() => handleReextract()}
                    >
                      补图重审
                    </Button>
                  </div>
                </div>
                <ul className="space-y-1.5">
                  {supplementFiles.map((item, idx) => (
                    <li key={`${item.file.name}_${idx}`} className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate flex-1" style={{ color: 'var(--fg-primary)' }}>
                        {item.file.name}
                      </span>
                      <GlassSelect
                        ariaLabel={`选择 ${item.file.name} 的图片类型`}
                        size="xs"
                        align="end"
                        menuMinWidth={120}
                        value={item.role}
                        options={ROLE_OPTIONS}
                        onValueChange={(nextRole) => {
                          setSupplementFiles((prev) =>
                            prev.map((x, j) => (j === idx ? { ...x, role: nextRole as ImageRole } : x)),
                          );
                        }}
                      />
                      <button
                        type="button"
                        aria-label={`移除 ${item.file.name}`}
                        onClick={() => setSupplementFiles((prev) => prev.filter((_, j) => j !== idx))}
                        className="btn-press p-1 rounded-full hover:opacity-80 cursor-pointer"
                      >
                        <X size={12} />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {slices.length > 0 ? (
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5">
                {slices.map((sl, pos) => {
                  const rLabel = sliceRoleLabel(sl.role);
                  return (
                    <button
                      key={sl.filename}
                      type="button"
                      onClick={() => setLightboxIdx(pos)}
                      className="btn-press text-left rounded-[12px] border overflow-hidden cursor-pointer group"
                      style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-subtle)' }}
                    >
                      <div className="relative">
                        <img
                          src={sliceImageURL(run.id, sl.filename)}
                          alt={`切片 #${sl.index} (${sl.source_name})`}
                          width={sl.width}
                          height={sl.height}
                          loading="lazy"
                          data-glisse-backdrop
                          className="w-full h-24 object-cover object-top evidence-img"
                        />
                        {rLabel && (
                          <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-black/65 backdrop-blur-sm text-white">
                            {rLabel}
                          </span>
                        )}
                      </div>
                      <div className="px-2 py-1 text-[10px] font-code tabular truncate" style={{ color: 'var(--fg-secondary)' }}>
                        #{sl.index} · {sl.width}×{sl.height}
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs leading-relaxed" style={{ color: 'var(--fg-muted)' }}>
                本次审计未附带图片切片；若缺少水洗标或尺码表，可直接按&nbsp;<kbd className="font-code px-1 py-px rounded border text-[11px]" style={{ borderColor: 'var(--border-default)' }}>Ctrl+V</kbd>&nbsp;粘贴截图后点击「补图重审」。
              </p>
            )}
          </section>

          {/* Progressive disclosure: Trace & Raw JSON */}
          <section className="px-5 py-4" style={{ borderColor: 'var(--border-subtle)' }}>
            <button
              type="button"
              aria-expanded={showTrace}
              onClick={() => setShowTrace((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer"
              style={{ color: 'var(--fg-secondary)' }}
            >
              <ChevronRight
                size={14}
                aria-hidden="true"
                style={{
                  transform: showTrace ? 'rotate(90deg)' : 'rotate(0deg)',
                  transition: 'transform 160ms var(--ease-out-quart)',
                }}
              />
              诊断 Trace 与原始抽取 JSON（按需展开）
            </button>
            {showTrace && (
              <div className="mt-3 space-y-3">
                {traces.map((tr) => (
                  <div
                    key={tr.trace_id}
                    className="rounded-[var(--radius-md)] border p-3 text-xs font-code space-y-1 tabular"
                    style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-subtle)' }}
                  >
                    <div className="flex flex-wrap justify-between gap-2">
                      <span className="font-semibold">{tr.slot} · {tr.provider_id} ({tr.model})</span>
                      <span style={{ color: tr.status === 'ok' ? 'var(--pass-fg)' : 'var(--reject-fg)' }}>
                        {tr.status} · {formatDuration(tr.duration_ms)}
                      </span>
                    </div>
                    <div style={{ color: 'var(--fg-muted)' }}>
                      id={tr.trace_id} · in={tr.input_tokens ?? 0} (cache={tr.cached_tokens ?? 0}) · out={tr.output_tokens ?? 0} · slices={tr.slice_count}
                    </div>
                    {tr.reasoning_preview && (
                      <details className="bl-disclosure pt-1">
                        <summary className="cursor-pointer font-sans inline-flex items-center gap-1" style={{ color: 'var(--fg-secondary)' }}>
                          <ChevronRight size={12} className="bl-chevron" aria-hidden="true" />
                          思考摘要（已截断）
                        </summary>
                        <pre className="mt-1 whitespace-pre-wrap break-words text-[11px] max-h-40 overflow-auto">
                          {tr.reasoning_preview}
                        </pre>
                      </details>
                    )}
                  </div>
                ))}
                {run.extracted && (
                  <pre
                    className="rounded-[var(--radius-md)] border p-3 text-[11px] font-code overflow-x-auto max-h-72"
                    style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-subtle)' }}
                  >
                    {JSON.stringify(run.extracted, null, 2)}
                  </pre>
                )}
              </div>
            )}
          </section>
        </div>
      </aside>

      {/* Evidence lightbox with floating Glisse <Glass variant="clear"> optical controls */}
      {lightboxIdx !== null && slices[lightboxIdx] && (
        <div
          className="fixed inset-0 z-50 flex flex-col items-center justify-center p-4 bg-black/88 animate-backdrop"
          onClick={() => setLightboxIdx(null)}
        >
          <img
            src={sliceImageURL(run.id, slices[lightboxIdx].filename)}
            alt={`切片 #${slices[lightboxIdx].index}`}
            data-glisse-backdrop
            onClick={(e) => e.stopPropagation()}
            className="max-h-[82vh] max-w-full object-contain rounded-[14px] bg-white shadow-2xl"
          />
          <div
            className="mt-4 flex flex-wrap items-center justify-center gap-2"
            onClick={(e) => e.stopPropagation()}
          >
            <Glass
              variant="clear"
              className="px-3.5 py-1.5 rounded-full text-white text-xs font-code tabular"
            >
              #{slices[lightboxIdx].index}
              {sliceRoleLabel(slices[lightboxIdx].role) ? ` [${sliceRoleLabel(slices[lightboxIdx].role)}]` : ''} · {slices[lightboxIdx].width}×{slices[lightboxIdx].height} · y={slices[lightboxIdx].y_start}..{slices[lightboxIdx].y_end}
            </Glass>
            <div className="inline-flex items-center gap-1.5" data-theme="dark">
              <Button
                type="button"
                size="sm"
                disabled={lightboxIdx <= 0}
                aria-label="上一张切片"
                onClick={() => setLightboxIdx((i) => (i !== null && i > 0 ? i - 1 : i))}
                icon={<ChevronLeft strokeWidth={2} aria-hidden="true" />}
              />
              <Button
                type="button"
                size="sm"
                disabled={lightboxIdx >= slices.length - 1}
                aria-label="下一张切片"
                onClick={() => setLightboxIdx((i) => (i !== null && i < slices.length - 1 ? i + 1 : i))}
                icon={<ChevronRight strokeWidth={2} aria-hidden="true" />}
              />
              <Button
                type="button"
                size="sm"
                aria-label="关闭大图预览"
                onClick={() => setLightboxIdx(null)}
                icon={<X strokeWidth={2} aria-hidden="true" />}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
