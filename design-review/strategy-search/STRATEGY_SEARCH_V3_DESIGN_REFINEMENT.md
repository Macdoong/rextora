# REXTORA Menu 03 (Strategy Search) — V3 Design Refinement & Reference Audit

- **Phase:** `PHASE 01-C` (`V3` Interactive HTML Product Design)
- **Baseline References:**
  - Approved Workspace V3: `design-review/workspace/REXTORA_WORKSPACE_V3.html` (`SHA256: 5b9116898155844dc87f7bb35b0a625d8e10d75c7e533f8bd5083bd08207f5c5`)
  - Approved AI Desk V2: `design-review/ai-desk/REXTORA_AI_DESK_V2.html` (`SHA256: f0a7ad803305d66feaa83bbdc2106b3c57421e3a396e5bafbb937f3916f0962f`)
  - Preserved Strategy Search V1: `aed6bb3bf3af2c7917a5e42862a3c4e1e21a6277e7cdfd6d66ee1bfe5f81f244`
  - Preserved Strategy Search V2: `1c359b292af0e54a88760ed294a93e021bd161e2dc95ba0825231c91afb043ae`

---

## 1. Commercial Product UX Reference Inspection (All 10 Requested Sources)

### Newly Inspected on `2026-12-17` via Live Playwright Browser
| Source | URL & HTTP | Concrete Observed Pattern | Adopted into V3 | Rejected / Limitation |
|---|---|---|---|---|
| **Apple** | `https://www.apple.com/` (`HTTP 200`) | Compact `44px` top utility rail, generous breathing room (`17px` body, clean `SF Pro` hierarchy), borderless section pacing where focal content sits on calm neutral surfaces without pill clutter | Restrained `15px` baseline readability, generous section separation, crisp progressive-disclosure drawers instead of wall-of-buttons checklists | Consumer promotional hero banners excluded |
| **Stripe** | `https://stripe.com/` (`HTTP 200`) | Crisp `16px` readable prose, layered surface contrast, structured multi-column summary panels with subtle hairline dividers and purposeful icon+text badges without loud solid pill fill | Multi-surface luminance hierarchy (`--bg-0` to `--bg-elevated`), coherent icon+text action bar, clear cost/fee line-item transparency | Marketing gradients and decorative diagonal animations excluded |
| **Coinbase** | `https://www.coinbase.com/` (`HTTP 403`) | Returned Cloudflare JS challenge gate (`Just a moment...`, `bodyLen: 264`) | Not bypassed per sandbox/security policy; recorded transparently as externally bot-gated | Zero claims or screenshots fabricated |

### Reused Verified Audits from `STRATEGY_SEARCH_DESIGN_REFERENCES.md` (`2026-12-17`)
- **TradingView** (`tradingview.com`, `200`): Searchable compact watchlist rows (`tabular-nums`), concise inline OHLC/interval strip, right-hand inspector drawer.
- **QuantConnect** (`quantconnect.com`, `200`): Research-to-validation progression, separated outcome metrics vs operational metrics.
- **Linear** (`linear.app`, `200`): Single `1px` hairline structural rhythm, semantic minimal dot/icon status (never wrapping ordinary statuses inside bright filled pill badges).
- **Optuna** (`optuna.org`, `200`): Sequential numbered setup clarity and clean framework tab underline.
- **MLflow** (`mlflow.org` / `demo.mlflow.org`, `200`): Run-evaluation funnel paired with scatter/validation view and explicit stale/unknown count framing.
- **Mobbin** (`mobbin.com`, `200`): Crisp segmented mode pill (`간편 탐색 | 전문가 탐색`) with high-contrast elevated active thumb.
- **Awwwards** (`awwwards.com`, `200`): Borderless horizontal dotted hairline tables with generous row vertical padding and right-aligned inspect buttons.

---

## 2. Exact Diagnosis & Fix Mapping for Every V2 Criticism

