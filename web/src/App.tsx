import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Glass, SegmentedControl, TabBar } from 'glisse';
import {
  Calculator,
  ClipboardList,
  Moon,
  Search,
  SlidersHorizontal,
  Sun,
  UserRound,
  Users,
} from 'lucide-react';
import { api, ApiError, isTerminalStatus, subscribeAuditStream } from './api';
import type { AccountDocument, AuditRun, ModelsPublicView, ProfileDocument } from './types';
import { AuditBoardView } from './components/AuditBoardView';
const AuditDetailDrawer = lazy(() =>
  import('./components/AuditDetailDrawer').then((m) => ({ default: m.AuditDetailDrawer })),
);
import { CaptureBox } from './components/CaptureBox';
import { isHouseholdProfile, isSample } from './shop';
import { ConfirmDialog, GlassSelect, ToastStack, type ToastItem } from './components/Primitives';
const ProfilesView = lazy(() =>
  import('./components/ProfilesView').then((m) => ({ default: m.ProfilesView })),
);
const AccountsPanel = lazy(() =>
  import('./components/AccountsPanel').then((m) => ({ default: m.AccountsPanel })),
);
const BasketView = lazy(() =>
  import('./components/BasketView').then((m) => ({ default: m.BasketView })),
);
const DiscoveryView = lazy(() =>
  import('./components/DiscoveryView').then((m) => ({ default: m.DiscoveryView })),
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView })),
);

type Tab = 'board' | 'discover' | 'basket' | 'profiles' | 'settings';
type ProfileSubTab = 'members' | 'accounts';
type Theme = 'light' | 'dark';

const TOAST_TTL_MS = 4600;

interface ToastTimerEntry {
  timerId: number | null;
  remaining: number;
  startedAt: number;
}

