# REXTORA Menu 03 (Strategy Search) — Visual & Motion Specification (V1)

- **Prototype File:** [REXTORA_STRATEGY_SEARCH_V1.html](file:///Users/macdoong/Documents/Rextora/design-review/strategy-search/REXTORA_STRATEGY_SEARCH_V1.html)
- **Visual Lineage:** Inherits Workspace V3 & AI Desk V2 tokens (`#080a0f / #0c1017 / #121722 / #181e2c`), Rextora approved SVGs, Pretendard Variable typography, tabular numerals, and non-overlapping hairline surfaces.

---

## 1. Layout & Shell Geometry
- **Desktop Sidebar:** `226px` sticky left rail (`rgba(10, 13, 19, 0.92)`, `backdrop-filter: blur(20px)`), right hairline `rgba(255,255,255,0.088)`. Active item `전략 탐색` uses `#1cd898` 11% tint (`--brand-soft`).
- **Desktop Topbar:** `50px` sticky header (`padding: 0 28px`), left breadcrumb + single status dot + `실제 주문 차단` pill; right controls: `탐색 이력` drawer toggle, `실행 근거·저장소` inspector toggle, `설정 프리셋`, `탐색 비교`, `+ 새 탐색`.
- **Collapsible Side Drawers (Default Collapsed):**
  - Left History Drawer (`#drawerLeft`): `320px` width when `.is-open` (`0px` collapsed), sticky internal scroll, inline search + 4 scope filter pills + bounded history rows.
  - Right Context Inspector (`#drawerRight`): `380px` width when `.is-open` (`0px` collapsed), displaying campaign identity, 250ms storage summary, generation weakness adjustments, and collapsible copyable technical IDs.
  - Below `1180px` viewport: drawers overlay smoothly (`position: fixed; z-index: 60`) without horizontal overflow.
- **Primary Workspace Canvas:** Centered `max-width: 1220px` (`--canvas-max`), resolving the prior 3-column squeeze bug that wrapped Step 5 text vertically inside `250px` and blocked `#ss-config-manager-title` with a `656.875px` sticky launch bar.
  - **Builder Footer Action Bar:** Static non-occluding bottom strip (`border-top: 1px solid var(--hairline)`) reserving its own flow height so zero sticky pointer interception can occur.
- **Mobile Breakpoints (`<= 980px`, `<= 680px`):**
  - Sidebar/Topbar replaced by sticky `mobile-topbar` (`이력`/`상세` toggles) + `58px` fixed bottom nav (`홈 / AI Desk / 탐색 / 평가 / 이력`) + `90px` canvas bottom clearance.
  - No floating `AI` FAB (`global-agent-fab`) overlaps list items or primary CTAs.

## 2. Typography Scale & Contrast Palette
- **Font Families:**
  - UI & Korean/Latin prose: `"Pretendard Variable", "Pretendard", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", sans-serif`
  - Technical IDs/JSON: `ui-monospace, "JetBrains Mono", "SFMono-Regular", Menlo, monospace` (`12.5px`)
  - Tabular Numbers (`.tnum`): `font-variant-numeric: tabular-nums`
- **Target Font Sizes:**
  - Page H1 (`#pageMainHeading`): `26px` (`700`, `-0.025em`)
  - Terminal Execution Title (`#execJobTitle`): `20px` (`700`) / Builder Hero H2: `18px` (`680`)
  - Primary KPI Values (`.kpi-val`): `26px` (`700`, `.tnum`)
  - Body, Inputs & Selects: `14.5px` (`430`)
  - Labels, Buttons, Tabs & Sidebar Items: `13.5px–14px`
  - Dense Metadata & Pills: `12px–13px` (minimum `12px` except micro badges `11.5px`)
- **Color & Contrast Tokens:**
  - `--ink: #f1f3f7` (primary text, `>15:1` on `--bg-0`/`--bg-1`)
  - `--ink-2: #c8ced8` (standard text, `>11:1`)
  - `--muted: #a0a9b8` (secondary labels, `>= 6.8:1` on `--bg-1`)
  - `--brand: #1cd898` with `#041d15` dark ink on primary CTA (`>10:1`)

## 3. Motion, State Transitions & Reduced Motion
- **Active Research Pipeline Pulse (`rxNodePulse`):** Applied only to `.pipe-node.is-active .pipe-squircle` (`2s ease-in-out infinite`) to signal active execution node.
- **Indeterminate Progress Shimmer (`rxIndeterminate`):** Applied only when `progressMode === "indeterminate"` (adaptive/unknown total search space) — never claims completion %, and never animates from `elapsedMs`.
- **Drawer & Popover Transitions:** `220ms cubic-bezier(0.22, 1, 0.36, 1)`. Zero hover candle/bar/dot geometry shifts (scatter tooltips render inside an isolated overlay `.scatter-tooltip`).
- **`@media (prefers-reduced-motion: reduce)`:** Clamps all durations to `0.001ms`, forces `animation: none` on `.progress-fill.is-indeterminate` and `.pipe-node.is-active .pipe-squircle`.