| V2 Owner Criticism | Root Cause Verified in `REXTORA_STRATEGY_SEARCH_V2.html` | V3 Architectural Fix |
|---|---|---|
| **1. Generic AI-generated website feel & excessive colored status badges** | Ordinary lifecycle statuses (`정상 완료`, `실행 중`, `연구·검증 전용`, `실주문 차단`, preset specs) were wrapped in colored rounded `.pill` capsules across topbar, heading, and table cells. | **Badge-free status system**: Minimal semantic icon + crisp high-contrast text (`14px`) in a single authoritative status slot; subtle semantic color (`--mint`, `--amber`, `--danger`) restricted solely to small indicator glyphs and true risk alerts. |
| **2. Generic yellow/red filled Pause/Stop buttons** | Pause (`btn-warn`) had amber pill border/fill; Stop (`btn-danger`) had crimson fill in ordinary toolbar alongside bright solid green CTAs. | **Coherent execution toolbar**: Purpose-specific 16px SVG icons (`pause`, `play`, `square`, `download`, `git-compare`) with uniform `36px` button height, neutral secondary surface (`일시정지`, `내보내기`), primary mint reserved strictly for primary workflow advance (`탐색 시작`, `승인하고 시작`, `결과 보기`), and restrained outline/text destructive emphasis for `중지`. |
| **3. Weak visual hierarchy & surface flatness** | V2 removed borders so aggressively that 6 KPI columns and 5 builder sections merged visually into a single dark plane without surface separation. | **Purposeful surface ladder**: `--bg-0` (`#080a0f`) canvas, `--bg-1` (`#0d1118`) inspector/drawers, `--bg-2` (`#121824`) interactive configuration group planes, `--bg-elevated` (`#182030`) active selection thumbs—grouped with restraint without generic identical boxes everywhere. |
| **4. Insufficient readability (`<14px` body feel & dense labels)** | Several table cells, sub-labels, and secondary copy rendered at `12px–13.5px` (`--muted: #8b95a6`). | Upward typography recalibration: `28–30px` H1, `26–28px` research header, `20–22px` section headings, `32–34px` primary research KPIs vs `22–24px` supporting operational metrics, `15px` body/controls, `14px` form labels/buttons/nav, `13.5px` helper copy, `>= 12px` technical metadata. |
| **5. Repetitive selection cards (Instruments & Strategies)** | V2 rendered 6 identical rectangular coin cards (`btc..doge`) and 10 identical chips sharing the same line-chart SVG icon across EMA/RSI/Breakout/ATR and OB/FVG/Trendline/S&R/S&D. | **Refined compact instrument table/list** supporting all 10 `OPERATOR_SUPPORTED_SYMBOLS` + catalog search filter without 6 square cards; **10 distinct educational SVG strategy illustrations** (`개념 예시 도식`) tailored to each technical family & price pattern. |
| **6. Inaccessible to beginners + excessive technical jargon** | New users immediately landed on raw EMA/RSI/ATR/FVG/CSCV/PBO grids and `emaFast`/`rsiTrig` keys with zero plain-language explanation. | **Dual Mode (`간편 탐색` default for empty draft ↔ `전문가 탐색` full power)** backed by ONE shared `STORE.form`. Guided mode asks 5 plain-language questions mapped strictly onto `BEGINNER_PRESET_MAP` (`safe`, `balanced`, `aggressive`); technical IDs live behind expandable disclosures and `?` contextual education popovers. |
| **7. Preset/Budget inconsistency (`Section 13`)** | V2 HTML hardcoded `class="preset-item is-active"` on the first button while `STORE.form` initialized independently (`budgetMin: 360`, `mode: "direct"`), causing visible contradiction between highlighted preset and step summary. | Single reactive `detectActivePreset(STORE.form)` evaluates exact field equality on every render. Whenever `STORE.form` diverges, active preset highlights clear automatically and display explicit `"사용자 맞춤 설정 (기본 프리셋에서 변경됨)"` across Guided & Expert summaries. |
| **8. Unexplained `756` vs `252` combination count (`Section 20`) & missing `paused` showcase** | V2 displayed `"이산 격자 약 756개"` without showing `252 × 3`, and had only a toast on pause instead of a dedicated verifiable `paused` lifecycle state. | Formula explicitly shown (`파라미터 252개 × 선택 전략군 3개 = 약 756회`), Fixed params clearly separated from Variable params (preserving saved min/max/step without adding to grid product), adaptive mode keeps unknown totals honest, and `paused` is a first-class scenario with `재개`/`중지`. |
| **9. Unsupported `4h`/`1d` timeframes & combined ranking ambiguity (`Section 25`)** | V2 timeframe code included `4h`/`1d` checks outside `OPERATOR_SUPPORTED_TIMEFRAMES`, and candidate "All" tab mixed SAFE and PATTERN rows in one single table sorted by net return. | Strictly scoped to real production timeframes (`1m`, `3m`, `5m`, `15m`, `1h`). `"전체 (계열별 분리)"` view renders two strictly separate ranked sections (`기술 지표 전략군 · SAFE 독립 순위` and `가격 패턴 전략군 · PATTERN 독립 순위`) with explicit cross-family prohibition. |
