import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  XOctagon,
  ScanLine,
  Crop,
  ExternalLink,
  KeyRound,
  Search,
  Wallet,
  X,
} from 'lucide-react';
import { browser } from 'wxt/browser';
import {
  collectReadOnlyProductDOM,
  collectReadOnlySearchResults,
  startRegionCropOverlay,
  type CaptureImageRole,
  type CropRectResult,
  type QuoteStage,
  type ScrapedPageData,
  type SearchPageScanResult,
} from '../../utils/collector';

interface ProfileItem {
  profile: {
    profile_meta: { id: string; display_name: string; active: boolean; kind?: string };
  };
}

interface AccountItem {
  account: { id: string; label: string; platform: string; membership: string };
}

interface RecentRunRef {
  id: string;
  status: string;
  provider_used?: string;
  input: { title: string };
  report?: { title: string };
}

interface DiscoverySessionRef {
  id: string;
  prompt: string;
  triage_summary?: string;
  ranked?: Array<{
    status: string;
    score: number;
    reasons: string[];
    candidate: {
      id: string;
      title: string;
      url?: string;
      price_text?: string;
      net_estimate_text?: string;
      shop_name?: string;
    };
  }>;
}

interface StagedCrop {
  id: string;
  url: string;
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
  category?: string;
  category_label?: string;
  subcategory?: string;
  is_apparel?: boolean;
  title: string;
  color_or_sku?: string;
  unit_price?: { unit_price_text: string };
  key_specs?: Array<{ key: string; value: string; unit?: string }>;
  domain_checks?: Array<{ item: string; status: string; detail: string }>;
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
  return_check?: { summary?: string };
  pricing?: {
    listed_price_cents?: number;
    observed_platform_total_cents?: number;
    has_real_basket?: boolean;
    has_refund_evidence?: boolean;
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
  provider_used?: string;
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

function shopperError(err: unknown, fallback: string) {
  const msg = err instanceof Error ? err.message : '';
  if (/activeTab|cannot access|permission|extensions gallery/i.test(msg))
    return '请回到商品页，再点一次浏览器工具栏的 BuyLens 图标，允许读取当前页。';
  if (/failed to fetch|networkerror/i.test(msg)) return '连接已断开，请确认电脑上的 BuyLens 正在运行。';
  return /[\u3400-\u9fff]/.test(msg) ? msg : fallback;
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
  const [accounts, setAccounts] = useState<AccountItem[]>([]);
  const [recentRuns, setRecentRuns] = useState<RecentRunRef[]>([]);
  const [sessions, setSessions] = useState<DiscoverySessionRef[]>([]);
  const [selectedSessionId, setSelectedSessionId] = useState('');
  const [scanBusy, setScanBusy] = useState(false);
  const [scanResult, setScanResult] = useState<DiscoverySessionRef | null>(null);
  const [scanUseAI, setScanUseAI] = useState(true);
  const [selectedAccountId, setSelectedAccountId] = useState('public');
  const [quoteTargetRunId, setQuoteTargetRunId] = useState('');
  const [quoteYuan, setQuoteYuan] = useState('');
  const [quoteBusy, setQuoteBusy] = useState(false);
  const [selectedProfile, setSelectedProfile] = useState('me');
  const [page, setPage] = useState<ScrapedPageData | null>(null);

  const [stagedCrops, setStagedCrops] = useState<StagedCrop[]>([]);
  const [includeDetailImages, setIncludeDetailImages] = useState(true);
  const [includeScreenshot, setIncludeScreenshot] = useState(true);
  const [cropping, setCropping] = useState(false);
  const [busy, setBusy] = useState(false);

  const [currentRun, setCurrentRun] = useState<InlineRun | null>(null);
  const [viewMemberId, setViewMemberId] = useState<string>('me');
  const [feedback, setFeedback] = useState<{
    tone: 'info' | 'pass' | 'warn' | 'reject';
    text: string;
  } | null>(null);

  const pageGeneration = useRef(0);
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
      if (!tok) throw Error('打开工作台「设置」，复制配对码后粘贴到这里。');
      const pr = await fetch(clean + '/api/pair', {
        method: 'POST',
        headers: { 'X-BuyLens-Token': tok },
      });
      if (!pr.ok) throw Error('配对码不匹配，请从工作台重新复制。');
      const data = (await pr.json()) as { profiles: ProfileItem[] };
      setProfiles(data.profiles ?? []);
      const member = data.profiles.find((p) => p.profile.profile_meta.active) ?? data.profiles[0];
      if (member) setSelectedProfile(member.profile.profile_meta.id);
      try {
        const [accResp, audResp, dscResp] = await Promise.all([
          fetch(clean + '/api/accounts', { headers: { 'X-BuyLens-Token': tok } }),
          fetch(clean + '/api/audits', { headers: { 'X-BuyLens-Token': tok } }),
          fetch(clean + '/api/discovery/sessions', { headers: { 'X-BuyLens-Token': tok } }),
        ]);
        if (accResp.ok) {
          const ad = (await accResp.json()) as { accounts?: AccountItem[] };
          const list = ad.accounts ?? [];
          setAccounts(list);
          if (list[0]) setSelectedAccountId(list[0].account.id);
        }
        if (audResp.ok) {
          const rd = (await audResp.json()) as { runs?: RecentRunRef[] };
          const real = (rd.runs ?? [])
            .filter((r) => r.status === 'completed' && r.provider_used !== 'mock')
            .slice(0, 6);
          setRecentRuns(real);
          if (real[0]) setQuoteTargetRunId((prev) => prev || real[0]!.id);
        }
        if (dscResp.ok) {
          const dd = (await dscResp.json()) as { sessions?: DiscoverySessionRef[] };
          const sl = (dd.sessions ?? []).slice(0, 5);
          setSessions(sl);
          if (sl[0]) setSelectedSessionId((prev) => prev || sl[0]!.id);
        }
      } catch {
        // Non-fatal optional sync
      }
      setConnected(true);
      setShowAuth(false);
      setFeedback(null);
      return true;
    } catch (err) {
      setConnected(false);
      setShowAuth(true);
      setFeedback({
        tone: 'warn',
        text:
          err instanceof Error && !['offline', 'Failed to fetch'].includes(err.message)
            ? err.message
            : '电脑上的 BuyLens 还没连上。请先启动服务，再点连接。',
      });
      return false;
    }
  }, []);

  const readActiveTabFresh = async (tabId: number) => {
    const result = await browser.scripting.executeScript({
      target: { tabId },
      func: collectReadOnlyProductDOM,
    });
    const fresh = result[0]?.result as ScrapedPageData | undefined;
    if (!fresh) throw Error('请打开商品详情页，再点一次。');
    setPage(fresh);
    return fresh;
  };
  useEffect(() => {
    void (async () => {
      const stored = await browser.storage.local.get(['buylens_server', 'buylens_token']);
      const srv = String(stored.buylens_server || DEFAULT_SERVER);
      const tok = String(stored.buylens_token || '');
      const safe = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(srv) ? srv : DEFAULT_SERVER;
      setServerUrl(safe);
      setToken(tok);
      await probeServer(safe, tok);
    })();
    const clear = () => {
      pageGeneration.current++;
      closeStream();
      setPage(null);
      setCurrentRun(null);
      setStagedCrops([]);
    };
    const navigate = (_id: number, change: { url?: string }, tab: { active?: boolean }) => {
      if (tab.active && change.url) clear();
    };
    browser.tabs.onActivated.addListener(clear);
    browser.tabs.onUpdated.addListener(navigate);
    return () => {
      browser.tabs.onActivated.removeListener(clear);
      browser.tabs.onUpdated.removeListener(navigate);
      closeStream();
    };
  }, [closeStream, probeServer]);
  const saveConfig = async () => {
    if (await probeServer(serverUrl, token.trim()))
      await browser.storage.local.set({ buylens_server: serverUrl, buylens_token: token.trim() });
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
      const [active] = await browser.tabs.query({ active: true, currentWindow: true });
      if (active?.id !== tab.id || active.url !== tab.url) throw Error('商品页已切换，请重新框选。');
      const fullShot = await browser.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      const preferPng = role === 'tag' || role === 'size_chart';
      const cropped = await cropDataUrl(fullShot, rect, preferPng);
      const item: StagedCrop = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        url: tab.url,
        name: `crop_${role}_${stagedCrops.length + 1}.${preferPng ? 'png' : 'jpg'}`,
        role,
        label,
        dataBase64: cropped,
      };
      setStagedCrops((prev) => [...prev, item]);
      setFeedback({ tone: 'pass', text: `已截取「${label}」` });
    } catch (err) {
      setFeedback({ tone: 'reject', text: shopperError(err, '框选失败，请重新框选商品页中的区域。') });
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
      setFeedback({ tone: 'warn', text: '请先粘贴工作台设置里的配对码' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error('未找到当前活动标签页');

      // 1. Fresh read at exact submit instant!
      const generation = pageGeneration.current;
      if (!tab.url?.startsWith('http')) throw Error('请先打开商品页。');
      const fresh = await readActiveTabFresh(tab.id);
      if (appendToExistingRun && page?.url !== fresh.url) throw Error('商品已切换，请重新查看。');
      const images: Array<{ name: string; role: CaptureImageRole; data_base64: string }> = [];

      // 2. Highest priority first: user's manual region crops (wash label / size chart / promo)
      for (const c of stagedCrops) {
        if (c.url !== fresh.url) throw Error('商品已切换，请移除旧截图再框选。');
        images.push({ name: c.name, role: c.role, data_base64: c.dataBase64 });
      }

      // 3. Visible tab screenshot (captures rendered SKU price & open promo popup)
      if (!appendToExistingRun && !stagedCrops.length && (screenshotOnly || includeScreenshot)) {
        try {
          const shot = await browser.tabs.captureVisibleTab(tab.windowId, {
            format: 'jpeg',
            quality: 90,
          });
          if (shot) {
            images.push({ name: 'visible_tab.jpg', role: 'visible_tab', data_base64: shot });
          }
        } catch {
          // ignore if capture blocked
        }
      }

      // 4. Prioritized detail images fetched & AVIF/WebP transcoded locally via OffscreenCanvas
      let failedFetch = 0;

      if (!appendToExistingRun && !stagedCrops.length && !screenshotOnly && includeDetailImages) {
        const pool = fresh.candidates;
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
        }
      }

      const [active] = await browser.tabs.query({ active: true, currentWindow: true });
      if (active?.id !== tab.id || active.url !== tab.url || generation !== pageGeneration.current)
        throw Error('商品页已切换，请在当前商品页重新点击。');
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
        if (generation !== pageGeneration.current) return;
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
        if (resp.status === 401) {
          setShowAuth(true);
          setConnected(false);
        }
        throw new Error(json.error || `HTTP ${resp.status}`);
      }

      if (generation !== pageGeneration.current) return;
      setStagedCrops([]);
      setCurrentRun(json.run);
      setViewMemberId(selectedProfile);
      subscribeRun(base, token.trim(), json.run.id);

      setFeedback(
        failedFetch ? { tone: 'warn', text: '有些详情图未能读取，可以框选清晰的部分补上。' } : null,
      );
    } catch (err) {
      setFeedback({
        tone: 'reject',
        text: shopperError(err, '发送失败，请确认电脑上的 BuyLens 正在运行。'),
      });
    } finally {
      setBusy(false);
    }
  };

  const abortCurrent = async () => {
    if (!currentRun || !token.trim()) return;
    try {
      const resp = await fetch(
        `${serverUrl.replace(/\/+$/, '')}/api/audits/${encodeURIComponent(currentRun.id)}/abort`,
        {
          method: 'POST',
          headers: { 'X-BuyLens-Token': token.trim() },
        },
      );
      if (resp.ok) {
        const d = (await resp.json()) as { run: InlineRun };
        setCurrentRun(d.run);
        setFeedback({ tone: 'warn', text: '已停止查看' });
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
      const resp = await fetch(
        `${serverUrl.replace(/\/+$/, '')}/api/audits/${encodeURIComponent(currentRun.id)}/reaudit`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-BuyLens-Token': token.trim(),
          },
          body: JSON.stringify({ profile_id: memberId, evaluate_all_profiles: all, reextract: false }),
        },
      );
      if (!resp.ok) throw Error();
      {
        const d = (await resp.json()) as { run: InlineRun };
        setCurrentRun(d.run);
        setViewMemberId(memberId);
        setFeedback({ tone: 'pass', text: all ? '已为家人重新核对' : '已按这位家人的习惯核对' });
      }
    } catch {
      setFeedback({ tone: 'warn', text: '切换家人失败，请检查连接后再试。' });
    }
  };

  const scanSearchPage = async () => {
    if (!connected || !token.trim()) {
      setShowAuth(true);
      return;
    }
    if (!selectedSessionId) {
      setFeedback({ tone: 'warn', text: '请先在工作台「帮我找」新建一个找品需求，再来扫搜索页。' });
      return;
    }
    setScanBusy(true);
    try {
      const tabs = await browser.tabs.query({ active: true, currentWindow: true });
      const tabId = tabs[0]?.id;
      if (tabId == null) throw new Error('未找到当前标签页');
      const res = await browser.scripting.executeScript({
        target: { tabId },
        func: collectReadOnlySearchResults,
      });
      const scanned = res[0]?.result as SearchPageScanResult | undefined;
      if (!scanned || scanned.candidates.length === 0) {
        setFeedback({ tone: 'warn', text: '当前页未识别到商品卡片，请确认已打开淘宝/天猫/京东/拼多多搜索结果页并等待加载。' });
        return;
      }
      const acc = accounts.find((a) => a.account.id === selectedAccountId)?.account;
      const resp = await fetch(
        `${serverUrl.replace(/\/+$/, '')}/api/discovery/sessions/${encodeURIComponent(selectedSessionId)}/ingest`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-BuyLens-Token': token.trim(),
          },
          body: JSON.stringify({
            account_id: selectedAccountId,
            account_label: acc?.label || '当前账号',
            default_platform: scanned.platform,
            candidates: scanned.candidates,
            use_ai_rerank: scanUseAI,
          }),
        },
      );
      if (!resp.ok) {
        const d = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error || '发送候选失败');
      }
      const data = (await resp.json()) as {
        session: DiscoverySessionRef;
        added_count: number;
      };
      setScanResult(data.session);
      setFeedback({
        tone: 'pass',
        text: `已扫描 ${scanned.candidates.length} 条（新增 ${data.added_count} 条），已按预算与排雷词挑出优先候选。`,
      });
    } catch (err) {
      setFeedback({ tone: 'warn', text: shopperError(err, '扫描搜索页失败，请重试。') });
    } finally {
      setScanBusy(false);
    }
  };

  const captureAccountQuote = async () => {
    if (!connected || !token.trim()) {
      setShowAuth(true);
      return;
    }
    const targetId = currentRun?.id || quoteTargetRunId;
    if (!targetId) {
      setFeedback({ tone: 'warn', text: '请先选一件要记价的商品，或先点「帮我看这件」。' });
      return;
    }
    setQuoteBusy(true);
    try {
      let fresh = page;
      let amount = quoteYuan.trim();
      if (!amount) {
        const tabs = await browser.tabs.query({ active: true, currentWindow: true });
        const tabId = tabs[0]?.id;
        if (tabId != null) {
          fresh = await readActiveTabFresh(tabId);
          const m = (fresh.priceText || '').match(/(\d+(?:\.\d{1,2})?)/);
          if (m?.[1]) {
            amount = m[1];
            setQuoteYuan(amount);
          }
        }
      }
      if (!amount) {
        setFeedback({ tone: 'warn', text: '当前页未自动读出金额，请手动填入实付元数后再点保存。' });
        return;
      }
      const acc = accounts.find((a) => a.account.id === selectedAccountId)?.account;
      const resp = await fetch(
        `${serverUrl.replace(/\/+$/, '')}/api/audits/${encodeURIComponent(targetId)}/quotes`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-BuyLens-Token': token.trim(),
          },
          body: JSON.stringify({
            account_id: selectedAccountId,
            account_label: acc?.label || '公开基准价',
            platform: fresh?.platform || acc?.platform || '',
            sku: fresh?.selectedSku || '',
            channel_entry: fresh?.channelEntry || 'PC网页',
            quote_stage: fresh?.quoteStage || 'checkout_preview',
            observed_total_yuan: amount,
          }),
        },
      );
      if (!resp.ok) {
        const d = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(d.error || '保存账号报价失败');
      }
      setQuoteYuan('');
      setFeedback({
        tone: 'pass',
        text: `已记录「${acc?.label || '公开基准'}」实测价 ¥${amount}（可在工作台凑单算价中对比）`,
      });
    } catch (err) {
      setFeedback({ tone: 'warn', text: shopperError(err, '记录报价失败，请稍后重试。') });
    } finally {
      setQuoteBusy(false);
    }
  };

  const activeReport: InlineAuditReport | undefined =
    currentRun?.member_reports?.[viewMemberId] || currentRun?.report;
  const activeIsApparel = activeReport
    ? typeof activeReport.is_apparel === 'boolean'
      ? activeReport.is_apparel
      : ['pants', 'tops_midlayer', 'shoes', 'outerwear'].includes(activeReport.category || '')
    : false;
  const isRunning = currentRun ? !isTerminal(currentRun.status) : false;
  const workbenchUrl = currentRun
    ? `${serverUrl.replace(/\/+$/, '')}/?run=${encodeURIComponent(currentRun.id)}`
    : serverUrl;

  const verdictStyle = activeReport
    ? {
        PASS: {
          bg: 'var(--pass-bg)',
          border: 'var(--pass-border)',
          fg: 'var(--pass-fg)',
          label: '可以买',
          Icon: CheckCircle2,
        },
        WARN: {
          bg: 'var(--warn-bg)',
          border: 'var(--warn-border)',
          fg: 'var(--warn-fg)',
          label: '先核实',
          Icon: AlertTriangle,
        },
        REJECT: {
          bg: 'var(--reject-bg)',
          border: 'var(--reject-border)',
          fg: 'var(--reject-fg)',
          label: '不建议买',
          Icon: XOctagon,
        },
      }[activeReport.verdict]
    : null;

  return (
    <main className="shop-panel">
      <header>
        <b>BuyLens</b>
        <button aria-label="配对设置" onClick={() => setShowAuth((v) => !v)}>
          <KeyRound size={15} />
          {connected ? '已配对' : '待连接'}
        </button>
      </header>
      {showAuth && (
        <section>
          <h2>连接这台电脑</h2>
          <p>打开工作台的「设置」，复制配对码，然后贴到这里。</p>
          <label>
            配对码
            <input
              type="password"
              value={token}
              onChange={(e) => {
                setToken(e.target.value);
                setConnected(false);
              }}
            />
          </label>
          <button onClick={saveConfig}>连接工作台</button>{' '}
          <a href={serverUrl} target="_blank" rel="noreferrer">
            打开工作台
          </a>
        </section>
      )}
      <section className="panel-start">
        <ScanLine size={27} />
        <h1>这件值得买吗？</h1>
        <p>{page?.title || '在商品页选好规格后点下方按钮，衣服、宠物、数码、食品都能看。'}</p>
        {!!profiles.length && (
          <div className="member-pills">
            <span>给谁买</span>
            {profiles.map(({ profile: p }) => (
              <button
                key={p.profile_meta.id}
                aria-pressed={selectedProfile === p.profile_meta.id}
                onClick={() => {
                  setSelectedProfile(p.profile_meta.id);
                  if (currentRun?.status === 'completed')
                    void evaluateMemberZeroToken(p.profile_meta.id);
                }}
              >
                {p.profile_meta.display_name}
              </button>
            ))}
          </div>
        )}
        <button
          className="panel-primary"
          disabled={busy || isRunning || cropping}
          onClick={() => (connected ? submitAudit(false) : setShowAuth(true))}
        >
          {busy ? '正在读取商品…' : isRunning ? '正在帮你看…' : '帮我看这件'}
        </button>
        {isRunning && <button onClick={abortCurrent}>停止查看</button>}
      </section>
      {feedback && (
        <p role="status" className="panel-note">
          {feedback.text}
        </p>
      )}
      {currentRun?.status === 'failed' && (
        <p role="alert">{currentRun.error_hint || currentRun.error || '读取失败，可以再试一次。'}</p>
      )}
      {currentRun?.status === 'completed' && activeReport && verdictStyle && (
        <section className="panel-result">
          <h2>
            {currentRun.provider_used === 'mock' ? '离线示例 · ' : ''}
            {activeReport.title}
          </h2>
          <h3>
            {activeReport.profile_id === 'household'
              ? '家里通用 · 值得买吗？'
              : `给${activeReport.profile_display_name}买，值得吗？`}
          </h3>
          <b style={{ color: verdictStyle.fg }}>
            <verdictStyle.Icon size={17} /> {verdictStyle.label}
          </b>
          <p>
            {activeReport.red_flags?.[0]?.title ||
              activeReport.next_screenshot_hints?.[0] ||
              activeReport.warnings?.[0]?.title ||
              '核心参数与购买条件符合要求。'}
          </p>
          <h3>到手多少钱？</h3>
          <p>
            {activeReport.pricing?.listed_price_cents ||
            activeReport.pricing?.observed_platform_total_cents != null
              ? activeReport.pricing.direct_net_price_text
              : '待核价'}{' '}
            · {activeReport.pricing?.quote_stage_label || '尚未看到结算页'}
            {activeReport.unit_price ? ` · ${activeReport.unit_price.unit_price_text}` : ''}
          </p>
          {activeIsApparel ? (
            <>
              <h3>用料怎么样？</h3>
              <p>
                {activeReport.material_summary?.items
                  ?.map((m) =>
                    [
                      (
                        {
                          shell: '面料',
                          lining: '里料',
                          filling: '填充',
                          trim: '辅料',
                          upper: '鞋面',
                        } as Record<string, string>
                      )[m.part || ''],
                      m.name,
                      m.percent + '%',
                    ]
                      .filter(Boolean)
                      .join(' '),
                  )
                  .join('，') ||
                  activeReport.material_summary?.upper_material ||
                  '请补一张清楚的标签照。'}
              </p>
              <h3>穿哪码，怎么洗退？</h3>
              <p>{activeReport.size_advice?.summary || '尺码待核实。'}</p>
              {activeReport.laundry_alerts?.map((a) => (
                <p key={a.title}>{a.title}</p>
              ))}
            </>
          ) : (
            <>
              <h3>核心参数与避坑</h3>
              <p>
                {activeReport.key_specs?.length
                  ? activeReport.key_specs
                      .slice(0, 4)
                      .map((s) => `${s.key}: ${s.value}${s.unit || ''}`)
                      .join(' · ')
                  : '请补一张清晰的规格参数或配料表图。'}
              </p>
              {activeReport.domain_checks?.slice(0, 3).map((dc) => (
                <p key={dc.item}>
                  [{dc.status === 'verified' ? '已核' : dc.status === 'risk' ? '风险' : '待查'}]{' '}
                  {dc.item}
                </p>
              ))}
              <h3>售后与退货</h3>
            </>
          )}
          <p>{activeReport.return_check?.summary || '退换条件待核实。'}</p>
          <a href={workbenchUrl} target="_blank" rel="noreferrer">
            <ExternalLink size={15} />
            去工作台核价、对比
          </a>
        </section>
      )}
      <section>
        <h2>
          <Crop size={18} /> 框选商品细节
        </h2>
        <p>在页面上拖出一个框，框选后只附上选中的图片。</p>
        <div className="member-pills">
          {(
            [
              ['tag', '参数/洗标'],
              ['size_chart', '尺寸/尺码表'],
              ['promo', '结算价'],
            ] as [CaptureImageRole, string][]
          ).map(([r, n]) => (
            <button
              disabled={busy || cropping || isRunning}
              key={r}
              onClick={() => handleRegionCrop(r, n)}
            >
              {n}
            </button>
          ))}
        </div>
        {stagedCrops.map((c) => (
          <div key={c.id} className="crop-preview">
            <img width={64} height={46} src={c.dataBase64} alt={c.label} />
            {c.label}
            <button
              aria-label={'移除' + c.label}
              onClick={() => setStagedCrops((all) => all.filter((x) => x.id !== c.id))}
            >
              <X size={16} />
            </button>
          </div>
        ))}
        {!!stagedCrops.length && currentRun && !isRunning && (
          <button disabled={busy} onClick={() => submitAudit(true)}>
            补到这件商品
          </button>
        )}
      </section>
      {connected && (
        <details>
          <summary>
            <Search size={14} style={{ display: 'inline', verticalAlign: '-2px' }} /> 扫搜索页挑 Top 5（只读单页）
          </summary>
          <p>打开淘宝/天猫/京东/拼多多搜索结果页后点一下，只读当前这一页，自动踢掉超预算与配件引流款。</p>
          {sessions.length > 0 ? (
            <>
              <div className="member-pills">
                <span>找品任务</span>
                {sessions.slice(0, 3).map((s) => (
                  <button
                    key={s.id}
                    aria-pressed={selectedSessionId === s.id}
                    onClick={() => setSelectedSessionId(s.id)}
                  >
                    {s.prompt.slice(0, 12)}
                  </button>
                ))}
              </div>
              <label>
                <input
                  type="checkbox"
                  checked={scanUseAI}
                  onChange={(e) => setScanUseAI(e.target.checked)}
                />{' '}
                同时用轻量 AI 写推荐与避坑理由
              </label>
              <button disabled={scanBusy || busy} onClick={() => void scanSearchPage()}>
                {scanBusy ? '正在扫描粗筛…' : '扫这一页候选'}
              </button>
            </>
          ) : (
            <p>
              还没有找品任务。{' '}
              <a href={serverUrl} target="_blank" rel="noreferrer">
                去工作台「帮我找」新建 →
              </a>
            </p>
          )}
          {scanResult && (
            <div style={{ marginTop: 8 }}>
              <small>{scanResult.triage_summary}</small>
              {(scanResult.ranked ?? [])
                .filter((r) => r.status === 'shortlist')
                .slice(0, 5)
                .map((r) => (
                  <p key={r.candidate.id} style={{ marginTop: 6 }}>
                    <b>{r.candidate.net_estimate_text || r.candidate.price_text || '待看价'}</b> ·{' '}
                    {r.candidate.url ? (
                      <a href={r.candidate.url} target="_blank" rel="noreferrer">
                        {r.candidate.title.slice(0, 32)}
                      </a>
                    ) : (
                      r.candidate.title.slice(0, 32)
                    )}
                    <br />
                    <small>{r.reasons?.[0]}</small>
                  </p>
                ))}
            </div>
          )}
        </details>
      )}
      {connected && (currentRun || recentRuns.length > 0) && (
        <details open={page?.quoteStage === 'checkout_preview' || page?.quoteStage === 'cart_subtotal'}>
          <summary>
            <Wallet size={14} style={{ display: 'inline', verticalAlign: '-2px' }} /> 记当前账号实付价（0 消耗）
          </summary>
          <p>适合在购物车/结算页，把不同账号看到的真实价格挂到同一件商品下比价。</p>
          <div className="member-pills">
            <span>账号</span>
            {accounts.map((a) => (
              <button
                key={a.account.id}
                aria-pressed={selectedAccountId === a.account.id}
                onClick={() => setSelectedAccountId(a.account.id)}
              >
                {a.account.label}
              </button>
            ))}
            <button
              aria-pressed={selectedAccountId === 'public'}
              onClick={() => setSelectedAccountId('public')}
            >
              公开价
            </button>
          </div>
          {!currentRun && recentRuns.length > 0 && (
            <div className="member-pills">
              <span>挂到商品</span>
              {recentRuns.slice(0, 3).map((r) => (
                <button
                  key={r.id}
                  aria-pressed={quoteTargetRunId === r.id}
                  onClick={() => setQuoteTargetRunId(r.id)}
                >
                  {(r.report?.title || r.input.title).slice(0, 12)}
                </button>
              ))}
            </div>
          )}
          <label>
            实付金额（元，留空则自动读当前页）
            <input
              inputMode="decimal"
              value={quoteYuan}
              placeholder="例如 159.50"
              onChange={(e) => setQuoteYuan(e.target.value)}
            />
          </label>
          <button disabled={quoteBusy || busy} onClick={() => void captureAccountQuote()}>
            {quoteBusy ? '正在读取保存…' : '抓当前页 / 保存账号价'}
          </button>
        </details>
      )}
      <details>
        <summary>采集范围</summary>
        <label>
          <input
            type="checkbox"
            checked={includeScreenshot}
            onChange={(e) => setIncludeScreenshot(e.target.checked)}
          />{' '}
          附上当前可见页面
        </label>
        <label>
          <input
            type="checkbox"
            checked={includeDetailImages}
            onChange={(e) => setIncludeDetailImages(e.target.checked)}
          />{' '}
          附上已加载的商品详情图
        </label>
        {page && (
          <small>
            {PLAT_LABEL[page.platform]} · {STAGE_LABEL[page.quoteStage]}
          </small>
        )}
      </details>
    </main>
  );
}
