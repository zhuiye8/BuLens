import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Button, Dialog, Glass, Spinner } from 'glisse';
import { AlertTriangle, Check, CheckCircle2, ChevronDown, Info, Slash, X, XOctagon } from 'lucide-react';
import type { RunStatus, Verdict } from '../types';

export function VerdictStamp({ verdict, size = 'md' }: { verdict: Verdict; size?: 'sm' | 'md' | 'lg' }) {
  const cfg = {
    PASS: {
      label: '可以买',
      short: '可以买',
      bg: 'var(--pass-bg)',
      border: 'var(--pass-border)',
      fg: 'var(--pass-fg)',
      Icon: CheckCircle2,
    },
    WARN: {
      label: '先核实',
      short: '先核实',
      bg: 'var(--warn-bg)',
      border: 'var(--warn-border)',
      fg: 'var(--warn-fg)',
      Icon: AlertTriangle,
    },
    REJECT: {
      label: '不建议买',
      short: '不建议买',
      bg: 'var(--reject-bg)',
      border: 'var(--reject-border)',
      fg: 'var(--reject-fg)',
      Icon: XOctagon,
    },
  }[verdict];

  if (!cfg) return <span>结论待核实</span>;
  const Icon = cfg.Icon;
  const pad =
    size === 'lg'
      ? 'px-3 py-1 text-[13px] gap-1.5'
      : size === 'sm'
        ? 'px-2 py-0.5 text-[11px] gap-1'
        : 'px-2.5 py-0.5 text-xs gap-1.5';

  return (
    <span
      className={`inline-flex items-center font-semibold tracking-wide rounded-full border shrink-0 select-none ${pad}`}
      style={{
        backgroundColor: cfg.bg,
        borderColor: cfg.border,
        color: cfg.fg,
      }}
    >
      <Icon size={size === 'lg' ? 15 : size === 'sm' ? 11 : 12.5} strokeWidth={2.1} aria-hidden="true" />
      <span>{size === 'sm' ? cfg.short : cfg.label}</span>
    </span>
  );
}

export function StatusPill({ status }: { status: RunStatus }) {
  if (status === 'canceled') {
    return (
      <span
        className="inline-flex items-center gap-1 px-2.5 py-0.5 text-xs font-medium rounded-full border shrink-0"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          borderColor: 'var(--border-default)',
          color: 'var(--fg-secondary)',
        }}
      >
        <Slash size={11.5} strokeWidth={1.9} aria-hidden="true" />
        已停止
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span
        className="inline-flex items-center gap-1 px-2.5 py-0.5 text-xs font-medium rounded-full border shrink-0"
        style={{
          backgroundColor: 'var(--reject-bg)',
          borderColor: 'var(--reject-border)',
          color: 'var(--reject-fg)',
        }}
      >
        <XOctagon size={11.5} strokeWidth={1.9} aria-hidden="true" />
        失败
      </span>
    );
  }
  const labelMap: Record<string, string> = {
    queued: '排队中…',
    slicing: '整理截图…',
    extracting: '正在读图…',
    auditing: '核对价格和尺码…',
  };
  return (
    <span
      className="inline-flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-medium rounded-full border shrink-0"
      style={{
        backgroundColor: 'var(--info-bg)',
        borderColor: 'var(--info-border)',
        color: 'var(--info-fg)',
      }}
    >
      <Spinner size="sm" style={{ width: 12, height: 12 }} aria-hidden="true" />
      {labelMap[status] ?? status}
    </span>
  );
}

export function stageProgressValue(status: RunStatus): number {
  switch (status) {
    case 'queued':
      return 14;
    case 'slicing':
      return 38;
    case 'extracting':
      return 68;
    case 'auditing':
      return 90;
    case 'completed':
      return 100;
    default:
      return 0;
  }
}

export interface GlassSelectOption {
  value: string;
  label: string;
  sub?: string;
  disabled?: boolean;
}

/**
 * Custom accessible Liquid Glass Select with keyboard navigation and top-layer options.
 * Automatically portals into the nearest open <dialog> (top-layer safe!) or document.body.
 * Implements WAI-ARIA listbox keyboard navigation: ↑/↓, Home/End, Enter/Space, Esc.
 */
