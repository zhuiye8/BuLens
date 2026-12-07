import type { AuditRun, AuditReport } from './types';
export const titleOf = (r: AuditRun) => r.report?.title || r.input?.title || '商品截图';
export const isSample = (r: AuditRun) => r.provider_used === 'mock' || r.source === 'demo';
export function priced(r?: AuditReport) {
  const p = r?.pricing;
  return !!p && (p.observed_platform_total_cents != null || p.listed_price_cents > 0);
}
export const priceOf = (r?: AuditReport) =>
  priced(r) ? r!.pricing.observed_platform_total_text || r!.pricing.direct_net_price_text : '待核价';
export function reason(r: AuditReport) {
  return (
    r.red_flags?.[0]?.title ||
    r.next_screenshot_hints?.[0] ||
    r.warnings?.[0]?.title ||
    (r.verdict === 'PASS' ? '符合这位家人的购买条件。' : '商品信息需要再核对。')
  );
}
export function bundle(r?: AuditReport) {
  const p = r?.pricing;
  return p?.has_real_basket && p.has_refund_evidence && p.bundle_applicable
    ? p.bundle_net_price_text
    : '';
}
