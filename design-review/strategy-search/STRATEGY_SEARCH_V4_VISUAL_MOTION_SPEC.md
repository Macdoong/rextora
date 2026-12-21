# REXTORA Menu 03 — V4 Visual & Motion Specification

- **Motion Principle:** Meaningful, state-driven, quiet engineering motion across **every configuration step (Steps 1–5)** AND **the real-time execution terminal** — never idle decorative shimmering, never bouncy easing, never fake progress animation.
- **Standard Easing:** `--ease: cubic-bezier(0.22, 1, 0.36, 1)` (swift deceleration matching Workspace V3 & AI Desk V2).

---

## 1. Unified Timing Grammar

| Tier | Duration | Curve | Usage Scope |
|---|---|---|---|
| **Micro-interactions** | `120–180ms` | `cubic-bezier(0.22,1,0.36,1)` | Button press/hover luminance, checkbox toggle, search row highlight, close triggers |
| **Selection & Focus** | `180–240ms` | `cubic-bezier(0.22,1,0.36,1)` | Sliding active indicator bar (Step 1 assets & timeframes, segmented switches, Step 2 rows, step pills) |
| **Panel & Disclosure** | `220–320ms` | `cubic-bezier(0.22,1,0.36,1)` | Step crossfade/slide (`translateY(8px) -> 0`), Step 4 advanced controls expansion, Drawers, Modals, Launch -> Execution workspace transition |
| **Data & Diagram Morphs** | `300–500ms` | `cubic-bezier(0.22,1,0.36,1)` | Step 2 candlestick regime morph, Step 3 range-band slide + `rAF` candle-count interpolation, Step 4 MDD waterline slide + cost stress bar recalculation, Live metric `rAF` interpolation |
| **Arrival Emphasis** | `500–800ms` | `cubic-bezier(0.16,1,0.3,1)` | Single-shot expanding ripple ring on newly discovered candidate marker (`animateNewId` only — never replayed on hover or rerender) |

---

## 2. Step-by-Step Motion Choreography (Solving Owner Feedback on Static Steps 1–5)

1. **Step 1 — Market Selection (`시장 선택`)**:
   - **Animated Selection Rail:** Floating `2px` mint left-edge indicator + subtle surface highlight glides smoothly when changing active symbol; searching smoothly filters matching rows with subtle `160ms` entrance.
   - **Multi-Market Chip Tray:** Adding/removing symbols morphs compact asset chips with springless `180ms` scale/opacity transition.
   - **Sliding Timeframe Pill & Live Conceptual Cadence Preview:** Clicking `1m / 3m / 5m / 15m / 1h` slides the active pill highlight (`200ms`) and smoothly animates the right-stage **Conceptual Candle Cadence Diagram** (bar width, wave density, noise-vs-trend rhythm) explicitly labeled `개념 프리뷰 · 실시간 거래소 연결 아님`.
2. **Step 2 — Search Objective (`탐색 목표`)**:
   - **Kinetic Row Focus + Educational Candlestick Stage:** Selecting `안정형` (Strict MDD / Mid-Term Trend), `균형형` (Balanced Trend & Pullback Reaction), or `적극형` (Short-Term Volatility & Breakout) glides a left selection hairline (`200ms`), animates the right-stage **Educational Candlestick & Structure SVG** (drawing/morphing trendlines, reaction zones, ATR volatility envelopes, and conceptual entry trigger zones — strictly NOT rising equity curves), and interpolates the synchronized parameter preview (`timeframe`, `budget`, `maxMdd`).
3. **Step 3 — Historical Data & Execution Budget (`기간 · 예산`)**:
   - **Interactive Dual-Handle Range Band:** Dragging the start/end handles on the historical date timeline or clicking date presets (`30일`, `60일`, `180일`, `365일`, `직접 지정`) smoothly slides the shaded coverage window (`240ms`), animates synchronized start/end dates, and runs `requestAnimationFrame` numeric interpolation (`320ms`) on estimated candle counts (`약 XX,XXX개`), updating honest availability badge (`예시 스냅샷` / `미검증` / `불가`).
   - **Execution Budget Rail:** Clicking `10분 / 30분 / 1시간 / 3시간` slides the rail marker and updates experiment resource notes (`한도 설정 ≠ 수익 보장`).
4. **Step 4 — Risk & Validation (`위험 · 비용 조건`)**:
   - **True-Scale Dynamic MDD Waterline:** Adjusting `보수적 (-15%)`, `균형 (-25%)`, `공격적 (-40%)`, or custom `maxMdd` smoothly animates the horizontal dashed MDD filter line, peak-to-trough arrow marker, and danger-zone shading (`320ms`) across a calibrated `0%` to `-60%` equity-drawdown axis (`과거 필터 · 미래 손실 한도 보장 아님`).
   - **Calibrated Cost & 1.5× Stress Diagram:** Typing `feeRate` or `slippageRate` or toggling `stressEnabled` smoothly animates the stacked comparison bars computed directly from **per-side (`편도`) -> round-trip (`2 × (fee + slippage)`) vs `1.5×` stressed round-trip** — zero fake net-profit bars.
   - **Smooth Disclosure:** Opening `임계값 · 고급 조건 펼치기` animates grid/panel expansion (`240ms`) and keeps interactive `?` popovers crisp.
5. **Step 5 — Final Review & Launch Transition (`최종 확인 · 탐색 시작`)**:
   - Clicking `수정` highlights target row; inspecting `기술 세부 정보` expands cleanly.
   - Clicking bottom-right `탐색 시작` runs a cohesive **Configuration -> Execution Terminal Transition (`280ms`)** moving immediately into authoritative `preparing` (`1/6`) / `queued` (`2/6`) state (zero fake progress bars).

---

## 3. Execution Terminal Motion Rules

- **Rextora Research Core (`#execCoreSvg`):** Layered crystalline SVG (`64px` hero emblem in header band). Orbits smoothly at calm angular velocity ONLY in `queued`, `exploring`, `backtesting`, `validating`, `recovering`; pauses cleanly in `paused` (amber); locks steady crisp mint geometry in `completed`; settles neutral in `no_recommendation` / `cancelled`; pulses calm diagnostic warning in `failed` (crimson).
- **Authoritative Single-Source Lifecycle Flow (`#execPipeline`):** Smooth active beam only along completed-to-active edges during active states (`1..5`); **strict sync invariant**: `activeStage === counter === footer === active node === core state === valid action buttons` at all times.
- **Primary Metrics `rAF` Interpolation:** Previous value -> new value smooth counting (`320ms`) with subtle `500ms` new-value highlight halo. When `totalCombinations === null`, displays crisp indeterminate sweep bar without percentage guesswork.
- **Scatter Plot & Activity Stream Integrity:** New candidate point plays a single `600ms` concentric arrival ring (`data-newly-arrived="true"`) once; existing dots NEVER move or resize (`0px`) on hover; historical activity items NEVER re-animate when switching tabs (`진행 현황`, `정량 분석 차트`, `후보 순위 · 검증`, `이력 · 비교`).

---

## 4. `prefers-reduced-motion: reduce` Contract

Under `@media (prefers-reduced-motion: reduce)` or `[data-reduced-motion="true"]`:
- All orbital SVG animations, edge beam flows, numeric count-up delays, arrival ripples, and sliding pill durations collapse to instantaneous/opacity transitions (`<= 1ms`), while retaining full spatial feedback, color coding, focus rings, and interactive updates.
