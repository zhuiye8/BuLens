import { useEffect, useRef, useState } from 'react';
import { X, ImagePlus } from 'lucide-react';
import { api, isTerminalStatus, sliceImageURL } from '../api';
import type { AuditRun, ProfileDocument, TraceRecord } from '../types';
import { priceOf, titleOf, reason, bundle, isSample } from '../shop';
import {
  VerdictStamp,
  StatusPill,
  GlassSelect,
  materialPartLabel,
  sliceRoleLabel,
  formatCents,
} from './Primitives';
import { FactEditor } from './FactEditor';

export function AuditDetailDrawer({
  run,
  profiles,
  onClose,
  onRunUpdated,
  onRequestDelete,
  onToast,
}: {
  run: AuditRun;
  profiles: ProfileDocument[];
  onClose: () => void;
  onRunUpdated: (r: AuditRun, subscribe?: boolean) => void;
  onRequestDelete: (r: AuditRun) => void;
  onToast: (tone: 'info' | 'pass' | 'warn' | 'reject', title: string, detail?: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [role, setRole] = useState('region_crop');
  const [traces, setTraces] = useState<TraceRecord[]>([]);
  const [feedback, setFeedback] = useState('');
  const [zoom, setZoom] = useState('');
  const working = !isTerminalStatus(run.status);
  const rep = run.status === 'completed' ? run.report : undefined;
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  async function action(fn: () => Promise<{ run: AuditRun }>, stream = false) {
    setBusy(true);
    setFeedback('');
    try {
      const r = await fn();
      onRunUpdated(r.run, stream);
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : '操作失败，请重试');
    } finally {
      setBusy(false);
    }
  }
  function supplement(files: File[]) {
    if (working || busy || !files.length) return;
    if (files.some((f) => !['image/png', 'image/jpeg', 'image/webp'].includes(f.type))) {
      setFeedback('请选择 PNG、JPG 或 WebP 截图');
      return;
    }
    void action(
      () =>
        api.reauditFull(run.id, {
          files,
          imageRoles: files.map(() => role),
          profileId: run.profile_id,
          providerOverride: isSample(run) ? 'mock' : undefined,
        }),
      true,
    );
  }
  const link = rep?.product_url || run.input?.url;
  return (
    <dialog
      ref={dialog}
      className="shopping-dialog"
      aria-labelledby="product-title"
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === dialog.current) onClose();
      }}
      onPaste={(e) => {
        if (e.clipboardData.files.length) {
          e.preventDefault();
          supplement(Array.from(e.clipboardData.files));
        }
      }}
    >
      <div className="detail-body">
        <div className="section-head">
          <small>
            {isSample(run) ? '离线示例 · ' : ''}给{run.profile_name}看
          </small>
          <button className="icon-button" aria-label="关闭商品详情" autoFocus onClick={onClose}>
            <X />
          </button>
        </div>
        {feedback && (
          <p role="alert" className="notice">
            {feedback}
          </p>
        )}
        <h1 id="product-title">{titleOf(run)}</h1>
        {rep ? (
          <>
            <div className="result-lead">
              <VerdictStamp verdict={rep.verdict} size="lg" />
              <p>{reason(rep)}</p>
            </div>
            <dl className="answers">
              <dt>这件多少钱？</dt>
              <dd>
                <strong>{priceOf(rep)}</strong>{' '}
                <small>
                  {rep.pricing?.observed_platform_total_cents != null
                    ? rep.pricing.quote_stage_label
                    : '按现有优惠估算'}
                </small>
                {rep.pricing?.observed_mismatch && <p>页面金额与优惠明细有出入，采用页面金额。</p>}
                {rep.pricing?.basket_base_text && (
                  <p>
                    参加满减的金额合计 {rep.pricing.basket_base_text}
                    {rep.pricing.basket_gap_text && '，还差 ' + rep.pricing.basket_gap_text}
                  </p>
                )}
                {bundle(rep) && <p>凑单分摊估算 {bundle(rep)}</p>}
              </dd>
              <dt>用料怎么样？</dt>
              <dd>
                {rep.material_summary?.items
                  ?.map((m) =>
                    [materialPartLabel(m.part), m.name, m.percent + '%'].filter(Boolean).join(' '),
                  )
                  .join('，') ||
                  rep.material_summary?.upper_material ||
                  '还缺清晰的标签或材质说明。'}
                {rep.material_summary?.down_cluster_pct != null && (
                  <p>标明绒子含量 {rep.material_summary.down_cluster_pct}%</p>
                )}
              </dd>
              <dt>穿哪码？</dt>
              <dd>
                {rep.size_advice?.recommended_size && (
                  <strong>{rep.size_advice.recommended_size}　</strong>
                )}
                {rep.size_advice?.summary || '请补一张尺码表。'}
              </dd>
              <dt>怎么洗、好退吗？</dt>
              <dd>
                {rep.laundry_alerts?.map((a) => (
                  <p key={a.title}>
                    {a.title}。{a.detail}
                  </p>
                ))}
                {rep.return_check?.summary || '退换条件待核实。'}
              </dd>
            </dl>
          </>
        ) : (
          <div className="worksheet">
            <StatusPill status={run.status} />
            <p role="status">
              {run.error_hint ||
                (working ? '完成后会在这里显示结果。' : '可以重新识别，或补一张更清楚的图。')}
            </p>
            <button
              className="secondary"
              disabled={busy}
              onClick={() =>
                action(
                  () =>
                    working
                      ? api.abortAudit(run.id)
                      : api.reauditFull(run.id, {
                          providerOverride: isSample(run) ? 'mock' : undefined,
                        }),
                  !working,
                )
              }
            >
              {working ? '停止查看' : '重新识别'}
            </button>
          </div>
        )}
        {!working && (
          <section
            className="supplement"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              supplement(Array.from(e.dataTransfer.files));
            }}
          >
            <h3>给这件商品补图</h3>
            <p>
              {rep?.next_screenshot_hints?.join(' ') || '打开商品页，截下想核对的部分，再贴到这里。'}
            </p>
            <div className="actions">
              <GlassSelect
                ariaLabel="补图内容"
                value={role}
                onValueChange={setRole}
                options={[
                  ['region_crop', '局部截图'],
                  ['tag', '水洗标'],
                  ['size_chart', '尺码表'],
                  ['promo', '结算价'],
                ].map(([value, label]) => ({ value, label }))}
              />
              <button className="secondary" disabled={busy} onClick={() => picker.current?.click()}>
                <ImagePlus size={16} />
                选图补充
              </button>
              <kbd>Ctrl + V</kbd>
            </div>
            <input
              hidden
              ref={picker}
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp"
              onChange={(e) => {
                supplement(Array.from(e.target.files ?? []));
                e.target.value = '';
              }}
            />
          </section>
        )}
        {rep && (
          <>
            {run.extracted && (
              <details className="section">
                <summary>核对结算价 / 改识别数字</summary>
                <FactEditor
                  key={run.updated_at}
                  run={run}
                  onSaved={(r) => {
                    onRunUpdated(r);
                    onToast('pass', '已保存，价格和购买建议已更新');
                  }}
                />
              </details>
            )}
            <details className="section">
              <summary>换位家人看看</summary>
              <div className="actions">
                {profiles.map((d) => (
                  <button
                    key={d.profile.profile_meta.id}
                    disabled={busy}
                    className="secondary"
                    aria-pressed={run.profile_id === d.profile.profile_meta.id}
                    onClick={() =>
                      action(() => api.reauditSwitchProfile(run.id, d.profile.profile_meta.id))
                    }
                  >
                    {d.profile.profile_meta.display_name}
                  </button>
                ))}
              </div>
            </details>
            <details className="section">
              <summary>查看依据与价格明细</summary>
              {!isSample(run) && rep.buyer_note && <p>{rep.buyer_note}</p>}
              {[...(rep.red_flags ?? []), ...(rep.warnings ?? []), ...(rep.passes ?? [])].map((f, i) => (
                <p key={i}>
                  <b>{f.title}</b>　{f.detail}
                </p>
              ))}
              {rep.pricing?.direct_steps?.map((s, i) => (
                <p key={i}>
                  {s.label}　{formatCents(s.result_cents)}
                </p>
              ))}
              {rep.size_advice?.evaluated_rows?.map((row) => (
                <p key={row.size}>
                  <b>{row.size}</b>　
                  {row.metrics?.map((m) => m.label + ' ' + (m.actual ?? '—') + m.unit).join(' · ')}
                </p>
              ))}
            </details>
          </>
        )}
        {!!run.slices?.length && (
          <details className="section">
            <summary>查看商品原图（{run.slices.length}）</summary>
            <div className="evidence">
              {run.slices.map((s) => (
                <button key={s.filename} onClick={() => setZoom(zoom === s.filename ? '' : s.filename)}>
                  <img
                    width={100}
                    height={100}
                    src={sliceImageURL(run.id, s.filename)}
                    alt={sliceRoleLabel(s.role)}
                  />
                </button>
              ))}
            </div>
            {zoom && <img className="zoomed" src={sliceImageURL(run.id, zoom)} alt="放大的商品证据" />}
          </details>
        )}
        <details
          className="section"
          onToggle={(e) => {
            if (e.currentTarget.open)
              api
                .listTraces(run.id)
                .then((v) => setTraces(v.traces))
                .catch(() => setTraces([]));
          }}
        >
          <summary>高级详情与诊断</summary>
          <pre>
            {JSON.stringify(
              { stages: run.stages, extracted: run.extracted, report: rep, traces },
              null,
              2,
            )}
          </pre>
        </details>
        <div className="actions detail-footer">
          {link && /^https?:\/\//i.test(link) && (
            <a href={link} target="_blank" rel="noreferrer">
              回商品页
            </a>
          )}
          <button
            className="text-action"
            disabled={working}
            onClick={() => {
              onClose();
              onRequestDelete(run);
            }}
          >
            删除这条记录
          </button>
        </div>
      </div>
    </dialog>
  );
}
