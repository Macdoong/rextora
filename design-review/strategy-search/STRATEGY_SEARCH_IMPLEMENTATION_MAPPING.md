# REXTORA Menu 03 (Strategy Search) — Phase 02 Production Implementation Mapping

- **Authoritative Spec:** [REXTORA_STRATEGY_SEARCH_V1.html](file:///Users/macdoong/Documents/Rextora/design-review/strategy-search/REXTORA_STRATEGY_SEARCH_V1.html)
- **Target Production Route:** `app/strategy-search/page.tsx` (`StrategySearchWorkbench.tsx` and child components under `components/rextora/strategySearch/`)
- **Protected Sub-Routes & Engines:** Keep `/strategy-search/compare`, `/strategy-search/report`, `/strategy-search/advanced` redirect, all `/api/rextora/strategy-search/*` contracts, `storageSummary.ts`, `judgment.ts`, and `liveExecutionEngine.ts` behaviorally intact.

---

## Component & API Integration Plan (Phase 02 Reference)

| V1 Prototype Module | Production File(s) to Update | API / State Contract | Key Defects Fixed in Production | Acceptance Criteria |
|---|---|---|---|---|
| Top Shell, ContextBar & FAB Guard | `components/rextora/agent/GlobalAgentAssistant.tsx`, `app/strategy-search/page.tsx`, `components/rextora/v3/strategy-search.css` | `useSharedAgentSession()`, `ClientHydrated` | Remove floating `AI` FAB overlap; unify dark luminance & hairline header | `0` FAB overlap on desktop/mobile; `26px` H1 |
| Collapsible Left History Drawer (`320px`) | `JobList.tsx`, `StrategySearchWorkbench.tsx` | `GET /api/rextora/strategy-search` (20-item cursor + load more) + `archive`/`restore` + `delete` | Move bulky bottom job cards out of main column into 320px drawer + inline filter | `aria-expanded="false"` default; zero `null->0` count lying |
| Collapsible Right Evidence/Storage Inspector (`380px`) | `SearchStatusCard.tsx`, `StrategySearchDeveloperDiagnostics.tsx`, `StrategySearchWorkbench.tsx` | `generations`, `/api/rextora/strategy-search/storage-summary` (admin-gated `250ms` budget) | Stop cramming right rail beside cramped Step 1–5 builder | `380px` drawer renders stage/storage/weakness/IDs cleanly |
| Horizontal 5-Step Progressive Search Builder | `JobCreateForm.tsx`, `StrategySearchGuidedSetup.tsx`, `Step5LaunchPipelineVisual.tsx`, `StrategySearchVisualBuilder.tsx` | `useStrategySearchGuidedSetup()`, `formDefaults.ts`, `formValidation.ts` | **Fixes critical `SS-21/SS-22` bug:** eliminates narrow left column text wrapping (`B/T/C/U/S/D/T`) and `656.875px` sticky `.ss-launch-bar` occlusion | All 5 steps full-width `<= 1220px`; static bottom bar never intercepts clicks |
| Parameter Exploration Matrix & Strategy Scope | `JobCreateForm.tsx`, `StrategyPatternLayerPanel.tsx` | `patternCombinationBlocks`, `PATTERN_PARAMETER_CATALOG`, `validatePatternCombination` | Consolidate nested accordions into clean min/max/step + fixed table | Enforces finite grid vs adaptive sampler honesty |
| Config Presets Modal (`SearchConfigManager`) | `SearchConfigManager.tsx`, `JobCreateForm.tsx` | `GET/POST/PATCH/DELETE /api/rextora/strategy-search/configs` | Move out of `<details>` under bottom launch bar into unobstructed modal | `ss-config-save` clickable without scroll workarounds |
| Execution Hero, KPI Strip & 6-Node Pipeline | `StrategySearchRunningVisual.tsx`, `ExecutionControls.tsx`, `jobActionVisibility.ts` | `POST /start`, `/pause`, `/resume`, `/cancel`, `can("research:run")` | Eliminate duplicate status boxes; honor `indeterminate` progress when total unknown | Exact `visibleJobLifecycleActions` enforcement |
| Candidate Table, Funnel/Scatter & Ranking Groups | `QualifiedResultsPanel.tsx`, `ResearchRankingGroups.tsx`, `CompletedDashboard.tsx` | `fetchResearchResultsSummary`, `listStrategySearchTrials`, `POST /promote` | Replace multi-card bloat w/ dotted-hairline table enforcing SAFE vs PATTERN separation | Zero cross-family score merging; `NO_RECOMMENDATION` neutral |
| Secondary Validation, Export & Compare Modals | `HeldOutValidationPanel.tsx`, `SearchJobExportMenu.tsx`, `SearchJobCompareView.tsx`, `SearchJobPrintReport.tsx` | `/held-out-validation`, `/walk-forward`, `/strategy-search/compare`, `/strategy-search/report` | Keep existing dedicated sub-routes linked cleanly + crisp modal/dropdown parity | ESC/backdrop close; export blocked cleanly if ineligible |