export function GlassSelect({
  id,
  value,
  onValueChange,
  options,
  placeholder = '请选择…',
  displayValue,
  icon,
  ariaLabel,
  title,
  disabled = false,
  size = 'md',
  align = 'start',
  fullWidth = false,
  pill = false,
  menuMinWidth = 176,
  className = '',
}: {
  id?: string;
  value: string;
  onValueChange: (next: string) => void;
  options: GlassSelectOption[];
  placeholder?: string;
  displayValue?: (opt: GlassSelectOption | undefined) => ReactNode;
  icon?: ReactNode;
  ariaLabel?: string;
  title?: string;
  disabled?: boolean;
  size?: 'xs' | 'sm' | 'md';
  align?: 'start' | 'end';
  fullWidth?: boolean;
  pill?: boolean;
  menuMinWidth?: number;
  className?: string;
}) {
  const listboxId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});

  const selectedOption = options.find((o) => o.value === value);

  const firstEnabledIndex = useCallback(
    (start = 0, step: 1 | -1 = 1) => {
      const len = options.length;
      if (len === 0) return -1;
      for (let i = 0; i < len; i++) {
        const idx = (start + i * step + len) % len;
        if (!options[idx]?.disabled) return idx;
      }
      return -1;
    },
    [options],
  );

  const updatePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const estimatedHeight = Math.min(options.length * 40 + 16, 280);
    const spaceBelow = vh - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUp = spaceBelow < Math.min(estimatedHeight, 160) && spaceAbove > spaceBelow;
    const width = Math.min(Math.max(rect.width, menuMinWidth), vw - 24);
    let left = align === 'end' ? rect.right - width : rect.left;
    left = Math.max(12, Math.min(left, vw - width - 12));
    const maxHeight = Math.max(120, Math.min(280, (openUp ? spaceAbove : spaceBelow) - 8));

    setMenuStyle({
      position: 'fixed',
      left: `${Math.round(left)}px`,
      width: `${Math.round(width)}px`,
      maxHeight: `${Math.round(maxHeight)}px`,
      ...(openUp
        ? { top: 'auto', bottom: `${Math.round(vh - rect.top + 6)}px` }
        : { top: `${Math.round(rect.bottom + 6)}px`, bottom: 'auto' }),
      transformOrigin: `${openUp ? 'bottom' : 'top'} ${align === 'end' ? 'right' : 'left'}`,
      zIndex: 9999,
    });
  }, [align, menuMinWidth, options.length]);

  const openMenu = useCallback(() => {
    if (disabled || options.length === 0) return;
    const curIdx = options.findIndex((o) => o.value === value && !o.disabled);
    setActiveIndex(curIdx >= 0 ? curIdx : firstEnabledIndex(0, 1));
    updatePosition();
    setOpen(true);
  }, [disabled, firstEnabledIndex, options, updatePosition, value]);

  const closeMenu = useCallback((returnFocus = false) => {
    setOpen(false);
    if (returnFocus) {
      requestAnimationFrame(() => triggerRef.current?.focus());
    }
  }, []);

  // Promote listbox into browser Top Layer via Popover API (floats cleanly above open <dialog> modals).
  useLayoutEffect(() => {
    if (!open) return;
    const el = listRef.current;
    if (el && typeof el.showPopover === 'function') {
      if (!el.hasAttribute('popover')) {
        el.setAttribute('popover', 'manual');
      }
      try {
        if (!el.matches(':popover-open')) {
          el.showPopover();
        }
      } catch {
        el.removeAttribute('popover');
      }
    }
    updatePosition();
    return () => {
      if (el && el.hasAttribute('popover') && typeof el.hidePopover === 'function') {
        try {
          if (el.matches(':popover-open')) {
            el.hidePopover();
          }
        } catch {
          // Element already detached or hidden
        }
      }
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if (
        (triggerRef.current &&
          (path.includes(triggerRef.current) || triggerRef.current.contains(e.target as Node))) ||
        (listRef.current &&
          (path.includes(listRef.current) || listRef.current.contains(e.target as Node)))
      ) {
        return;
      }
      closeMenu(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMenu(true);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => firstEnabledIndex(prev < 0 ? 0 : prev + 1, 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => firstEnabledIndex(prev < 0 ? options.length - 1 : prev - 1, -1));
      } else if (e.key === 'Home') {
        e.preventDefault();
        setActiveIndex(firstEnabledIndex(0, 1));
      } else if (e.key === 'End') {
        e.preventDefault();
        setActiveIndex(firstEnabledIndex(options.length - 1, -1));
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setActiveIndex((prev) => {
          const hit = options[prev];
          if (hit && !hit.disabled) {
            onValueChange(hit.value);
            closeMenu(true);
          }
          return prev;
        });
      } else if (e.key === 'Tab') {
        closeMenu(false);
      }
    };
    const onScrollOrResize = () => updatePosition();
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onScrollOrResize);
    window.addEventListener('scroll', onScrollOrResize, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize, true);
    };
  }, [closeMenu, firstEnabledIndex, onValueChange, open, options, updatePosition]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-opt-idx="${activeIndex}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const onTriggerKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (open) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openMenu();
    }
  };

  const sizeClass =
    size === 'xs'
      ? 'h-[26px] px-2 text-[11px] gap-1'
      : size === 'sm'
        ? 'h-7 px-2.5 text-xs gap-1.5'
        : 'h-8 px-3 text-[13px] gap-1.5';

  const radiusClass = pill ? 'rounded-full' : size === 'xs' ? 'rounded-[8px]' : 'rounded-[11px]';

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        title={title}
        disabled={disabled}
        onClick={() => (open ? closeMenu(false) : openMenu())}
        onKeyDown={onTriggerKeyDown}
        className={`bl-select-trigger inline-flex items-center justify-between font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed min-w-0 ${sizeClass} ${radiusClass} ${fullWidth ? 'w-full' : ''} ${className}`}
      >
        <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
          {icon && <span className="shrink-0 opacity-75 inline-flex">{icon}</span>}
          <span className="truncate">
            {displayValue ? displayValue(selectedOption) : (selectedOption?.label ?? placeholder)}
          </span>
        </span>
        <ChevronDown
          size={size === 'xs' ? 11 : 13}
          strokeWidth={2}
          aria-hidden="true"
          className="shrink-0 opacity-65"
          style={{
            transform: open ? 'rotate(180deg)' : 'rotate(0deg)',
            transition: 'transform 160ms var(--ease-out-quart)',
          }}
        />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={listRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel || title || placeholder}
            style={menuStyle}
            className="bl-popover-surface p-1.5 overflow-y-auto overscroll-contain"
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isHighlighted = idx === activeIndex;
              return (
                <button
                  key={`${opt.value}_${idx}`}
                  type="button"
                  role="option"
                  data-opt-idx={idx}
                  aria-selected={isSelected}
                  aria-disabled={opt.disabled || undefined}
                  disabled={opt.disabled}
                  onMouseEnter={() => {
                    if (!opt.disabled) setActiveIndex(idx);
                  }}
                  onClick={(ev) => {
                    ev.stopPropagation();
                    if (opt.disabled) return;
                    onValueChange(opt.value);
                    closeMenu(true);
                  }}
                  className="bl-option-row w-full text-left px-2.5 py-1.5 rounded-[10px] flex items-center justify-between gap-2 text-xs cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                  style={{
                    backgroundColor: isHighlighted ? 'var(--lg-selection)' : 'transparent',
                    color: 'var(--fg-primary)',
                    fontWeight: isSelected ? 600 : 400,
                  }}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{opt.label}</span>
                    {opt.sub && (
                      <span
                        className="block text-[10.5px] truncate"
                        style={{ color: 'var(--fg-muted)' }}
                      >
                        {opt.sub}
                      </span>
                    )}
                  </span>
                  <Check
                    size={13}
                    strokeWidth={2.2}
                    aria-hidden="true"
                    className="shrink-0"
                    style={{
                      opacity: isSelected ? 1 : 0,
                      color: 'var(--fg-primary)',
                    }}
                  />
                </button>
              );
            })}
          </div>,
          triggerRef.current?.closest('dialog') ?? document.body,
        )}
    </>
  );
}

