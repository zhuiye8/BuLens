export type CaptureImageRole = 'region_crop' | 'tag' | 'size_chart' | 'promo' | 'visible_tab' | 'detail';

export type QuoteStage =
  | 'detail_display'
  | 'promo_popup'
  | 'cart_subtotal'
  | 'checkout_preview'
  | 'paid_actual'
  | 'unknown';

export interface CandidateImage {
  url: string;
  role: CaptureImageRole;
  width: number;
  height: number;
  hint: string;
}

export interface ScrapedPageData {
  snapshotId: string;
  capturedAt: string;
  url: string;
  platform: 'taobao' | 'tmall' | 'jd' | 'pdd' | 'generic';
  title: string;
  selectedSku: string;
  quoteStage: QuoteStage;
  channelEntry: string;
  priceText: string;
  promoTexts: string[];
  attributesText: string;
  serviceTags: string[];
  candidates: CandidateImage[];
}

export interface CropRectResult {
  x: number;
  y: number;
  width: number;
  height: number;
  dpr: number;
}

/**
 * Self-contained strictly read-only DOM collector injected ONLY on explicit user action.
 * Never clicks buttons, modifies page content, auto-scrolls, or mutates cart/orders.
 * Masks accidental 11-digit Chinese mobile numbers before leaving the tab.
 */
