import { useState } from 'react';
import { Plus, ShieldCheck, Trash2, Wallet } from 'lucide-react';
import { api, ApiError } from '../api';
import type {
  AccountDiffPreview,
  AccountDocument,
  AccountVoucher,
  BuyerAccount,
} from '../types';
import {
  centsToYuanInput,
  healthLabel,
  isVoucherExpired,
  membershipLabel,
  voucherLayerLabel,
  yuanInputToCents,
} from '../shop';
import { ConfirmDialog, GlassSelect, platformLabel } from './Primitives';

const emptyAccount = (): BuyerAccount => ({
  id: '',
  label: '',
  owner: 'household',
  platform: 'taobao',
  membership: 'none',
  member_discount_rate: 0,
  health_note: 'normal',
  has_return_freight: true,
  balances: { coin_max_discount_cents: 0, red_packet_cents: 0 },
  vouchers: [],
  notes: '',
});

const voucherPresets: Array<{ label: string; platform: string; v: Omit<AccountVoucher, 'id'> }> = [
  {
    label: '+ 88VIP 满1000减100',
    platform: 'taobao',
    v: {
      name: '88VIP 满1000减100消费券',
      layer: 'platform_after_discount',
      min_spend_cents: 100000,
      discount_cents: 10000,
      stackable_with_cross_store: true,
      partial_refund_returns_voucher: false,
      expires_at: '2026-12-31',
      enabled: true,
    },
  },
  {
    label: '+ 88VIP 满500减40',
    platform: 'taobao',
    v: {
      name: '88VIP 满500减40消费券',
      layer: 'platform_after_discount',
      min_spend_cents: 50000,
      discount_cents: 4000,
      stackable_with_cross_store: true,
      partial_refund_returns_voucher: false,
      expires_at: '2026-12-31',
      enabled: true,
    },
  },
  {
    label: '+ JD PLUS 满200减20',
    platform: 'jd',
    v: {
      name: 'PLUS 满200减20超级补贴',
      layer: 'jd_plus_subsidy',
      min_spend_cents: 20000,
      discount_cents: 2000,
      stackable_with_cross_store: true,
      partial_refund_returns_voucher: false,
      expires_at: '2026-12-31',
      enabled: true,
    },
  },
  {
    label: '+ 京东东券 满300减30',
    platform: 'jd',
    v: {
      name: '全品类东券 满300减30',
      layer: 'jd_dong_quan',
      min_spend_cents: 30000,
      discount_cents: 3000,
      stackable_with_cross_store: true,
      partial_refund_returns_voucher: false,
      expires_at: '2026-12-31',
      enabled: true,
    },
  },
  {
    label: '+ 京东京券 ¥15',
    platform: 'jd',
    v: {
      name: '无门槛京券 ¥15',
      layer: 'jd_jing_quan',
      min_spend_cents: 0,
      discount_cents: 1500,
      stackable_with_cross_store: true,
      partial_refund_returns_voucher: false,
      expires_at: '2026-12-31',
      enabled: true,
    },
  },
  {
    label: '+ 拼多多月卡 满100减12',
    platform: 'pdd',
    v: {
      name: '省钱月卡 满100减12',
      layer: 'pdd_month_voucher',
      min_spend_cents: 10000,
      discount_cents: 1200,
      stackable_with_cross_store: false,
      partial_refund_returns_voucher: false,
      expires_at: '2026-12-31',
      enabled: true,
    },
  },
];