export function platformLabel(platform?: string): string {
  switch ((platform || '').toLowerCase()) {
    case 'taobao':
      return '淘宝';
    case 'tmall':
      return '天猫';
    case 'jd':
      return '京东';
    case 'pdd':
      return '拼多多';
    default:
      return '通用';
  }
}

export function categoryLabel(category?: string): string {
  switch ((category || '').toLowerCase()) {
    case 'pants':
      return '裤装';
    case 'tops_midlayer':
      return '上衣/中层';
    case 'shoes':
      return '鞋履';
    case 'outerwear':
      return '外套/羽绒';
    case 'food':
      return '食品';
    case 'home':
      return '家居';
    default:
      return category || '其他';
  }
}

export function quoteStageLabel(stage?: string, serverLabel?: string): string {
  if (serverLabel && serverLabel.trim() && serverLabel !== '阶段未标注') {
    return serverLabel;
  }
  switch ((stage || '').toLowerCase()) {
    case 'detail_display':
      return '详情展示价';
    case 'promo_popup':
      return '优惠明细弹窗';
    case 'cart_subtotal':
      return '购物车勾选小计';
    case 'checkout_preview':
      return '结算待付预览';
    case 'paid_actual':
      return '订单实付';
    default:
      return '';
  }
}

export function quoteStageTone(stage?: string): { bg: string; border: string; fg: string } {
  switch ((stage || '').toLowerCase()) {
    case 'checkout_preview':
    case 'paid_actual':
      return { bg: 'var(--pass-bg)', border: 'var(--pass-border)', fg: 'var(--pass-fg)' };
    case 'cart_subtotal':
    case 'promo_popup':
      return { bg: 'var(--info-bg)', border: 'var(--info-border)', fg: 'var(--info-fg)' };
    default:
      return { bg: 'var(--bg-subtle)', border: 'var(--border-subtle)', fg: 'var(--fg-secondary)' };
  }
}

