import { useMemo, useState } from 'react';
import { parseDocument, stringify } from 'yaml';
import { UserRound, Plus } from 'lucide-react';
import { api } from '../api';
import type { ProfileDocument, ProfileDiffPreview } from '../types';
import { ConfirmDialog } from './Primitives';

const names: Record<string, string> = {
  profile_meta: '成员',
  id: '编号',
  active: '当前购买对象',
  display_name: '称呼',
  kind: '档案类型',
  household_notes: '家庭通用备忘',
  demographics: '基本资料',
  description: '生活情况',
  height_cm: '身高（cm）',
  weight_kg: '体重（kg）',
  body_type: '体型',
  laundry_habits: '洗护习惯',
  washing: '洗衣方式',
  drying: '晾晒方式',
  machine_wash_only: '只接受机洗',
  uses_dryer: '家里用烘干机',
  style_constraints: '穿衣偏好',
  target_vibe: '喜欢的风格',
  preferred_colors: '喜欢的颜色',
  avoid_colors: '避开的颜色',
  existing_items: '已有衣物',
  category_constraints: '挑选条件',
  pants: '裤子',
  tops_midlayer: '上衣',
  shoes: '鞋子',
  fit: '裤型',
  style: '款式',
  pure_cotton_only: '只穿纯棉主面料',
  no_laces: '只穿免系带鞋',
  fabric_rule: '面料要求',
  thigh_width_min_hard: '平铺大腿宽至少（cm）',
  thigh_width_cm_range: '理想大腿宽（cm）',
  leg_opening_cm_range: '裤脚宽（cm）',
  length_cm_range: '长度（cm）',
  weight_gsm_min: '最低克重（g/㎡）',
  upper_material_allow: '喜欢的鞋面',
  upper_material_ban: '避开的鞋面',
  sole_thickness_cm_range: '鞋底厚度（cm）',
};
function flatten(value: unknown, path = '', out: Record<string, string> = {}) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) flatten(v, path ? path + '.' + k : k, out);
  } else
    out[path] = Array.isArray(value)
      ? value.join('、')
      : typeof value === 'boolean'
        ? value
          ? '是'
          : '否'
        : String(value ?? '');
  return out;
}
const label = (path: string) =>
  path
    .split('.')
    .map((k) => names[k] || k)
    .join(' / ');
