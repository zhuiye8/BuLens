import { useEffect, useMemo, useState } from 'react';
import { Button, Input, SegmentedControl } from 'glisse';
import {
  Check,
  CheckCircle2,
  GitCompare,
  Plus,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCheck,
  XOctagon,
} from 'lucide-react';
import { api, ApiError } from '../api';
import type { ModelsPublicView, ProfileDiffPreview, ProfileDocument } from '../types';
import { ConfirmDialog, GlassSelect } from './Primitives';

export function ProfilesView({
  profiles,
  models,
  onReloadProfiles,
  onActivateProfile,
  onToast,
}: {
  profiles: ProfileDocument[];
  models: ModelsPublicView | null;
  onReloadProfiles: () => Promise<void>;
  onActivateProfile: (id: string) => Promise<void>;
  onToast: (tone: 'info' | 'pass' | 'warn' | 'reject', title: string, detail?: string) => void;
}) {
  const [mode, setMode] = useState<'profile' | 'rules'>('profile');
  const [selectedId, setSelectedId] = useState<string>(profiles[0]?.profile.profile_meta.id ?? 'me');
  const [isCreating, setIsCreating] = useState(false);

  const [targetId, setTargetId] = useState('me');
  const [editorYAML, setEditorYAML] = useState('');
  const [preview, setPreview] = useState<ProfileDiffPreview | null>(null);
  const [draftSummary, setDraftSummary] = useState('');

  const [nlText, setNlText] = useState('');
  const [nlProvider, setNlProvider] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [saving, setSaving] = useState(false);

  const [rulesYAML, setRulesYAML] = useState('');
  const [rulesSaving, setRulesSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ProfileDocument | null>(null);

  useEffect(() => {
    if (isCreating || mode !== 'profile') return;
    const found = profiles.find((p) => p.profile.profile_meta.id === selectedId) ?? profiles[0];
    if (found) {
      setSelectedId(found.profile.profile_meta.id);
      setTargetId(found.profile.profile_meta.id);
      setEditorYAML(found.raw_yaml);
      setPreview(null);
      setDraftSummary('');
    }
  }, [profiles, selectedId, isCreating, mode]);

  useEffect(() => {
    if (mode !== 'rules') return;
    api
      .getRules()
      .then((r) => setRulesYAML(r.raw_yaml))
      .catch((err) => onToast('reject', err instanceof ApiError ? err.message : '读取全局规则失败'));
  }, [mode, onToast]);

  const startNewProfile = async () => {
    setMode('profile');
    setIsCreating(true);
    setTargetId('dad');
    setPreview(null);
    setDraftSummary('');
    try {
      const tpl = await api.getProfileTemplate();
      setEditorYAML(tpl.raw_yaml.replace('id: "template_member"', 'id: "dad"'));
    } catch {
      setEditorYAML('');
    }
  };

  const handleGenerateNLDraft = async () => {
    if (!nlText.trim()) {
      onToast('warn', '请先输入自然语言描述');
      return;
    }
    setDrafting(true);
    try {
      const res = await api.nlDraftProfile({
        instruction: nlText.trim(),
        existing_id: isCreating ? '' : selectedId,
        provider_override: nlProvider || undefined,
      });
      setTargetId(res.preview.profile_id || res.draft.profile_id || targetId);
      setEditorYAML(res.preview.raw_yaml);
      setPreview(res.preview);
      setDraftSummary(`${res.draft.summary}（由 ${res.draft.model} 生成 · 待确认写入）`);
      onToast('info', '已生成 YAML Diff 预览', '请核对下方改动与校验状态后再确认保存');
    } catch (err) {
      onToast(
        'reject',
        err instanceof ApiError ? err.message : '自然语言转译失败',
        err instanceof ApiError ? err.hint : undefined,
      );
    } finally {
      setDrafting(false);
    }
  };

  const handleRefreshDiff = async () => {
    try {
      const p = await api.previewProfileDiff(targetId.trim(), editorYAML);
      if (p.profile_id) setTargetId(p.profile_id);
      setPreview(p);
    } catch (err) {
      onToast('reject', err instanceof ApiError ? err.message : '生成 Diff 失败');
    }
  };

  const handleConfirmSaveProfile = async () => {
    const id = targetId.trim();
    if (!id) {
      onToast('warn', '请填写档案 ID（如 dad / mom）');
      return;
    }
    setSaving(true);
    try {
      await api.saveProfile(id, editorYAML);
      setIsCreating(false);
      setSelectedId(id);
      setPreview(null);
      setDraftSummary('');
      setNlText('');
      await onReloadProfiles();
      onToast('pass', `已原子保存 config/profiles/${id}.yaml`);
    } catch (err) {
      if (err instanceof ApiError && err.details?.length) {
        onToast('reject', err.message, err.details.map((d) => `${d.field}: ${d.message}`).join('；'));
        await handleRefreshDiff();
      } else {
        onToast('reject', err instanceof ApiError ? err.message : '保存档案失败');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const id = deleteTarget.profile.profile_meta.id;
    setDeleteTarget(null);
    try {
      await api.deleteProfile(id);
      setIsCreating(false);
      await onReloadProfiles();
      onToast('info', `已删除档案 ${id}.yaml`);
    } catch (err) {
      onToast('reject', err instanceof ApiError ? err.message : '删除档案失败');
    }
  };

  const handleSaveRules = async () => {
    setRulesSaving(true);
    try {
      await api.saveRules(rulesYAML);
      onToast('pass', '已校验并保存 config/global_rules.yaml');
    } catch (err) {
      if (err instanceof ApiError && err.details?.length) {
        onToast('reject', err.message, err.details.map((d) => `${d.field}: ${d.message}`).join('；'));
      } else {
        onToast('reject', err instanceof ApiError ? err.message : '保存全局规则失败');
      }
    } finally {
      setRulesSaving(false);
    }
  };

  const currentDoc = !isCreating
    ? profiles.find((p) => p.profile.profile_meta.id === selectedId)
    : undefined;

  const nlProviderOptions = useMemo(
    () => [
      { value: '', label: `默认槽位 (${models?.slots.profile_edit ?? 'qwen_token_plan'})` },
      ...(models?.providers ?? []).map((p) => ({
        value: p.id,
        label: p.display_name,
        sub: p.effective_model || p.id,
      })),
    ],
    [models],
  );

  const modeItems = useMemo(
    () => [
      { value: 'profile', label: `成员档案 ${profiles.length}` },
      { value: 'rules', label: '全局铁律' },
    ],
    [profiles.length],
  );

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      {/* Left rail: members & global rules */}
      <aside className="lg:col-span-4 bl-panel overflow-hidden">
        <div
          className="px-4 py-3 border-b flex items-center justify-between gap-2"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <SegmentedControl
            aria-label="切换档案与全局规则"
            size="sm"
            className="bl-mode-segmented"
            items={modeItems}
            value={mode}
            onValueChange={(v) => {
              setMode(v as 'profile' | 'rules');
              if (v === 'rules') setIsCreating(false);
            }}
          />
          <Button
            type="button"
            size="sm"
            tint={isCreating ? 'var(--info-fg)' : undefined}
            icon={<Plus strokeWidth={2} aria-hidden="true" />}
            onClick={startNewProfile}
          >
            新建
          </Button>
        </div>

        <ul className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
          {profiles.map((doc) => {
            const p = doc.profile;
            const isSel = mode === 'profile' && !isCreating && selectedId === p.profile_meta.id;
            return (
              <li
                key={p.profile_meta.id}
                className="ledger-row px-4 py-3.5 flex items-start justify-between gap-2"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: isSel ? 'color-mix(in srgb, var(--bg-subtle) 78%, transparent)' : undefined,
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    setMode('profile');
                    setIsCreating(false);
                    setSelectedId(p.profile_meta.id);
                  }}
                  className="text-left min-w-0 flex-1 cursor-pointer"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-[14px]">{p.profile_meta.display_name}</span>
                    <span className="font-code text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                      {p.profile_meta.id}.yaml
                    </span>
                    {p.profile_meta.active && (
                      <span
                        className="text-[10px] font-semibold px-1.5 py-px rounded-full border"
                        style={{
                          backgroundColor: 'var(--pass-bg)',
                          borderColor: 'var(--pass-border)',
                          color: 'var(--pass-fg)',
                        }}
                      >
                        默认
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-xs tabular truncate" style={{ color: 'var(--fg-secondary)' }}>
                    {p.demographics.height_cm || '—'}&nbsp;cm / {p.demographics.weight_kg || '—'}&nbsp;kg ·{' '}
                    {p.demographics.body_type || p.demographics.description}
                  </div>
                </button>
                {!p.profile_meta.active && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => onActivateProfile(p.profile_meta.id)}
                    aria-label={`设 ${p.profile_meta.display_name} 为当前购买对象`}
                  >
                    设为当前
                  </Button>
                )}
              </li>
            );
          })}
        </ul>

        <div
          className="border-t px-4 py-2.5 text-[11.5px] flex items-center gap-1.5"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--fg-muted)' }}
        >
          <ShieldCheck size={13} aria-hidden="true" />
          <span>修改前强制 Schema 校验与 Unified Diff 预览</span>
        </div>
      </aside>

      {/* Right workspace */}
      <section className="lg:col-span-8 bl-panel divide-y overflow-hidden" style={{ borderColor: 'var(--border-subtle)' }}>
        {mode === 'rules' ? (
          <div className="p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-[17px] font-semibold">全局反套路规则（全员共享）</h2>
                <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
                  控制概念性添加门槛（默认&nbsp;15%）、高价值材质词典、羽绒国标 GB/T&nbsp;14272-2021 绒子含量与 Fail-Closed 策略。
                </p>
              </div>
              <Button
                type="button"
                variant="filled"
                size="md"
                loading={rulesSaving}
                icon={<Save strokeWidth={1.9} aria-hidden="true" />}
                onClick={handleSaveRules}
              >
                保存全局规则
              </Button>
            </div>
            <label htmlFor="global-rules-yaml" className="sr-only">
              global_rules.yaml 源码
            </label>
            <textarea
              id="global-rules-yaml"
              rows={24}
              value={rulesYAML}
              onChange={(e) => setRulesYAML(e.target.value)}
              spellCheck={false}
              className="bl-textarea w-full p-4 font-code text-xs leading-relaxed"
            />
          </div>
        ) : (
          <>
            {/* NL HITL Profile Composer */}
            <div className="p-5 sm:p-6 space-y-3.5" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-[17px] font-semibold flex items-center gap-1.5">
                    <Sparkles size={16} style={{ color: 'var(--info-fg)' }} aria-hidden="true" />
                    {isCreating
                      ? '自然语言新建家人档案'
                      : `自然语言修改「${currentDoc?.profile.profile_meta.display_name ?? selectedId}」`}
                  </h2>
                  <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
                    所有改动均先生成&nbsp;<strong style={{ color: 'var(--fg-primary)' }}>Schema 校验 + Unified Diff 预览</strong>，经你确认后才原子写入 YAML（HITL）。
                  </p>
                </div>
                {currentDoc && !isCreating && (
                  <div className="flex items-center gap-1.5">
                    {currentDoc.profile.profile_meta.active ? (
                      <span
                        className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1 rounded-full border"
                        style={{
                          backgroundColor: 'var(--pass-bg)',
                          borderColor: 'var(--pass-border)',
                          color: 'var(--pass-fg)',
                        }}
                      >
                        <UserCheck size={12.5} aria-hidden="true" />
                        当前审计对象
                      </span>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => onActivateProfile(currentDoc.profile.profile_meta.id)}
                      >
                        切为当前对象
                      </Button>
                    )}
                    {profiles.length > 1 && (
                      <Button
                        type="button"
                        size="sm"
                        tint="var(--reject-fg)"
                        onClick={() => setDeleteTarget(currentDoc)}
                        aria-label={`删除档案 ${currentDoc.profile.profile_meta.display_name}`}
                        icon={<Trash2 strokeWidth={1.85} aria-hidden="true" />}
                      />
                    )}
                  </div>
                )}
              </div>

              <label htmlFor="nl-profile-input" className="sr-only">
                自然语言档案描述
              </label>
              <textarea
                id="nl-profile-input"
                rows={3}
                value={nlText}
                onChange={(e) => setNlText(e.target.value)}
                placeholder={
                  isCreating
                    ? '例如：帮我新建一个老爸的档案：170cm，78kg，肚子偏大，喜欢穿宽松纯棉夹克和防滑软底一脚蹬，不喜欢系鞋带，只能机洗'
                    : '例如：把我体重更新为 70kg，裤装大腿围死线保持 33.5cm，衣柜新增一件藏青灯芯绒夹克'
                }
                className="bl-textarea w-full px-3.5 py-2.5 text-sm leading-relaxed"
              />

              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2 text-xs">
                  <label htmlFor="nl-provider" style={{ color: 'var(--fg-secondary)' }}>
                    转译模型
                  </label>
                  <GlassSelect
                    id="nl-provider"
                    size="sm"
                    menuMinWidth={220}
                    value={nlProvider}
                    options={nlProviderOptions}
                    onValueChange={setNlProvider}
                  />
                </div>
                <Button
                  type="button"
                  size="md"
                  tint="var(--info-fg)"
                  loading={drafting}
                  icon={<Sparkles strokeWidth={1.85} aria-hidden="true" />}
                  onClick={handleGenerateNLDraft}
                >
                  生成 YAML Diff 预览
                </Button>
              </div>
            </div>

            {/* Unified Diff Preview (when generated) */}
            {preview && (
              <div
                className="p-5 sm:p-6 space-y-3"
                style={{
                  borderColor: 'var(--border-subtle)',
                  backgroundColor: 'color-mix(in srgb, var(--bg-subtle) 58%, transparent)',
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
                    <GitCompare size={14} aria-hidden="true" />
                    <span>
                      {preview.is_new ? '新建档案预览' : '修改 Diff 预览'} ·{' '}
                      <span className="font-code">config/profiles/{preview.profile_id || targetId}.yaml</span>
                    </span>
                    <span className="font-code tabular font-semibold" style={{ color: 'var(--pass-fg)' }}>
                      +{preview.diff.added}
                    </span>
                    <span className="font-code tabular font-semibold" style={{ color: 'var(--reject-fg)' }}>
                      -{preview.diff.removed}
                    </span>
                  </div>
                  {preview.valid ? (
                    <span
                      className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-0.5 rounded-full border"
                      style={{
                        backgroundColor: 'var(--pass-bg)',
                        borderColor: 'var(--pass-border)',
                        color: 'var(--pass-fg)',
                      }}
                    >
                      <CheckCircle2 size={12} aria-hidden="true" />
                      Schema 校验通过
                    </span>
                  ) : (
                    <span
                      className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-0.5 rounded-full border"
                      style={{
                        backgroundColor: 'var(--reject-bg)',
                        borderColor: 'var(--reject-border)',
                        color: 'var(--reject-fg)',
                      }}
                    >
                      <XOctagon size={12} aria-hidden="true" />
                      校验未通过 ({preview.errors?.length ?? 0})
                    </span>
                  )}
                </div>

                {draftSummary && (
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
                    {draftSummary}
                  </p>
                )}

                {!preview.valid && preview.errors && preview.errors.length > 0 && (
                  <ul
                    className="rounded-[var(--radius-sm)] border px-3.5 py-2.5 text-xs space-y-0.5"
                    style={{
                      backgroundColor: 'var(--reject-bg)',
                      borderColor: 'var(--reject-border)',
                      color: 'var(--reject-fg)',
                    }}
                  >
                    {preview.errors.map((e, i) => (
                      <li key={i}>
                        <span className="font-code">{e.field}</span>：{e.message}
                      </li>
                    ))}
                  </ul>
                )}

                <pre
                  className="rounded-[var(--radius-md)] border p-3.5 text-[11px] font-code overflow-x-auto max-h-64 leading-relaxed"
                  style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)' }}
                >
                  {preview.diff.unified.split('\n').map((line, i) => {
                    let bg: string | undefined;
                    let fg = 'var(--fg-secondary)';
                    if (line.startsWith('+') && !line.startsWith('+++')) {
                      bg = 'var(--pass-bg)';
                      fg = 'var(--pass-fg)';
                    } else if (line.startsWith('-') && !line.startsWith('---')) {
                      bg = 'var(--reject-bg)';
                      fg = 'var(--reject-fg)';
                    }
                    return (
                      <div key={i} style={{ backgroundColor: bg, color: fg }} className="px-1.5 -mx-1.5 rounded-[3px]">
                        {line || ' '}
                      </div>
                    );
                  })}
                </pre>
              </div>
            )}

            {/* Direct YAML editor + HITL Save */}
            <div className="p-5 sm:p-6 space-y-3.5" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <label htmlFor="profile-id-input" className="block text-xs font-medium mb-1.5" style={{ color: 'var(--fg-secondary)' }}>
                    目标文件名 ID（与 <code className="font-code">profile_meta.id</code> 一致）
                  </label>
                  <Input
                    id="profile-id-input"
                    size="sm"
                    value={targetId}
                    disabled={!isCreating}
                    onValueChange={(v) => setTargetId(v.toLowerCase())}
                    placeholder="dad"
                    className="font-code"
                    style={{ width: 176 }}
                  />
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="md"
                    icon={<GitCompare strokeWidth={1.85} aria-hidden="true" />}
                    onClick={handleRefreshDiff}
                  >
                    校验并预览 Diff
                  </Button>
                  <Button
                    type="button"
                    variant="filled"
                    size="md"
                    loading={saving}
                    icon={<Check strokeWidth={2.1} aria-hidden="true" />}
                    onClick={handleConfirmSaveProfile}
                  >
                    确认写入 YAML
                  </Button>
                </div>
              </div>

              <label htmlFor="profile-yaml-editor" className="sr-only">
                成员档案 YAML 源码
              </label>
              <textarea
                id="profile-yaml-editor"
                rows={18}
                value={editorYAML}
                onChange={(e) => setEditorYAML(e.target.value)}
                spellCheck={false}
                className="bl-textarea w-full p-4 font-code text-xs leading-relaxed"
              />
            </div>
          </>
        )}
      </section>

      <ConfirmDialog
        open={deleteTarget !== null}
        title={`删除成员档案「${deleteTarget?.profile.profile_meta.display_name ?? ''}」？`}
        description={`此操作将移除 config/profiles/${deleteTarget?.profile.profile_meta.id ?? ''}.yaml，历史商品审计记录不受影响。`}
        confirmLabel="删除档案"
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
