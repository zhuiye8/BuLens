import { useEffect, useState } from 'react';
import { api } from '../api';
import type { AuditRun, MaterialEntry } from '../types';
import { priceOf } from '../shop';
import { GlassSelect, materialPartLabel, VerdictStamp } from './Primitives';

type SizeRow = { size: string; [key: string]: number | string | number[] | null };
type Changes = {
  listed?: string;
  observed?: string;
  partner?: string;
  freight?: string;
  seven_day?: string;
  refund_evidence?: boolean;
  materials?: MaterialEntry[];
  sizes?: SizeRow[];
  flat_lay?: string;
};
const measurements: Record<string, string> = {
  thigh_width_cm: '平铺大腿宽 cm',
  leg_opening_cm: '裤脚宽 cm',
  length_cm: '衣长 / 裤长 cm',
  chest_width_cm: '胸宽 cm',
  waist_cm: '腰围 cm',
  hip_cm: '臀围 cm',
  shoulder_cm: '肩宽 cm',
  foot_length_mm: '脚长 mm',
};
const answers = [
  { value: 'unknown', label: '不清楚' },
  { value: 'yes', label: '有' },
  { value: 'no', label: '没有' },
];
export function FactEditor({ run, onSaved }: { run: AuditRun; onSaved: (r: AuditRun) => void }) {
  const [changes, setChanges] = useState<Changes>({});
  const [preview, setPreview] = useState<AuditRun>();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const facts = run.extracted as
    | {
        pricing?: Record<string, number | boolean>;
        composition?: { items?: MaterialEntry[] };
        size_chart?: { rows?: SizeRow[]; is_flat_lay?: string };
      }
    | undefined;
  const materials = changes.materials ?? facts?.composition?.items ?? [];
  const rows = changes.sizes ?? facts?.size_chart?.rows ?? [];
  const dirty = Object.keys(changes).length > 0;
  function update(patch: Changes) {
    setChanges((prev) => ({ ...prev, ...patch }));
    setPreview(undefined);
    setError('');
  }
  useEffect(() => {
    if (!dirty) return;
    let current = true;
    const timer = setTimeout(
      () =>
        api
          .correctFacts(run.id, run.updated_at, changes)
          .then((r) => {
            if (current) setPreview(r.run);
          })
          .catch((e) => {
            if (current) setError(e.message);
          }),
      240,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [changes, dirty, run.id, run.updated_at]);
  async function save() {
    setSaving(true);
    try {
      const res = await api.correctFacts(run.id, run.updated_at, changes, true);
      onSaved(res.run);
      setChanges({});
      setPreview(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  }
  function money(label: string, key: 'listed' | 'observed' | 'partner', source: string) {
    return (
      <label>
        {label}
        <input
          inputMode="decimal"
          placeholder="未填写"
          value={changes[key] ?? String(facts?.pricing?.[source] ?? '')}
          onChange={(e) => update({ [key]: e.target.value })}
        />
      </label>
    );
  }
  function editMaterial(index: number, patch: Partial<MaterialEntry>) {
    update({ materials: materials.map((m, i) => (i === index ? { ...m, ...patch } : m)) });
  }
  function editSize(index: number, patch: Partial<SizeRow>) {
    update({ sizes: rows.map((m, i) => (i === index ? Object.assign({}, m, patch) : m)) });
  }
  return (
    <div className="editor">
      <div className="field-grid">
        {money('商品标价（元）', 'listed', 'listed_price_yuan')}
        {money('结算页这件的到手价（元）', 'observed', 'platform_observed_total_yuan')}
        {money('参加同一活动的其他商品合计（元）', 'partner', 'basket_other_items_yuan')}
        {(['freight', 'seven_day'] as const).map((k) => {
          const label = k === 'freight' ? '有运费险吗？' : '支持七天无理由吗？';
          const v =
            run.report?.return_check?.[k === 'freight' ? 'freight_insurance' : 'seven_day_return'];
          return (
            <label key={k}>
              {label}
              <GlassSelect
                ariaLabel={label}
                options={answers}
                value={changes[k] ?? (v == null ? 'unknown' : v ? 'yes' : 'no')}
                onValueChange={(value) => update({ [k]: value })}
              />
            </label>
          );
        })}
      </div>
      <label className="check">
        <input
          type="checkbox"
          checked={changes.refund_evidence ?? Boolean(facts?.pricing?.has_refund_evidence)}
          onChange={(e) => update({ refund_evidence: e.target.checked })}
        />
        我已看到这笔凑单的售后退款预览
      </label>
      <details>
        <summary>按洗标改成分</summary>
        <p>请对照清晰的标签核对整组成分，留意面料、里料和填充物。</p>
        {materials.map((m, i) => (
          <div key={i} className="field-grid compact">
            <label>
              部位
              <GlassSelect
                ariaLabel="成分部位"
                options={['shell', 'lining', 'filling', 'trim', 'upper', 'unknown'].map((value) => ({
                  value,
                  label: materialPartLabel(value) || '未注明',
                }))}
                value={m.part || 'unknown'}
                onValueChange={(part) => editMaterial(i, { part })}
              />
            </label>
            <label>
              材质
              <input value={m.name} onChange={(e) => editMaterial(i, { name: e.target.value })} />
            </label>
            <label>
              占比（%）
              <input
                type="number"
                step="0.1"
                value={m.percent || ''}
                onChange={(e) => editMaterial(i, { percent: Number(e.target.value) })}
              />
            </label>
            <button
              className="text-action"
              onClick={() => update({ materials: materials.filter((_, n) => i !== n) })}
            >
              移除成分
            </button>
          </div>
        ))}
        <button
          className="secondary"
          onClick={() => update({ materials: [...materials, { name: '', part: 'shell', percent: 0 }] })}
        >
          添加一项成分
        </button>
      </details>
      <details>
        <summary>按尺码表改数字</summary>
        <p>请逐行对照清晰的尺码表，核对这里列出的整组尺寸。</p>
        <label>
          表格的测量方式
          <GlassSelect
            ariaLabel="测量方式"
            options={[
              { value: 'unknown', label: '未注明' },
              { value: 'flat', label: '单面平铺' },
              { value: 'round', label: '整圈围度' },
            ]}
            value={
              changes.flat_lay ??
              (facts?.size_chart?.is_flat_lay == null
                ? 'unknown'
                : facts.size_chart.is_flat_lay
                  ? 'flat'
                  : 'round')
            }
            onValueChange={(v) => update({ flat_lay: v })}
          />
        </label>
        {rows.map((row, i) => (
          <div key={i} className="field-grid compact">
            <label>
              尺码
              <input value={row.size} onChange={(e) => editSize(i, { size: e.target.value })} />
            </label>
            {Object.entries(measurements).map(([key, name]) => (
              <label key={key}>
                {name}
                <input
                  type="number"
                  step="0.1"
                  value={String(row[key] ?? '')}
                  onChange={(e) =>
                    editSize(i, { [key]: e.target.value ? Number(e.target.value) : null })
                  }
                />
              </label>
            ))}
            <button
              className="text-action"
              onClick={() => update({ sizes: rows.filter((_, n) => n !== i) })}
            >
              移除这行
            </button>
          </div>
        ))}
        <button className="secondary" onClick={() => update({ sizes: [...rows, { size: '' }] })}>
          添加尺码
        </button>
      </details>
      {dirty && (
        <div className="worksheet" aria-live="polite">
          {error ? (
            <p role="alert">{error}</p>
          ) : preview?.report ? (
            <>
              <VerdictStamp verdict={preview.report.verdict} />
              <p>
                核对后单件价格 <strong>{priceOf(preview.report)}</strong>
              </p>
              {preview.report.pricing.basket_base_text && (
                <p>
                  参加满减的金额合计 {preview.report.pricing.basket_base_text}
                  {preview.report.pricing.basket_gap_text &&
                    '，离满减还差 ' + preview.report.pricing.basket_gap_text}
                </p>
              )}
              {preview.report.pricing.observed_mismatch && <p>优惠明细有出入，采用你看到的页面金额。</p>}
              {preview.report.pricing.bundle_applicable &&
                preview.report.pricing.has_real_basket &&
                preview.report.pricing.has_refund_evidence && (
                  <p>凑单分摊估算 {preview.report.pricing.bundle_net_price_text}</p>
                )}
            </>
          ) : (
            <p>正在本机重算…</p>
          )}
          <button className="primary" disabled={!preview || !!error || saving} onClick={save}>
            保存核对结果
          </button>
        </div>
      )}
    </div>
  );
}
