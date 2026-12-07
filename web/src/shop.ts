import type { AccountQuote, AuditReport, AuditRun } from './types';

export const titleOf = (r: AuditRun) => r.report?.title || r.input?.title || '商品截图';
export const isSample = (r: AuditRun) => r.provider_used === 'mock' || r.source === 'demo';
export const isFastPath = (r: AuditRun) =>
  r.provider_used === 'fast_path' || r.report?.fast_path_reason === 'share_link_only';

const APPAREL_CATS = new Set(['pants', 'tops_midlayer', 'shoes', 'outerwear']);

export function isApparel(r?: AuditReport): boolean {
  if (!r) return false;
  if (typeof r.is_apparel === 'boolean') return r.is_apparel;
  return APPAREL_CATS.has(r.category);
}

const CAT_LABELS: Record<string, string> = {
  pants: '裤装',
  tops_midlayer: '上衣',
  shoes: '鞋履',
  outerwear: '外套',
  food: '食品生鲜',
  home: '家居家装',
  pet: '宠物用品',
  electronics: '数码家电',
  daily: '日用耗材',
  other: '通用商品',
};

export function categoryLabelOf(cat?: string, sub?: string): string {
  if (sub?.trim()) return sub.trim();
  return CAT_LABELS[cat || ''] || '通用商品';
}

export function isHouseholdProfile(id?: string, kind?: string): boolean {
  return id === 'household' || kind === 'household';
}

export function lowestQuoteOf(r: AuditRun): AccountQuote | undefined {
  const qs = r.account_quotes?.filter((q) => q.observed_total_cents > 0) ?? [];
  if (!qs.length) return undefined;
  return qs.reduce((best, cur) =>
    cur.observed_total_cents + (cur.shipping_cents ?? 0) <
    best.observed_total_cents + (best.shipping_cents ?? 0)
      ? cur
      : best,
  );
}

export function priced(r?: AuditReport) {
  const p = r?.pricing;
  return !!p && (p.observed_platform_total_cents != null || p.listed_price_cents > 0);
}

export const priceOf = (r?: AuditReport) =>
  priced(r) ? r!.pricing.observed_platform_total_text || r!.pricing.direct_net_price_text : '待核价';

export function reason(r: AuditReport) {
  if (r.fast_path_reason === 'share_link_only') {
    return '仅收到分享链接（0 消耗）· 请打开商品页用侧栏抓取，或贴 1-2 张截图补审。';
  }
  return (
    r.red_flags?.[0]?.title ||
    r.next_screenshot_hints?.[0] ||
    r.warnings?.[0]?.title ||
    (r.verdict === 'PASS' ? '核心参数、价格与退换保障符合条件。' : '商品信息需要再核对。')
  );
}

export function bundle(r?: AuditReport) {
  const p = r?.pricing;
  return p?.has_real_basket && p.has_refund_evidence && p.bundle_applicable
    ? p.bundle_net_price_text
    : '';
}

export function looksLikeBareShareLink(text: string, fileCount: number): boolean {
  if (fileCount > 0) return false;
  const t = text.trim();
  if (!t) return false;
  const hasLink =
    /https?:\/\/|3\.cn\/|tb\.cn\/|jd\.com|taobao\.com|tmall\.com|yangkeduo|pinduoduo|jkl=@|复制文案打开|点击链接直接打开/i.test(
      t,
    );
  if (!hasLink) return false;
  const cleaned = t
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/￥[A-Za-z0-9]{6,}￥|₴[A-Za-z0-9]+₴/g, ' ');
  const hasPrice = /(?:[¥￥]\s*\d+|\d+(?:\.\d{1,2})?\s*元|(?:到手|券后|实付|标价)\s*[:：]?\s*\d+)/.test(
    cleaned,
  );
  return !hasPrice;
}

export function membershipLabel(m?: string): string {
  switch (m) {
    case '88vip':
      return '88VIP';
    case 'jd_plus':
      return 'JD PLUS';
    case 'pdd_month_card_v3':
      return '省钱月卡 V3';
    case 'pdd_month_card':
      return '省钱月卡';
    default:
      return '普通号';
  }
}

export function healthLabel(h?: string): string {
  switch (h) {
    case 'fresh_white':
      return '白号 / 新人权重';
    case 'return_sensitive':
      return '近期退货偏多（慎拆单）';
    default:
      return '正常';
  }
}

export function voucherLayerLabel(layer: string): string {
  switch (layer) {
    case 'platform_after_discount':
      return '88VIP / 平台消费券（折后门槛）';
    case 'cross_store':
      return '跨店满减';
    case 'jd_jing_quan':
      return '京东京券（无门槛可叠加）';
    case 'jd_dong_quan':
      return '京东东券（满减，与京券互斥）';
    case 'jd_plus_subsidy':
      return 'JD PLUS 超级补贴（可跨层叠）';
    case 'pdd_month_voucher':
      return '拼多多省钱月卡满减券';
    case 'store_coupon':
      return '指定店铺券';
    default:
      return layer;
  }
}

export function isVoucherExpired(expiresAt?: string): boolean {
  const raw = (expiresAt || '').trim();
  if (!raw) return false;
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? new Date(raw + 'T23:59:59')
    : new Date(raw);
  return !Number.isNaN(parsed.getTime()) && Date.now() > parsed.getTime();
}

export function centsToYuanInput(cents?: number): string {
  if (!cents) return '';
  return (cents / 100).toFixed(cents % 100 === 0 ? 0 : 2);
}

export function yuanInputToCents(raw: string): number {
  const s = raw.trim();
  if (!s) return 0;
  const m = s.match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!m) return 0;
  const whole = parseInt(m[1], 10);
  const frac = parseInt((m[2] || '').padEnd(2, '0'), 10);
  return whole * 100 + frac;
}
