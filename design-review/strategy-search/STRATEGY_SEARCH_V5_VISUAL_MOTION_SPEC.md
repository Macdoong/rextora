# REXTORA Menu 03 — Strategy Search V5 Visual & Motion Specification

- **Target Prototype:** [REXTORA_STRATEGY_SEARCH_V5.html](file:///Users/macdoong/Documents/Rextora/design-review/strategy-search/REXTORA_STRATEGY_SEARCH_V5.html)
- **Design Objective:** Replace V4's mostly static CSS transitions and `.innerHTML`-reset DOM nodes with **persistent high-DPI `<canvas>` and persistent SVG animation engines driven by `requestAnimationFrame`**, so every single stage (Stages 1–5) and the Execution Terminal exhibit clear, purposeful, visually unmistakable motion without generic admin-dashboard card stacks or neon gaming noise.

---

## 1. Persistent `rAF` Canvas Architecture (Why Motion Is Unmistakably Perceptible in V5)

In V4, calling `.innerHTML = ...` on clicks destroyed and rebuilt static SVGs instantaneously, making Stages 1–4 look static. In V5:
- Canvas surfaces (`#stage1Canvas`, `#stage2Canvas`, `#stage3Canvas`, `#stage4Canvas`, `#engineCoreCanvas`, `#throughputCanvas`, `#scatterCanvas`, `#finChartCanvas`) remain mounted across state updates (`ensureStageCanvasMounted()`), interpolating from `currentVisualState` -> `targetVisualState` on every `requestAnimationFrame` tick.
- Hovering markers NEVER mutates geometry (`0px` marker resize invariant).
- `prefers-reduced-motion: reduce` and `[data-reduced-motion="true"]` jump `t -> 1` immediately and pause orbital particle loops while preserving crisp settled visualizations.

---

## 2. Timing Grammar

| Tier | Duration | Curve | Applied To |
|---|---|---|---|
| **Control Feedback** | `150–250ms` | `cubic-bezier(0.22,1,0.36,1)` | Button states, segmented pill glide, active selection bar, toggle feedback, cost slider response |
| **Content & Morph Transitions** | `300–600ms` | `cubic-bezier(0.22,1,0.36,1)` | Stage cross-transition, Stage 1 candle geometry/density reconstruction (`420ms`), Stage 3 timeline range glide (`380ms`), Stage 4 MDD waterline + cost stress bars (`340ms`), numeric `rAF` interpolation (`360ms`), chart view switch |
| **Educational Sequences** | `3.5–4.5s` | Staged linear timeline + eased sub-segments | Stage 2 strategy demos (`CONSERVATIVE`, `BALANCED`, `AGGRESSIVE`) with progress scrubber & Replay control |
| **Execution Terminal Motion** | Event-driven + restrained active loop | `cubic-bezier(0.16,1,0.3,1)` | `96px` multi-orbit Research Engine Core (`running`/`validating`/`backtesting` active; stops cleanly on `paused`/`completed`/`cancelled`/`failed`), flowing lifecycle energy packets, scatter arrival halo (`680ms` 1-shot), throughput line extension, live activity feed slide-in (`240ms`), `+1 통과`/`+1 탈락` delta pop |

---

## 3. Stage-by-Stage Motion & Visual Specification

### Stage 1 — Interactive Market Selection (`#stage1Canvas`, 310px Canvas)
- **Visual Assets:** Verified SVG icons for all 10 supported symbols (`BTC`, `ETH`, `SOL`, `BNB`, `XRP`, `DOGE`, `ADA`, `AVAX`, `LINK`, `DOT`). Zero letter-badge placeholders.
- **Trigger A (Market Selection):** Clicking any symbol row (`#instGridMount`) smoothly slides the active mint accent bar, transitions the selected market card, interpolates candle OHLC + EMA curve geometry (`420ms`), and updates daily volume/profile context (`교육용 개념 프리뷰 · 실시간 거래소 시세 아님`).
- **Trigger B (Timeframe Selection):** Clicking `1m / 3m / 5m / 15m / 1h` slides the pill underline (`200ms`), visibly **reconstructs candlestick density** (`1h`: 18 wide bars → `15m`: 32 medium bars → `5m`: 46 dense bars → `1m`: 64 dense micro bars), and animates daily candle count (`24 → 96 → 288 → 1,440개/일`).
- **Trigger C (Multi-Market):** Animated chip entrance/exit inside `.multi-chip-tray`.

### Stage 2 — Animated Strategy Explanation (`#stage2Canvas`, 340px Canvas, ~3.8s Choreographed Playback)
- **`CONSERVATIVE` (안정형 · `1h / 12h / MDD ≤ 15%`):**
  - `0.0–1.5s`: Sequential candlesticks emerge left-to-right; EMA support ribbon draws smoothly.
  - `1.5–2.8s`: Controlled pullback dips cleanly inside the `-15%` MDD boundary zone without breaching.
  - `2.8–3.8s`: Trend continuation & MDD filter explanation settles calmly (Replay button available).
- **`BALANCED` (균형형 · `15m / 6h / MDD ≤ 25%`):**
  - `0.0–1.4s`: Impulse uptrend forms; structural anchor points lock.
  - `1.4–2.7s`: Controlled retracement enters highlighted mint price-reaction zone (FVG/OB demand band fades in).
  - `2.7–3.8s`: Confirmation bounce trigger ring pulses once and settles cleanly.
- **`AGGRESSIVE` (적극형 · `5m / 3h / MDD ≤ 40%`):**
  - `0.0–1.4s`: Tight consolidation candles draw; dashed box upper/lower breakout rails illuminate.
  - `1.4–2.8s`: High-volatility breakout candles surge above upper band with volume spike expansion.
  - `2.8–3.8s`: Wide `40%` volatility corridor & higher turnover note settle cleanly.

### Stage 3 — Historical Data Coverage & Research Budget (`#stage3Canvas`, 200px Canvas)
- **Timeline Coverage Representation:** 365 daily volume/volatility coverage bars (amber gap marker rendered for `DOGEUSDT`), month ticks (`2025-12` .. `2026-12`), dimmed non-selected regions, mint selected window border + translucent wash, draggable & keyboard-accessible handles.
- **Motion:** Selecting `30일 / 60일 / 180일 / 365일` smoothly slides start/end handles (`380ms` `rAF`), interpolates candle sample count (`360ms`), and updates budget gauge cleanly.

### Stage 4 — Interactive Risk & Cost Lab (`#stage4Canvas`, 210px Canvas + Animated Cost Bars)
- **MDD Interactive Lab:** Range slider (`5%..60%`) + quick preset buttons (`15% / 25% / 40%`) smoothly interpolate the red dashed MDD filter line, peak-to-trough marker, Accepted (upper mint wash) vs Rejected (lower crimson wash) zones, and sample breach badge (`0%~-60%` scale).
- **Cost Decomposition Lab:** Computed directly from verified production semantics (`feeRate` per-side `0.04%` + `slippageRate` per-side `0.02%` = `0.06%` 편도 → Base Round-Trip `0.12%` vs `1.5×` Stress `0.18%`) with smooth animated comparison bars distinguishing Entry, Exit, Round-Trip, and 1.5× Stress.

### Stage 5 — Sequential Validated Final Review & Coordinated Transition
- Entering Step 5 triggers a **staggered sequential check sweep** (`0ms -> 220ms -> 440ms -> 660ms`) checking Market/Timeframe, Historical Period/Budget, Strategy/Parameters, and Risk/Safety only when `getFormErrors()` confirms validity (`invalid` sections turn crimson instead of showing fake checks).
- Modified custom parameters are explicitly highlighted (`사용자 변경`). Clicking bottom-right `탐색 시작` runs a cohesive exit-to-terminal transition.

### Execution Terminal (First-Viewport Control Center at `1440×900`)
- **`96×96px` Multi-Layer Canvas Engine Core (`#engineCoreCanvas`):** 3 concentric dashed/solid orbital arcs, counter-rotating facets, 6 peripheral worker/stage nodes, subtle orbiting particles active ONLY in active states (`queued`, `running`, `backtesting`, `validating`, `recovering`) and halted/settled in `paused`, `completed`, `cancelled`, `failed`.
- **Prominent Live Metrics (`30px` `tabular-nums`):** Smooth `rAF` counting + transient floating `+1 통과` / `+1 탈락` delta pulse + indeterminate scanner track when `totalBudgetTrials === null`.
- **Animated 6-Stage Research Lifecycle:** Traveling directional glow pulse on active segment; node halo transitions cleanly when stages advance; completed lines remain static mint; paused settles amber; failed halts crimson.
- **Persistent Live Scatter (`#scatterCanvas`) + Evaluation Throughput (`#throughputCanvas`) + Live Operational Timeline (`#liveActivityFeed`):** Stacked right column pairs live timestamped throughput progression (Evaluated / Passing / Rejected + observed rate) directly above the auto-follow / scroll-lock Korean activity feed, beside the large interactive MDD×Return Scatter (`0px` hover resize, 1-shot arrival ripple, `SAFE` / `PATTERN` separation).