function readInitialTheme(): Theme {
  const saved = localStorage.getItem('buylens_theme');
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function App() {
  const [tab, setTab] = useState<Tab>('board');
  const [profileSubTab, setProfileSubTab] = useState<ProfileSubTab>('members');
  const [theme, setTheme] = useState<Theme>(readInitialTheme);
  const [showSamples, setShowSamples] = useState(false);
  const [loading, setLoading] = useState(true);
  const [bootError, setBootError] = useState('');

  const [profiles, setProfiles] = useState<ProfileDocument[]>([]);
  const [accounts, setAccounts] = useState<AccountDocument[]>([]);
  const [activeProfileId, setActiveProfileId] = useState('me');
  const [models, setModels] = useState<ModelsPublicView | null>(null);
  const [runs, setRuns] = useState<AuditRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);

  const [demoLoading, setDemoLoading] = useState(false);
  const [deleteRunTarget, setDeleteRunTarget] = useState<AuditRun | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const streamsRef = useRef<Map<string, () => void>>(new Map());
  const toastTimersRef = useRef<Map<string, ToastTimerEntry>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const entry = toastTimersRef.current.get(id);
    if (entry?.timerId != null) {
      window.clearTimeout(entry.timerId);
    }
    toastTimersRef.current.delete(id);
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const scheduleToastDismiss = useCallback(
    (id: string, delay: number) => {
      const timerId = window.setTimeout(() => dismissToast(id), delay);
      toastTimersRef.current.set(id, {
        timerId,
        remaining: delay,
        startedAt: Date.now(),
      });
    },
    [dismissToast],
  );

  const handleToastPause = useCallback(
    (id: string, paused: boolean) => {
      const entry = toastTimersRef.current.get(id);
      if (!entry) return;
      if (paused && entry.timerId != null) {
        window.clearTimeout(entry.timerId);
        const elapsed = Date.now() - entry.startedAt;
        toastTimersRef.current.set(id, {
          timerId: null,
          remaining: Math.max(800, entry.remaining - elapsed),
          startedAt: Date.now(),
        });
      } else if (!paused && entry.timerId == null) {
        scheduleToastDismiss(id, entry.remaining);
      }
    },
    [scheduleToastDismiss],
  );

  const pushToast = useCallback(
    (tone: ToastItem['tone'], title: string, detail?: string) => {
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => {
        const dropped = prev.slice(0, Math.max(0, prev.length - 3));
        for (const d of dropped) {
          const entry = toastTimersRef.current.get(d.id);
          if (entry?.timerId != null) window.clearTimeout(entry.timerId);
          toastTimersRef.current.delete(d.id);
        }
        return [...prev.slice(-3), { id, tone, title, detail }];
      });
      scheduleToastDismiss(id, TOAST_TTL_MS);
    },
    [scheduleToastDismiss],
  );

  // Sync theme to <html data-theme> (shared natively with Glisse) and <meta name="theme-color">.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('buylens_theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'dark' ? '#0D0F12' : '#F1F2F4');
    }
  }, [theme]);

  const upsertRun = useCallback((next: AuditRun) => {
    setRuns((prev) => {
      const idx = prev.findIndex((r) => r.id === next.id);
      if (idx === -1) return [next, ...prev];
      const cp = prev.slice();
      cp[idx] = next;
      return cp;
    });
  }, []);

  const ensureStream = useCallback(
    (runId: string) => {
      if (streamsRef.current.has(runId)) return;
      const unsub = subscribeAuditStream(
        runId,
        (updated) => upsertRun(updated),
        () => {
          streamsRef.current.delete(runId);
        },
      );
      streamsRef.current.set(runId, unsub);
    },
    [upsertRun],
  );

  const loadProfiles = useCallback(async () => {
    const res = await api.listProfiles();
    setProfiles(res.profiles);
    const act = res.profiles.find((p) => p.profile.profile_meta.active) ?? res.profiles[0];
    if (act) setActiveProfileId(act.profile.profile_meta.id);
  }, []);

  const loadAccounts = useCallback(async () => {
    const res = await api.listAccounts();
    setAccounts(res.accounts ?? []);
  }, []);

  const selectRun = useCallback((runId: string | null) => {
    setSelectedRunId(runId);
    const nextUrl = new URL(window.location.href);
    if (runId) {
      nextUrl.searchParams.set('run', runId);
    } else {
      nextUrl.searchParams.delete('run');
    }
    window.history.replaceState(null, '', nextUrl.toString());
  }, []);

  const boot = useCallback(async () => {
    setLoading(true);
    setBootError('');
    try {
      await api.bootstrap();
      const [profRes, accRes, modRes, audRes] = await Promise.all([
        api.listProfiles(),
        api.listAccounts().catch(() => ({ accounts: [] as AccountDocument[] })),
        api.getModels(),
        api.listAudits(),
      ]);
      setProfiles(profRes.profiles);
      setAccounts(accRes.accounts ?? []);
      const act = profRes.profiles.find((p) => p.profile.profile_meta.active) ?? profRes.profiles[0];
      if (act) setActiveProfileId(act.profile.profile_meta.id);
      setModels(modRes);
      setRuns(audRes.runs);
      for (const r of audRes.runs) {
        if (!isTerminalStatus(r.status)) {
          ensureStream(r.id);
        }
      }
      // Support ?run=<id> deep-links from Chrome/Edge Side Panel.
      const deepRunId = new URLSearchParams(window.location.search).get('run')?.trim();
      if (deepRunId) {
        const hit = audRes.runs.find((r) => r.id === deepRunId);
        if (hit) {
          setTab('board');
          setSelectedRunId(hit.id);
        } else {
          try {
            const single = await api.getAudit(deepRunId);
            if (single.run) {
              setRuns((prev) =>
                prev.some((x) => x.id === single.run.id) ? prev : [single.run, ...prev],
              );
              setTab('board');
              setSelectedRunId(single.run.id);
              if (!isTerminalStatus(single.run.status)) ensureStream(single.run.id);
            }
          } catch {
            const cleanUrl = new URL(window.location.href);
            cleanUrl.searchParams.delete('run');
            window.history.replaceState(null, '', cleanUrl.toString());
          }
        }
      }
    } catch (err) {
      setBootError(err instanceof ApiError ? err.message : '无法连接本地 BuyLens 服务 (127.0.0.1:7788)');
    } finally {
      setLoading(false);
    }
  }, [ensureStream]);

  useEffect(() => {
    void boot();
    const streams = streamsRef.current;
    const timers = toastTimersRef.current;
    return () => {
      for (const unsub of streams.values()) unsub();
      streams.clear();
      for (const entry of timers.values()) {
        if (entry.timerId != null) window.clearTimeout(entry.timerId);
      }
      timers.clear();
    };
  }, [boot]);

  // Periodically pull new runs sent from Chrome/Edge Side Panel while on board tab.
  useEffect(() => {
    const timer = window.setInterval(async () => {
      if (document.hidden) return;
      try {
        const res = await api.listAudits();
        setRuns((prev) => {
          const seen = new Set(prev.map((x) => x.id));
          let changed = res.runs.length !== prev.length;
          for (const r of res.runs) {
            if (!seen.has(r.id) || prev.find((x) => x.id === r.id)?.updated_at !== r.updated_at) {
              changed = true;
              if (!isTerminalStatus(r.status)) ensureStream(r.id);
            }
          }
          return changed ? res.runs : prev;
        });
      } catch {
        // Silent background refresh
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [ensureStream]);

  // Optimistic active family member switcher.
  const handleActivateProfile = async (nextId: string) => {
    if (nextId === activeProfileId) return;
    const prevId = activeProfileId;
    const prevProfiles = profiles;
    setActiveProfileId(nextId);
    setProfiles((list) =>
      list.map((d) => ({
        ...d,
        profile: {
          ...d.profile,
          profile_meta: { ...d.profile.profile_meta, active: d.profile.profile_meta.id === nextId },
        },
      })),
    );
    try {
      const updated = await api.activateProfile(nextId);
      pushToast('pass', `已切换购买对象：${updated.profile.profile_meta.display_name}`);
    } catch (err) {
      setActiveProfileId(prevId);
      setProfiles(prevProfiles);
      pushToast('reject', err instanceof ApiError ? err.message : '切换成员失败');
    }
  };

  // Optimistic pin-to-compare toggle.
  const handleTogglePin = async (run: AuditRun) => {
    const nextPinned = !run.pinned;
    if (
      nextPinned &&
      runs.filter((r) => r.pinned && r.status === 'completed' && (showSamples || !isSample(r))).length >=
        4
    ) {
      pushToast('warn', '一次可以比四件，先移出一件再加。');
      return;
    }
    upsertRun({ ...run, pinned: nextPinned });
    try {
      const res = await api.patchAudit(run.id, { pinned: nextPinned });
      upsertRun(res.run);
    } catch (err) {
      upsertRun(run);
      pushToast('reject', err instanceof ApiError ? err.message : '更新对比状态失败');
    }
  };

  const handleAbort = async (run: AuditRun) => {
    try {
      const res = await api.abortAudit(run.id);
      upsertRun(res.run);
      pushToast('warn', '已停止查看');
    } catch (err) {
      pushToast('reject', err instanceof ApiError ? err.message : '停止任务失败');
    }
  };

  const handleRetry = async (run: AuditRun, providerOverride?: string) => {
    try {
      const res = await api.reauditFull(run.id, { profileId: run.profile_id, providerOverride });
      upsertRun(res.run);
      ensureStream(res.run.id);
      pushToast('info', '已重新提交商品');
    } catch (err) {
      pushToast('reject', err instanceof ApiError ? err.message : '重试失败');
    }
  };

  const handleDeleteRunConfirmed = async () => {
    if (!deleteRunTarget) return;
    const target = deleteRunTarget;
    setDeleteRunTarget(null);
    if (selectedRunId === target.id) selectRun(null);
    const unsub = streamsRef.current.get(target.id);
    if (unsub) {
      unsub();
      streamsRef.current.delete(target.id);
    }
    try {
      await api.deleteAudit(target.id);
      setRuns((prev) => prev.filter((r) => r.id !== target.id));
      pushToast('info', '已删除商品记录');
    } catch (err) {
      pushToast('reject', err instanceof ApiError ? err.message : '删除失败');
    }
  };

  const handleLoadDemoBatch = async () => {
    setDemoLoading(true);
    try {
      const samples = [
        {
          title: '冬季加厚绵羊毛双褶垂感宽直筒西裤男',
          platform: 'tmall',
          category_hint: 'pants',
          url: 'https://detail.tmall.com/item.htm?id=demo_wool_trap',
          provider_override: 'mock',
          profile_id: activeProfileId,
          source: 'web',
        },
        {
          title: '日系微磨毛垂感双褶宽直筒西裤（粘胶混纺）',
          platform: 'taobao',
          category_hint: 'pants',
          url: 'https://item.taobao.com/item.htm?id=demo_wide_pass',
          provider_override: 'mock',
          profile_id: activeProfileId,
          source: 'web',
        },
        {
          title: '秋冬休闲西裤男（缺图模糊水洗标演示）',
          platform: 'pdd',
          category_hint: 'pants',
          provider_override: 'mock',
          profile_id: activeProfileId,
          source: 'web',
        },
      ];
      for (const s of samples) {
        if (
          runs.some(
            (r) =>
              isSample(r) &&
              r.profile_id === activeProfileId &&
              r.input?.title === s.title &&
              r.status === 'completed',
          )
        )
          continue;
        const { run } = await api.createAuditJSON(
          { ...s, source: 'demo' },
          'demo_' + s.platform + '_' + activeProfileId,
        );
        upsertRun(run);
        ensureStream(run.id);
      }
      pushToast('pass', '已打开示例商品', '可以选两件对比，或打开看购买理由。');
    } catch (err) {
      pushToast('reject', err instanceof ApiError ? err.message : '加载示例失败');
    } finally {
      setDemoLoading(false);
    }
  };

  const activeProfileDoc = profiles.find((p) => p.profile.profile_meta.id === activeProfileId);
  const selectedRun = runs.find((r) => r.id === selectedRunId) ?? null;

  const desktopNavItems = useMemo(
    () => [
      { value: 'board', label: '购物清单' },
      { value: 'discover', label: '帮我找' },
      { value: 'basket', label: '凑单算价' },
      { value: 'profiles', label: '档案账号' },
      { value: 'settings', label: '设置' },
    ],
    [],
  );

  const mobileNavItems = useMemo(
    () => [
      { value: 'board', label: '清单', icon: <ClipboardList strokeWidth={1.8} aria-hidden="true" /> },
      { value: 'discover', label: '找品', icon: <Search strokeWidth={1.8} aria-hidden="true" /> },
      { value: 'basket', label: '凑单', icon: <Calculator strokeWidth={1.8} aria-hidden="true" /> },
      { value: 'profiles', label: '档案', icon: <Users strokeWidth={1.8} aria-hidden="true" /> },
      {
        value: 'settings',
        label: '设置',
        icon: <SlidersHorizontal strokeWidth={1.8} aria-hidden="true" />,
      },
    ],
    [],
  );

  const memberOptions = useMemo(
    () =>
      profiles.map((d) => {
        const meta = d.profile.profile_meta;
        const hh = isHouseholdProfile(meta.id, meta.kind);
        return {
          value: meta.id,
          label: hh ? meta.display_name : `给 ${meta.display_name} 买`,
          sub: hh
            ? '全品类通用 · 免选穿衣人'
            : d.profile.demographics.height_cm || d.profile.demographics.weight_kg
              ? `${d.profile.demographics.height_cm || '—'} cm · ${d.profile.demographics.weight_kg || '—'} kg`
              : '家庭成员',
        };
      }),
    [profiles],
  );

  return (
    <div className="relative min-h-screen flex flex-col">
      {/* Subtle daylight optical wash backdrop carrier for Glisse refraction */}
      <div className="bl-backdrop-wash" data-glisse-backdrop aria-hidden="true" />
      <div className="bl-top-scrim" aria-hidden="true" />

      {/* Floating macOS Tahoe Liquid Glass Header (no double-wrapped glass!) */}
      <header className="sticky top-3 z-30 px-2.5 sm:px-6 pointer-events-none">
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-1.5 sm:gap-2">
          {/* Brand lens pill */}
          <Glass
            variant="regular"
            className="pointer-events-auto h-8 sm:h-9 px-2.5 sm:px-3 rounded-full inline-flex items-center gap-1.5 sm:gap-2 shrink-0"
            translate="no"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 32 32"
              aria-hidden="true"
              className="shrink-0 sm:w-5 sm:h-5"
            >
              <rect width="32" height="32" rx="9" fill="var(--cta-bg)" />
              <circle cx="14.5" cy="14.5" r="6.3" fill="none" stroke="var(--cta-fg)" strokeWidth="2.5" />
              <path
                d="M19.4 19.4L24.8 24.8"
                stroke="var(--pass-solid)"
                strokeWidth="3"
                strokeLinecap="round"
              />
            </svg>
            <span className="font-semibold text-[13px] sm:text-[14px] tracking-tight whitespace-nowrap">
              BuyLens
            </span>
          </Glass>

          {/* Center floating Liquid Glass TabBar (lg+) */}
          <nav aria-label="主导航" className="hidden lg:flex pointer-events-auto">
            <TabBar
              className="bl-nav-tabbar"
              items={desktopNavItems}
              value={tab}
              onValueChange={(v) => setTab(v as Tab)}
            />
          </nav>

          {/* Right controls: active member GlassSelect, circular glass theme button, single filled CTA */}
          <div className="pointer-events-auto flex items-center gap-1.5 sm:gap-2 shrink-0 min-w-0">
            {profiles.length > 0 && (
              <GlassSelect
                id="header-member"
                ariaLabel="切换当前购买对象"
                title="一键切换当前购买对象"
                size="md"
                pill
                align="end"
                menuMinWidth={192}
                icon={<UserRound size={12.5} strokeWidth={1.9} aria-hidden="true" />}
                value={activeProfileId}
                options={memberOptions}
                displayValue={(opt) => {
                  const raw = opt?.label ?? '';
                  const shortName = raw.replace(/^给\s*/, '').replace(/\s*买$/, '') || activeProfileId;
                  const desktopLabel = isHouseholdProfile(activeProfileId)
                    ? shortName
                    : `给 ${shortName} 买`;
                  return (
                    <>
                      <span className="hidden sm:inline">{desktopLabel}</span>
                      <span className="sm:hidden">{shortName}</span>
                    </>
                  );
                }}
                onValueChange={(v) => void handleActivateProfile(v)}
                className="bl-header-member sm:max-w-[172px]"
              />
            )}

            <Button
              type="button"
              size="md"
              className="bl-header-icon"
              onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
              aria-label={theme === 'light' ? '切换深色主题' : '切换浅色主题'}
              title={theme === 'light' ? '切换深色主题' : '切换浅色主题'}
              icon={
                theme === 'light' ? (
                  <Moon key="moon" className="animate-icon-swap" strokeWidth={1.85} aria-hidden="true" />
                ) : (
                  <Sun key="sun" className="animate-icon-swap" strokeWidth={1.85} aria-hidden="true" />
                )
              }
            />
          </div>
        </div>
      </header>

      {/* Main content container (scrolls smoothly under the floating glass header) */}
      <main className="relative z-10 flex-1 w-full max-w-6xl mx-auto px-3 sm:px-6 pt-6 pb-24 lg:pb-10">
        <Suspense fallback={<p role="status">正在打开…</p>}>
          {!loading && !bootError && (
            <CaptureBox
              visible={tab === 'board'}
              member={activeProfileDoc?.profile.profile_meta.display_name || '自己'}
              profileId={activeProfileId}
              offline={models?.slots.vision_extract === 'mock'}
              onShow={() => setTab('board')}
              onCreated={(run) => {
                upsertRun(run);
                ensureStream(run.id);
                selectRun(run.id);
                if (models?.slots.vision_extract === 'mock') setShowSamples(true);
              }}
            />
          )}
          {loading ? (
            <div className="space-y-4">
              <div className="bl-panel h-24 animate-pulse" />
              <div className="bl-panel h-60 animate-pulse" />
            </div>
          ) : bootError ? (
            <div
              role="alert"
              className="rounded-[var(--radius-lg)] border p-8 text-center space-y-3"
              style={{
                backgroundColor: 'var(--reject-bg)',
                borderColor: 'var(--reject-border)',
                color: 'var(--reject-fg)',
              }}
            >
              <h1 className="text-base font-semibold">无法连接到 BuyLens 本地服务</h1>
              <p className="text-xs max-w-md mx-auto">{bootError}</p>
              <div className="pt-1">
                <Button type="button" size="md" onClick={() => void boot()}>
                  重新连接
                </Button>
              </div>
            </div>
          ) : tab === 'board' ? (
            <AuditBoardView
              runs={runs}
              showSamples={showSamples}
              onSamples={setShowSamples}
              onInspect={(r) => selectRun(r.id)}
              onTogglePin={handleTogglePin}
              onAbort={handleAbort}
              onRetry={handleRetry}
            />
          ) : tab === 'discover' ? (
            <DiscoveryView
              profileId={activeProfileId}
              profileName={activeProfileDoc?.profile.profile_meta.display_name || '家里通用'}
              accounts={accounts}
              offline={models?.slots.text_audit === 'mock'}
              onPromoted={(run) => {
                upsertRun(run);
                selectRun(run.id);
              }}
              onToast={pushToast}
            />
          ) : tab === 'basket' ? (
            <BasketView
              runs={runs}
              accounts={accounts}
              showSamples={showSamples}
              onSamples={setShowSamples}
              onGoAccounts={() => {
                setProfileSubTab('accounts');
                setTab('profiles');
              }}
            />
          ) : tab === 'profiles' ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <SegmentedControl
                  className="bl-subtab"
                  value={profileSubTab}
                  onValueChange={(v) => setProfileSubTab(v as ProfileSubTab)}
                  items={[
                    { value: 'members', label: '购买对象' },
                    { value: 'accounts', label: `下单账号 (${accounts.length})` },
                  ]}
                />
              </div>
              {profileSubTab === 'members' ? (
                <ProfilesView
                  profiles={profiles}
                  onReloadProfiles={loadProfiles}
                  onActivateProfile={handleActivateProfile}
                  onToast={pushToast}
                />
              ) : (
                <AccountsPanel
                  accounts={accounts}
                  onReload={loadAccounts}
                  onToast={pushToast}
                />
              )}
            </div>
          ) : (
            <SettingsView
              models={models}
              onDemo={async () => {
                await handleLoadDemoBatch();
                setShowSamples(true);
                setTab('board');
              }}
              demoLoading={demoLoading}
              onModelsUpdated={setModels}
              onToast={pushToast}
            />
          )}
        </Suspense>
      </main>

      {/* Mobile & Tablet Portrait Floating iOS 26 Liquid Glass Bottom TabBar (< lg) */}
      <nav
        aria-label="移动端主导航"
        className="lg:hidden fixed inset-x-0 bl-mobile-dock z-30 flex justify-center px-3 pointer-events-none"
      >
        <div className="pointer-events-auto">
          <TabBar
            className="bl-mobile-tabbar"
            items={mobileNavItems}
            value={tab}
            onValueChange={(v) => setTab(v as Tab)}
          />
        </div>
      </nav>

      {selectedRun && (
        <Suspense fallback={null}>
          <AuditDetailDrawer
            key={selectedRun.id}
            run={selectedRun}
            profiles={profiles}
            accounts={accounts}
            onClose={() => selectRun(null)}
            onRunUpdated={(updated, sub) => {
              upsertRun(updated);
              if (sub) ensureStream(updated.id);
            }}
            onRequestDelete={(r) => setDeleteRunTarget(r)}
            onToast={pushToast}
          />
        </Suspense>
      )}

      <ConfirmDialog
        open={deleteRunTarget !== null}
        title="删除这件商品的记录？"
        description={`将移除「${deleteRunTarget?.report?.title || deleteRunTarget?.input.title || ''}」及其本地证据切片图片，无法撤销。`}
        confirmLabel="删除记录"
        onConfirm={handleDeleteRunConfirmed}
        onCancel={() => setDeleteRunTarget(null)}
      />

      <ToastStack items={toasts} onDismiss={dismissToast} onPauseChange={handleToastPause} />
    </div>
  );
}
