# REXTORA Menu 03 — V4 Production Implementation Mapping

- **Authoritative Visual & Interaction Design:** [REXTORA_STRATEGY_SEARCH_V4.html](file:///Users/macdoong/Documents/Rextora/design-review/strategy-search/REXTORA_STRATEGY_SEARCH_V4.html)
- **Constraint:** Phase 01-E Design-Only Reconstruction; ZERO production React/Next.js files modified.

---

## 1. Configuration Workspace (Steps 1–5) Production Component Mapping

| V4 Prototype Element | Target Production Component | Verified Data & Event Contract | Phase 02 Binding Rule |
|---|---|---|---|
| **Asymmetric Split Stage (`#builderStepLeft` + `#builderPreviewStage`)** | `JobCreateForm.tsx`, `StrategySearchGuidedSetup.tsx` | `useStrategySearchGuidedSetup`, `formState` | Replace stacked nested boxes with borderless left editorial stream (`58%`) + sticky reactive preview stage (`42%`). Collapse cleanly to vertical stack under `1180px`. |
| **Step 1 Searchable List & Conceptual Timeframe SVG (`updateInstListDom`, `.tf-glide`)** | `JobCreateForm.tsx`, `GuidedApproachEssentials.tsx` | `OPERATOR_SUPPORTED_SYMBOLS`, exchange catalog API, `OPERATOR_SUPPORTED_TIMEFRAMES` (`1m, 3m, 5m, 15m, 1h`) | Preserve input DOM during filtering so Korean IME (`onCompositionEnd`) is never interrupted. Clearly label timeframe cadence preview as conceptual (never mock live ticker). |
| **Step 2 Editorial Objective Ledger + Candlestick Structure Stage** | `GuidedAutomaticObjectivePanel.tsx`, `GuidedAutomaticSearchObjective.tsx` | `BEGINNER_PRESET_MAP`, `TRADING_STYLE_MAP` (`safe`, `balanced`, `aggressive`) | Replace generic 3-card stack with 3 hairline rows + large right educational candlestick stage. Maintain `detectMatchedPreset` custom guard so custom tweaks are never silently overwritten. |
| **Step 3 Dual-Handle Range Scrubber (`#rangeScrubber`)** | `GuidedCustomPeriodFields.tsx`, `GuidedAutomaticTimeBudget.tsx` | `period`, `customFrom`, `customTo`, market candle availability API | Wire pointer & keyboard handles (`ArrowLeft`/`ArrowRight`) to `customFrom`/`customTo`; display real missing-candle availability states when returned by backend cache. |
| **Step 4 Scaled MDD Waterline + Per-Side Cost Chart** | `GuidedValidationStep.tsx`, `costStress.ts` | `maxMdd`, `feeRate` (편도), `slippageRate` (편도), `costStressScenarios` (`1.5x`), `jitterEnabled` | Compute Base round-trip (`2 × (feeRate + slippageRate)`) and 1.5x stressed round-trip dynamically from per-side inputs matching `backtestCostAssumptionsDiagnosis.ts`. |
| **Step 5 Launch Blueprint Ledger + Combination Formula (`getSearchSpaceBreakdown`)** | `StrategySearchFinalReview.tsx`, `searchSpaces.ts`, `patternSearchSpaces.ts` | `rangesForSpace(space)` | Sum per-strategy applicable grid combinations (`rangesForSpace`) rather than multiplying universal parameters by family count; return `unknown / adaptive` (`null`) in `automatic` mode. |

---

## 2. Execution Terminal (First-Viewport Hero & Analysis) Production Mapping

| V4 Prototype Element | Target Production Component | Verified Data & Event Contract | Phase 02 Binding Rule |
|---|---|---|---|
| **Compact Unified Header Band (`.exec-unified-band`)** | `StrategySearchWorkbench.tsx`, `ExecutionControls.tsx`, `StrategySearchRunningVisual.tsx` | `StrategySearchJobDetail`, `visibleJobLifecycleActions` | Merge Research Core (`52px`), job title, inline status, 3 interpolated KPIs, and neutral toolbar into one `~120px` band so scatter viz sits completely above `y = 900` at `1440×900`. |
| **Authoritative 6-Stage Pipeline (`renderPipeline`)** | `StrategySearchRunningVisual.tsx`, `SearchStatusCard.tsx` | `EVALUATION_PIPELINE_STAGES`, `deriveEvaluationPipelineStages` | Bind stage node, stage counter (`X/6`), beam progress, core animation state, and footer detail strip from ONE derived `activeStage` index (`reset` inspection override when `job.id` or `activeStage` advances). |
| **Above-the-Fold Live Scatter (`.live-scatter-svg`)** | New sub-component inside `StrategySearchRunningVisual.tsx` | `detail.recentActivityEvents`, `detail.candidates` | Keep `SAFE` and `PATTERN` scatter views strictly separated (`setScatterFamily`). Fixed quantitative domain (`0..32% |MDD|`, `-10..+22% return`), `0px` hover marker resize, 1-shot arrival pulse on newly seen event IDs only. |
| **Scroll-Lock Safe Korean Activity Stream (`#liveActivityFeed`)** | `StrategySearchRunningVisual.tsx`, `RecentCandidateStrip` | `StrategySearchActivityEvent` (`candidate_evaluated`, `candidate_rejected`, `candidate_gate_passed`) | Translate internal `reasonCodes` into plain Korean; isolate raw codes inside `<details>`; preserve user `scrollTop > 18` + show `최신 이벤트 ↑`. |
| **Financial Validation & Results Suite (`#terminalTabBody`)** | `QualifiedResultsPanel.tsx`, `CompletedDashboard.tsx`, `ResearchRankingGroups.tsx` | `fetchResearchResultsSummary`, `heldOutValidationApi`, `costStress` | Render independent `SAFE` and `PATTERN` leaderboards, explicit `비용 전 / 순수익 / 1.5x 스트레스` columns, honest `산출 전` gating while running, and crafted `NO_RECOMMENDATION` rejection distribution. |
