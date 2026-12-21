# REXTORA Menu 03 — V4 Visual Design System

- **Authoritative Prototype:** [REXTORA_STRATEGY_SEARCH_V4.html](file:///Users/macdoong/Documents/Rextora/design-review/strategy-search/REXTORA_STRATEGY_SEARCH_V4.html)
- **Approved Visual Baselines:** [REXTORA_WORKSPACE_V3.html](file:///Users/macdoong/Documents/Rextora/design-review/workspace/REXTORA_WORKSPACE_V3.html) & [REXTORA_AI_DESK_V2.html](file:///Users/macdoong/Documents/Rextora/design-review/ai-desk/REXTORA_AI_DESK_V2.html)

---

## 1. Fundamental Shift From V3.1 → V4

V3.1 used **boxes inside boxes**: a rounded outer card containing a rounded stepper card, followed by a rounded step card containing 2–3 sub-cards. In V4, **shape repetition is eliminated**:

1. **Borderless Hairline-Divided Architecture:** Primary sections sit directly on the deep obsidian canvas (`--bg-0`) separated by clean `1px` structural hairlines (`rgba(255,255,255,0.085)`) and subtle tonal surface shifts (`--bg-1`, `--bg-2`), rather than wrapping every group in `border-radius: 14px; border: 1px solid ...`.
2. **Asymmetric Split Editorial-Terminal Workspace (Steps 1–5):**
   - Left (`58%`): Focused configuration flow with generous vertical breathing room, kinetic selection rails, and crisp Korean copy.
   - Right (`42%`, sticky interactive stage): A **live reactive conceptual visualization stage** tailored uniquely to each step — ensuring Steps 1–5 are never static forms and never share the same generic 3-box silhouette.
3. **Compressed Upper Band → First-Viewport Execution Hero (`1440×900`):**
   - V3.1 burned `~620px` above the scatter chart (large hero card + 3 separate KPI cards + 4 separate operational cards + tall 6-card pipeline).
   - V4 unifies the Research Core, title, status, action toolbar, and telemetry into a tight **`~128px` Control Header Band** + a **`~58px` Connected 6-Stage Lifecycle Flow Bar**, bringing the **Live Candidate Distribution Scatter (`MDD% × 순수익률%`)** and **Real-Time Korean Activity Stream** squarely **above the `900px` fold at `1440×900`** without compressing font sizes!

---

## 2. Color & Luminance Tokens (Preserving Brand Consistency + WCAG AA Readability)

| Token | Value | Purpose & Contrast Guarantee |
|---|---|---|
| `--bg-0` | `#07090d` | Deep obsidian root canvas |
| `--bg-1` | `#0c1017` | Sidebar rail & secondary panel luminance |
| `--bg-2` | `#121822` | Elevated contextual preview & popover plane |
| `--bg-3` | `#18202e` | Interactive active hover/focus elevation |
| `--hairline` | `rgba(255, 255, 255, 0.085)` | Primary structural divider |
| `--hairline-strong` | `rgba(255, 255, 255, 0.17)` | Interactive edge & focus track |
| `--ink` | `#f2f4f8` | Primary headings, numbers, active labels (`> 16:1` on `--bg-0`) |
| `--ink-2` | `#d2d8e2` | Body copy, descriptions, table cells (`~12.5:1`) |
| `--muted` | `#9ca7b8` | Secondary labels, axis ticks, timestamps (`~7.4:1`, well above WCAG AA `4.5:1`) |
| `--muted-2` | `#848fa3` | Structural group captions (`>= 5.4:1`, avoiding illegible dark gray) |
| `--brand` | `#1cd898` | Rextora Mint — primary CTA, qualified markers, active research energy |
| `--sky` | `#78a9ff` | Ice-Blue — Pattern family, backtest & benchmark accents |
| `--warn` | `#e9b456` | Warm Amber — `NO_RECOMMENDATION`, paused, rejected (`MAX_MDD` / filter miss), 1.5× cost stress |
| `--danger` | `#eb6674` | Restrained Crimson — genuinely destructive stop/cancel or engine failure only |

---

## 3. Typography Hierarchy (`Pretendard Variable`)

- **Body base:** `15px` (`line-height: 1.55`), standard secondary text strictly `>= 13px` (never shrinking below readable thresholds to squeeze layouts).
- **Display H1:** `24px / 700 / -0.025em`
- **Step Section Title:** `21px / 680 / -0.02em`
- **Primary KPI Numerals:** `26px–30px / 700 / font-variant-numeric: tabular-nums`
- **Axis & Monospace Technical Metadata:** `12.5px–13px / ui-monospace / tabular-nums` (collapsible technical details only; readable contrast `--muted`).

---

## 4. Generic AI-Generated UI Patterns Explicitly Removed in V4

1. **Zero Repeated Card Grids:** Step 2 no longer renders 3 identical bordered rectangle cards (`border-radius: 14px`); instead it uses 3 open editorial selector rows paired with an expansive interactive educational candlestick/regime stage.
2. **Zero Badge Spam:** Removed repeated rounded green/yellow/red capsule pills; replaced with crisp SVG state glyphs + clean single-tone status indicator + neutral toolbar actions.
3. **Zero Toast Overlays Covering Controls:** Replaced V3.1's top-right floating toast (which occluded `탐색 구성 / 실행·평가` tabs in V3.1 screenshots!) with a non-occluding inline hairline feedback status in the workspace strip / bottom-left transient live region.
4. **Zero Nested Box Stacking in Execution:** Eliminated 7 separate KPI boxes above the scatter plot, unifying telemetry cleanly so live research visualization owns the first viewport.
