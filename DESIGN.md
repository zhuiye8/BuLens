# DESIGN.md — BuyLens Visual & Interaction Specification

## 1. Product Posture & Task Mode

- **Primary Task Mode**: **Operate (Inspect & Decide)** — a calm, high-information-density local buyer audit workbench designed for **5-second product verdicts** (`PASS` / `WARN` / `REJECT`) and side-by-side price/measurement verification.
- **Aesthetic Direction**: **Studio Optical Stone + Glisse Liquid Glass** — archival inspection ledger meets macOS Tahoe / iOS 26 tactile Liquid Glass chrome (`glisse`). Floating navigation, inspector drawer, dialogs, lightboxes, and controls use real optical refraction over subtle ambient daylight depth and scrolling evidence content; dense price/size tables remain solid matte surfaces for 5-second scan fidelity and accurate garment color perception.
- **Liquid Glass Craft Boundaries (5 Rules)**:
  - Glass only lives over real visual carriers (scrolling audit rows, subtle neutral tonal wash, zoomed slice photos) — never flat static card-inside-card glass.
  - Zero double-wrapped glass: never nest a `Button`, `TabBar`, `SegmentedControl`, or `Modal` inside another `<Glass>` container; shapes follow `border-radius` + `--lg-corner-shape: squircle`.
  - No bare Windows native `<select>` dropdowns in styled surfaces: use Portal-rendered `GlassSelect` listbox popovers with WAI-ARIA keyboard support (`↑/↓/Enter/Esc/Home/End`).
  - Full 3-axis automatic accessibility downgrade: `prefers-reduced-transparency: reduce`, `prefers-contrast: more`, and `prefers-reduced-motion: reduce`.
  - Distinct mineral pigment roles stay pure: Carbon/Porcelain CTA, Lapis focus ring, Prussian info/links, Malachite `PASS`, Gamboge `WARN`, Cinnabar `REJECT`.
- **Hard Anti-Slop Rules**:
  - Zero card-inside-card nesting; separate sections with crisp `1px` hairline dividers or subtle surface step shifts.
  - Zero purple/blue AI gradients, decorative top accent stripes, glowing orbs, or background grids.
  - Zero emoji used as UI icons (use `lucide-react` stroke icons, `1.5–1.75px` stroke).
  - Zero native `alert()` / `confirm()` / `prompt()`; use accessible dialogs and undo/polite toasts.
  - Every price, percentage, gram weight, and flat-lay measurement uses `font-variant-numeric: tabular-nums`.

## 2. Dual-Theme Color Tokens (12-Step Role Mapping + Natural Pigment Semantics)

### Neutrals (Cool-Neutral Gallery Stone — preserves accurate garment color perception)
| Role | Light (`:root`) | Dark (`[data-theme="dark"]`) | Usage |
| :--- | :--- | :--- | :--- |
| `--bg-canvas` (Step 1) | `#F1F2F4` | `#0D0F12` | App backdrop (+ whisper-soft daylight wash) |
| `--bg-surface` (Step 2) | `#FFFFFF` | `#15181D` | Primary matte ledger panels & tables |
| `--bg-subtle` (Step 3) | `#EBEDF0` | `#1C2027` | Soft recessed strips, code editors |
| `--bg-hover` (Step 4) | `#E2E5E9` | `#242932` | Control hover |
| `--bg-active` (Step 5) | `#D7DBE1` | `#2C333F` | Selected row / pressed state |
| `--border-subtle` (Step 6) | `#E4E4E0` | `rgba(255,255,255,0.08)` | Hairlines, panel dividers |
| `--border-default` (Step 7) | `#CFCFC9` | `rgba(255,255,255,0.14)` | Input & button borders |
| `--border-strong` (Step 8) | `#A8A8A0` | `rgba(255,255,255,0.24)` | Hover borders |
| `--fg-primary` (Step 12) | `#141517` | `#F1F2F4` | Headlines, prices, primary body (WCAG AA ≥ 12:1) |
| `--fg-secondary` (Step 11) | `#4B4E54` | `#A5AAB3` | Labels, metadata, timestamps (WCAG AA ≥ 5.5:1) |
| `--fg-muted` | `#6B6F76` | `#7C828D` | Placeholders, disabled notes (≥ 4.5:1 on surface) |

