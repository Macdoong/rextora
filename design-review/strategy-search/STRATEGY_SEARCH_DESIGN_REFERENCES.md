# REXTORA Menu 03 (Strategy Search) — Professional UI/UX Design References

All 10 requested external websites were inspected directly via Playwright/webview browser tools on `2026-12-17` (`0` guesses, `0` invented screens). Where an external site gated views behind authentication, the exact login/redirect boundary is recorded transparently below.

---

## 1. QuantConnect
- **Inspected URL:** `https://www.quantconnect.com/` (`HTTP 200`)
- **Observed Interface:** Dark `#121417`-class terminal showcase with monospace tabular numerals (`$1,009,031.53`, `18.105%`, `00:00:08`), horizontal 5-stage workflow progression (`Ideas -> Research -> Backtest -> Paper -> Live`), top Optimization job counters (`18 COMPLETED | 0 FAILED | 0 RUNNING | 0 IN QUEUE`), translucent multi-run equity overlays, and side-by-side 2D parameter sensitivity heatmaps (Sharpe, MaxDD, Return).
- **Adopted Pattern:**
  - Monospace tabular top status counter strip (`평가 완료 / 게이트 통과 / 탈락 / 실행 중 / 경과 시간`) separating live counts cleanly without stacked boxes.
  - Multi-stage horizontal research lifecycle bar (`구성 → 대기 → 탐색 → 백테스트 → 검증 → 결과`) paired with parameter exploration range matrix.
- **Rejected Pattern & Reason:** Marketing social-proof logos and decorative candlestick silhouettes behind hero text add noise unrelated to quantitative execution; no multi-family arbitrary composite scores copied.

## 2. TradingView (Homepage & Live Chart Workbench)
- **Inspected URLs:** `https://www.tradingview.com/`, `https://www.tradingview.com/chart/` (`HTTP 200`)
- **Observed Interface:** High-precision edge-docked financial workbench featuring right-aligned `tabular-nums`, inline top-left OHLC legend overlays over canvas, grouped watchlist + contextual inspector split drawer, and one-click preset range pills (`1D 5D 1M 3M ...`) at bottom.
- **Adopted Pattern:**
  - Strict `tabular-nums` alignment across every financial metric, parameter bound, and candidate comparison column.
  - Inline metric overlays inside visualization frames (`SVG scatter / funnel`) + collapsible right-hand `캠페인 상세 · 실행 근거` inspector drawer.
- **Rejected Pattern & Reason:** `Upgrade` promotional pills, light-theme bright white glare (`#FFFFFF` chart chrome), and social community idea feeds hurt focused quantitative research ergonomics.

## 3. Optuna
- **Inspected URL:** `https://optuna.org/` (`HTTP 200`)
- **Observed Interface:** Clean technical documentation portal featuring numbered sequential progression badges (`1–2–3`), horizontal underline-indicator framework tabs, and optimization-history / hyperparameter-importance study concepts (`optuna-dashboard`).
- **Adopted Pattern:**
  - Horizontal single-underline tab switching for evaluation/validation panels and clean sequential numbering on guided 5-step search builder (`1 분석 대상 · 2 탐색 방식 · 3 전략/파라미터 · 4 검증/위험 · 5 최종 확인`).
- **Rejected Pattern & Reason:** Text-only CLI blocks without live interactive visual feedback and generic 3-card sparse link blocks lack real experiment clarity.

## 4. Weights & Biases (`wandb.ai`) — Auth-Gated Boundary Recorded
- **Inspected URL Chain:** `https://wandb.ai/` → `https://forge.coreweave.com/wandb` → `https://id.coreweave.com/login?next=%2Fwandb` (`Blocked by Login Gate`)
- **Observed Interface:** Minimal light top loading wrapper (`Forge | Weights & Biases` + `Log in` / `Sign up ->`) leading directly to CoreWeave login wall. Because workspace sweep plots require login, no sweep charts or artifact tables were observed or invented from memory.
- **Adopted Pattern:** Zero clutter loading wrapper discipline (clean inline auth-free empty/loading state without marketing spam).
- **Rejected Pattern & Reason:** Uninspectable gated views excluded from visual attribution; no synthetic claims made.

## 5. MLflow (Homepage & Live Demo Tracking UI)
- **Inspected URLs:** `https://mlflow.org/`, `https://demo.mlflow.org/#/experiments/1/overview?workflowType=genai`, `https://demo.mlflow.org/#/experiments/1/runs?workflowType=machine_learning&...` (`HTTP 200`)
- **Observed Interface:** Deep slate dark workbench (`#0E1116` canvas, `#161B22` elevated panels, `#1F2937` hairline dividers, crisp status icons). Features **4-step continuous quality loop rows** pairing left summary KPIs with inline sparklines/stacked severity bars and right drill-down buttons; **Runs Table** with pinned toggles & color-keyed run dots; and **Chart View** collapsing the table into a slim left run-visibility rail (`auto-capped top 10`) alongside multi-series charts + contextual stale-data nudge banner.
- **Adopted Pattern:**
  - **MLflow 4-Step / Continuous Loop Micro-Visuals:** Pairing funnel stage counts with inline proportional micro-bars and explicit drill-down actions.
  - **Color-Keyed Candidate Rows & Segmented `테이블 | 리스크-수익 분포 | 검증 매트릭스` Switcher:** Compact table rows paired cleanly with risk-vs-return scatter markers using matching candidate color dots and zero chart clutter.
  - **Inline Stale/Unknown Storage Nudge:** Honest `캐시됨 / 미집계` status banner matching our 250ms inventory budget contract.
