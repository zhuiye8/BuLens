import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ImagePlus, ScanLine, X } from 'lucide-react';
import { api } from '../api';
import { isHouseholdProfile, looksLikeBareShareLink } from '../shop';
import type { AuditRun } from '../types';

function ScreenshotThumb({
  file,
  index,
  onRemove,
}: {
  file: File;
  index: number;
  onRemove: () => void;
}) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return (
    <li className="shot-thumb">
      {src && <img src={src} width={70} height={58} alt={'第' + (index + 1) + '张商品截图'} />}
      <button aria-label={'移除第' + (index + 1) + '张截图'} onClick={onRemove}>
        <X size={13} />
      </button>
    </li>
  );
}
export function CaptureBox({
  visible,
  member,
  profileId,
  offline,
  onShow,
  onCreated,
}: {
  visible: boolean;
  member: string;
  profileId: string;
  offline: boolean;
  onShow: () => void;
  onCreated: (run: AuditRun) => void;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  function add(incoming: File[]) {
    const supported = incoming.filter((f) => ['image/png', 'image/jpeg', 'image/webp'].includes(f.type));
    setError(supported.length === incoming.length ? '' : '请选择 PNG、JPG 或 WebP 截图。');
    setFiles((prev) => [...prev, ...supported]);
  }
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      if (busy || document.querySelector('dialog[open], [aria-modal="true"]') || !e.clipboardData)
        return;
      const images = Array.from(e.clipboardData.files);
      const copied = e.clipboardData.getData('text/plain');
      const editing =
        e.target instanceof Element && !!e.target.closest('input,textarea,[contenteditable=true]');
      if (images.length) {
        e.preventDefault();
        onShow();
        add(images);
      } else if (copied && !editing) {
        e.preventDefault();
        onShow();
        setText((prev) => (prev ? prev + '\n' + copied : copied));
        setError('');
      }
    };
    window.addEventListener('paste', paste);
    return () => window.removeEventListener('paste', paste);
  }, [onShow, busy]);
  async function submit() {
    if (!files.length && !text.trim()) {
      setError('先贴一张商品截图，或输入商品名称。');
      return;
    }
    setBusy(true);
    setError('');
    const form = new FormData();
    form.set('profile_id', profileId);
    form.set('attributes_text', text.trim());
    if (text.trim()) form.set('title', text.trim().split('\n')[0].slice(0, 160));
    const url = text.match(/https?:\/\/[^\s<>，。]+/i)?.[0];
    if (url) form.set('url', url);
    files.forEach((f) => form.append('images', f, f.name));
    try {
      const { run } = await api.createAuditForm(form);
      setFiles([]);
      setText('');
      onCreated(run);
    } catch (e) {
      setError(e instanceof Error ? e.message : '提交失败，请再试一次。');
    } finally {
      setBusy(false);
    }
  }
  const bareLink = looksLikeBareShareLink(text, files.length);
  const targetLabel = isHouseholdProfile(profileId) ? '全品类通用视角' : `给${member}`;
  return (
    <section hidden={!visible} className="capture" aria-label="查看新商品">
      <div className="capture-intro">
        <div className="brand-glyph">
          <ScanLine size={26} />
        </div>
        <h1>这件值得买吗？</h1>
        <p>{targetLabel} · 看真价、参数、避坑项与退换货，衣服、宠物、数码、食品、日用都能看。</p>
      </div>
      <div
        className={'capture-input' + (drag ? ' drag' : '')}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          add(Array.from(e.dataTransfer.files));
        }}
      >
        <label htmlFor="shopping-text">贴商品截图，或粘贴分享链接/文案</label>
        <textarea
          id="shopping-text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="淘宝、京东、拼多多任意品类都支持；若只有分享链接，建议再贴 1-2 张价格与参数截图…"
          rows={2}
        />
        {files.length > 0 && (
          <ul className="chips">
            {files.map((f, i) => (
              <ScreenshotThumb
                key={i}
                index={i}
                file={f}
                onRemove={() => setFiles((prev) => prev.filter((_, n) => n !== i))}
              />
            ))}
          </ul>
        )}
        <div className="capture-actions">
          <input
            ref={picker}
            hidden
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp"
            onChange={(e) => {
              add(Array.from(e.target.files ?? []));
              e.target.value = '';
            }}
          />
          <button className="sub-action" onClick={() => picker.current?.click()}>
            <ImagePlus size={18} /> 选截图
          </button>
          <kbd>Ctrl + V</kbd>
          <button className="primary" disabled={busy} onClick={submit}>
            {busy ? '正在提交…' : '帮我看这件'}
            <ArrowRight size={17} />
          </button>
        </div>
        {bareLink && !error && (
          <p role="status" className="notice">
            检测到纯分享链接（暂无截图）：本地不会自动爬平台网页。可以直接点「帮我看这件」<strong>零消耗</strong>生成该品类的避坑检查清单，再打开原链接用侧栏抓取或补贴截图。
          </p>
        )}
        {error && (
          <p role="alert" className="notice">
            {error}
          </p>
        )}
        {offline && <p className="notice">当前是离线示例，真实商品请在设置中切换识别方式。</p>}
      </div>
    </section>
  );
}