export function AccountsPanel({
  accounts,
  onReload,
  onToast,
}: {
  accounts: AccountDocument[];
  onReload: () => Promise<void>;
  onToast: (tone: 'info' | 'pass' | 'warn' | 'reject', title: string, detail?: string) => void;
}) {
  const [selectedId, setSelectedId] = useState<string>(accounts[0]?.account.id || '__new__');
  const [draft, setDraft] = useState<BuyerAccount>(() =>
    accounts[0] ? structuredClone(accounts[0].account) : emptyAccount(),
  );
  const [coinText, setCoinText] = useState(() =>
    centsToYuanInput(accounts[0]?.account.balances?.coin_max_discount_cents),
  );
  const [redText, setRedText] = useState(() =>
    centsToYuanInput(accounts[0]?.account.balances?.red_packet_cents),
  );
  const [rawYAML, setRawYAML] = useState(accounts[0]?.raw_yaml || '');
  const [preview, setPreview] = useState<AccountDiffPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<BuyerAccount | null>(null);

  const isNew = selectedId === '__new__';

  function loadDoc(doc: AccountDocument) {
    setSelectedId(doc.account.id);
    setDraft(structuredClone({ ...doc.account, vouchers: doc.account.vouchers ?? [] }));
    setCoinText(centsToYuanInput(doc.account.balances?.coin_max_discount_cents));
    setRedText(centsToYuanInput(doc.account.balances?.red_packet_cents));
    setRawYAML(doc.raw_yaml);
    setPreview(null);
    setError('');
  }

  function startNew() {
    const fresh = emptyAccount();
    fresh.id = 'acc_' + (accounts.length + 1);
    setSelectedId('__new__');
    setDraft(fresh);
    setCoinText('');
    setRedText('');
    setRawYAML('');
    setPreview(null);
    setError('');
  }

  function buildNormalizedAccount(): BuyerAccount {
    return {
      ...draft,
      id: draft.id.trim().toLowerCase(),
      label: draft.label.trim(),
      member_discount_rate:
        draft.membership === '88vip'
          ? draft.member_discount_rate || 0.95
          : draft.member_discount_rate || 0,
      balances: {
        coin_max_discount_cents: yuanInputToCents(coinText),
        red_packet_cents: yuanInputToCents(redText),
      },
      vouchers: (draft.vouchers ?? []).map((v, i) => ({
        ...v,
        id: v.id.trim() || `v_${i + 1}`,
        name: v.name.trim(),
      })),
    };
  }

  async function handlePreview(useRaw = false) {
    setBusy(true);
    setError('');
    try {
      const normalized = buildNormalizedAccount();
      const targetId = isNew ? normalized.id : selectedId;
      const res = await api.previewAccount(
        useRaw
          ? { account_id: targetId, raw_yaml: rawYAML }
          : { account_id: targetId, account: { ...normalized, id: targetId } },
      );
      setPreview(res);
      if (res.raw_yaml) setRawYAML(res.raw_yaml);
      if (!res.valid) {
        setError(res.errors?.map((e) => e.message).join('；') || '请检查账号字段');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '预览失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmSave() {
    if (!preview?.valid) return;
    setBusy(true);
    setError('');
    try {
      const saved = await api.saveAccount(preview.account_id, { raw_yaml: preview.raw_yaml });
      await onReload();
      loadDoc(saved);
      onToast('pass', `已保存账号「${saved.account.label}」`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setBusy(true);
    try {
      await api.deleteAccount(target.id);
      await onReload();
      const rest = accounts.filter((a) => a.account.id !== target.id);
      if (rest[0]) loadDoc(rest[0]);
      else startNew();
      onToast('info', `已移除账号「${target.label}」`);
    } catch (err) {
      onToast('reject', err instanceof ApiError ? err.message : '删除失败');
    } finally {
      setBusy(false);
    }
  }

  function addVoucher(v: Omit<AccountVoucher, 'id'>) {
    const id = 'v_' + Math.random().toString(36).slice(2, 7);
    setDraft((prev) => ({ ...prev, vouchers: [...(prev.vouchers ?? []), { id, ...v }] }));
    setPreview(null);
  }

  function updateVoucher(idx: number, patch: Partial<AccountVoucher>) {
    setDraft((prev) => {
      const next = (prev.vouchers ?? []).slice();
      next[idx] = { ...next[idx], ...patch };
      return { ...prev, vouchers: next };
    });
    setPreview(null);
  }

  function removeVoucher(idx: number) {
    setDraft((prev) => ({
      ...prev,
      vouchers: (prev.vouchers ?? []).filter((_, i) => i !== idx),
    }));
    setPreview(null);
  }

  const relevantPresets = voucherPresets.filter(
    (p) =>
      p.platform === draft.platform ||
      (draft.platform === 'tmall' && p.platform === 'taobao'),
  );

  return (
    <div className="accounts-wrap">
      <div className="worksheet account-safety-banner">
        <div className="inline-flex items-center gap-2 font-semibold">
          <ShieldCheck size={17} /> 零 Cookie · 零密码 · 防黑号
        </div>
        <p>
          这里只记录家里各个账号的<strong>会员类型与手头优惠券</strong>，绝不保存登录态或密码，也不会自动切号。比价时请各自用本人手机或独立浏览器查看结算价，再贴回同一件商品。
        </p>
      </div>

      <div className="members" role="group" aria-label="已登记的下单账号">
        {accounts.map((doc) => {
          const a = doc.account;
          const activeV = (a.vouchers ?? []).filter(
            (v) => v.enabled && !isVoucherExpired(v.expires_at),
          ).length;
          return (
            <button
              key={a.id}
              type="button"
              aria-pressed={selectedId === a.id}
              onClick={() => loadDoc(doc)}
            >
              <Wallet size={17} />
              <span>
                <b>{a.label}</b>
                <small>
                  {platformLabel(a.platform)} · {membershipLabel(a.membership)}
                  {activeV > 0 ? ` · ${activeV} 张有效券` : ''}
                </small>
              </span>
            </button>
          );
        })}
        <button type="button" aria-pressed={isNew} onClick={startNew}>
          <Plus size={17} />
          <span>
            <b>添加家庭账号</b>
            <small>88VIP / PLUS / 白号</small>
          </span>
        </button>
      </div>

      <section className="profile-editor">
        <div className="section-head">
          <h2>{isNew ? '新增下单账号' : draft.label || draft.id}</h2>
          {!isNew && (
            <button
              type="button"
              className="text-action"
              onClick={() => setDeleteTarget(draft)}
            >
              <Trash2 size={15} /> 删除账号
            </button>
          )}
        </div>

        <div className="field-grid">
          <label>
            账号昵称
            <input
              value={draft.label}
              placeholder="例如：老妈淘宝、老爸拼多多"
              onChange={(e) => {
                setDraft({ ...draft, label: e.target.value });
                setPreview(null);
              }}
            />
          </label>
          <label>
            账号编号（小写英文/数字）
            <input
              value={draft.id}
              disabled={!isNew}
              placeholder="例如：mom_taobao"
              onChange={(e) => {
                setDraft({ ...draft, id: e.target.value });
                setPreview(null);
              }}
            />
          </label>
          <label>
            所属平台
            <GlassSelect
              ariaLabel="所属平台"
              value={draft.platform}
              onValueChange={(v) => {
                setDraft({ ...draft, platform: v });
                setPreview(null);
              }}
              options={[
                { value: 'taobao', label: '淘宝 / 天猫' },
                { value: 'tmall', label: '天猫' },
                { value: 'jd', label: '京东' },
                { value: 'pdd', label: '拼多多' },
              ]}
            />
          </label>
          <label>
            会员类型
            <GlassSelect
              ariaLabel="会员类型"
              value={draft.membership}
              onValueChange={(v) => {
                setDraft({
                  ...draft,
                  membership: v,
                  member_discount_rate: v === '88vip' ? 0.95 : 0,
                });
                setPreview(null);
              }}
              options={[
                { value: 'none', label: '普通号' },
                { value: '88vip', label: '淘宝 88VIP（95折+消费券）' },
                { value: 'jd_plus', label: '京东 PLUS' },
                { value: 'pdd_month_card_v3', label: '拼多多省钱月卡 V3' },
                { value: 'pdd_month_card', label: '拼多多省钱月卡' },
              ]}
            />
          </label>
          <label>
            账号权重 / 退货提醒
            <GlassSelect
              ariaLabel="账号健康备注"
              value={draft.health_note || 'normal'}
              onValueChange={(v) => {
                setDraft({ ...draft, health_note: v });
                setPreview(null);
              }}
              options={[
                { value: 'normal', label: '正常' },
                { value: 'fresh_white', label: '白号 / 新人补贴权重高' },
                { value: 'return_sensitive', label: '近期退货偏多（慎合单退单件）' },
              ]}
            />
          </label>
          <label>
            淘金币 / 京豆约可抵（元）
            <input
              inputMode="decimal"
              value={coinText}
              placeholder="0"
              onChange={(e) => {
                setCoinText(e.target.value);
                setPreview(null);
              }}
            />
          </label>
          <label>
            可用无门槛红包（元）
            <input
              inputMode="decimal"
              value={redText}
              placeholder="0"
              onChange={(e) => {
                setRedText(e.target.value);
                setPreview(null);
              }}
            />
          </label>
        </div>

        <label>
          备注（可选，勿填密码/Cookie）
          <input
            value={draft.notes || ''}
            placeholder={healthLabel(draft.health_note)}
            onChange={(e) => {
              setDraft({ ...draft, notes: e.target.value });
              setPreview(null);
            }}
          />
        </label>

        <h3>手头临时券（过期自动灰显不参与算价）</h3>
        <div className="actions">
          {relevantPresets.map((p) => (
            <button
              key={p.label}
              type="button"
              className="secondary"
              onClick={() => addVoucher(p.v)}
            >
              {p.label}
            </button>
          ))}
          <button
            type="button"
            className="sub-action"
            onClick={() =>
              addVoucher({
                name: '自定义满减券',
                layer:
                  draft.platform === 'jd'
                    ? 'jd_dong_quan'
                    : draft.platform === 'pdd'
                      ? 'pdd_month_voucher'
                      : 'platform_after_discount',
                min_spend_cents: 20000,
                discount_cents: 2000,
                stackable_with_cross_store: true,
                partial_refund_returns_voucher: false,
                expires_at: '2026-12-31',
                enabled: true,
              })
            }
          >
            + 自定义券
          </button>
        </div>

        {(draft.vouchers ?? []).length === 0 ? (
          <p className="text-sm opacity-75">
            暂未录入优惠券。不想手动录券也没关系，可以直接在商品详情里贴结算页实付价对比。
          </p>
        ) : (
          <div className="voucher-list">
            {(draft.vouchers ?? []).map((v, idx) => {
              const expired = isVoucherExpired(v.expires_at);
              return (
                <div
                  key={v.id + '_' + idx}
                  className={'voucher-card' + (expired || !v.enabled ? ' voucher-dim' : '')}
                >
                  <div className="section-head" style={{ marginBottom: 8 }}>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={v.enabled}
                        onChange={(e) => updateVoucher(idx, { enabled: e.target.checked })}
                      />
                      <b>{v.name || '未命名券'}</b>
                      {expired && <small>（已过期）</small>}
                    </label>
                    <button
                      type="button"
                      className="text-action"
                      onClick={() => removeVoucher(idx)}
                    >
                      移除
                    </button>
                  </div>
                  <div className="field-grid">
                    <label>
                      名称
                      <input
                        value={v.name}
                        onChange={(e) => updateVoucher(idx, { name: e.target.value })}
                      />
                    </label>
                    <label>
                      层级规则
                      <GlassSelect
                        ariaLabel="优惠券层级"
                        value={v.layer}
                        onValueChange={(layer) => updateVoucher(idx, { layer })}
                        options={[
                          'platform_after_discount',
                          'jd_plus_subsidy',
                          'jd_dong_quan',
                          'jd_jing_quan',
                          'pdd_month_voucher',
                          'store_coupon',
                          'cross_store',
                        ].map((k) => ({ value: k, label: voucherLayerLabel(k) }))}
                      />
                    </label>
                    <label>
                      满多少可用（元）
                      <input
                        inputMode="decimal"
                        value={centsToYuanInput(v.min_spend_cents)}
                        placeholder="0 = 无门槛"
                        onChange={(e) =>
                          updateVoucher(idx, { min_spend_cents: yuanInputToCents(e.target.value) })
                        }
                      />
                    </label>
                    <label>
                      减多少（元）
                      <input
                        inputMode="decimal"
                        value={centsToYuanInput(v.discount_cents)}
                        onChange={(e) =>
                          updateVoucher(idx, { discount_cents: yuanInputToCents(e.target.value) })
                        }
                      />
                    </label>
                    <label>
                      到期日期（YYYY-MM-DD）
                      <input
                        value={v.expires_at || ''}
                        placeholder="2026-12-31"
                        onChange={(e) => updateVoucher(idx, { expires_at: e.target.value })}
                      />
                    </label>
                    {v.layer === 'store_coupon' && (
                      <label>
                        限定店铺名（可选）
                        <input
                          value={v.shop_name || ''}
                          onChange={(e) => updateVoucher(idx, { shop_name: e.target.value })}
                        />
                      </label>
                    )}
                  </div>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={Boolean(v.partial_refund_returns_voucher)}
                      onChange={(e) =>
                        updateVoucher(idx, { partial_refund_returns_voucher: e.target.checked })
                      }
                    />
                    部分退货仍退回此券（88VIP 消费券与多数京东券默认不退）
                  </label>
                </div>
              );
            })}
          </div>
        )}

        {error && (
          <p role="alert" className="notice">
            {error}
          </p>
        )}

        <div className="actions">
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => void handlePreview(false)}
          >
            {busy ? '正在校验…' : '预览变更并校验'}
          </button>
        </div>

        {preview && preview.valid && (
          <div className="worksheet">
            <h3>确认保存「{preview.account?.label}」？</h3>
            <p>
              {preview.is_new
                ? '将新建本地零凭据账号配置文件。'
                : preview.diff.changed
                  ? `已通过安全校验（新增 ${preview.diff.added} 行，移除 ${preview.diff.removed} 行）。`
                  : '内容与当前保存一致。'}
            </p>
            <div className="actions">
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void handleConfirmSave()}
              >
                确认保存
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => setPreview(null)}
              >
                取消
              </button>
            </div>
            <details className="section">
              <summary>查看 YAML 改动对比（高级）</summary>
              <pre>{preview.diff.unified || preview.raw_yaml}</pre>
            </details>
          </div>
        )}

        <details className="section">
          <summary>直接编辑 YAML（高级）</summary>
          <textarea
            rows={12}
            value={rawYAML}
            onChange={(e) => {
              setRawYAML(e.target.value);
              setPreview(null);
            }}
          />
          <div className="actions">
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void handlePreview(true)}
            >
              校验并预览 YAML
            </button>
          </div>
        </details>
      </section>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="删除这个下单账号？"
        description={`将删除本地账号配置「${deleteTarget?.label || ''}」，不会影响任何真实电商平台账号。`}
        confirmLabel="删除配置"
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