export function collectReadOnlyProductDOM(): ScrapedPageData {
  const host = window.location.hostname.toLowerCase();
  const path = window.location.pathname.toLowerCase();
  let platform: ScrapedPageData['platform'] = 'generic';
  if (host.includes('tmall.')) platform = 'tmall';
  else if (host.includes('taobao.')) platform = 'taobao';
  else if (host.includes('jd.com') || host.includes('jd.hk')) platform = 'jd';
  else if (host.includes('yangkeduo.') || host.includes('pinduoduo.')) platform = 'pdd';

  const maskPhone = (s: string) => s.replace(/(^|[^\d])(1[3-9]\d)\d{4}(\d{4})(?!\d)/g, '$1$2****$3');
  const clean = (s?: string | null) => maskPhone((s || '').replace(/\s+/g, ' ').trim());

  const pickFirstText = (selectors: string[]): string => {
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      const t = clean(el?.textContent);
      if (t) return t;
    }
    return '';
  };

  const collectTexts = (selectors: string[], limit = 14): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const sel of selectors) {
      for (const el of Array.from(document.querySelectorAll(sel))) {
        const t = clean(el.textContent);
        if (t && t.length <= 140 && !seen.has(t)) {
          seen.add(t);
          out.push(t);
          if (out.length >= limit) return out;
        }
      }
    }
    return out;
  };

  // Detect quote stage honestly from URL & visible modals.
  let quoteStage: QuoteStage = 'detail_display';
  const bodySample = (document.body?.innerText || '').slice(0, 14000);
  if (
    host.includes('buy.') ||
    host.includes('trade.jd') ||
    path.includes('confirm_order') ||
    path.includes('getorderinfo') ||
    bodySample.includes('提交订单')
  ) {
    quoteStage = 'checkout_preview';
  } else if (host.includes('cart.') || path.includes('/cart')) {
    quoteStage = 'cart_subtotal';
  } else if (
    bodySample.includes('优惠明细') &&
    document.querySelector('[role="dialog"], [class*="Modal"], [class*="popup"], [class*="Drawer"]')
  ) {
    quoteStage = 'promo_popup';
  } else if (host.includes('order.') || path.includes('order_detail')) {
    quoteStage = 'paid_actual';
  }

  let channelEntry = 'PC网页';
  if (bodySample.includes('百亿补贴')) channelEntry = '百亿补贴';
  else if (bodySample.includes('直播间')) channelEntry = '直播间';
  else if (bodySample.includes('聚划算')) channelEntry = '聚划算';
  else if (bodySample.includes('首单礼金')) channelEntry = '首单礼金';

  // Canonical URL cleanup keeping item id.
  let canonicalUrl = window.location.href;
  try {
    const u = new URL(window.location.href);
    if ((platform === 'taobao' || platform === 'tmall') && u.searchParams.get('id')) {
      canonicalUrl = `${u.origin}${u.pathname}?id=${encodeURIComponent(u.searchParams.get('id') || '')}`;
    } else if (platform === 'jd' && path.endsWith('.html')) {
      canonicalUrl = `${u.origin}${u.pathname}`;
    }
  } catch {
    // keep raw href
  }

  let title = '';
  let selectedSku = '';
  let priceText = '';
  let promoTexts: string[] = [];
  let attributesText = '';
  let serviceTags: string[] = [];

  if (platform === 'taobao' || platform === 'tmall') {
    title =
      pickFirstText([
        'h1[class*="mainTitle"]',
        '[class*="ItemTitle--mainTitle"]',
        '.tb-main-title',
        'h1',
      ]) || clean(document.title);
    const skuParts = collectTexts(
      [
        '[class*="valueItem"][class*="isSelected"]',
        '[class*="skuItem"][class*="selected"]',
        '[class*="isSelected--"]',
        '.tb-selected a',
        '.tb-selected span',
      ],
      6,
    );
    selectedSku = skuParts.join(' / ');
    priceText = pickFirstText([
      '[class*="Price--priceText"]',
      '[class*="highlightPrice"]',
      '[class*="beltPrice"]',
      '.tm-price',
      '.tb-rmb-num',
    ]);
    promoTexts = collectTexts([
      '[class*="Coupon--"]',
      '[class*="Promotion--"]',
      '[class*="belt--"]',
      '[class*="tagItem"]',
      '[class*="subPrice"]',
      '[class*="discountDetail"]',
    ]);
    attributesText = collectTexts(
      [
        '[class*="Attrs--attr"]',
        '[class*="infoItem--"]',
        '[class*="generalParamsInfoItem"]',
        '#attributes li',
        '#J_AttrUL li',
      ],
      45,
    ).join('\n');
    serviceTags = collectTexts([
      '[class*="Service--"]',
      '[class*="guarantee"]',
      '[class*="commitment"]',
    ]);
  } else if (platform === 'jd') {
    title =
      pickFirstText(['.sku-name', '[class*="item-title"]', 'h1']) ||
      clean(document.title);
    const skuParts = collectTexts(
      ['#choose-attrs .item.selected', '[class*="sku"][class*="selected"]'],
      6,
    );
    selectedSku = skuParts.join(' / ');
    priceText = pickFirstText(['.p-price .price', '.summary-price .p-price', '[class*="price-num"]']);
    promoTexts = collectTexts(['.prom-item', '.J-prom-wrap .hl_red', '.quan-item', '.summary-quan']);
    attributesText = collectTexts(
      ['.parameter2 li', '.Ptable-item', '.detail-list li'],
      45,
    ).join('\n');
    serviceTags = collectTexts(['#service-support li', '.support-list li', '.service-item']);
  } else {
    title = pickFirstText(['h1', 'h2']) || clean(document.title);
    promoTexts = collectTexts(['[class*="coupon"]', '[class*="promo"]', '[class*="discount"]'], 8);
  }

  if (bodySample.includes('7天无理由') && !serviceTags.some((t) => t.includes('7天无理由'))) {
    serviceTags.push('7天无理由退货');
  }
  if (bodySample.includes('运费险') && !serviceTags.some((t) => t.includes('运费险'))) {
    serviceTags.push('退货运费险');
  }
  if (bodySample.includes('不支持7天') || bodySample.includes('不支持七天')) {
    serviceTags.push('不支持7天无理由退货');
  }

  // Classify and prioritize detail images WITHOUT blindly stripping CDN suffixes (preserves real currentSrc!).
  const tagKeywords = ['成分', '面料', '水洗标', '洗涤', '吊牌', '材质', '执行标准', '绒子', '充绒', '质检'];
  const sizeKeywords = ['尺码', '尺寸', '平铺', '大腿围', '裤长', '衣长', '胸围', '鞋码', '试穿', 'size'];
  const promoKeywords = ['优惠', '满减', '到手', '立减', '消费券', '活动'];

  const detailSelectors = [
    '[class*="descV8-singleImage"] img',
    '[class*="desc-root"] img',
    '[class*="richText"] img',
    '#description img',
    '#J-detail-content img',
    '.detail-content img',
    '.ssd-module-wrap img',
    'img',
  ];

  const seenUrls = new Set<string>();
  const scored: Array<CandidateImage & { rank: number }> = [];

  const normalizeImgUrl = (raw?: string | null): string => {
    if (!raw) return '';
    let s = raw.trim();
    if (s.startsWith('data:') || s.startsWith('blob:') || s.endsWith('.svg') || s.endsWith('.gif')) {
      return '';
    }
    if (s.startsWith('//')) s = `https:${s}`;
    if (!s.startsWith('http://') && !s.startsWith('https://')) return '';
    return s;
  };

  const contextTextFor = (el: HTMLImageElement): string => {
    const pieces = [
      el.alt || '',
      el.title || '',
      el.parentElement?.getAttribute('aria-label') || '',
      el.closest('section, div, table')?.previousElementSibling?.textContent?.slice(0, 80) || '',
      el.parentElement?.textContent?.slice(0, 80) || '',
    ];
    return pieces.join(' ').toLowerCase();
  };

  for (let sIdx = 0; sIdx < detailSelectors.length; sIdx++) {
    const sel = detailSelectors[sIdx];
    if (!sel) continue;
    const inDetailContainer = sIdx < detailSelectors.length - 1;
    const nodes = Array.from(document.querySelectorAll(sel)).filter(
      (el): el is HTMLImageElement => el instanceof HTMLImageElement,
    );
    for (const img of nodes) {
      // Skip explicit recommendation / footer carousels so budget isn't polluted.
      if (img.closest('[class*="recommend"], [class*="Recommend"], [class*="similar"], [class*="footer"], footer, nav')) {
        continue;
      }
      const rect = img.getBoundingClientRect();
      const natW = img.naturalWidth || Math.round(rect.width) || 0;
      const natH = img.naturalHeight || Math.round(rect.height) || 0;
      if (natW > 0 && natW < 200 && natH < 200) continue;

      // Prefer real rendered currentSrc / lazy-load src without altering CDN query/suffixes.
      const rawUrl =
        img.currentSrc ||
        img.getAttribute('data-src') ||
        img.getAttribute('data-lazyload') ||
        img.getAttribute('data-ks-lazyload') ||
        img.src;
      const url = normalizeImgUrl(rawUrl);
      if (!url || seenUrls.has(url)) continue;
      if (/avatar|icon|logo|tps-\d{2}-\d{2}|blank\.|spacer/i.test(url)) continue;
      seenUrls.add(url);

      const ctx = contextTextFor(img);
      let role: CaptureImageRole = 'detail';
      let rank = inDetailContainer ? 40 : 60;
      let hint = inDetailContainer ? '详情图' : '页面图';
      if (tagKeywords.some((k) => ctx.includes(k))) {
        role = 'tag';
        rank = 10;
        hint = '疑似成分/洗标';
      } else if (sizeKeywords.some((k) => ctx.includes(k))) {
        role = 'size_chart';
        rank = 15;
        hint = '疑似尺码表';
      } else if (promoKeywords.some((k) => ctx.includes(k))) {
        role = 'promo';
        rank = 25;
        hint = '疑似优惠说明';
      }
      // Slightly prefer wide rectangular parameter/chart images over ultra-square main avatars.
      if (inDetailContainer && natW >= 500 && natH >= 200 && natH <= 1800) {
        rank -= 3;
      }
      scored.push({ url, role, width: natW, height: natH, hint, rank });
    }
    if (inDetailContainer && scored.length >= 16) break;
  }

  scored.sort((a, b) => a.rank - b.rank);
  const candidates: CandidateImage[] = scored.slice(0, 12).map(({ url, role, width, height, hint }) => ({
    url,
    role,
    width,
    height,
    hint,
  }));

  return {
    snapshotId: `snap_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    capturedAt: new Date().toISOString(),
    url: canonicalUrl,
    platform,
    title: title.slice(0, 240),
    selectedSku: selectedSku.slice(0, 140),
    quoteStage,
    channelEntry,
    priceText: priceText.slice(0, 120),
    promoTexts,
    attributesText: attributesText.slice(0, 4000),
    serviceTags,
    candidates,
  };
}

/**
 * Temporary interactive drag-to-crop overlay injected ONLY when the user clicks "框选局部截图".
 * Removes itself completely before resolving so captureVisibleTab gets clean, native-DPR pixels.
 */
export function startRegionCropOverlay(label: string): Promise<CropRectResult | null> {
  return new Promise((resolve) => {
    const existing = document.getElementById('__buylens_crop_overlay__');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = '__buylens_crop_overlay__';
    Object.assign(overlay.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '2147483647',
      background: 'rgba(16, 17, 19, 0.28)',
      cursor: 'crosshair',
      userSelect: 'none',
    });

    const tip = document.createElement('div');
    tip.textContent = `拖动框选「${label}」（松开即截取，按 Esc 取消；请避开手机号与收货地址）`;
    Object.assign(tip.style, {
      position: 'fixed',
      top: '14px',
      left: '50%',
      transform: 'translateX(-50%)',
      background: '#16181d',
      color: '#ffffff',
      fontSize: '12px',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      padding: '6px 12px',
      borderRadius: '8px',
      boxShadow: '0 4px 16px rgba(0,0,0,0.35)',
      pointerEvents: 'none',
    });

    const box = document.createElement('div');
    Object.assign(box.style, {
      position: 'fixed',
      border: '2px solid #147a5e',
      background: 'rgba(20, 122, 94, 0.12)',
      display: 'none',
      pointerEvents: 'none',
    });

    overlay.appendChild(tip);
    overlay.appendChild(box);
    document.documentElement.appendChild(overlay);

    let startX = 0;
    let startY = 0;
    let dragging = false;

    const cleanup = () => {
      window.removeEventListener('keydown', onKey, true);
      overlay.remove();
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cleanup();
        resolve(null);
      }
    };
    window.addEventListener('keydown', onKey, true);

    overlay.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      box.style.left = `${startX}px`;
      box.style.top = `${startY}px`;
      box.style.width = '0px';
      box.style.height = '0px';
      box.style.display = 'block';
    });

    overlay.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const x = Math.min(startX, e.clientX);
      const y = Math.min(startY, e.clientY);
      const w = Math.abs(e.clientX - startX);
      const h = Math.abs(e.clientY - startY);
      box.style.left = `${x}px`;
      box.style.top = `${y}px`;
      box.style.width = `${w}px`;
      box.style.height = `${h}px`;
    });

    overlay.addEventListener('mouseup', (e) => {
      if (!dragging) return;
      dragging = false;
      const x = Math.min(startX, e.clientX);
      const y = Math.min(startY, e.clientY);
      const w = Math.abs(e.clientX - startX);
      const h = Math.abs(e.clientY - startY);
      cleanup();
      if (w < 24 || h < 24) {
        resolve(null);
        return;
      }
      // Wait 2 animation frames so browser repaints without overlay before screenshot capture.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          resolve({
            x,
            y,
            width: w,
            height: h,
            dpr: window.devicePixelRatio || 1,
          });
        });
      });
    });
  });
}

export interface ScannedSearchCandidate {
  platform: 'taobao' | 'tmall' | 'jd' | 'pdd' | 'generic';
  source: 'page_scan';
  title: string;
  url: string;
  image_url?: string;
  shop_name?: string;
  price_text?: string;
  sales_text?: string;
  tags?: string[];
  channel_entry?: string;
}

export interface SearchPageScanResult {
  platform: 'taobao' | 'tmall' | 'jd' | 'pdd' | 'generic';
  isSearchPage: boolean;
  pageUrl: string;
  pageTitle: string;
  candidates: ScannedSearchCandidate[];
}

/**
 * Self-contained strictly read-only single-page search result collector.
 * Executed ONLY on explicit user click; never clicks, auto-paginates, scrolls, or mutates DOM.
 */
export function collectReadOnlySearchResults(): SearchPageScanResult {
  const host = window.location.hostname.toLowerCase();
  const path = window.location.pathname.toLowerCase();
  const href = window.location.href;

  let platform: SearchPageScanResult['platform'] = 'generic';
  if (host.includes('tmall.')) platform = 'tmall';
  else if (host.includes('taobao.')) platform = 'taobao';
  else if (host.includes('jd.com') || host.includes('jd.hk')) platform = 'jd';
  else if (host.includes('yangkeduo.') || host.includes('pinduoduo.')) platform = 'pdd';

  const isSearchPage =
    host.startsWith('s.taobao.') ||
    host.startsWith('search.jd.') ||
    host.startsWith('list.tmall.') ||
    host.startsWith('list.jd.') ||
    path.includes('search') ||
    href.includes('search_key=') ||
    href.includes('keyword=');

  const maskPhone = (s: string) => s.replace(/(^|[^\d])(1[3-9]\d)\d{4}(\d{4})(?!\d)/g, '$1$2****$3');
  const clean = (s?: string | null) => maskPhone((s || '').replace(/\s+/g, ' ').trim());
  const absUrl = (raw?: string | null) => {
    const t = (raw || '').trim();
    if (!t || t.startsWith('javascript:')) return '';
    if (t.startsWith('//')) return 'https:' + t;
    if (t.startsWith('http://') || t.startsWith('https://')) return t;
    try {
      return new URL(t, window.location.origin).href;
    } catch {
      return '';
    }
  };
  const pickText = (root: ParentNode, selectors: string[]) => {
    for (const sel of selectors) {
      if (!sel) continue;
      const el = root.querySelector(sel);
      const t = clean(el?.textContent);
      if (t) return t;
    }
    return '';
  };

  let channelEntry = '搜索结果页';
  const bodyHead = (document.body?.innerText || '').slice(0, 4000);
  if (bodyHead.includes('百亿补贴')) channelEntry = '百亿补贴';

  const results: ScannedSearchCandidate[] = [];
  const seenUrl = new Set<string>();
  const pushCard = (c: ScannedSearchCandidate) => {
    const title = clean(c.title).slice(0, 140);
    if (!title || title.length < 4) return;
    const url = absUrl(c.url);
    const key = url || title.toLowerCase();
    if (seenUrl.has(key)) return;
    seenUrl.add(key);
    results.push({ ...c, title, url });
  };

  if (platform === 'jd') {
    const cards = document.querySelectorAll('#J_goodsList .gl-item, [class*="goods-item"], [data-sku]');
    for (const card of Array.from(cards)) {
      if (results.length >= 40) break;
      const anchor = card.querySelector('.p-name a, a[href*="item.jd.com"]');
      const hrefAttr = anchor instanceof HTMLAnchorElement ? anchor.getAttribute('href') : '';
      const sku = card.getAttribute('data-sku');
      const url = hrefAttr || (sku ? `https://item.jd.com/${sku}.html` : '');
      const title =
        pickText(card, ['.p-name em', '.p-name a', '[class*="title"]']) ||
        (anchor?.getAttribute('title') || '');
      const priceText = pickText(card, ['.p-price strong i', '.p-price strong', '[class*="price"]']);
      const shopName = pickText(card, ['.p-shop a', '.p-shop', '[class*="shop"]']);
      const salesText = pickText(card, ['.p-commit strong', '.p-commit a', '[class*="comment"]']);
      const imgEl = card.querySelector('.p-img img, img');
      const imageUrl =
        imgEl instanceof HTMLImageElement
          ? absUrl(imgEl.getAttribute('data-lazy-img') || imgEl.currentSrc || imgEl.src)
          : '';
      const tags: string[] = [];
      for (const icon of Array.from(card.querySelectorAll('.p-icons i, [class*="tag"]')).slice(0, 5)) {
        const t = clean(icon.textContent);
        if (t && t.length <= 16 && !tags.includes(t)) tags.push(t);
      }
      pushCard({
        platform: 'jd',
        source: 'page_scan',
        title,
        url,
        image_url: imageUrl || undefined,
        shop_name: shopName || undefined,
        price_text: priceText || undefined,
        sales_text: salesText || undefined,
        tags: tags.length ? tags : undefined,
        channel_entry: channelEntry,
      });
    }
  } else if (platform === 'taobao' || platform === 'tmall') {
    const cards = document.querySelectorAll(
      '[class*="doubleCardWrapper"], [class*="Card--doubleCard"], [class*="contentInner"], .product, .item',
    );
    for (const card of Array.from(cards)) {
      if (results.length >= 40) break;
      const anchor =
        card instanceof HTMLAnchorElement
          ? card
          : card.querySelector('a[href*="item.taobao.com"], a[href*="detail.tmall.com"], a[href*="click.simba"], a[href]');
      const url = anchor instanceof HTMLAnchorElement ? anchor.getAttribute('href') || '' : '';
      if (!url) continue;
      const title = pickText(card, [
        '[class*="Title--title"] span',
        '[class*="Title--title"]',
        '[class*="title--"]',
        '.productTitle a',
        'h2',
      ]);
      const priceInt = pickText(card, ['[class*="priceInt"]']);
      const priceFloat = pickText(card, ['[class*="priceFloat"]']);
      const priceText = priceInt
        ? `¥${priceInt}${priceFloat}`
        : pickText(card, ['[class*="Price--price"]', '.productPrice em', '[class*="price"]']);
      const shopName = pickText(card, ['[class*="shopNameText"]', '[class*="ShopInfo--"]', '.productShop-name']);
      const salesText = pickText(card, ['[class*="realSales"]', '[class*="deal"]', '.productStatus em']);
      const imgEl = card.querySelector('img');
      const imageUrl = imgEl instanceof HTMLImageElement ? absUrl(imgEl.currentSrc || imgEl.src) : '';
      const isTmall = url.includes('tmall.com') || platform === 'tmall';
      pushCard({
        platform: isTmall ? 'tmall' : 'taobao',
        source: 'page_scan',
        title,
        url,
        image_url: imageUrl || undefined,
        shop_name: shopName || undefined,
        price_text: priceText || undefined,
        sales_text: salesText || undefined,
        channel_entry: channelEntry,
      });
    }
  }

  // Generic / PDD fallback: scan visible product links containing a price token.
  if (results.length < 3) {
    const anchors = document.querySelectorAll('a[href]');
    for (const a of Array.from(anchors)) {
      if (results.length >= 36) break;
      if (!(a instanceof HTMLAnchorElement)) continue;
      const rawHref = a.getAttribute('href') || '';
      if (
        !rawHref ||
        rawHref.startsWith('#') ||
        (platform === 'generic' && !/item|goods|product|detail|sku/i.test(rawHref))
      ) {
        continue;
      }
      const box = a.closest('article, li, [class*="card"], [class*="item"], [class*="goods"]') || a;
      const txt = clean(box.textContent);
      if (txt.length < 8 || txt.length > 420) continue;
      const pm = txt.match(/[¥￥]\s*\d+(?:\.\d{1,2})?/);
      if (!pm) continue;
      const title = clean(
        a.getAttribute('title') ||
          pickText(box, ['h2', 'h3', '[class*="title"]', '[class*="name"]']) ||
          txt.replace(pm[0], '').slice(0, 80),
      );
      const imgEl = box.querySelector('img');
      const imageUrl = imgEl instanceof HTMLImageElement ? absUrl(imgEl.currentSrc || imgEl.src) : '';
      pushCard({
        platform,
        source: 'page_scan',
        title,
        url: rawHref,
        image_url: imageUrl || undefined,
        price_text: pm[0],
        channel_entry: channelEntry,
      });
    }
  }

  return {
    platform,
    isSearchPage,
    pageUrl: href,
    pageTitle: clean(document.title),
    candidates: results,
  };
}
