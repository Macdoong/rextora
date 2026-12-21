# REXTORA Menu 03 (Strategy Search) — V3 Production Implementation Mapping

- **Authoritative HTML Reference:** [REXTORA_STRATEGY_SEARCH_V3.html](file:///Users/macdoong/Documents/Rextora/design-review/strategy-search/REXTORA_STRATEGY_SEARCH_V3.html)
- **Scope Guardrail:** Phase 01-C design-only reference; NO production React/CSS integration has been started.

---

## 1. Component & State Contract Mapping (For Future Phase 02)

| V3 HTML Module | Target Production Source File | Authoritative Contract / Hook to Reuse (Do Not Duplicate) |
|---|---|---|
| **Shell & Navigation** | `components/rextora/shell/GlobalShell.tsx`, `app/strategy-search/page.tsx` | Keep `GlobalShell`, `rextora-v2-horizontal.svg`, `AgentContextStrip`, and existing routes (`/strategy-search`, `/compare`, `/report`, `/advanced`). |
| **Dual Mode Switch (`간편 탐색` ↔ `전문가 탐색`)** | `JobCreateForm.tsx`, `components/rextora/strategySearch/guided/*` | Single shared `formState` (`StrategySearchCreateJobBody`) governed by UI experience state (`guided` default on clean draft, `expert` full controls). Switching MUST never mutate or drop `formState` fields. |
| **Preset Detection (`detectMatchedPreset`)** | `components/rextora/strategySearch/formDefaults.ts` (`BEGINNER_PRESET_MAP`, `TRADING_STYLE_MAP`) | Bind Guided objective cards strictly to `safe`, `balanced`, `aggressive`. Derive active badge via deep field comparison; display `"사용자 맞춤 설정"` whenever any field diverges. |
| **Instrument Selector & Timeframes** | `OPERATOR_SUPPORTED_SYMBOLS`, `OPERATOR_SUPPORTED_TIMEFRAMES` (`formDefaults.ts`), `public/crypto-icons/*` | Replace 6-card grid with searchable listbox across all 10+ catalog symbols; restrict timeframes strictly to `1m`, `3m`, `5m`, `15m`, `1h`. |
| **Historical Timeline** | `GuidedCustomPeriodFields.tsx`, `formDefaults.ts` (`datesForPeriodPreset`) | Distinguish verified cache availability vs unverified estimate honestly using real market coverage API; keep `MAX_HELD_OUT_VALIDATION_CANDLES` guard. |
| **Custom Strategy SVGs & Contextual `?` Help** | `StrategyPatternLayerPanel.tsx`, `JobCreateForm.tsx`, `PATTERN_PARAMETER_CATALOG` | Embed the 10 purpose-specific SVG illustrations (`개념 예시 도식`) and keyboard-accessible `?` help popovers cleanly. |
| **Parameter Table (`고정` vs `범위 탐색`) & Space Formula** | `JobCreateForm.tsx` (`patternCombinationBlocks`), `formValidation.ts` | Separate fixed scalar emphasis vs synchronized dual-handle range track + inputs; preserve stored bounds on toggle; show exact formula breakdown for finite grids vs adaptive unknown totals. |
| **Badge-Free Status & Coherent Execution Toolbar** | `ExecutionControls.tsx`, `jobActionVisibility.ts` (`visibleJobLifecycleActions`) | Render single status icon + text + current stage sentence; use neutral secondary `일시정지`, restrained destructive `중지`, primary forward `재개`/`복구 후 재개`. |
| **Hierarchical Metrics & 6-Stage Research Flow** | `StrategySearchRunningVisual.tsx`, `SearchStatusCard.tsx` (`EVALUATION_PIPELINE_STAGES`) | Primary row (`평가`, `1차 통과`, `탈락`) uses indeterminate bar when denominator is `null`; operational row (`워커`, `경과`, `예산`, `단계`) sits secondary below. Animate flow strictly on active running/queued jobs. |
| **Independent Family Candidate Tables** | `QualifiedResultsPanel.tsx`, `ResearchRankingGroups.tsx` | Keep `hasAuthoritativeRankingGroups` rule strictly intact; render separate `SAFE` and `PATTERN` ranked sections under `전체 (계열별 분리)`. |
| **Financial Validation & NO_RECOMMENDATION** | `CompletedDashboard.tsx`, `ResearchCompletionPanel.tsx`, `heldOutValidationApi.ts`, `/walk-forward` | Preserve `Holdout 미실행 ≠ 통과`, progressive disclosure per check, and non-forcing `NO_RECOMMENDATION` explanation. |
| **Storage 250ms Budget & Drawers** | `storageSummary.ts`, `JobList.tsx`, `InterruptedRecoverySection.tsx` | Preserve `DEFAULT_INVENTORY_BUDGET_MS=250`, `null` unknown total fidelity, and overlay drawers at `<= 1640px`. |
