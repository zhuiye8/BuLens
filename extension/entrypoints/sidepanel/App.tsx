import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Crop,
  ExternalLink,
  KeyRound,
  Loader2,
  RefreshCw,
  Send,
  ShieldCheck,
  StopCircle,
  Trash2,
  Users,
  WashingMachine,
  XOctagon,
} from 'lucide-react';
import { browser } from 'wxt/browser';
import {
  collectReadOnlyProductDOM,
  startRegionCropOverlay,
  type CandidateImage,
  type CaptureImageRole,
  type CropRectResult,
  type QuoteStage,
  type ScrapedPageData,
} from '../../utils/collector';

interface ProfileItem {
  profile: {
    profile_meta: { id: string; display_name: string; active: boolean };
  };
}

interface StagedCrop {
  id: string;
  name: string;
  role: CaptureImageRole;
  label: string;
  dataBase64: string;
}

interface InlineAuditReport {
  verdict: 'PASS' | 'WARN' | 'REJECT';
  verdict_reason: string;
  profile_id: string;
  profile_display_name: string;
  title: string;
  color_or_sku?: string;
  red_flags?: Array<{ code: string; title: string }>;
  warnings?: Array<{ code: string; title: string }>;
  next_screenshot_hints?: string[];
  material_summary?: {
    items?: Array<{ name: string; percent: number; part?: string }>;
    upper_material?: string;
    down_cluster_pct?: number | null;
    down_fill_weight_g?: number | null;
  };
  size_advice?: {
    recommended_size?: string;
    status: string;
    summary: string;
  };
  pricing?: {
    quote_stage_label: string;
    direct_net_price_text: string;
    observed_platform_total_text?: string;
    observed_mismatch?: boolean;
    bundle_applicable?: boolean;
    bundle_net_price_text?: string;
    theoretical_bundle_hidden?: boolean;
    theoretical_bundle_note?: string;
  };
  laundry_alerts?: Array<{ severity: string; title: string }>;
}

interface InlineRun {
  id: string;
  status: string;
  profile_id: string;
  profile_name: string;
  error?: string;
  error_hint?: string;
  slices?: Array<{ index: number; filename: string; role?: string }>;
  stages?: Array<{ stage: string; message: string }>;
  report?: InlineAuditReport;
  member_reports?: Record<string, InlineAuditReport>;
}

const DEFAULT_SERVER = 'http://127.0.0.1:7788';

const STAGE_LABEL: Record<QuoteStage, string> = {
  detail_display: '详情展示价',
  promo_popup: '优惠明细弹窗',
  cart_subtotal: '购物车小计',
  checkout_preview: '结算待付预览',
  paid_actual: '订单实付',
  unknown: '阶段未标注',
};

const PLAT_LABEL: Record<string, string> = {
  taobao: '淘宝',
  tmall: '天猫',
  jd: '京东',
  pdd: '拼多多',
  generic: '通用网页',
};

function isTerminal(status: string): boolean {
  return status === 'completed' || status === 'failed' || status === 'canceled';
}

async function cropDataUrl(dataUrl: string, rect: CropRectResult, preferPng: boolean): Promise<string> {
  const resp = await fetch(dataUrl);
  const blob = await resp.blob();
  const bitmap = await createImageBitmap(blob);
  const sx = Math.max(0, Math.round(rect.x * rect.dpr));
  const sy = Math.max(0, Math.round(rect.y * rect.dpr));
  const sw = Math.min(bitmap.width - sx, Math.round(rect.width * rect.dpr));
  const sh = Math.min(bitmap.height - sy, Math.round(rect.height * rect.dpr));
  if (sw <= 8 || sh <= 8) {
    bitmap.close();
    throw new Error('框选区域过小');
  }
  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new Error('无法创建裁剪画布');
  }
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, sw, sh);
  ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
  bitmap.close();
  return canvas.toDataURL(preferPng ? 'image/png' : 'image/jpeg', preferPng ? undefined : 0.92);
}