- **Rejected Pattern & Reason:** Top promotional announcement bar (`uvx mlflow...`), dim scroll-faded hero cards, and identical un-badged truncated run IDs (`optimize_prompt_Opti...`) hurting run disambiguation.

## 6. Linear
- **Inspected URL:** `https://linear.app/` (`HTTP 200`)
- **Observed Interface:** Matte near-black `#08090A` canvas with `#121316` panes, `6–8%` white alpha `1px` hairlines, semantic partial-ring `In Progress` / bar signal glyphs, tokenized inline dropdown controls (`Target ▾`, `Tier ▾`), and `#F7F8F8` / `#8A8F98` high-contrast hierarchy.
- **Adopted Pattern:**
  - Matches and elevates Rextora's approved `#080a0f / #0c1017 / #121722` hairline visual grammar—zero unnecessary boxed rectangles, crisp partial-ring status indicators, and inline parameter/preset token pills inside the Search header.
- **Rejected Pattern & Reason:** Bottom marketing gradient fade masks that dissolve table bottom rows—quant tables and recovery queues must stay bounded, sharp, and completely scrollable.

## 7. Behance UI/UX Gallery
- **Inspected URL:** `https://www.behance.net/galleries/ui-ux` (`HTTP 200` initial ~24 items; soft sign-up prompt on scroll)
- **Observed Interface:** Borderless uniform grid relying purely on consistent negative-space gutters + atomic inline scoped search bar combining input with scope tabs (`Projects | People | More`).
- **Adopted Pattern:** Atomic inline scoped filter/search bar combining search-history text filter with status scope tabs (`전체 | 실행/중단 | 완료 | NO_REC | 아카이브`) in the History drawer without stacking separate search toolbars.
- **Rejected Pattern & Reason:** High-glare `#FFFFFF` surface and image carousel bloat unsuitable for dense quantitative analytics.

## 8. Dribbble
- **Inspected URL:** `https://dribbble.com/` (client-rendered load `200`-equivalent DOM)
- **Observed Interface:** Stacked two-tier discovery bar combining quick outlined preset pills with a right-aligned sort selector (`Popular ▾`).
- **Adopted Pattern:** Quick-preset chips (`단기 스캘핑 · 안전형`, `중기 스윙 · 균형형`, `패턴 FVG+OB 조합`) paired directly with a clean sort dropdown (`최신순` / `평가 통과 수` / `수익률` / `MDD`) where supported.
- **Rejected Pattern & Reason:** Cookie banner collisions, floating talent promo toasts, and grid ads destroy institutional financial product credibility.

## 9. Awwwards
- **Inspected URL:** `https://www.awwwards.com/` (`HTTP 200`)
- **Observed Interface:** **Directory** table completely free of vertical column gridlines and outer rectangular card boxes—separated exclusively by faint `1px` dotted/hairline horizontal rules, muted headers, tabular numeric metrics, and crisp right-aligned row inspect actions, plus dark charcoal `#222222` cards with crisp outlined numeric KPI tokens.
- **Adopted Pattern:**
  - **Awwwards Borderless Dotted-Hairline Candidate Table:** Replacing nested candidate card cages in `QualifiedResultsPanel` with a clean borderless tabular grid (`후보명 · 전략군 · 순수익 · MDD · 거래수 · 수익계수 · 검증상태 · 상세`) separated solely by crisp hairlines.
- **Rejected Pattern & Reason:** Floating bottom command dock overlapping table links—sticky/docked bars must reserve dedicated layout space and never intercept user clicks (directly solving production defect `SS-21/SS-22`).

## 10. Mobbin
- **Inspected URLs:** `https://mobbin.com/`, `https://mobbin.com/explore/mobile` (`HTTP 200`, followed by browse auth wall)
- **Observed Interface:** Crisp segmented pill controls (`Mobile | Web | Sites`) with elevated active state, 1-row `1px` hairline taxonomy tiles (`Categories | Screens | Flows`), and clean component breakdown tags.
- **Adopted Pattern:** Elevated-pill segmented switcher (`탐색 빌더 | 실행 · 평가 터미널`) and workspace view mode pills (`테이블 | 퍼널·분포 차트 | 검증 매트릭스`) for instant workspace mode switching without page reloads.
- **Rejected Pattern & Reason:** Blur-to-sharp entrance delays (quant terminals demand immediate crisp legibility) and login gating mid-flow.

---

## Authoritative Internal Rextora Baselines Preserved
- **Menu 01 ([REXTORA_WORKSPACE_V3.html](file:///Users/macdoong/Documents/Rextora/design-review/workspace/REXTORA_WORKSPACE_V3.html)):** Approved Rextora mark/horizontal logo, navigation sidebar geometry, `#080a0f / #0c1017 / #121722` surface ladder, Pretendard Variable typography (`32px / 26px / 17px / 14.5px`), `#1cd898` primary mint + `#041d15` dark ink CTA contrast, 6-node squircle research pipeline, reduced-motion compliance.
- **Menu 02 ([REXTORA_AI_DESK_V2.html](file:///Users/macdoong/Documents/Rextora/design-review/ai-desk/REXTORA_AI_DESK_V2.html)):** Collapsible `320px` left History drawer + collapsible `380px` right Evidence/Context Inspector drawer, inline approval surface, segmented report tabs, neutral `NO_RECOMMENDATION` rejection breakdown bars, raw technical metadata tucked inside expandable disclosures, zero floating AI FAB overlap.
