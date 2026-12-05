import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Input, Modal } from 'glisse';
import { ChevronRight, ClipboardPaste, ImagePlus, Smartphone, Trash2 } from 'lucide-react';
import { api, ApiError } from '../api';
import type { AuditRun, ImageRole, ModelsPublicView, ProfileDocument, QuoteStage } from '../types';
import { GlassSelect } from './Primitives';

interface StagedFile {
  id: string;
  file: File;
  previewUrl: string;
  role: ImageRole;
}

const IMAGE_ROLE_OPTIONS: Array<{ value: ImageRole; label: string }> = [
  { value: 'detail', label: '通用详情' },
  { value: 'tag', label: '优先：洗标/成分' },
  { value: 'size_chart', label: '优先：尺码表' },
  { value: 'promo', label: '优先：优惠/结算' },
];

const PLATFORM_OPTIONS = [
  { value: 'taobao', label: '淘宝' },
  { value: 'tmall', label: '天猫' },
  { value: 'jd', label: '京东' },
  { value: 'pdd', label: '拼多多（截图）' },
  { value: 'generic', label: '其他 / 通用' },
];

const CATEGORY_OPTIONS = [
  { value: '', label: '自动识别' },
  { value: 'pants', label: '裤装（西裤 / 休闲裤 / 牛仔裤）' },
  { value: 'tops_midlayer', label: '上衣 / 卫衣 / 打底' },
  { value: 'shoes', label: '鞋履（德训 / 板鞋 / 皮鞋）' },
  { value: 'outerwear', label: '外套 / 大衣 / 羽绒服' },
  { value: 'food', label: '食品 / 保健品' },
  { value: 'home', label: '家居 / 日用' },
];

const QUOTE_STAGE_OPTIONS: Array<{ value: QuoteStage | ''; label: string }> = [
  { value: '', label: '自动判断' },
  { value: 'detail_display', label: '详情展示价' },
  { value: 'promo_popup', label: '优惠明细弹窗' },
  { value: 'cart_subtotal', label: '购物车勾选小计' },
  { value: 'checkout_preview', label: '结算待付预览（最准）' },
  { value: 'paid_actual', label: '订单实付' },
];

