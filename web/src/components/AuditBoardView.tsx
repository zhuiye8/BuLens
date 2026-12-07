import { useState } from 'react';
import {
  ShoppingBag,
  Tag,
  Ruler,
  ReceiptText,
  GitCompareArrows,
  ArrowUpRight,
  Shirt,
  PawPrint,
  Cpu,
  Utensils,
  Home,
  Package,
} from 'lucide-react';
import type { AuditRun } from '../types';
import { isTerminalStatus } from '../api';
import {
  categoryLabelOf,
  isApparel,
  isHouseholdProfile,
  isSample,
  lowestQuoteOf,
  priceOf,
  reason,
  titleOf,
} from '../shop';
import { VerdictStamp, StatusPill, platformLabel, formatTime, formatCents } from './Primitives';
import { CompareTable } from './CompareTable';

const captureHints = [
  { Icon: Tag, name: '看参数与材质', hint: '截规格参数表、配料表或水洗标。' },
  { Icon: Ruler, name: '核尺寸与规格', hint: '截长宽高/栅距、净含量或尺码表。' },
  { Icon: ReceiptText, name: '核实付价格', hint: '截结算页商品行，避开地址和手机号。' },
];

function CategoryIcon({ cat }: { cat?: string }) {
  switch (cat) {
    case 'pants':
    case 'tops_midlayer':
    case 'shoes':
    case 'outerwear':
      return <Shirt className="row-icon" size={24} strokeWidth={1.4} />;
    case 'pet':
      return <PawPrint className="row-icon" size={24} strokeWidth={1.4} />;
    case 'electronics':
      return <Cpu className="row-icon" size={24} strokeWidth={1.4} />;
    case 'food':
      return <Utensils className="row-icon" size={24} strokeWidth={1.4} />;
    case 'home':
      return <Home className="row-icon" size={24} strokeWidth={1.4} />;
    default:
      return <Package className="row-icon" size={24} strokeWidth={1.4} />;
  }
}

export function AuditBoardView({
  runs,
  onInspect,
  onTogglePin,
  onRetry,
  onAbort,
  showSamples,
  onSamples,
}: {
  runs: AuditRun[];
  onInspect: (r: AuditRun) => void;
  onTogglePin: (r: AuditRun) => void;
  onRetry: (r: AuditRun) => void;
  onAbort: (r: AuditRun) => void;
  showSamples: boolean;
  onSamples: (v: boolean) => void;
}) {
  const [filter, setFilter] = useState('全部');
  const filtered = runs.filter(
    (r) =>
      (showSamples || !isSample(r)) &&
      (filter === '全部' || (r.status === 'completed' && r.report?.verdict === filter)),
  );
  const pinned = runs
    .filter((r) => r.pinned && r.status === 'completed' && (showSamples || !isSample(r)))
    .slice(0, 4);
  return (
    <section className="history">
      <div className="section-head">
        <h2>最近看过</h2>
        <label className="check">
          <input type="checkbox" checked={showSamples} onChange={(e) => onSamples(e.target.checked)} />
          显示示例
        </label>
      </div>
      <div className="filter-row">
        {[
          ['全部', '全部'],
          ['PASS', '可以买'],
          ['WARN', '先核实'],
          ['REJECT', '不建议买'],
        ].map(([id, name]) => (
          <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>
            {name}
          </button>
        ))}
      </div>
      {pinned.length > 0 && <CompareTable runs={pinned} onInspect={onInspect} onUnpin={onTogglePin} />}
      {!filtered.length && (
        <div className="empty-list">
          <ShoppingBag size={32} strokeWidth={1.3} />
          <h3>{filter === '全部' ? '购物清单还是空的' : '暂时没有这类商品'}</h3>
          <p>
            {filter === '全部'
              ? '贴上第一件商品后，可以在这里回看，也可以选两件比一比。'
              : '换个筛选条件，看看其他商品。'}
          </p>
          {filter === '全部' && (
            <div className="first-captures">
              {captureHints.map(({ Icon, name, hint }) => (
                <div key={name}>
                  <Icon size={20} />
                  <span>
                    <b>{name}</b>
                    <small>{hint}</small>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {filtered.map((r) => {
        const bestQ = lowestQuoteOf(r);
        const cat = r.report?.category || r.input?.category_hint;
        const catText = r.report ? categoryLabelOf(cat, r.report.subcategory) : '';
        const who = isHouseholdProfile(r.profile_id)
          ? '家里通用'
          : isApparel(r.report)
            ? `给${r.profile_name || '家人'}`
            : r.profile_name || '家里通用';
        return (
        <article className="shop-row" key={r.id}>
          <CategoryIcon cat={cat} />
          <div className="row-main">
            <small>
              {isSample(r) ? '离线示例 · ' : ''}
              {catText ? `${catText} · ` : ''}
              {platformLabel(r.input?.platform || r.report?.platform)} · {who} ·{' '}
              {formatTime(r.created_at)}
            </small>
            <button className="row-title" onClick={() => onInspect(r)}>
              {titleOf(r)} <ArrowUpRight size={15} />
            </button>
            <p>{r.status === 'completed' && r.report ? reason(r.report) : r.error_hint || r.error}</p>
          </div>
          <div className="row-price">
            {r.status === 'completed' && r.report ? (
              <>
                <VerdictStamp verdict={r.report.verdict} />
                <strong>{bestQ ? formatCents(bestQ.observed_total_cents) : priceOf(r.report)}</strong>
                {bestQ && (
                  <small>
                    {bestQ.account_label} · {r.account_quotes?.length} 个账号价
                  </small>
                )}
              </>
            ) : (
              <StatusPill status={r.status} />
            )}
          </div>
          {r.status === 'completed' ? (
            <button className="secondary" aria-pressed={r.pinned} onClick={() => onTogglePin(r)}>
              <GitCompareArrows size={16} />
              {r.pinned ? '移出对比' : '放入对比'}
            </button>
          ) : (
            <button
              className="secondary"
              onClick={() => (isTerminalStatus(r.status) ? onRetry(r) : onAbort(r))}
            >
              {isTerminalStatus(r.status) ? '再试一次' : '停止'}
            </button>
          )}
        </article>
        );
      })}
    </section>
  );
}
