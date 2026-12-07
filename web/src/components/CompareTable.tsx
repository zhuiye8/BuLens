import type { AuditRun } from '../types';
import { isApparel, priceOf, priced, reason, titleOf } from '../shop';
import { VerdictStamp } from './Primitives';
export function CompareTable({
  runs,
  onInspect,
  onUnpin,
}: {
  runs: AuditRun[];
  onInspect: (r: AuditRun) => void;
  onUnpin: (r: AuditRun) => void;
}) {
  const comparable =
    runs.length > 1 &&
    runs.every(
      (r) =>
        r.profile_id === runs[0].profile_id &&
        r.report?.category === runs[0].report?.category &&
        (r.provider_used === 'mock') === (runs[0].provider_used === 'mock'),
    );
  const pricesComparable =
    comparable &&
    !!runs[0].report?.pricing?.quote_stage &&
    runs[0].report.pricing.quote_stage !== 'unknown' &&
    runs.every(
      (r) => priced(r.report) && r.report?.pricing?.quote_stage === runs[0].report?.pricing?.quote_stage,
    );
  const cheapest = Math.min(...runs.map((r) => r.report?.pricing?.direct_net_price_cents ?? Infinity));
  const fits = runs.filter((r) => r.report?.size_advice?.status === 'match');
  const passed = runs.filter((r) => r.report?.verdict === 'PASS');
  const lowestPassingPrice = Math.min(
    ...passed.map((r) => r.report?.pricing?.direct_net_price_cents ?? Infinity),
  );
  const finalists = pricesComparable
    ? passed.filter((r) => r.report?.pricing?.direct_net_price_cents === lowestPassingPrice)
    : passed;
  const winner = comparable && finalists.length === 1 ? finalists[0] : undefined;
  return (
    <section className="comparison">
      <h3>到底买哪件？</h3>
      <p>
        {runs.length === 1
          ? '再选一件，就能一起对照。'
          : winner
            ? '优先看「' +
              titleOf(winner) +
              '」：符合购买条件' +
              (passed.length > 1 ? '，同阶段报价更低。' : '。')
            : comparable
              ? isApparel(runs[0].report)
                ? '一起看看尺码、价格和还需核实的地方。'
                : '一起看看核心参数、单价和还需核实的地方。'
              : '这些商品的购买对象、品类或示例来源不同，建议分别看。'}
      </p>
      <div className="compare-grid">
        {runs.map((r) => (
          <article key={r.id} className={winner?.id === r.id ? 'best-candidate' : undefined}>
            {winner?.id === r.id && <b className="winner-label">优先考虑</b>}
            <button className="row-title" onClick={() => onInspect(r)}>
              {titleOf(r)}
            </button>
            {r.report && (
              <>
                <VerdictStamp verdict={r.report.verdict} />
                <strong>{priceOf(r.report)}</strong>
                <small>
                  {pricesComparable && r.report.pricing.direct_net_price_cents === cheapest
                    ? '当前最低 · '
                    : ''}
                  {r.report.pricing?.quote_stage_label}
                </small>
                <p>
                  {isApparel(r.report)
                    ? r.report.size_advice?.recommended_size
                      ? (comparable && fits.length === 1 && fits[0].id === r.id
                          ? '最合身 · '
                          : '参考尺码 ') + r.report.size_advice.recommended_size
                      : '尺码待核实'
                    : r.report.unit_price?.unit_price_text ||
                      (r.report.key_specs?.length
                        ? r.report.key_specs
                            .slice(0, 2)
                            .map((s) => `${s.key} ${s.value}`)
                            .join(' · ')
                        : '参数待核实')}
                </p>
                <p>{reason(r.report)}</p>
              </>
            )}
            <button className="text-action" onClick={() => onUnpin(r)}>
              移出对比
            </button>
          </article>
        ))}
      </div>
    </section>
  );
}