export function NewAuditModal({
  open,
  profiles,
  activeProfileId,
  models,
  onClose,
  onCreated,
  onError,
}: {
  open: boolean;
  profiles: ProfileDocument[];
  activeProfileId: string;
  models: ModelsPublicView | null;
  onClose: () => void;
  onCreated: (run: AuditRun) => void;
  onError: (title: string, detail?: string) => void;
}) {
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [platform, setPlatform] = useState('taobao');
  const [categoryHint, setCategoryHint] = useState('');
  const [selectedSku, setSelectedSku] = useState('');
  const [quoteStage, setQuoteStage] = useState<QuoteStage | ''>('');
  const [priceText, setPriceText] = useState('');
  const [promoText, setPromoText] = useState('');
  const [attributesText, setAttributesText] = useState('');
  const [userNote, setUserNote] = useState('');
  const [profileId, setProfileId] = useState(activeProfileId);
  const [providerOverride, setProviderOverride] = useState('');
  const [showOptional, setShowOptional] = useState(false);
  const [staged, setStaged] = useState<StagedFile[]>([]);
  const [dragging, setDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');

  const titleRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setProfileId(activeProfileId);
  }, [activeProfileId]);

  const appendFiles = (files: FileList | File[]) => {
    const next: StagedFile[] = [];
    for (const file of Array.from(files)) {
      if (!file.type.startsWith('image/')) continue;
      next.push({
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        file,
        previewUrl: URL.createObjectURL(file),
        role: 'detail',
      });
    }
    if (next.length > 0) {
      setStaged((prev) => [...prev, ...next]);
      setFormError('');
    }
  };

  useEffect(() => {
    if (!open) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const pasted: File[] = [];
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) {
            const named = new File([f], `paste_${Date.now()}_${pasted.length + 1}.png`, {
              type: f.type || 'image/png',
            });
            pasted.push(named);
          }
        }
      }
      if (pasted.length > 0) {
        appendFiles(pasted);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [open]);

  const removeFile = (id: string) => {
    setStaged((prev) => {
      const target = prev.find((x) => x.id === id);
      if (target) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((x) => x.id !== id);
    });
  };

  const updateFileRole = (id: string, role: ImageRole) => {
    setStaged((prev) => prev.map((x) => (x.id === id ? { ...x, role } : x)));
  };

  const resetAndClose = () => {
    for (const s of staged) URL.revokeObjectURL(s.previewUrl);
    setStaged([]);
    setTitle('');
    setUrl('');
    setSelectedSku('');
    setQuoteStage('');
    setPriceText('');
    setPromoText('');
    setAttributesText('');
    setUserNote('');
    setFormError('');
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() && staged.length === 0 && !attributesText.trim()) {
      setFormError('请至少粘贴/上传 1\u00A0张详情页/水洗标/尺码表截图，或填写商品标题。');
      titleRef.current?.focus();
      return;
    }
    setSubmitting(true);
    setFormError('');
    try {
      const fd = new FormData();
      fd.set('title', title.trim());
      fd.set('url', url.trim());
      fd.set('platform', platform);
      fd.set('category_hint', categoryHint);
      if (selectedSku.trim()) fd.set('selected_sku', selectedSku.trim());
      if (quoteStage) fd.set('quote_stage', quoteStage);
      fd.set('price_text', priceText.trim());
      fd.set('promo_texts', promoText.trim());
      fd.set('attributes_text', attributesText.trim());
      fd.set('user_note', userNote.trim());
      fd.set('profile_id', profileId);
      fd.set('source', 'web');
      if (providerOverride) fd.set('provider_override', providerOverride);
      if (staged.length > 0) {
        fd.set('image_roles', JSON.stringify(staged.map((s) => s.role)));
      }
      for (const s of staged) {
        fd.append('images', s.file, s.file.name);
      }
      const idemKey = `web_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const { run } = await api.createAuditForm(fd, idemKey);
      onCreated(run);
      resetAndClose();
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '提交审计失败';
      const hint = err instanceof ApiError ? err.hint : undefined;
      setFormError(hint ? `${msg}（${hint}）` : msg);
      onError(msg, hint);
    } finally {
      setSubmitting(false);
    }
  };

  const defaultVision = models?.slots.vision_extract ?? '';

  const profileOptions = useMemo(
    () =>
      profiles.map((doc) => ({
        value: doc.profile.profile_meta.id,
        label: doc.profile.profile_meta.display_name,
        sub: `${doc.profile.profile_meta.id}.yaml · ${doc.profile.demographics.height_cm || '—'}cm / ${doc.profile.demographics.weight_kg || '—'}kg`,
      })),
    [profiles],
  );

  const visionOptions = useMemo(
    () => [
      { value: '', label: `跟随默认槽位（${defaultVision || 'qwen_token_plan'}）` },
      ...(models?.providers ?? [])
        .filter((p) => p.supports_vision)
        .map((p) => ({
          value: p.id,
          label: `${p.display_name}${!p.available ? '（未就绪）' : ''}`,
          sub: p.effective_model || p.id,
        })),
    ],
    [models, defaultVision],
  );

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next && !submitting) onClose();
      }}
      dismissible={!submitting}
      size="md"
      title="新建商品审计"
      className="bl-new-audit-modal"
      footer={
        <>
          <span className="text-xs tabular" style={{ color: 'var(--fg-muted)' }}>
            已选 {staged.length}&nbsp;张图片 · 严格只读
          </span>
          <div className="flex items-center gap-2">
            <Button type="button" size="md" disabled={submitting} onClick={onClose}>
              取消
            </Button>
            <Button
              type="submit"
              form="new-audit-form"
              variant="filled"
              size="md"
              loading={submitting}
            >
              开始审计
            </Button>
          </div>
        </>
      }
    >
      <form id="new-audit-form" onSubmit={handleSubmit} className="space-y-4">
        <p className="text-xs leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
          支持淘宝 / 京东 / 拼多多手机端截图直接&nbsp;
          <kbd
            className="font-code px-1.5 py-px rounded border text-[11px]"
            style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-subtle)' }}
          >
            Ctrl+V
          </kbd>
          &nbsp;粘贴，超长详情图将自动按优先级重叠切片。
        </p>

        {/* Dropzone + Ctrl+V (keyboard accessible) */}
        <div>
          <span className="block text-xs font-medium mb-1.5" style={{ color: 'var(--fg-secondary)' }}>
            详情页 / 水洗标 / 尺码表截图（可多选、拖拽或 Ctrl+V 粘贴）
          </span>
          <div
            role="button"
            tabIndex={0}
            aria-label="上传商品截图：拖拽图片到此处或按回车选择文件"
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (e.dataTransfer.files?.length) appendFiles(e.dataTransfer.files);
            }}
            className="rounded-[16px] border border-dashed p-5 text-center cursor-pointer"
            style={{
              borderColor: dragging ? 'var(--focus-ring)' : 'var(--border-strong)',
              backgroundColor: dragging
                ? 'var(--info-bg)'
                : 'color-mix(in srgb, var(--bg-subtle) 72%, transparent)',
              transition: 'border-color 140ms ease, background-color 140ms ease',
            }}
          >
            <input
              ref={fileInputRef}
              id="audit-images-input"
              type="file"
              accept="image/*"
              multiple
              className="sr-only"
              onChange={(e) => {
                if (e.target.files?.length) appendFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <div className="flex flex-col items-center gap-2 pointer-events-none">
              <div className="flex items-center gap-2" style={{ color: 'var(--fg-secondary)' }}>
                <ImagePlus size={18} strokeWidth={1.6} aria-hidden="true" />
                <ClipboardPaste size={18} strokeWidth={1.6} aria-hidden="true" />
              </div>
              <div className="text-[13.5px]">
                {dragging ? (
                  <strong style={{ color: 'var(--info-fg)' }}>松手添加截图</strong>
                ) : (
                  <>
                    拖拽图片到此处，按&nbsp;<strong className="font-semibold">Ctrl+V</strong>&nbsp;粘贴，或{' '}
                    <span className="underline font-medium" style={{ color: 'var(--info-fg)' }}>
                      选择本地文件
                    </span>
                  </>
                )}
              </div>
              <div className="text-xs" style={{ color: 'var(--fg-muted)' }}>
                支持 JPEG / PNG / WebP / GIF；高度 &gt;&nbsp;1600&nbsp;px 自动按 1400&nbsp;px 切片（180&nbsp;px 重叠防切断表格行）
              </div>
              <div
                className="text-[11px] inline-flex items-center gap-1 pt-0.5"
                style={{ color: 'var(--fg-secondary)' }}
              >
                <Smartphone size={12} aria-hidden="true" />
                <span>
                  手机拼多多原图可直接用 <strong>LocalSend</strong> 局域网传到电脑后拖入，无需复制链接或手填字段。
                </span>
              </div>
            </div>
          </div>

          {staged.length > 0 && (
            <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {staged.map((s) => (
                <div
                  key={s.id}
                  className="rounded-[12px] border overflow-hidden flex flex-col"
                  style={{ borderColor: 'var(--border-default)', backgroundColor: 'var(--bg-subtle)' }}
                >
                  <div className="relative aspect-[4/3]">
                    <img
                      src={s.previewUrl}
                      alt={s.file.name}
                      width={140}
                      height={105}
                      className="w-full h-full object-cover evidence-img"
                    />
                    <button
                      type="button"
                      onClick={() => removeFile(s.id)}
                      aria-label={`移除 ${s.file.name}`}
                      className="btn-press absolute top-1.5 right-1.5 p-1 rounded-full bg-black/70 text-white cursor-pointer"
                    >
                      <Trash2 size={11.5} />
                    </button>
                    <span className="absolute bottom-1 left-1 px-1.5 py-px rounded-full text-[10px] bg-black/60 text-white tabular">
                      {(s.file.size / 1024).toFixed(0)}&nbsp;KB
                    </span>
                  </div>
                  <div className="p-1.5 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                    <GlassSelect
                      ariaLabel={`标注 ${s.file.name} 的图片优先级`}
                      size="xs"
                      fullWidth
                      menuMinWidth={136}
                      value={s.role}
                      options={IMAGE_ROLE_OPTIONS}
                      onValueChange={(v) => updateFileRole(s.id, v as ImageRole)}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Core fields */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="sm:col-span-2">
            <label htmlFor="audit-title" className="block text-xs font-medium mb-1.5" style={{ color: 'var(--fg-secondary)' }}>
              商品标题（可选 — 仅传截图也可自动识别；填写可加强核对高价值材质宣称）
            </label>
            <Input
              ref={titleRef}
              id="audit-title"
              size="md"
              clearable
              value={title}
              onValueChange={setTitle}
              placeholder="例如：冬季加厚绵羊毛双褶垂感宽直筒西裤男"
              className="bl-field-full"
            />
          </div>

          <div>
            <label htmlFor="audit-profile" className="block text-xs font-medium mb-1.5" style={{ color: 'var(--fg-secondary)' }}>
              目标购买成员
            </label>
            <GlassSelect
              id="audit-profile"
              size="md"
              fullWidth
              value={profileId}
              options={profileOptions}
              onValueChange={setProfileId}
            />
          </div>

          <div>
            <label htmlFor="audit-platform" className="block text-xs font-medium mb-1.5" style={{ color: 'var(--fg-secondary)' }}>
              电商平台
            </label>
            <GlassSelect
              id="audit-platform"
              size="md"
              fullWidth
              value={platform}
              options={PLATFORM_OPTIONS}
              onValueChange={setPlatform}
            />
          </div>

          <div>
            <label htmlFor="audit-category" className="block text-xs font-medium mb-1.5" style={{ color: 'var(--fg-secondary)' }}>
              品类提示（可选）
            </label>
            <GlassSelect
              id="audit-category"
              size="md"
              fullWidth
              value={categoryHint}
              options={CATEGORY_OPTIONS}
              onValueChange={setCategoryHint}
            />
          </div>

          <div>
            <label htmlFor="audit-provider" className="block text-xs font-medium mb-1.5" style={{ color: 'var(--fg-secondary)' }}>
              视觉抽取模型
            </label>
            <GlassSelect
              id="audit-provider"
              size="md"
              fullWidth
              align="end"
              menuMinWidth={240}
              value={providerOverride}
              options={visionOptions}
              onValueChange={setProviderOverride}
            />
          </div>
        </div>

        {/* Progressive disclosure for optional manual text */}
        <div className="border-t pt-3" style={{ borderColor: 'var(--border-subtle)' }}>
          <button
            type="button"
            aria-expanded={showOptional}
            onClick={() => setShowOptional((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs font-medium cursor-pointer"
            style={{ color: 'var(--fg-secondary)' }}
          >
            <ChevronRight
              size={14}
              aria-hidden="true"
              style={{
                transform: showOptional ? 'rotate(90deg)' : 'rotate(0deg)',
                transition: 'transform 160ms var(--ease-out-quart)',
              }}
            />
            补充链接、报价阶段、SKU、标价或规格参数（可选）
          </button>
          {showOptional && (
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label htmlFor="audit-url" className="block text-xs font-medium mb-1.5" style={{ color: 'var(--fg-secondary)' }}>
                  原商品链接（可选）
                </label>
                <Input
                  id="audit-url"
                  type="url"
                  size="md"
                  clearable
                  value={url}
                  onValueChange={setUrl}
                  placeholder="https://item.taobao.com/item.htm?id=…"
                  className="bl-field-full"
                />
              </div>
              <div>
                <label htmlFor="audit-quote-stage" className="block text-xs font-medium mb-1.5" style={{ color: 'var(--fg-secondary)' }}>
                  截图所处报价阶段（可选）
                </label>
                <GlassSelect
                  id="audit-quote-stage"
                  size="md"
                  fullWidth
                  value={quoteStage}
                  options={QUOTE_STAGE_OPTIONS}
                  onValueChange={(v) => setQuoteStage(v as QuoteStage | '')}
                />
              </div>
              <div>
                <label htmlFor="audit-sku" className="block text-xs font-medium mb-1.5" style={{ color: 'var(--fg-secondary)' }}>
                  已选颜色 / 尺码 SKU（可选）
                </label>
                <Input
                  id="audit-sku"
                  size="md"
                  clearable
                  value={selectedSku}
                  onValueChange={setSelectedSku}
                  placeholder="例如：炭黑色 / XL"
                  className="bl-field-full"
                />
              </div>
              <div>
                <label htmlFor="audit-price" className="block text-xs font-medium mb-1.5" style={{ color: 'var(--fg-secondary)' }}>
                  标价文本
                </label>
                <Input
                  id="audit-price"
                  size="md"
                  value={priceText}
                  onValueChange={setPriceText}
                  placeholder="例如：¥269（原价 ¥599）"
                  className="bl-field-full tabular"
                />
              </div>
              <div>
                <label htmlFor="audit-note" className="block text-xs font-medium mb-1.5" style={{ color: 'var(--fg-secondary)' }}>
                  个人备注
                </label>
                <Input
                  id="audit-note"
                  size="md"
                  value={userNote}
                  onValueChange={setUserNote}
                  placeholder="例如：打算配黑灰长款大衣"
                  className="bl-field-full"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="audit-promo" className="block text-xs font-medium mb-1.5" style={{ color: 'var(--fg-secondary)' }}>
                  优惠 / 满减 / 隐藏券文案（每行一条）
                </label>
                <textarea
                  id="audit-promo"
                  rows={2}
                  value={promoText}
                  onChange={(e) => setPromoText(e.target.value)}
                  placeholder={'官方立减 20 元\n店铺券 10 元\n跨店每满 300 减 50'}
                  className="bl-textarea w-full px-3 py-2 text-sm"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="audit-attrs" className="block text-xs font-medium mb-1.5" style={{ color: 'var(--fg-secondary)' }}>
                  商品规格 / 材质参数文本
                </label>
                <textarea
                  id="audit-attrs"
                  rows={3}
                  value={attributesText}
                  onChange={(e) => setAttributesText(e.target.value)}
                  placeholder="可直接粘贴详情页参数表文本（如成分百分比、克重、帮面材质、平铺尺码）"
                  className="bl-textarea w-full px-3 py-2 text-sm"
                />
              </div>
            </div>
          )}
        </div>

        {formError && (
          <div
            role="alert"
            className="rounded-[var(--radius-md)] border px-3.5 py-2.5 text-xs font-medium"
            style={{
              backgroundColor: 'var(--reject-bg)',
              borderColor: 'var(--reject-border)',
              color: 'var(--reject-fg)',
            }}
          >
            {formError}
          </div>
        )}
      </form>
    </Modal>
  );
}