export function App() {
  const [serverUrl, setServerUrl] = useState(DEFAULT_SERVER);
  const [token, setToken] = useState('');
  const [showAuth, setShowAuth] = useState(false);

  const [connected, setConnected] = useState(false);
  const [profiles, setProfiles] = useState<ProfileItem[]>([]);
  const [selectedProfile, setSelectedProfile] = useState('me');
  const [page, setPage] = useState<ScrapedPageData | null>(null);
  const [pooledCandidates, setPooledCandidates] = useState<CandidateImage[]>([]);
  const [stagedCrops, setStagedCrops] = useState<StagedCrop[]>([]);
  const [includeDetailImages, setIncludeDetailImages] = useState(true);
  const [includeScreenshot, setIncludeScreenshot] = useState(true);
  const [cropping, setCropping] = useState(false);
  const [busy, setBusy] = useState(false);

  const [currentRun, setCurrentRun] = useState<InlineRun | null>(null);
  const [viewMemberId, setViewMemberId] = useState<string>('me');
  const [feedback, setFeedback] = useState<{ tone: 'info' | 'pass' | 'warn' | 'reject'; text: string } | null>(null);

  const tabRunsRef = useRef<Map<string, string>>(new Map());
  const sseRef = useRef<EventSource | null>(null);

  const closeStream = useCallback(() => {
    if (sseRef.current) {
      sseRef.current.close();
      sseRef.current = null;
    }
  }, []);

  const subscribeRun = useCallback(
    (srv: string, tok: string, runId: string) => {
      closeStream();
      const base = srv.replace(/\/+$/, '');
      const url = `${base}/api/audits/${encodeURIComponent(runId)}/stream?token=${encodeURIComponent(tok)}`;
      const es = new EventSource(url);
      sseRef.current = es;
      const onEv = (ev: MessageEvent) => {
        try {
          const parsed = JSON.parse(ev.data) as { run?: InlineRun };
          if (parsed.run) {
            setCurrentRun(parsed.run);
            if (parsed.run.profile_id) setViewMemberId(parsed.run.profile_id);
            if (isTerminal(parsed.run.status)) {
              es.close();
              if (sseRef.current === es) sseRef.current = null;
            }
          }
        } catch {
          // ignore malformed event
        }
      };
      for (const t of ['snapshot', 'stage', 'completed', 'failed', 'canceled']) {
        es.addEventListener(t, onEv as EventListener);
      }
      es.onerror = () => {
        if (es.readyState === EventSource.CLOSED && sseRef.current === es) {
          sseRef.current = null;
        }
      };
    },
    [closeStream],
  );

  const probeServer = useCallback(async (srv: string, tok: string) => {
    const clean = srv.replace(/\/+$/, '');
    try {
      const h = await fetch(`${clean}/api/health`);
      if (!h.ok) throw new Error('offline');
      setConnected(true);
      if (tok) {
        const pr = await fetch(`${clean}/api/profiles`, {
          headers: { 'X-BuyLens-Token': tok },
        });
        if (pr.ok) {
          const data = (await pr.json()) as { profiles: ProfileItem[] };
          setProfiles(data.profiles ?? []);
          const act = data.profiles.find((x) => x.profile.profile_meta.active) ?? data.profiles[0];
          if (act) {
            setSelectedProfile(act.profile.profile_meta.id);
            setViewMemberId(act.profile.profile_meta.id);
          }
        }
      }
    } catch {
      setConnected(false);
    }
  }, []);

  const readActiveTabFresh = useCallback(async (mergePool: boolean): Promise<ScrapedPageData | null> => {
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !tab.url?.startsWith('http')) {
        setPage(null);
        return null;
      }
      const results = await browser.scripting.executeScript({
        target: { tabId: tab.id },
        func: collectReadOnlyProductDOM,
      });
      const fresh = (results?.[0]?.result as ScrapedPageData) ?? null;
      if (fresh) {
        setPage((prev) => {
          const sameUrl = prev && prev.url === fresh.url;
          if (!sameUrl || !mergePool) {
            setPooledCandidates(fresh.candidates);
            if (!sameUrl) setStagedCrops([]);
          } else {
            setPooledCandidates((old) => {
              const map = new Map<string, CandidateImage>();
              for (const c of [...fresh.candidates, ...old]) {
                if (!map.has(c.url)) map.set(c.url, c);
              }
              return Array.from(map.values()).slice(0, 14);
            });
          }
          return fresh;
        });
      }
      return fresh;
    } catch {
      setPage(null);
      return null;
    }
  }, []);

  useEffect(() => {
    void (async () => {
      const res = await browser.storage.local.get(['buylens_server', 'buylens_token']);
      const srv = (res.buylens_server as string) || DEFAULT_SERVER;
      const tok = (res.buylens_token as string) || '';
      setServerUrl(srv);
      setToken(tok);
      if (!tok) setShowAuth(true);
      await probeServer(srv, tok);
      await readActiveTabFresh(false);
    })();

    const onActivated = () => {
      void (async () => {
        const fresh = await readActiveTabFresh(false);
        if (fresh?.url) {
          const existingRunId = tabRunsRef.current.get(fresh.url);
          if (!existingRunId) {
            closeStream();
            setCurrentRun(null);
          } else {
            const st = await browser.storage.local.get(['buylens_server', 'buylens_token']);
            const srv = ((st.buylens_server as string) || DEFAULT_SERVER).replace(/\/+$/, '');
            const tok = (st.buylens_token as string) || '';
            try {
              const r = await fetch(`${srv}/api/audits/${encodeURIComponent(existingRunId)}`, {
                headers: tok ? { 'X-BuyLens-Token': tok } : {},
              });
              if (r.ok) {
                const d = (await r.json()) as { run: InlineRun };
                setCurrentRun(d.run);
                if (!isTerminal(d.run.status) && tok) subscribeRun(srv, tok, d.run.id);
              }
            } catch {
              // ignore
            }
          }
        }
      })();
    };
    browser.tabs.onActivated.addListener(onActivated);
    return () => {
      browser.tabs.onActivated.removeListener(onActivated);
      closeStream();
    };
  }, [probeServer, readActiveTabFresh, closeStream, subscribeRun]);

  const saveConfig = async () => {
    const clean = serverUrl.trim().replace(/\/+$/, '') || DEFAULT_SERVER;
    const tok = token.trim();
    await browser.storage.local.set({ buylens_server: clean, buylens_token: tok });
    setServerUrl(clean);
    setToken(tok);
    setShowAuth(false);
    await probeServer(clean, tok);
    setFeedback({ tone: 'pass', text: '已保存本地连接配置' });
  };

  const handleRegionCrop = async (role: CaptureImageRole, label: string) => {
    setCropping(true);
    setFeedback({ tone: 'info', text: `请在左侧商品页拖动框选「${label}」（按 Esc 取消）…` });
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !tab.url?.startsWith('http')) {
        throw new Error('当前标签页不支持框选截图');
      }
      const res = await browser.scripting.executeScript({
        target: { tabId: tab.id },
        func: startRegionCropOverlay,
        args: [label],
      });
      const rect = (res?.[0]?.result as CropRectResult | null) ?? null;
      if (!rect) {
        setFeedback(null);
        return;
      }
      const fullShot = await browser.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      const preferPng = role === 'tag' || role === 'size_chart';
      const cropped = await cropDataUrl(fullShot, rect, preferPng);
      const item: StagedCrop = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: `crop_${role}_${stagedCrops.length + 1}.${preferPng ? 'png' : 'jpg'}`,
        role,
        label,
        dataBase64: cropped,
      };
      setStagedCrops((prev) => [...prev, item]);
      setFeedback({ tone: 'pass', text: `已截取「${label}」（已设最高切片优先级）` });
    } catch (err) {
      setFeedback({ tone: 'reject', text: err instanceof Error ? err.message : '框选截图失败' });
    } finally {
      setCropping(false);
    }
  };

  /**
   * Always re-reads the active tab DOM AT SUBMIT TIME so SKU text & visible screenshot share the
   * exact same snapshotId (fixes stale-popup cache mismatch bug).
   */
  const submitAudit = async (appendToExistingRun: boolean, screenshotOnly = false) => {
    if (!token.trim()) {
      setShowAuth(true);
      setFeedback({ tone: 'warn', text: '请先粘贴本地安全令牌 (X-BuyLens-Token)' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error('未找到当前活动标签页');

      // 1. Fresh read at exact submit instant!
      const fresh = await readActiveTabFresh(true);
      const images: Array<{ name: string; role: CaptureImageRole; data_base64: string }> = [];

      // 2. Highest priority first: user's manual region crops (wash label / size chart / promo)
      for (const c of stagedCrops) {
        images.push({ name: c.name, role: c.role, data_base64: c.dataBase64 });
      }

      // 3. Visible tab screenshot (captures rendered SKU price & open promo popup)
      if (!appendToExistingRun && (screenshotOnly || includeScreenshot)) {
        try {
          const shot = await browser.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 90 });
          if (shot) {
            images.push({ name: 'visible_tab.jpg', role: 'visible_tab', data_base64: shot });
          }
        } catch {
          // ignore if capture blocked
        }
      }

      // 4. Prioritized detail images fetched & AVIF/WebP transcoded locally via OffscreenCanvas
      let failedFetch = 0;
      let transcodedCount = 0;
      if (!appendToExistingRun && !screenshotOnly && includeDetailImages) {
        const pool = fresh?.candidates?.length ? [...fresh.candidates, ...pooledCandidates] : pooledCandidates;
        const dedup = Array.from(new Map(pool.map((x) => [x.url, x])).values());
        if (dedup.length > 0) {
          const fetched = (await browser.runtime.sendMessage({
            type: 'BUYLENS_FETCH_IMAGES',
            items: dedup.slice(0, 8).map((c) => ({ url: c.url, role: c.role })),
          })) as {
            images?: Array<{ name: string; role: CaptureImageRole; data_base64: string }>;
            failedCount?: number;
            transcodedCount?: number;
          };
          if (fetched?.images?.length) images.push(...fetched.images);
          failedFetch = fetched?.failedCount ?? 0;
          transcodedCount = fetched?.transcodedCount ?? 0;
        }
      }

      const base = serverUrl.replace(/\/+$/, '');
      if (appendToExistingRun && currentRun) {
        if (images.length === 0) {
          throw new Error('请先用上方「框选」按钮截取缺失的洗标、尺码表或优惠明细');
        }
        const resp = await fetch(`${base}/api/audits/${encodeURIComponent(currentRun.id)}/reaudit`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-BuyLens-Token': token.trim(),
          },
          body: JSON.stringify({
            profile_id: selectedProfile,
            reextract: true,
            images,
          }),
        });
        const data = (await resp.json()) as { run?: InlineRun; error?: string };
        if (!resp.ok || !data.run) throw new Error(data.error || `HTTP ${resp.status}`);
        setStagedCrops([]);
        setCurrentRun(data.run);
        subscribeRun(base, token.trim(), data.run.id);
        setFeedback({ tone: 'info', text: `已补传 ${images.length}\u00A0张局部图并重审当前商品…` });
        return;
      }

      const payload = {
        snapshot_id: fresh?.snapshotId || `snap_${Date.now()}`,
        title: fresh?.title || tab.title || '网页采集商品',
        url: fresh?.url || tab.url || '',
        platform: fresh?.platform || 'generic',
        selected_sku: fresh?.selectedSku || '',
        quote_stage: fresh?.quoteStage || 'detail_display',
        channel_entry: fresh?.channelEntry || 'PC网页',
        price_text: fresh?.priceText || '',
        promo_texts: fresh?.promoTexts || [],
        attributes_text: fresh?.attributesText || '',
        service_tags: fresh?.serviceTags || [],
        profile_id: selectedProfile,
        source: 'extension',
        images,
      };

      const resp = await fetch(`${base}/api/audits`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-BuyLens-Token': token.trim(),
          'Idempotency-Key': `sp_${tab.id}_${payload.snapshot_id}`,
        },
        body: JSON.stringify(payload),
      });
      const json = (await resp.json()) as { run?: InlineRun; error?: string };
      if (!resp.ok || !json.run) {
        if (resp.status === 401) setShowAuth(true);
        throw new Error(json.error || `HTTP ${resp.status}`);
      }

      if (payload.url) tabRunsRef.current.set(payload.url, json.run.id);
      setStagedCrops([]);
      setCurrentRun(json.run);
      setViewMemberId(selectedProfile);
      subscribeRun(base, token.trim(), json.run.id);

      const extras: string[] = [`上传 ${images.length}\u00A0张`];
      if (transcodedCount > 0) extras.push(`本地转码 ${transcodedCount}\u00A0张`);
      if (failedFetch > 0) extras.push(`${failedFetch}\u00A0张受防盗链跳过，可用框选直截`);
      setFeedback({
        tone: failedFetch > 0 ? 'warn' : 'info',
        text: `已原地启动审计（${extras.join(' · ')}）…`,
      });
    } catch (err) {
      setFeedback({
        tone: 'reject',
        text: err instanceof Error ? err.message : '发送失败，请确认本地 BuyLens 服务已启动',
      });
    } finally {
      setBusy(false);
    }
  };

  const abortCurrent = async () => {
    if (!currentRun || !token.trim()) return;
    try {
      const resp = await fetch(`${serverUrl.replace(/\/+$/, '')}/api/audits/${encodeURIComponent(currentRun.id)}/abort`, {
        method: 'POST',
        headers: { 'X-BuyLens-Token': token.trim() },
      });
      if (resp.ok) {
        const d = (await resp.json()) as { run: InlineRun };
        setCurrentRun(d.run);
        setFeedback({ tone: 'warn', text: '已停止当前审计' });
      }
    } catch {
      // ignore
    }
  };

  const evaluateMemberZeroToken = async (memberId: string, all = false) => {
    if (!currentRun || !token.trim() || !isTerminal(currentRun.status)) return;
    if (!all && currentRun.member_reports?.[memberId]) {
      setViewMemberId(memberId);
      return;
    }
    try {
      const resp = await fetch(`${serverUrl.replace(/\/+$/, '')}/api/audits/${encodeURIComponent(currentRun.id)}/reaudit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-BuyLens-Token': token.trim(),
        },
        body: JSON.stringify({ profile_id: memberId, evaluate_all_profiles: all, reextract: false }),
      });
      if (resp.ok) {
        const d = (await resp.json()) as { run: InlineRun };
        setCurrentRun(d.run);
        setViewMemberId(memberId);
        setFeedback({ tone: 'pass', text: all ? '已为全部家人并行判定（0\u00A0Token）' : '已复用同一份证据追加判定（0\u00A0Token）' });
      }
    } catch {
      // ignore
    }
  };

  const activeReport: InlineAuditReport | undefined =
    currentRun?.member_reports?.[viewMemberId] || currentRun?.report;
  const isRunning = currentRun ? !isTerminal(currentRun.status) : false;
  const workbenchUrl = currentRun
    ? `${serverUrl.replace(/\/+$/, '')}/?run=${encodeURIComponent(currentRun.id)}`
    : serverUrl;

  const verdictStyle = activeReport
    ? {
        PASS: { bg: 'var(--pass-bg)', border: 'var(--pass-border)', fg: 'var(--pass-fg)', label: 'PASS · 通过', Icon: CheckCircle2 },
        WARN: { bg: 'var(--warn-bg)', border: 'var(--warn-border)', fg: 'var(--warn-fg)', label: 'WARN · 待核实', Icon: AlertTriangle },
        REJECT: { bg: 'var(--reject-bg)', border: 'var(--reject-border)', fg: 'var(--reject-fg)', label: 'REJECT · 劝退', Icon: XOctagon },
      }[activeReport.verdict]
    : null;

  return (
    <div className="p-3.5 space-y-3 max-w-xl mx-auto">
      {/* Sticky compact header */}
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2" translate="no">
          <svg width="20" height="20" viewBox="0 0 32 32" aria-hidden="true">
            <rect width="32" height="32" rx="8" fill="var(--cta-bg)" />
            <circle cx="14.5" cy="14.5" r="6.5" fill="none" stroke="var(--cta-fg)" strokeWidth="2.6" />
            <path d="M19.5 19.5L25 25" stroke="var(--pass-solid)" strokeWidth="3" strokeLinecap="round" />
          </svg>
          <span className="font-semibold text-sm">BuyLens 侧边栏</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span
            className="text-[11px] font-medium px-2 py-0.5 rounded border"
            style={{
              backgroundColor: connected ? 'var(--pass-bg)' : 'var(--reject-bg)',
              borderColor: connected ? 'var(--pass-border)' : 'var(--reject-border)',
              color: connected ? 'var(--pass-fg)' : 'var(--reject-fg)',
            }}
          >
            {connected ? '已连本机' : '未连接'}
          </span>
          <button
            type="button"
            onClick={() => setShowAuth((v) => !v)}
            aria-label="配置本地令牌"
            className="btn-press p-1.5 rounded border cursor-pointer"
            style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-surface)' }}
          >
            <KeyRound size={12} />
          </button>
          <a
            href={workbenchUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="在工作台横向对比"
            aria-label="打开工作台"
            className="btn-press p-1.5 rounded border inline-flex"
            style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-surface)', color: 'var(--info-fg)' }}
          >
            <ExternalLink size={12} />
          </a>
        </div>
      </header>

      {showAuth && (
        <div
          className="rounded-lg border p-3 space-y-2 text-xs"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
        >
          <div>
            <label htmlFor="sp-server" className="block text-[11px] mb-0.5" style={{ color: 'var(--fg-secondary)' }}>
              本地服务地址
            </label>
            <input
              id="sp-server"
              type="text"
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              className="w-full px-2 py-1.5 rounded border text-xs font-mono"
              style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-subtle)' }}
            />
          </div>
          <div>
            <label htmlFor="sp-token" className="block text-[11px] mb-0.5" style={{ color: 'var(--fg-secondary)' }}>
              本地安全令牌（工作台「模型与扩展」一键复制）
            </label>
            <input
              id="sp-token"
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="bl_…"
              className="w-full px-2 py-1.5 rounded border text-xs font-mono"
              style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-subtle)' }}
            />
          </div>
          <button
            type="button"
            onClick={saveConfig}
            className="btn-press w-full py-1.5 rounded text-xs font-medium cursor-pointer"
            style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
          >
            保存并测试连接
          </button>
        </div>
      )}

      {/* INLINE 4-ANSWER VERDICT CARD (Zero tab switching!) */}
      {currentRun && (
        <section
          aria-label="当前商品原地结论"
          className="rounded-xl border p-3.5 space-y-2.5"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: verdictStyle?.border || 'var(--border-default)' }}
        >
          <div className="flex items-center justify-between gap-2">
            {verdictStyle ? (
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-semibold"
                style={{ backgroundColor: verdictStyle.bg, borderColor: verdictStyle.border, color: verdictStyle.fg }}
              >
                <verdictStyle.Icon size={13} />
                {verdictStyle.label}
              </span>
            ) : (
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium"
                style={{ backgroundColor: 'var(--info-bg)', borderColor: 'var(--info-border)', color: 'var(--info-fg)' }}
              >
                {isRunning && <Loader2 size={12} className="animate-spin" />}
                {currentRun.status === 'failed' ? '审计失败' : currentRun.status === 'canceled' ? '已停止' : '实时审计中…'}
              </span>
            )}

            <div className="flex items-center gap-1.5">
              {isRunning ? (
                <button
                  type="button"
                  onClick={abortCurrent}
                  className="btn-press px-2 py-1 rounded text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                  style={{ backgroundColor: 'var(--reject-solid)', color: '#fff' }}
                >
                  <StopCircle size={11} />
                  停止
                </button>
              ) : (
                <a
                  href={workbenchUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[11px] font-medium inline-flex items-center gap-1 underline"
                  style={{ color: 'var(--info-fg)' }}
                >
                  工作台对比
                  <ExternalLink size={11} />
                </a>
              )}
            </div>
          </div>

          {isRunning && (
            <div className="text-xs tabular" style={{ color: 'var(--info-fg)' }}>
              {currentRun.stages?.[currentRun.stages.length - 1]?.message || '正在处理切片与视觉抽取…'}
            </div>
          )}

          {currentRun.error && (
            <div className="text-xs rounded-md p-2 border" style={{ backgroundColor: 'var(--reject-bg)', borderColor: 'var(--reject-border)', color: 'var(--reject-fg)' }}>
              <div className="font-medium break-words">{currentRun.error}</div>
              {currentRun.error_hint && <div className="mt-0.5 text-[11px] opacity-90">{currentRun.error_hint}</div>}
            </div>
          )}

          {activeReport && (
            <div className="space-y-2">
              {/* 1. Who + SKU */}
              <div className="text-xs flex flex-wrap items-center gap-1.5" style={{ color: 'var(--fg-secondary)' }}>
                <strong style={{ color: 'var(--fg-primary)' }}>给 {activeReport.profile_display_name}</strong>
                {activeReport.color_or_sku && (
                  <>
                    <span>·</span>
                    <span className="px-1.5 py-0.5 rounded" style={{ backgroundColor: 'var(--bg-subtle)' }}>
                      {activeReport.color_or_sku}
                    </span>
                  </>
                )}
              </div>

              {/* 2. Key rationale / hard constraint */}
              <p className="text-xs font-medium leading-relaxed m-0">{activeReport.verdict_reason}</p>

              {/* 3. Quote stage + honest price */}
              {activeReport.pricing && (
                <div
                  className="rounded-lg px-2.5 py-2 flex items-baseline justify-between gap-2 tabular"
                  style={{ backgroundColor: 'var(--bg-subtle)' }}
                >
                  <span className="text-[11px]" style={{ color: 'var(--fg-secondary)' }}>
                    {activeReport.pricing.quote_stage_label}
                    {activeReport.pricing.observed_mismatch ? ' · 以平台为准' : ''}
                  </span>
                  <div className="text-right">
                    <span className="text-base font-semibold">{activeReport.pricing.direct_net_price_text}</span>
                    {activeReport.pricing.bundle_applicable && activeReport.pricing.bundle_net_price_text && (
                      <span className="ml-1.5 text-[11px] font-medium" style={{ color: 'var(--pass-fg)' }}>
                        实篮 {activeReport.pricing.bundle_net_price_text}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* Compact material + size + laundry line */}
              <div className="text-[11px] space-y-1 tabular" style={{ color: 'var(--fg-secondary)' }}>
                {activeReport.size_advice?.summary && (
                  <div>
                    尺码：<strong style={{ color: 'var(--fg-primary)' }}>{activeReport.size_advice.summary}</strong>
                  </div>
                )}
                {activeReport.material_summary?.items && activeReport.material_summary.items.length > 0 && (
                  <div>
                    成分：
                    {activeReport.material_summary.items
                      .slice(0, 4)
                      .map((m) => `${m.part === 'lining' ? '[里]' : m.part === 'filling' ? '[充]' : ''}${m.name}\u00A0${m.percent}%`)
                      .join(' · ')}
                  </div>
                )}
                {activeReport.laundry_alerts?.some((a) => a.severity === 'warn') && (
                  <div className="inline-flex items-center gap-1" style={{ color: 'var(--warn-fg)' }}>
                    <WashingMachine size={12} />
                    {activeReport.laundry_alerts.find((a) => a.severity === 'warn')?.title}
                  </div>
                )}
              </div>

              {/* Multi-member zero-token parallel switcher (never overwrites!) */}
              {profiles.length > 1 && (
                <div className="pt-1.5 border-t flex flex-wrap items-center gap-1" style={{ borderColor: 'var(--border-subtle)' }}>
                  <Users size={11} style={{ color: 'var(--fg-muted)' }} />
                  {profiles.map((p) => {
                    const pid = p.profile.profile_meta.id;
                    const cached = currentRun.member_reports?.[pid];
                    const active = viewMemberId === pid;
                    return (
                      <button
                        key={pid}
                        type="button"
                        onClick={() => evaluateMemberZeroToken(pid, false)}
                        className="px-2 py-0.5 rounded border text-[11px] cursor-pointer"
                        style={{
                          backgroundColor: active ? 'var(--bg-hover)' : 'var(--bg-surface)',
                          borderColor: active ? 'var(--fg-secondary)' : 'var(--border-subtle)',
                        }}
                      >
                        {p.profile.profile_meta.display_name}
                        {cached ? ` · ${cached.verdict}` : ''}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => evaluateMemberZeroToken(viewMemberId, true)}
                    className="px-1.5 py-0.5 text-[10px] underline cursor-pointer"
                    style={{ color: 'var(--info-fg)' }}
                  >
                    全员判定(0费)
                  </button>
                </div>
              )}

              {/* 4. Exact next screenshot guidance */}
              {activeReport.next_screenshot_hints && activeReport.next_screenshot_hints.length > 0 && (
                <div
                  className="rounded-lg border px-2.5 py-2 text-[11px] space-y-1"
                  style={{ backgroundColor: 'var(--warn-bg)', borderColor: 'var(--warn-border)', color: 'var(--warn-fg)' }}
                >
                  <div className="font-semibold">下一张建议截取：</div>
                  <ul className="m-0 pl-4 space-y-0.5">
                    {activeReport.next_screenshot_hints.map((h, i) => (
                      <li key={i}>{h}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Current Tab Snapshot */}
      <div
        className="rounded-xl border p-3 space-y-2"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-1.5">
            <span className="px-1.5 py-0.5 rounded font-medium" style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--fg-secondary)' }}>
              {PLAT_LABEL[page?.platform || 'generic']}
            </span>
            {page && (
              <span className="px-1.5 py-0.5 rounded" style={{ backgroundColor: 'var(--info-bg)', color: 'var(--info-fg)' }}>
                {STAGE_LABEL[page.quoteStage]}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => readActiveTabFresh(true)}
            title="你向下滚动展开详情图后，点此吸收新加载的图片"
            className="inline-flex items-center gap-1 text-[11px] cursor-pointer"
            style={{ color: 'var(--info-fg)' }}
          >
            <RefreshCw size={11} />
            刷新/吸收已滚图
          </button>
        </div>

        <div className="font-medium text-xs line-clamp-2 leading-snug">
          {page?.title || '请切换到淘宝 / 天猫 / 京东商品页'}
        </div>

        {page && (
          <div className="text-[11px] tabular space-y-0.5" style={{ color: 'var(--fg-muted)' }}>
            <div className="flex flex-wrap gap-x-3 gap-y-0.5">
              {page.priceText && <span>可见价：{page.priceText}</span>}
              <span>已收集候选图：{pooledCandidates.length}&nbsp;张</span>
            </div>
            {page.selectedSku ? (
              <div style={{ color: 'var(--fg-secondary)' }}>当前 SKU：{page.selectedSku}</div>
            ) : (
              <div>提示：请先在左侧选定颜色/尺码再提交（提交瞬间自动重读防错位）。</div>
            )}
          </div>
        )}
      </div>

      {/* Priority Region Crop Bar (avoids 403 / AVIF / iframe / model-photo bloat!) */}
      <div
        className="rounded-xl border p-3 space-y-2 text-xs"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-xs inline-flex items-center gap-1">
            <Crop size={12} />
            精准框选截图（优先占预算 · 避开防盗链与隐私）
          </span>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              ['tag', '洗标 / 成分'],
              ['size_chart', '平铺尺码表'],
              ['promo', '优惠 / 结算'],
            ] as [CaptureImageRole, string][]
          ).map(([role, label]) => (
            <button
              key={role}
              type="button"
              disabled={cropping || busy}
              onClick={() => handleRegionCrop(role, label)}
              className="btn-press py-1.5 px-1.5 rounded-md border text-[11px] font-medium cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-default)' }}
            >
              + {label}
            </button>
          ))}
        </div>

        {stagedCrops.length > 0 && (
          <div className="grid grid-cols-3 gap-1.5 pt-1">
            {stagedCrops.map((c) => (
              <div
                key={c.id}
                className="relative rounded border overflow-hidden aspect-video"
                style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-subtle)' }}
              >
                <img src={c.dataBase64} alt={c.label} className="w-full h-full object-cover" />
                <span className="absolute bottom-0 inset-x-0 px-1 text-[9px] bg-black/65 text-white truncate">
                  {c.label}
                </span>
                <button
                  type="button"
                  onClick={() => setStagedCrops((prev) => prev.filter((x) => x.id !== c.id))}
                  aria-label={`移除 ${c.label}`}
                  className="absolute top-0.5 right-0.5 p-0.5 rounded bg-black/70 text-white cursor-pointer"
                >
                  <Trash2 size={10} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Member selector & capture options */}
      <div
        className="rounded-xl border p-3 space-y-2 text-xs"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div>
          <label htmlFor="sp-member" className="block text-[11px] mb-1" style={{ color: 'var(--fg-secondary)' }}>
            目标穿衣成员（与付款账号权益解耦）
          </label>
          <select
            id="sp-member"
            value={selectedProfile}
            onChange={(e) => setSelectedProfile(e.target.value)}
            className="w-full px-2 py-1.5 rounded-md border text-xs"
            style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-subtle)' }}
          >
            {profiles.length > 0 ? (
              profiles.map((p) => (
                <option key={p.profile.profile_meta.id} value={p.profile.profile_meta.id}>
                  {p.profile.profile_meta.display_name}（{p.profile.profile_meta.id}）
                </option>
              ))
            ) : (
              <option value="me">默认当前成员（连接后同步）</option>
            )}
          </select>
        </div>

        <label className="flex items-center gap-2 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={includeDetailImages}
            onChange={(e) => setIncludeDetailImages(e.target.checked)}
          />
          <span>附带已滚动出的详情图（自动本地转码 AVIF/WebP）</span>
        </label>
        <label className="flex items-center gap-2 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={includeScreenshot}
            onChange={(e) => setIncludeScreenshot(e.target.checked)}
          />
          <span>附带提交瞬间可见屏截图（绑定同一 SKU 快照）</span>
        </label>
      </div>

      {/* Submit Actions */}
      <div className="space-y-1.5">
        {currentRun && stagedCrops.length > 0 && !isRunning && (
          <button
            type="button"
            disabled={busy || !connected}
            onClick={() => submitAudit(true, false)}
            className="btn-press w-full py-2 px-3 rounded-lg inline-flex items-center justify-center gap-1.5 text-xs font-medium cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: 'var(--pass-solid)', color: '#ffffff' }}
          >
            {busy ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            补传 {stagedCrops.length}&nbsp;张框选图重审当前商品
          </button>
        )}
        <button
          type="button"
          disabled={busy || !connected || isRunning}
          onClick={() => submitAudit(false, false)}
          className="btn-press w-full py-2 px-3 rounded-lg inline-flex items-center justify-center gap-1.5 text-xs font-medium cursor-pointer disabled:opacity-50"
          style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-fg)' }}
        >
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
          {busy ? '正在重读 SKU 并上传…' : currentRun ? '新建快照重新审计' : '原地开始审计（不跳页）'}
        </button>
        <button
          type="button"
          disabled={busy || !connected || isRunning}
          onClick={() => submitAudit(false, true)}
          className="btn-press w-full py-1.5 px-3 rounded-lg border inline-flex items-center justify-center gap-1.5 text-xs font-medium cursor-pointer disabled:opacity-50"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
        >
          <Camera size={12} />
          仅发框选图 + 当前可见屏截图
        </button>
      </div>

      {feedback && (
        <div
          role="status"
          className="rounded-lg border px-2.5 py-2 text-[11px]"
          style={{
            backgroundColor:
              feedback.tone === 'pass'
                ? 'var(--pass-bg)'
                : feedback.tone === 'warn'
                  ? 'var(--warn-bg)'
                  : feedback.tone === 'info'
                    ? 'var(--info-bg)'
                    : 'var(--reject-bg)',
            borderColor:
              feedback.tone === 'pass'
                ? 'var(--pass-border)'
                : feedback.tone === 'warn'
                  ? 'var(--warn-border)'
                  : feedback.tone === 'info'
                    ? 'var(--info-border)'
                    : 'var(--reject-border)',
            color:
              feedback.tone === 'pass'
                ? 'var(--pass-fg)'
                : feedback.tone === 'warn'
                  ? 'var(--warn-fg)'
                  : feedback.tone === 'info'
                    ? 'var(--info-fg)'
                    : 'var(--reject-fg)',
          }}
        >
          {feedback.text}
        </div>
      )}

      <p className="text-[11px] flex items-center justify-center gap-1" style={{ color: 'var(--fg-muted)' }}>
        <ShieldCheck size={11} />
        不额外触发站点操作 · 手机拼多多用 LocalSend 传截图至工作台
      </p>
    </div>
  );
}
