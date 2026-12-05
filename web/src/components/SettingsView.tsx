import { useEffect, useMemo, useState } from 'react';
import { Button, Input } from 'glisse';
import {
  Activity,
  Check,
  Copy,
  Eye,
  EyeOff,
  Puzzle,
  RefreshCw,
  Save,
  Terminal,
} from 'lucide-react';
import { api, ApiError, getLocalToken } from '../api';
import type { ModelSlots, ModelsPublicView, PingResult, ProviderPublicView, TraceRecord } from '../types';
import { GlassSelect, formatDuration, formatTime } from './Primitives';

const WIRE_OPTIONS = [
  { value: 'chat_completions', label: 'chat_completions' },
  { value: 'responses', label: 'responses' },
  { value: 'anthropic_messages', label: 'anthropic_messages' },
];

const EFFORT_OPTIONS = [
  { value: '', label: '默认' },
  { value: 'none', label: 'none / off' },
  { value: 'low', label: 'low' },
  { value: 'medium', label: 'medium' },
  { value: 'high', label: 'high' },
  { value: 'max', label: 'max' },
];

export function SettingsView({
  models,
  onModelsUpdated,
  onToast,
}: {
  models: ModelsPublicView | null;
  onModelsUpdated: (view: ModelsPublicView) => void;
  onToast: (tone: 'info' | 'pass' | 'warn' | 'reject', title: string, detail?: string) => void;
}) {
  const [slots, setSlots] = useState<ModelSlots>(
    models?.slots ?? {
      vision_extract: 'qwen_token_plan',
      text_audit: 'qwen_token_plan',
      profile_edit: 'qwen_token_plan',
    },
  );
  const [savingSlots, setSavingSlots] = useState(false);
  const [pinging, setPinging] = useState<Record<string, boolean>>({});
  const [pingMap, setPingMap] = useState<Record<string, PingResult>>({});
  const [editId, setEditId] = useState<string | null>(null);
  const [editModel, setEditModel] = useState('');
  const [editWire, setEditWire] = useState('chat_completions');
  const [editEffort, setEditEffort] = useState('');
  const [editCLIProfile, setEditCLIProfile] = useState('');

  const [showToken, setShowToken] = useState(false);
  const [copied, setCopied] = useState(false);
  const [traces, setTraces] = useState<TraceRecord[]>([]);

  useEffect(() => {
    if (models) setSlots(models.slots);
  }, [models]);

  const loadTraces = () => {
    api
      .listTraces('', 25)
      .then((r) => setTraces(r.traces ?? []))
      .catch(() => {});
  };

  useEffect(() => {
    loadTraces();
  }, []);

  const handleSaveSlots = async () => {
    setSavingSlots(true);
    try {
      const updated = await api.updateSlots(slots);
      onModelsUpdated(updated);
      onToast('pass', '已更新三槽位模型路由');
    } catch (err) {
      if (err instanceof ApiError && err.details?.length) {
        onToast('reject', err.message, err.details.map((d) => d.message).join('；'));
      } else {
        onToast('reject', err instanceof ApiError ? err.message : '保存路由失败');
      }
    } finally {
      setSavingSlots(false);
    }
  };

  const handlePing = async (id: string) => {
    setPinging((prev) => ({ ...prev, [id]: true }));
    try {
      const res = await api.pingProvider(id);
      setPingMap((prev) => ({ ...prev, [id]: res }));
      onToast(res.ok ? 'pass' : 'warn', `${id}：${res.message}`, res.hint);
    } catch (err) {
      onToast('reject', err instanceof ApiError ? err.message : '连通测试失败');
    } finally {
      setPinging((prev) => ({ ...prev, [id]: false }));
    }
  };

  const startEditProvider = (p: ProviderPublicView) => {
    setEditId(p.id);
    setEditModel(p.effective_model || '');
    setEditWire(p.wire || 'chat_completions');
    setEditEffort(p.reasoning_effort || '');
    setEditCLIProfile(p.cli_profile || '');
  };

  const saveEditProvider = async (p: ProviderPublicView) => {
    try {
      const patch: Record<string, unknown> = {
        model: editModel.trim(),
        reasoning_effort: editEffort.trim(),
      };
      if (p.driver === 'openai_compat') patch.wire = editWire;
      if (p.driver === 'cli_codex') patch.cli_profile = editCLIProfile.trim();
      const updated = await api.updateProvider(p.id, patch);
      onModelsUpdated(updated);
      setEditId(null);
      onToast('pass', `已更新 ${p.id} 配置`);
    } catch (err) {
      if (err instanceof ApiError && err.details?.length) {
        onToast('reject', err.message, err.details.map((d) => d.message).join('；'));
      } else {
        onToast('reject', err instanceof ApiError ? err.message : '更新 Provider 失败');
      }
    }
  };

  const localToken = getLocalToken();
  const maskedToken = localToken
    ? `${localToken.slice(0, 7)}••••••••••••••••${localToken.slice(-4)}`
    : '未读取到令牌';

  const copyToken = async () => {
    if (!localToken) return;
    try {
      await navigator.clipboard.writeText(localToken);
      setCopied(true);
      onToast('pass', '已复制本地安全令牌', '粘贴到 Chrome / Edge 侧边栏扩展设置即可开始采集');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      onToast('warn', '无法访问剪贴板，请点击显示按钮手动复制');
    }
  };

  const providers = models?.providers ?? [];

  const allProviderOptions = useMemo(
    () =>
      providers.map((p) => ({
        value: p.id,
        label: `${p.display_name}${!p.available ? ' (待配置)' : ''}`,
        sub: p.effective_model || p.id,
      })),
    [providers],
  );

  const visionProviderOptions = useMemo(
    () =>
      providers
        .filter((p) => p.supports_vision)
        .map((p) => ({
          value: p.id,
          label: `${p.display_name}${!p.available ? ' (待配置)' : ''}`,
          sub: p.effective_model || p.id,
        })),
    [providers],
  );

  return (
    <div className="space-y-6">
      {/* 1. Three-slot model router */}
      <section className="bl-panel p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-[17px] font-semibold">三槽位模型路由（config/models.yaml）</h2>
            <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
              所有 API Key 仅读取本机&nbsp;<code className="font-code">.env</code>&nbsp;环境变量，永不写入 YAML 或前端；
              <code className="font-code">vision_extract</code>&nbsp;强制锁定支持视觉的模型。
            </p>
          </div>
          <Button
            type="button"
            variant="filled"
            size="md"
            loading={savingSlots}
            icon={<Save strokeWidth={1.9} aria-hidden="true" />}
            onClick={handleSaveSlots}
          >
            保存路由配置
          </Button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label htmlFor="slot-vision" className="block text-xs font-medium mb-1.5">
              视觉抽取 (<code className="font-code">vision_extract</code>)
            </label>
            <GlassSelect
              id="slot-vision"
              size="md"
              fullWidth
              menuMinWidth={240}
              value={slots.vision_extract}
              options={visionProviderOptions}
              onValueChange={(v) => setSlots({ ...slots, vision_extract: v })}
            />
            <p className="mt-1.5 text-[11px] leading-relaxed" style={{ color: 'var(--fg-muted)' }}>
              读取详情切片图、水洗标、尺码表与优惠文案（仅展示支持 Vision 的模型）。
            </p>
          </div>

          <div>
            <label htmlFor="slot-text" className="block text-xs font-medium mb-1.5">
              结论归纳 (<code className="font-code">text_audit</code>)
            </label>
            <GlassSelect
              id="slot-text"
              size="md"
              fullWidth
              menuMinWidth={240}
              value={slots.text_audit}
              options={allProviderOptions}
              onValueChange={(v) => setSlots({ ...slots, text_audit: v })}
            />
            <p className="mt-1.5 text-[11px] leading-relaxed" style={{ color: 'var(--fg-muted)' }}>
              基于确定性精算报告输出 1&nbsp;句话买手建议与搭配参考（不改红绿灯结论）。
            </p>
          </div>

          <div>
            <label htmlFor="slot-profile" className="block text-xs font-medium mb-1.5">
              档案转译 (<code className="font-code">profile_edit</code>)
            </label>
            <GlassSelect
              id="slot-profile"
              size="md"
              fullWidth
              align="end"
              menuMinWidth={240}
              value={slots.profile_edit}
              options={allProviderOptions}
              onValueChange={(v) => setSlots({ ...slots, profile_edit: v })}
            />
            <p className="mt-1.5 text-[11px] leading-relaxed" style={{ color: 'var(--fg-muted)' }}>
              将自然语言大白话转译为合法 YAML 档案与 Diff 预览。
            </p>
          </div>
        </div>
      </section>

      {/* 2. Provider registry ledger */}
      <section className="bl-panel overflow-hidden">
        <div
          className="px-5 py-3.5 border-b flex flex-wrap items-center justify-between gap-2"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'color-mix(in srgb, var(--bg-subtle) 50%, transparent)',
          }}
        >
          <h2 className="text-sm font-semibold">Provider 注册表（HTTP API + 本机 CLI Harness）</h2>
          <span className="text-xs" style={{ color: 'var(--fg-muted)' }}>
            已按 2026-12 规范移除下线的 <code className="font-code">deepseek-chat</code> / <code className="font-code">deepseek-reasoner</code>
          </span>
        </div>

        <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
          {providers.map((p) => {
            const ping = pingMap[p.id];
            const isEditing = editId === p.id;
            return (
              <div key={p.id} className="ledger-row px-5 py-4 space-y-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[14.5px]">{p.display_name}</span>
                      <span className="font-code text-xs" style={{ color: 'var(--fg-muted)' }}>
                        {p.id}
                      </span>
                      <span
                        className="text-[11px] px-2 py-0.5 rounded-full border font-medium"
                        style={{
                          backgroundColor: p.available ? 'var(--pass-bg)' : 'var(--bg-subtle)',
                          borderColor: p.available ? 'var(--pass-border)' : 'var(--border-subtle)',
                          color: p.available ? 'var(--pass-fg)' : 'var(--fg-muted)',
                        }}
                      >
                        {p.available ? '就绪' : '待配置'}
                      </span>
                      <span className="text-xs" style={{ color: 'var(--fg-muted)' }}>
                        {p.supports_vision ? '图文 Vision' : '纯文本'}
                      </span>
                      {p.driver.startsWith('cli_') && (
                        <span
                          className="text-[11px] px-2 py-0.5 rounded-full inline-flex items-center gap-1"
                          style={{ backgroundColor: 'var(--info-bg)', color: 'var(--info-fg)' }}
                        >
                          <Terminal size={10.5} aria-hidden="true" />
                          CLI Harness
                        </span>
                      )}
                    </div>
                    <div className="mt-1 text-xs flex flex-wrap gap-x-3.5 gap-y-0.5" style={{ color: 'var(--fg-secondary)' }}>
                      {p.effective_model && (
                        <span>
                          模型：<code className="font-code">{p.effective_model}</code>
                        </span>
                      )}
                      {p.wire && (
                        <span>
                          协议：<code className="font-code">{p.wire}</code>
                        </span>
                      )}
                      {p.reasoning_effort && (
                        <span>
                          思考：<code className="font-code">{p.reasoning_effort}</code>
                        </span>
                      )}
                      <span style={{ color: 'var(--fg-muted)' }}>{p.status_hint}</span>
                    </div>
                    {p.note && (
                      <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--fg-muted)' }}>
                        {p.note}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {p.driver !== 'mock' && (
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => (isEditing ? setEditId(null) : startEditProvider(p))}
                      >
                        {isEditing ? '取消' : '参数'}
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      loading={Boolean(pinging[p.id])}
                      icon={<Activity strokeWidth={1.85} aria-hidden="true" />}
                      onClick={() => handlePing(p.id)}
                    >
                      测试连通
                    </Button>
                  </div>
                </div>

                {isEditing && (
                  <div
                    className="mt-2 p-3.5 rounded-[var(--radius-md)] border grid grid-cols-1 sm:grid-cols-4 gap-3 items-end"
                    style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)' }}
                  >
                    <div>
                      <label className="block text-[11px] mb-1 font-medium" style={{ color: 'var(--fg-secondary)' }}>
                        模型 ID（留空则用 CLI 默认）
                      </label>
                      <Input
                        size="sm"
                        value={editModel}
                        onValueChange={setEditModel}
                        className="bl-field-full font-code"
                      />
                    </div>
                    {p.driver === 'openai_compat' && (
                      <div>
                        <label className="block text-[11px] mb-1 font-medium" style={{ color: 'var(--fg-secondary)' }}>
                          Wire 协议
                        </label>
                        <GlassSelect
                          size="sm"
                          fullWidth
                          value={editWire}
                          options={WIRE_OPTIONS}
                          onValueChange={setEditWire}
                        />
                      </div>
                    )}
                    {p.driver === 'cli_codex' && (
                      <div>
                        <label className="block text-[11px] mb-1 font-medium" style={{ color: 'var(--fg-secondary)' }}>
                          Codex Profile (-p)
                        </label>
                        <Input
                          size="sm"
                          value={editCLIProfile}
                          onValueChange={setEditCLIProfile}
                          placeholder="如 token-plan"
                          className="bl-field-full font-code"
                        />
                      </div>
                    )}
                    <div>
                      <label className="block text-[11px] mb-1 font-medium" style={{ color: 'var(--fg-secondary)' }}>
                        思考档位 (effort)
                      </label>
                      <GlassSelect
                        size="sm"
                        fullWidth
                        value={editEffort}
                        options={EFFORT_OPTIONS}
                        onValueChange={setEditEffort}
                      />
                    </div>
                    <div className="flex sm:justify-end">
                      <Button
                        type="button"
                        variant="filled"
                        size="sm"
                        onClick={() => saveEditProvider(p)}
                      >
                        保存参数
                      </Button>
                    </div>
                  </div>
                )}

                {ping && (
                  <div
                    className="rounded-[var(--radius-sm)] border px-3.5 py-2.5 text-xs tabular space-y-1"
                    style={{
                      backgroundColor: ping.ok ? 'var(--pass-bg)' : 'var(--warn-bg)',
                      borderColor: ping.ok ? 'var(--pass-border)' : 'var(--warn-border)',
                      color: ping.ok ? 'var(--pass-fg)' : 'var(--warn-fg)',
                    }}
                  >
                    <div className="font-medium">{ping.message}</div>
                    {ping.hint && <div className="opacity-90">{ping.hint}</div>}
                    {ping.models && ping.models.length > 0 && (
                      <div className="font-code text-[11px] opacity-85 break-words">
                        可用模型：{ping.models.slice(0, 18).join(', ')}
                        {ping.models.length > 18 ? ` 等共 ${ping.models.length}\u00A0个` : ''}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 3. Chrome / Edge MV3 Side Panel Extension connection card */}
      <section className="bl-panel p-5 sm:p-6 space-y-3.5">
        <h2 className="text-[17px] font-semibold flex items-center gap-2">
          <Puzzle size={17} strokeWidth={1.8} aria-hidden="true" />
          Chrome / Edge 侧边栏扩展（MV3 Side Panel · 严格只读）
        </h2>
        <p className="text-xs leading-relaxed max-w-[68ch]" style={{ color: 'var(--fg-secondary)' }}>
          为防止任意网页跨站触发本机 CLI Harness，所有写操作均校验&nbsp;<code className="font-code">Origin</code>&nbsp;与本地安全令牌&nbsp;<code className="font-code">X-BuyLens-Token</code>。扩展采用常驻&nbsp;<strong style={{ color: 'var(--fg-primary)' }}>Side Panel 侧边栏</strong>，仅在你主动点击时于提交瞬间重读当前 SKU 与报价阶段、本地自动转码 AVIF/WebP，并原地推送 SSE 四问结论（绝不操作购物车或下单）。
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className="h-8 px-3.5 rounded-full border font-code text-xs flex-1 min-w-[240px] inline-flex items-center truncate"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-default)' }}
          >
            {showToken ? localToken : maskedToken}
          </div>
          <Button
            type="button"
            size="md"
            onClick={() => setShowToken((v) => !v)}
            aria-label={showToken ? '隐藏本地令牌' : '显示本地令牌'}
            icon={
              showToken ? (
                <EyeOff key="off" className="animate-icon-swap" strokeWidth={1.85} aria-hidden="true" />
              ) : (
                <Eye key="on" className="animate-icon-swap" strokeWidth={1.85} aria-hidden="true" />
              )
            }
          />
          <Button
            type="button"
            size="md"
            tint={copied ? 'var(--pass-fg)' : undefined}
            onClick={copyToken}
            icon={
              copied ? (
                <Check key="ok" className="animate-icon-swap" strokeWidth={2.1} aria-hidden="true" />
              ) : (
                <Copy key="cp" className="animate-icon-swap" strokeWidth={1.85} aria-hidden="true" />
              )
            }
          >
            {copied ? '已复制' : '复制令牌'}
          </Button>
        </div>

        <ol className="text-xs space-y-1.5 list-decimal pl-5 pt-1 leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
          <li>
            打开 <code className="font-code">chrome://extensions</code> 或 <code className="font-code">edge://extensions</code>，启用右上角「开发者模式」。
          </li>
          <li>
            点击「加载已解压的扩展程序」，选择仓库内的 <code className="font-code">extension/.output/chrome-mv3</code> 目录（更新版本后点一下「刷新」即可）。
          </li>
          <li>
            逛淘宝 / 天猫 / 京东商品页时点击 BuyLens 图标打开常驻侧边栏，粘贴上方令牌保存；支持<strong style={{ color: 'var(--fg-primary)' }}>原地出红绿灯结论</strong>、<strong style={{ color: 'var(--fg-primary)' }}>框选洗标 / 尺码表 / 优惠弹窗</strong>优先切片，以及点击深链（<code className="font-code">?run=&lt;id&gt;</code>）直达本工作台完整账本。
          </li>
        </ol>

        <div
          className="rounded-[var(--radius-md)] border px-3.5 py-2.5 text-xs space-y-1 leading-relaxed"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--fg-secondary)',
          }}
        >
          <div>
            <strong style={{ color: 'var(--fg-primary)' }}>手机端拼多多配合建议（LocalSend）：</strong>
            在手机截下商品价格 / 水洗标 / 尺码表原图后，用开源工具 <strong style={{ color: 'var(--fg-primary)' }}>LocalSend</strong> 局域网免压缩传到电脑，直接拖入或 <code className="font-code">Ctrl+V</code> 粘贴到「新建审计」即可。
          </div>
          <div style={{ color: 'var(--fg-muted)' }}>
            历史价格曲线与跨店比价建议直接配合「购物党」或「慢慢买」浏览器插件查看，BuyLens 专注成分排雷、平铺尺码与净价核验。
          </div>
        </div>
      </section>

      {/* 4. Recent redacted Traces */}
      <section className="bl-panel overflow-hidden">
        <div
          className="px-5 py-3 border-b flex items-center justify-between gap-2"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: 'color-mix(in srgb, var(--bg-subtle) 50%, transparent)',
          }}
        >
          <h2 className="text-sm font-semibold">最近 Trace 诊断记录（data/traces.jsonl · 已脱敏）</h2>
          <Button
            type="button"
            size="sm"
            icon={<RefreshCw strokeWidth={1.85} aria-hidden="true" />}
            onClick={loadTraces}
          >
            刷新
          </Button>
        </div>
        {traces.length === 0 ? (
          <div className="px-5 py-10 text-center text-xs" style={{ color: 'var(--fg-muted)' }}>
            暂无模型调用 Trace。执行一次审计或自然语言建档后将自动记录在此。
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse tabular min-w-[680px]">
              <thead>
                <tr
                  className="border-b"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--fg-muted)',
                    backgroundColor: 'color-mix(in srgb, var(--bg-subtle) 40%, transparent)',
                  }}
                >
                  <th className="py-2.5 px-5 font-medium">时间</th>
                  <th className="py-2.5 px-3 font-medium">槽位</th>
                  <th className="py-2.5 px-3 font-medium">Provider / 模型</th>
                  <th className="py-2.5 px-3 text-right font-medium">切片</th>
                  <th className="py-2.5 px-3 text-right font-medium">Tokens (缓存)</th>
                  <th className="py-2.5 px-3 text-right font-medium">耗时</th>
                  <th className="py-2.5 px-5 text-right font-medium">状态</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
                {traces.map((tr) => (
                  <tr key={tr.trace_id} className="ledger-row" style={{ borderColor: 'var(--border-subtle)' }}>
                    <td className="py-2.5 px-5" style={{ color: 'var(--fg-muted)' }}>
                      {formatTime(tr.created_at)}
                    </td>
                    <td className="py-2.5 px-3 font-code">{tr.slot}</td>
                    <td className="py-2.5 px-3 font-code">
                      {tr.provider_id} / {tr.model || '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right">{tr.slice_count}</td>
                    <td className="py-2.5 px-3 text-right font-code">
                      {(tr.input_tokens ?? 0) + (tr.output_tokens ?? 0)}
                      {tr.cached_tokens ? ` (${tr.cached_tokens})` : ''}
                    </td>
                    <td className="py-2.5 px-3 text-right">{formatDuration(tr.duration_ms)}</td>
                    <td
                      className="py-2.5 px-5 text-right font-medium"
                      style={{ color: tr.status === 'ok' ? 'var(--pass-fg)' : 'var(--reject-fg)' }}
                    >
                      {tr.status}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