### Distinct Semantic Roles (Mineral Pigment Discipline — never merge primary CTA, focus ring & status hues)
| Role | Light Surface / Border / Text / Solid | Dark Surface / Border / Text / Solid | Usage |
| :--- | :--- | :--- | :--- |
| **Primary CTA (Carbon Ink)** | `#16181D` / `#16181D` / `#FFFFFF` (hover `#292D36`) | `#ECEEF2` / `#ECEEF2` / `#111316` (hover `#FFFFFF`) | Single primary action per screen ("开始审计" / "确认保存") |
| **Focus Ring (Lapis)** | `#355999` (`2px solid`, `2px offset`) | `#7FA3E8` | `:focus-visible` ring & active keyboard navigation |
| **Info / Link (Prussian)** | `#EBF3F7` / `#B4D3E1` / `#185875` / `#1E6B8E` | `#142631` / `#244B61` / `#8AC5DF` / `#2A82A9` | External product links, active stage indicator |
| **PASS (Malachite)** | `#E9F5F0` / `#ADD8C7` / `#0F5B45` / `#147A5E` | `#10261F` / `#1E4D3E` / `#7AD4B6` / `#1B9371` | Recommended / all hard constraints cleared |
| **WARN (Gamboge / Ochre)** | `#FAF3E1` / `#E5CE8E` / `#734D07` / `#B7861B` | `#292211` / `#54441D` / `#EAC971` / `#C99828` | Missing evidence (Fail-Closed), borderline size, no freight insurance |
| **REJECT (Cinnabar)** | `#FBECEB` / `#E9B8B4` / `#8F231A` / `#B83227` | `#2C1413` / `#5B2825` / `#F29F98` / `#CC4135` | Concept addition `< 15%`, banned material, thigh dead-line veto |

*Dark mode sets `color-scheme: dark` on `<html>`, dims pure-white product screenshots subtly (`brightness(0.93)` unless zoomed), and relies on luminance hierarchy + hairline borders rather than drop shadows.*

## 3. Typography & Mathematical Scale (Base `14px`, Ratio `~1.20–1.25`)

- **Sans**: `"Plus Jakarta Sans", "Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif`
- **Mono**: `"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace` (used for YAML diff, model IDs, trace IDs, calculation formulas)
- **Scale Tokens**:
  - `--text-xs`: `0.75rem` (`12px`) — table headers, metadata, trace timestamps
  - `--text-sm`: `0.875rem` (`14px`) — standard workbench body & table cells (line-height `1.6` for CJK)
  - `--text-base`: `1rem` (`16px`) — mobile input minimum (prevents auto-zoom) & drawer body
  - `--text-lg`: `1.125rem` (`18px`) — section/card titles (`font-weight: 600`, line-height `1.25`)
  - `--text-xl`: `1.25rem` (`20px`) — product verdict headline & modal headers
  - `--text-2xl`: `1.5rem` (`24px`) — page headline & net-price KPI (`tabular-nums`, line-height `1.2`)
- **Micro-typography**:
  - Headings: `text-wrap: balance`; narrative paragraphs: `text-wrap: pretty; max-width: 65ch`.
  - Real ellipsis `…` (never `...`), non-breaking spaces before units (`420\u00A0g`, `34.0\u00A0cm`, `15\u00A0%`), status badges always combine **icon + text label** (never color alone).

## 4. Layout, Spacing & Concentric Radii

- **4px/8px Grid**: Compact intra-group spacing (`6–10px`), generous inter-section spacing (`20–28px`), heading top margin always `>` bottom margin.
- **Radii (Continuous Squircle when supported)**: Outer panel `20px` (`--radius-lg`), floating drawer/modal `22–26px`, inner control/textarea `14px` (`--radius-md`), inline pill/tag `10px` (`--radius-sm`), micro-chip `6px` (`--radius-xs`), Glisse capsules `999px`.
- **Light Mode Shadow (Single Top Light Source, Color-Matched HSL `220deg 14% 52%`)**:
  - `--shadow-sm`: `0 1px 2px hsl(var(--shadow-color) / 0.10), 0 2px 6px hsl(var(--shadow-color) / 0.06)`
  - `--shadow-md`: `0 1px 2px hsl(var(--shadow-color) / 0.10), 0 6px 16px hsl(var(--shadow-color) / 0.10), 0 14px 32px hsl(var(--shadow-color) / 0.08)`