type Props = {
  profiles: ProfileDocument[];
  onReloadProfiles: () => Promise<void>;
  onActivateProfile: (id: string) => Promise<void>;
  onToast: (tone: 'warn' | 'pass' | 'info' | 'reject', message: string) => void;
};
export function ProfilesView(props: Props) {
  const { profiles } = props;
  const [id, setID] = useState(
    profiles.find((d) => d.profile.profile_meta.active)?.profile.profile_meta.id || 'me',
  );
  const current = profiles.find((d) => d.profile.profile_meta.id === id);
  const [remove, setRemove] = useState(false);
  return (
    <section className="family">
      <div className="section-head">
        <h1>家人档案</h1>
        <button className="secondary" onClick={() => setID('member_' + crypto.randomUUID().slice(0, 8))}>
          <Plus size={16} />
          添加家人
        </button>
      </div>
      <div className="members">
        {profiles.map(({ profile: p }) => (
          <button
            key={p.profile_meta.id}
            aria-pressed={p.profile_meta.id === id}
            onClick={() => setID(p.profile_meta.id)}
          >
            <UserRound size={20} />
            <span>
              <b>{p.profile_meta.display_name}</b>
              <small>
                {[
                  p.demographics?.height_cm ? p.demographics.height_cm + ' cm' : '',
                  p.demographics?.weight_kg ? p.demographics.weight_kg + ' kg' : '',
                  p.profile_meta.active ? '当前购买对象' : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </span>
          </button>
        ))}
      </div>
      <ProfileEditor key={id} id={id} current={current} {...props} onSaved={setID} />
      {current && (
        <div className="actions">
          {!current.profile.profile_meta.active && (
            <button className="secondary" onClick={() => props.onActivateProfile(id)}>
              接下来给这位家人买
            </button>
          )}
          {profiles.length > 1 && (
            <button className="text-action" onClick={() => setRemove(true)}>
              移除这位家人
            </button>
          )}
        </div>
      )}
      <ConfirmDialog
        open={remove}
        title="移除这份家人档案？"
        description={current?.profile.profile_meta.display_name || ''}
        confirmLabel="移除档案"
        onCancel={() => setRemove(false)}
        onConfirm={async () => {
          try {
            await api.deleteProfile(id);
            setID(profiles.find((p) => p.profile.profile_meta.id !== id)!.profile.profile_meta.id);
            await props.onReloadProfiles();
          } catch (e) {
            props.onToast('reject', String(e));
          } finally {
            setRemove(false);
          }
        }}
      />
    </section>
  );
}
function ProfileEditor({
  id,
  current,
  onSaved,
  onReloadProfiles,
  onToast,
}: Props & { id: string; current?: ProfileDocument; onSaved: (s: string) => void }) {
  const [raw, setRaw] = useState(
    () =>
      current?.raw_yaml ||
      stringify({
        profile_meta: { id, display_name: '', active: false },
        demographics: {},
        laundry_habits: {},
        style_constraints: {},
        category_constraints: {},
      }),
  );
  const [nl, setNL] = useState('');
  const [preview, setPreview] = useState<ProfileDiffPreview>();
  const [busy, setBusy] = useState(false);
  const doc = useMemo(() => parseDocument(raw), [raw]);
  const values = useMemo(() => (doc.errors.length ? {} : flatten(doc.toJS())), [doc]);
  const [styles, setStyles] = useState('');
  function edit(s: string) {
    setRaw(s);
    setPreview(undefined);
  }
  function set(path: string, v: unknown) {
    const d = doc.clone();
    if (v === '' || v === undefined) d.deleteIn(path.split('.'));
    else d.setIn(path.split('.'), v);
    edit(d.toString());
  }
  function range(path: string) {
    const bounds = doc.toJS()?.category_constraints?.[path.split('.')[1]]?.[path.split('.')[2]] as
      | number[]
      | undefined;
    return (
      <div key={path}>
        <span>{names[path.split('.').at(-1)!]}</span>
        <div className="actions">
          {['最小', '最大'].map((name, i) => (
            <label key={name}>
              {name}
              <input
                type="number"
                step="0.1"
                value={bounds?.[i] ?? ''}
                onChange={(e) => {
                  if (!e.target.value) {
                    set(path, undefined);
                    return;
                  }
                  const n = Number(e.target.value);
                  const next = [...(bounds ?? [n, n])];
                  next[i] = n;
                  set(path, next);
                }}
              />
            </label>
          ))}
        </div>
      </div>
    );
  }
  function field(path: string, numeric = false) {
    return (
      <label key={path}>
        {names[path.split('.').at(-1)!]}
        <input
          type={numeric ? 'number' : 'text'}
          step={numeric ? 'any' : undefined}
          value={values[path] ?? ''}
          onChange={(e) =>
            set(path, numeric && e.target.value !== '' ? Number(e.target.value) : e.target.value)
          }
        />
      </label>
    );
  }
  async function check(useAI: boolean) {
    setBusy(true);
    setPreview(undefined);
    try {
      let result: ProfileDiffPreview;
      if (useAI) {
        if (!nl.trim()) throw Error('先写一句家人的情况。');
        const { draft } = await api.nlDraftProfile({
          instruction: nl,
          existing_id: current ? id : undefined,
        });
        const proposed = parseDocument(draft.yaml);
        if (proposed.errors.length) throw Error('草稿格式有误，请换句话再试。');
        proposed.setIn(['profile_meta', 'id'], id);
        proposed.setIn(['profile_meta', 'active'], !!current?.profile.profile_meta.active);
        const next = proposed.toString();
        setRaw(next);
        result = await api.previewProfileDiff(id, next);
      } else result = await api.previewProfileDiff(id, raw);
      setPreview(result);
    } catch (e) {
      onToast('reject', e instanceof Error ? e.message : '生成预览失败');
    } finally {
      setBusy(false);
    }
  }
  const before = flatten(current ? parseDocument(current.raw_yaml).toJS() : {});
  const differences = [...new Set([...Object.keys(before), ...Object.keys(values)])].filter(
    (k) => before[k] !== values[k] && k !== 'profile_meta.id',
  );
  async function save() {
    if (!preview?.valid) return;
    setBusy(true);
    try {
      await api.saveProfile(id, preview.raw_yaml);
      await onReloadProfiles();
      onSaved(id);
      setPreview(undefined);
      setNL('');
      onToast('pass', '家人档案已保存');
    } catch (e) {
      onToast('reject', String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset className="profile-editor" disabled={busy}>
      <div className="section-head">
        <h2>{current?.profile.profile_meta.display_name || '新家人'}</h2>
      </div>
      {current && (
        <div className="member-summary">
          <p>{current.profile.demographics?.body_type}</p>
          <p>{current.profile.style_constraints?.target_vibe}</p>
        </div>
      )}
      <label>
        一句话帮我{current ? '改档案' : '建档'}
        <textarea
          value={nl}
          onChange={(e) => setNL(e.target.value)}
          placeholder="例如：爸爸 170 厘米、78 公斤，肚子偏大，喜欢宽松纯棉，不穿系带鞋。"
        />
      </label>
      <button className="secondary" onClick={() => check(true)}>
        生成修改预览
      </button>
      {!doc.errors.length && (
        <>
          <h3>平时怎么穿</h3>
          <div className="field-grid">
            {field('profile_meta.display_name')}
            {field('demographics.height_cm', true)}
            {field('demographics.weight_kg', true)}
            {field('demographics.body_type')}
            {field('style_constraints.target_vibe')}
          </div>
          <div className="chips">
            {(
              (doc.getIn(['style_constraints', 'preferred_colors'])?.toString() &&
                values['style_constraints.preferred_colors']) ||
              ''
            )
              .split('、')
              .filter(Boolean)
              .map((color, i) => (
                <button
                  key={i}
                  className="secondary"
                  onClick={() =>
                    set(
                      'style_constraints.preferred_colors',
                      values['style_constraints.preferred_colors'].split('、').filter((_, j) => j !== i),
                    )
                  }
                >
                  {color} ×
                </button>
              ))}
          </div>
          <div className="actions">
            <label>
              喜欢的颜色
              <input
                value={styles}
                onChange={(e) => setStyles(e.target.value)}
                placeholder="例如：藏青"
              />
            </label>
            <button
              className="secondary"
              onClick={() => {
                if (styles.trim()) {
                  set('style_constraints.preferred_colors', [
                    ...new Set([
                      ...(values['style_constraints.preferred_colors'] || '')
                        .split('、')
                        .filter(Boolean),
                      styles.trim(),
                    ]),
                  ]);
                  setStyles('');
                }
              }}
            >
              添加颜色
            </button>
          </div>
          <h3>洗护习惯</h3>
          <div className="actions">
            {['machine_wash_only', 'uses_dryer'].map((k) => (
              <label className="check" key={k}>
                <input
                  type="checkbox"
                  checked={values['laundry_habits.' + k] === '是'}
                  onChange={(e) => set('laundry_habits.' + k, e.target.checked)}
                />
                {names[k]}
              </label>
            ))}
          </div>
          <div className="field-grid">
            {field('laundry_habits.washing')}
            {field('laundry_habits.drying')}
          </div>
          <details className="section">
            <summary>裤子、上衣和鞋子的挑选条件</summary>
            {Object.entries({
              pants: ['fit', 'thigh_width_min_hard', 'fabric_rule'],
              tops_midlayer: ['style', 'weight_gsm_min', 'fabric_rule'],
              shoes: ['style'],
            }).map(([cat, keys]) => (
              <div key={cat}>
                <h3>{names[cat]}</h3>
                {(() => {
                  const k = cat === 'shoes' ? 'no_laces' : 'pure_cotton_only';
                  const path = 'category_constraints.' + cat + '.' + k;
                  return (
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={values[path] === '是'}
                        onChange={(e) => set(path, e.target.checked)}
                      />
                      {names[k]}
                    </label>
                  );
                })()}
                <div className="field-grid">
                  {keys.map((k) =>
                    field(
                      'category_constraints.' + cat + '.' + k,
                      k === 'thigh_width_min_hard' || k === 'weight_gsm_min',
                    ),
                  )}
                  {(cat === 'pants'
                    ? ['thigh_width_cm_range', 'leg_opening_cm_range', 'length_cm_range']
                    : cat === 'tops_midlayer'
                      ? ['length_cm_range']
                      : ['sole_thickness_cm_range']
                  ).map((k) => range('category_constraints.' + cat + '.' + k))}
                  {cat === 'shoes' &&
                    ['upper_material_allow', 'upper_material_ban'].map((k) => (
                      <label key={k}>
                        {names[k]}（顿号分开）
                        <input
                          value={values['category_constraints.shoes.' + k] || ''}
                          onChange={(e) =>
                            set('category_constraints.shoes.' + k, e.target.value.split('、'))
                          }
                        />
                      </label>
                    ))}
                </div>
              </div>
            ))}
          </details>
        </>
      )}
      <details className="section">
        <summary>查看 / 编辑 YAML 源码与 Diff</summary>
        <label>
          档案源码
          <textarea className="code" rows={12} value={raw} onChange={(e) => edit(e.target.value)} />
        </label>
        {preview && <pre>{preview.diff?.unified}</pre>}
      </details>
      {!preview ? (
        <button className="primary" onClick={() => check(false)}>
          {busy ? '正在准备…' : '预览档案改动'}
        </button>
      ) : (
        <div className="worksheet" role="status">
          <h3>{preview.valid ? '请确认这些改动' : '还需要调整'}</h3>
          {preview.errors?.map((e) => (
            <p key={e.field}>{e.message}</p>
          ))}
          {differences.map((k) => (
            <p key={k}>
              <b>{label(k)}</b>
              <br />
              {before[k] || '未填写'} → {values[k] || '未填写'}
            </p>
          ))}
          {preview.valid && !differences.length && <p>资料内容没有变化。</p>}
          <button className="primary" disabled={!preview.valid || !preview.diff.changed} onClick={save}>
            确认保存档案
          </button>
        </div>
      )}
    </fieldset>
  );
}
