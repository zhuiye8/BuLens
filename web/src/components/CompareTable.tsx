import { Button } from 'glisse';
import { ExternalLink, PinOff } from 'lucide-react';
import type { AuditRun } from '../types';
import {
  VerdictStamp,
  categoryLabel,
  materialPartLabel,
  platformLabel,
  quoteStageLabel,
} from './Primitives';

export function CompareTable({
  runs,
  onInspect,
  onUnpin,
}: {
  runs: AuditRun[];
  onInspect: (run: AuditRun) => void;
  onUnpin: (run: AuditRun) => void;
}) {
  if (runs.length === 0) return null;

  return (
    <section
      aria-label="候选商品横向对比表"
      className="bl-panel overflow-hidden"
    >
      <div
        className="px-5 py-3 border-b flex flex-wrap items-center justify-between gap-2"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'color-mix(in srgb, var(--bg-subtle) 58%, transparent)' }}
      >
        <div className="text-xs font-semibold tracking-wide" style={{ color: 'var(--fg-secondary)' }}>
          横向对比账本 · <span className="tabular">{runs.length}</span>&nbsp;件候选
        </div>
        <span className="text-xs" style={{ color: 'var(--fg-muted)' }}>
          点击商品名展开完整证据与尺码矩阵
        </span>
      </div>
      <div className="overflow-x-auto bl-thin-scroll">
        <table className="w-full border-collapse text-left text-sm min-w-[780px]">
          <thead>
            <tr
              className="border-b text-xs font-medium"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--fg-muted)' }}
            >
              <th className="py-2.5 px-5 w-60 font-medium">商品 / 成员</th>
              <th className="py-2.5 px-3 w-32 font-medium">结论</th>
              <th className="py-2.5 px-3 text-right w-28 font-medium">单件直买</th>
              <th className="py-2.5 px-3 text-right w-36 font-medium">凑单折算净价</th>
              <th className="py-2.5 px-3 w-48 font-medium">真实主材质 / 克重</th>
              <th className="py-2.5 px-3 w-28 font-medium">推荐尺码</th>
              <th className="py-2.5 px-3 w-32 font-medium">退换保障</th>
              <th className="py-2.5 px-5 text-right w-24 font-medium">操作</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((run) => {
              const rep = run.report;
              const topMats = (rep?.material_summary.items ?? [])
                .slice(0, 3)
                .map((m) => {
                  const p = materialPartLabel(m.part);
                  return `${p ? `[${p}]` : ''}${m.name}\u00A0${m.percent}%`;
                })
                .join(' · ');
              const stageText = quoteStageLabel(
                rep?.pricing?.quote_stage || run.input.quote_stage,
                rep?.pricing?.quote_stage_label,
              );
              const skuText = rep?.color_or_sku || rep?.pricing?.selected_sku || run.input.selected_sku || '';
              const memberCount = Object.keys(run.member_reports ?? {}).length;
              const matDisplay =
                topMats ||
                rep?.material_summary.upper_material ||
                '待补水洗标';
              const extraWeight = rep?.material_summary.fabric_weight_gsm
                ? ` · ${rep.material_summary.fabric_weight_gsm}\u00A0g`
                : rep?.material_summary.fabric_weight_oz
                  ? ` · ${rep.material_summary.fabric_weight_oz}\u00A0oz`
                  : rep?.material_summary.sole_thickness_cm
                    ? ` · 底厚\u00A0${rep.material_summary.sole_thickness_cm}\u00A0cm`
                    : '';

              return (
                <tr
                  key={run.id}
                  className="ledger-row border-b last:border-b-0 align-top"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <td className="py-3.5 px-5">
                    <button
                      type="button"
                      onClick={() => onInspect(run)}
                      className="text-left text-[13.5px] font-semibold hover:underline line-clamp-2 cursor-pointer"
                      style={{ color: 'var(--fg-primary)' }}
                    >
                      {rep?.title || run.input.title}
                    </button>
                    <div className="mt-1 text-xs flex flex-wrap items-center gap-x-1.5 gap-y-0.5" style={{ color: 'var(--fg-muted)' }}>
                      <span>{platformLabel(rep?.platform || run.input.platform)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{categoryLabel(rep?.category || run.input.category_hint)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{run.profile_name}{memberCount > 1 ? ` (+${memberCount - 1})` : ''}</span>
                      {stageText && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{stageText}</span>
                        </>
                      )}
                    </div>
                    {skuText && (
                      <div className="mt-0.5 text-[11px] truncate" style={{ color: 'var(--fg-secondary)' }}>
                        SKU：{skuText}
                      </div>
                    )}
                  </td>
                  <td className="py-3.5 px-3">
                    {rep ? (
                      <VerdictStamp verdict={rep.verdict} size="sm" />
                    ) : (
                      <span className="text-xs" style={{ color: 'var(--fg-muted)' }}>
                        {run.status}
                      </span>
                    )}
                    {rep && (rep.red_flags ?? []).length > 0 && (
                      <div className="text-[11.5px] mt-1.5 line-clamp-2 leading-snug" style={{ color: 'var(--reject-fg)' }}>
                        {rep.red_flags[0].title}
                      </div>
                    )}
                  </td>
                  <td className="py-3.5 px-3 text-right tabular font-semibold">
                    {rep ? rep.pricing.direct_net_price_text : '—'}
                    {rep?.pricing.observed_mismatch && rep.pricing.observed_platform_total_text && (
                      <div className="text-[11px] font-medium" style={{ color: 'var(--warn-fg)' }}>
                        实测 {rep.pricing.observed_platform_total_text}
                      </div>
                    )}
                    {rep?.pricing.strike_price_text && (
                      <div className="text-[11px] font-normal line-through" style={{ color: 'var(--fg-muted)' }}>
                        {rep.pricing.strike_price_text}
                      </div>
                    )}
                  </td>
                  <td className="py-3.5 px-3 text-right tabular">
                    {rep?.pricing.bundle_applicable ? (
                      <>
                        <div className="font-semibold" style={{ color: 'var(--pass-fg)' }}>
                          实篮&nbsp;{rep.pricing.bundle_net_price_text}
                        </div>
                        {rep.pricing.bundle_addon_needed_text && (
                          <div className="text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                            凑&nbsp;{rep.pricing.bundle_addon_needed_text}
                          </div>
                        )}
                      </>
                    ) : rep?.pricing.theoretical_bundle_hidden ? (
                      <span className="text-xs" style={{ color: 'var(--fg-muted)' }}>
                        待核实（默认收起）
                      </span>
                    ) : (
                      <span className="text-xs" style={{ color: 'var(--fg-muted)' }}>
                        无需凑单
                      </span>
                    )}
                  </td>
                  <td className="py-3.5 px-3 text-xs tabular leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
                    {matDisplay}
                    {extraWeight}
                  </td>
                  <td className="py-3.5 px-3 text-xs">
                    {rep?.size_advice.recommended_size ? (
                      <span className="font-semibold text-sm tabular" style={{ color: 'var(--fg-primary)' }}>
                        {rep.size_advice.recommended_size}&nbsp;码
                      </span>
                    ) : (
                      <span style={{ color: 'var(--fg-muted)' }}>
                        {rep?.size_advice.status === 'veto' ? '全码淘汰' : '—'}
                      </span>
                    )}
                  </td>
                  <td className="py-3.5 px-3 text-xs" style={{ color: 'var(--fg-secondary)' }}>
                    {rep?.return_check.summary || '—'}
                  </td>
                  <td className="py-3.5 px-5 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      {(rep?.product_url || run.input.url) && (
                        <a
                          href={rep?.product_url || run.input.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label="打开原商品链接"
                          className="btn-press w-7 h-7 rounded-full border inline-flex items-center justify-center"
                          style={{
                            borderColor: 'var(--border-default)',
                            backgroundColor: 'var(--lg-field-glass)',
                            color: 'var(--info-fg)',
                          }}
                        >
                          <ExternalLink size={12.5} strokeWidth={1.9} aria-hidden="true" />
                        </a>
                      )}
                      {run.pinned && (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => onUnpin(run)}
                          aria-label="取消固定对比"
                          icon={<PinOff strokeWidth={1.9} aria-hidden="true" />}
                        />
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