- **Floating Glass Shell**:
  1. Desktop (`md+`): Sticky floating bar above a progressive top fade mask — Brand lens emblem on left, centered Glisse `TabBar` (`审计看板` / `家人档案` / `模型与扩展`), right-side `GlassSelect` active member picker, circular glass theme button, and single filled CTA (`新建审计`).
  2. Mobile (`< md`): Clean uncrowded top bar (Brand + active member `GlassSelect` + theme + `新建`) paired with a floating iOS 26 bottom Glisse `TabBar` (safe-area aware).

## 5. Agent-Specific UX Patterns (Playbook §4)

1. **5-Second Progressive Disclosure (Verdict Card & Compare Table)**:
   - **Always visible (Top 20%)**:
     - Traffic-light stamp (`PASS 通过` / `WARN 待核实` / `REJECT 劝退`) with icon + 1-line decisive rationale.
     - Dual net-price readout (`单件直买 ¥xxx.xx` vs `凑单折算 ¥xxx.xx` + short formula tag).
     - Recommended size + key flat-lay check (`XL · 大腿围 35.5 cm ✓`) + real top material % (`绵羊毛 2.8% ✗`).
     - Return policy chip (`7天无理由 ✓` / `缺运费险 !`) + external product link button.
   - **Expandable Drawer (On Demand)**:
     - Full red-flag & warning breakdown with rule codes.
     - Complete net-price & split-return math worksheet (every deduction step in `tabular-nums`).
     - Full size-chart matrix highlighting target member dead-lines (`< 33.5 cm` struck in Cinnabar).
     - Laundry care alert tailored to active member's machine/dryer habits.
     - **Evidence Image Slices** (clickable thumbnails with high-res lightbox) + **Supplemental Screenshot Re-Audit** dropzone (`Ctrl+V` paste ready).
     - **Trace & Diagnostics** (`trace_id`, model & effort used, latency, token usage, raw extracted JSON).
2. **Perceived Latency & Linearizable Abort**:
   - SSE live stage rail with high **information scent**: e.g., `切片去重 · 6 张 (0.2 s)` → `视觉抽取 · qwen4-max · 正在识别水洗标与尺码表…` → `确定性精算 · 核对 12 条规则` → `已完成 (4.8 s)`.
   - Running jobs always display a visible **停止审计** (`Abort`) button that cancels backend context + terminates CLI child process trees immediately.
3. **Graceful Degradation**:
   - Batch comparisons isolate per-item failures: if 1 product fails extraction or times out, other items remain readable and the failed item renders inline recovery actions (**重试** / **补传截图** / **切换模型槽位**).
4. **Optimistic UI & Coyote Time**:
   - Switching active family member, toggling comparison pin, and saving theme update immediately (rolling back with a polite error toast if persistence fails).
   - Hover tooltips / compact popovers use `100 ms` close grace delay (`coyote time`) to prevent jitter.
5. **HITL Profile Diff Preview**:
   - Natural-language profile creation/edit shows a side-by-side or unified syntax-toned YAML diff + deterministic schema validation badge before enabling **确认写入档案**.

## 6. Motion & Accessibility Rules

- Animate **only** `transform` and `opacity`; never write `transition: all`.
- Durations: micro-press `90 ms` (`:active { transform: scale(0.97); }`), popover/drawer entrance `180–220 ms` with `cubic-bezier(0.22, 1, 0.36, 1)` (`ease-out`), zero animation on high-frequency member switches or table sorts.
- Hover elevation wrapped inside `@media (hover: hover) and (pointer: fine)`.
- Full `@media (prefers-reduced-motion: reduce)` downgrade (content never stuck at `opacity: 0`).
- Every modal/drawer supports `Esc` close, focus return, `overscroll-behavior: contain`; every icon-only button has `aria-label`; async notifications announce via `aria-live="polite"`.
- Desktop hit target `>= 24px`, mobile `>= 44px`; semantic `<button>` and `<a href>` throughout.

## 7. Extension Popup Specification (`extension/`, `360px` width)

- Reuses exact CSS color/type tokens from `web/`.
- Compact 3-band layout:
  1. Header: `BuyLens` status pill (`已连接 127.0.0.1:7788` / `未连接`), active member selector synced from server.
  2. Current Tab Card: detected platform badge (`淘宝` / `天猫` / `京东` / `通用网页`), page title (`line-clamp-2`), detected detail image count (`将只读采集 · 不操作购物车`).
  3. Actions: Primary **一键发送审计** (DOM + filtered detail images), Secondary **加采当前可见屏截图** (`captureVisibleTab`), expandable Local Token input (`X-BuyLens-Token`) when unauthorized.
