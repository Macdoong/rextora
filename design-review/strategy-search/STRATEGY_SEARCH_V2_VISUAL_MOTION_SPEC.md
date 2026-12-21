# REXTORA Menu 03 (Strategy Search) — V2 Visual & Motion Specification

- **Prototype:** [REXTORA_STRATEGY_SEARCH_V2.html](file:///Users/macdoong/Documents/Rextora/design-review/strategy-search/REXTORA_STRATEGY_SEARCH_V2.html)
- **Design Lineage:** Direct parity with approved [REXTORA_WORKSPACE_V3.html](file:///Users/macdoong/Documents/Rextora/design-review/workspace/REXTORA_WORKSPACE_V3.html) and [REXTORA_AI_DESK_V2.html](file:///Users/macdoong/Documents/Rextora/design-review/ai-desk/REXTORA_AI_DESK_V2.html).

---

## 1. Borderless Composition & Surface Architecture
- **Canvas Surface (`#080a0f`)**: Open borderless workspace (`max-width: 1280px`) relying on `1px solid rgba(255,255,255,0.085)` structural hairlines instead of enclosed rectangular card boxes.
- **Luminance Elevation Ladder:** `--bg-0 (#080a0f)` → `--bg-1 (#0c1017)` → `--bg-2 (#121722)` → `--bg-3 (#181e2c)` → `--bg-overlay (rgba(14,19,29,0.97))`.
- **Collapsible Chrome:** Left Sidebar (`226px`), Desktop Topbar (`50px`), Left History Drawer (`320px`, collapsed default), Right Evidence/Storage Inspector (`380px`, collapsed default), separated Prototype Review panel docked inside Sidebar Footer.

## 2. Typography Scale (Verified against Section 26 Targets)
- **Page H1 (`#pageMainHeading`):** `28px` (`font-weight: 700`, `letter-spacing: -0.03em`) — desktop (`24px` mobile `<= 680px`).
- **Main Research Heading (`#execJobTitle` / step title):** `25px` execution / `22px` builder (`21px` mobile).
- **Section / Chart Headings:** `17px–18px` (`660`).
- **Primary Metrics (`.kpi-val`):** `30px` (`700`, `tabular-nums`, `-0.03em`) — `26px` mobile.
- **Form Labels / Inputs / Body / Buttons / Tabs / Sidebar:** `14px–14.5px`.
- **Dense Metadata & Pills:** `12px–13.5px` (strict minimum `12px`).
- **Contrast Palette:** `--ink #f1f3f7` (`17.82:1` on `--bg-0`), `--ink-2 #c8ced8` (`12.52:1`), `--muted #a0a9b8` (`>= 7:1`), primary CTA `#041d15` on `#1cd898` (`9.50:1`).

## 3. Custom SVG Components & Interactive Controls
- **5-Step Connected SVG Stepper (`.step-rail`)**: Single connecting hairline behind 5 SVG squircles (`34×34px`).
- **Instrument Selector (`.inst-grid`)**: Local CC0 SVG cryptocurrency icons (`./assets/crypto-icons/{btc,eth,sol,bnb,xrp,doge}.svg`), searchable asset filter, multi-market toggle.
- **Visual Historical Range Timeline (`.range-timeline-track`)**: Real exchange cached coverage track overlaid by selected window bar + synchronized dates + candle count estimate.
- **Dual-Handle Parameter Exploration Sliders (`.dual-track-wrap`)**: Bidirectional synchronization between dual range thumbs and exact `Min`/`Max`/`Step` inputs + Fixed/Variable switch.
- **6-Column Visual Research Metrics (`.metrics-strip`)**: Radial SVG ring (Evaluated), proportional Mint bar (Gate Passed), proportional Amber bar (Rejected), live Worker Pulse dots (Active Workers), Clock arc SVG (Elapsed), proportional Budget bar (Remaining).
- **Signature 6-Node Research Pipeline (`.pipeline-svg-track`)**: Continuous horizontal SVG track + animated dashed directional flow (`track-flow`), 6 purpose-specific squircle nodes (`42×42px`), interactive stage detail bar below.
- **Cohesive 6-Cell Validation Matrix (`.val-matrix`)**: Borderless grid combining Holdout status, 4-Fold Walk-Forward strip, CSCV/PBO gauge bar, Cost 1.5x Stress base-vs-stress comparison, Jitter progress bar, and Market Regime split metrics.

## 4. Motion System & Reduced Motion
- **Microinteractions:** `120–180ms` (`cubic-bezier(0.22, 1, 0.36, 1)`) button press scale `0.985`, chip borders, scatter tooltip show (`0px` geometry resize).
- **View / Step / Tab Fades:** `200ms` (`softFade`).
- **Drawer & Modal Transitions:** `240ms` width reveal / `180ms` `popReveal`.
- **Active Research Computation:** `track-flow` (`1.8s linear infinite` on active SVG segment only) + `comp-core-ring` (`5s–7s linear`) + `corePulse` (`2.2s–2.4s`) strictly gated to `running`/`validating`/`queued` states.
- **`prefers-reduced-motion: reduce`:** Forces `animation-duration: 0.001ms !important` and `animation: none !important` on `.track-flow`, `.comp-core-glow`, `.comp-core-ring`, and `.mini-track > i.is-indeterminate`.