export function materialPartLabel(part?: string): string {
  switch ((part || '').toLowerCase()) {
    case 'shell':
      return '面料';
    case 'lining':
      return '里料';
    case 'filling':
      return '填充';
    case 'trim':
      return '辅料';
    case 'upper':
      return '鞋面';
    default:
      return '';
  }
}

export function sliceRoleLabel(role?: string): string {
  switch ((role || '').toLowerCase()) {
    case 'region_crop':
      return '框选';
    case 'tag':
      return '洗标';
    case 'size_chart':
      return '尺码表';
    case 'promo':
      return '优惠';
    case 'visible_tab':
      return '可见屏';
    case 'detail':
      return '详情';
    default:
      return '';
  }
}

export function formatCents(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const y = Math.floor(abs / 100);
  const r = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}¥${y}.${r}`;
}

export function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const diffMs = Date.now() - d.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin}\u00A0分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}\u00A0小时前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}\u00A0天前`;
  // Switch to absolute date past 7 days (ui-craft §8).
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return '—';
  if (ms < 1000) return `${ms}\u00A0ms`;
  return `${(ms / 1000).toFixed(1)}\u00A0s`;
}

export interface ToastItem {
  id: string;
  tone: 'info' | 'pass' | 'warn' | 'reject';
  title: string;
  detail?: string;
}

/**
 * Floating Liquid Glass Toast Stack with hover & keyboard focus countdown pause (Apple HIG).
 */
export function ToastStack({
  items,
  onDismiss,
  onPauseChange,
}: {
  items: ToastItem[];
  onDismiss: (id: string) => void;
  onPauseChange?: (id: string, paused: boolean) => void;
}) {
  if (items.length === 0) return null;
  const toneMeta = {
    info: { iconColor: 'var(--info-solid)', Icon: Info },
    pass: { iconColor: 'var(--pass-solid)', Icon: CheckCircle2 },
    warn: { iconColor: 'var(--warn-solid)', Icon: AlertTriangle },
    reject: { iconColor: 'var(--reject-solid)', Icon: XOctagon },
  };

  return (
    <div
      aria-live="polite"
      className="fixed bottom-20 md:bottom-5 right-4 z-50 flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none"
    >
      {items.map((t) => {
        const { iconColor, Icon } = toneMeta[t.tone];
        return (
          <Glass
            key={t.id}
            variant="regular"
            role={t.tone === 'reject' ? 'alert' : 'status'}
            onMouseEnter={() => onPauseChange?.(t.id, true)}
            onMouseLeave={() => onPauseChange?.(t.id, false)}
            onFocus={() => onPauseChange?.(t.id, true)}
            onBlur={() => onPauseChange?.(t.id, false)}
            className="pointer-events-auto animate-toast flex items-start gap-2.5 px-3.5 py-2.5 rounded-[18px] text-[13px]"
            style={{
              boxShadow: 'var(--shadow-md)',
            }}
          >
            <Icon
              size={16}
              strokeWidth={2}
              aria-hidden="true"
              className="mt-0.5 shrink-0"
              style={{ color: iconColor }}
            />
            <div className="min-w-0 flex-1">
              <div className="font-medium leading-snug" style={{ color: 'var(--fg-primary)' }}>
                {t.title}
              </div>
              {t.detail && (
                <div
                  className="text-xs mt-0.5 leading-relaxed break-words"
                  style={{ color: 'var(--fg-secondary)' }}
                >
                  {t.detail}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              aria-label="关闭通知"
              className="btn-press p-1 rounded-full shrink-0 cursor-pointer opacity-65 hover:opacity-100"
              style={{ color: 'var(--fg-secondary)' }}
            >
              <X size={13} />
            </button>
          </Glass>
        );
      })}
    </div>
  );
}

/**
 * macOS Tahoe Liquid Glass Alert Dialog powered by Glisse <Dialog>.
 * Cancel button receives safe initial focus so destructive actions are never triggered accidentally.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  danger = true,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => cancelRef.current?.focus(), 40);
    return () => window.clearTimeout(t);
  }, [open]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
      dismissible={!danger}
      title={title}
      description={description}
      className="bl-confirm-dialog"
      actions={
        <>
          <Button ref={cancelRef} type="button" size="md" onClick={onCancel}>
            取消
          </Button>
          <Button
            type="button"
            size="md"
            variant={danger ? 'glass' : 'filled'}
            destructive={danger}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      }
    />
  );
}
