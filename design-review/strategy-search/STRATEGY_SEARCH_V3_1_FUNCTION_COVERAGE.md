# REXTORA Menu 03 (Strategy Search) — V3.1 52-Function Coverage Matrix

- **Prototype:** [REXTORA_STRATEGY_SEARCH_V3_1.html](file:///Users/macdoong/Documents/Rextora/design-review/strategy-search/REXTORA_STRATEGY_SEARCH_V3_1.html)
- **Authoritative Baseline Inventory:** [STRATEGY_SEARCH_FUNCTION_INVENTORY.md](file:///Users/macdoong/Documents/Rextora/design-review/strategy-search/STRATEGY_SEARCH_FUNCTION_INVENTORY.md)
- **Preserved Production Status Reconciliation (Immutable during Design Phase):**
  - `Verified working`: **13**
  - `Partially working`: **7**
  - `Broken`: **0**
  - `Unverified`: **30**
  - `Externally blocked`: **2**
  - **Total Inventoried Functions:** **52** (`SS-01` .. `SS-52`)
- **Distinction Note:** `Automated` denotes explicit programmatic Playwright assertions run in Chromium against the V3.1 prototype; `Manual/Visual` denotes direct visual/DOM screenshot review (`01`..`19`) without fabricating live backend completion.

---

| ID | Production Behavior (Prod Status) | V3 Implementation | V3.1 Implementation | Prototype Verification Type & Evidence | Required Phase 02 Integration | Remaining Blocker |
|---|---|---|---|---|---|---|
| **SS-01** | 페이지 헤더 & 연구 전용 배지 (`Verified`) | 29px H1 + badge-free safety marker | 28px H1 + draft/saved label sync | Automated + Visual (`01-guided-step1.png`) | Keep `PageHeader` & `app/strategy-search/page.tsx` | None |
| **SS-02** | AI Desk 맥락 스트립 (`Verified`) | Inline strip + scope | Live `초안/실행 작업` synced scope | Automated + Visual (`01-guided-step1.png`) | Bind `AgentContextStrip` + `formState` | Requires active AI thread |
| **SS-03** | 상단 상태 요약 지표 (`Partial`) | Primary (33px) + Ops (22px) | Single hierarchy (removed duplicate `후보 평가` KPI bar) | Automated + Visual (`08-active-exploration.png`) | Bind `StrategySearchWorkbench` metrics; delete duplicate strip | No sync trial dir scan |
| **SS-04** | 작업 선택 드롭다운 & `+ 새 탐색` (`Verified`) | Campaign switcher + `+ 새 탐색` | Live `편집 중인 초안` sync + `저장 작업` label | Automated + Visual (`02-guided-step2.png`) | Wire `handleSelect` & `clearJobSelection` | Recent job cap in select |
| **SS-05** | 5단계 설정 네비게이션 (`Partial`) | 5-node stepper rail | Preserved w/ uniform bottom-right action row | Automated + Visual (`05-guided-step5.png`) | Connect `guided.goToStep` | Step lock validation preserved |
| **SS-06** | 탐색 모드 (`자동` vs `직접`) (`Verified`) | Guided objectives + Expert cards | Preserved + synced preset detector | Automated + Visual (`02-guided-step2.png`) | Bind `onSelectAutomatic`/`Direct` | Presets constrain defaults |
| **SS-07** | 마켓 심볼 검색/다중 선택 (`Verified`) | 10-pair compact list + multi-market | Searchable catalog note + animated check SVG | Automated + Visual (`01-guided-step1.png`) | Bind full exchange catalog API & `onSymbol` | Live catalog fetched via API |
| **SS-08** | 캔들 시간 단위 (`1m`~`1h`) (`Verified`) | 5-TF bar (`1m`..`1h`) w/ desc | Preserved + live switcher sync (`SOLUSDT · 1h`) | Automated + Visual (`01-guided-step1.png`) | Bind `OPERATOR_SUPPORTED_TIMEFRAMES` | Excludes unsupported `4h` |
| **SS-09** | 분석 기간 & 직접 지정 (`Verified`) | Calendar axis timeline | Mini candle silhouette coverage visual + animated band | Automated + Visual (`03-guided-step3.png`) | Connect `GuidedCustomPeriodFields` + cache API | Live coverage API required |
| **SS-10** | 탐색 이름 & 한글 IME (`Verified`) | Clean input | Preserved + IME composition test passed | Automated (`koreanImeOk: true`) (`01-guided-step1.png`) | Preserve IME guard in `JobCreateForm` | Auto fallback name if blank |
| **SS-11** | 탐색 예산 & 성향 프리셋 (`Verified`) | 3 objective panels | Upgraded w/ 3 educational mini-chart SVGs (`개념 예시`) | Automated + Visual (`02-guided-step2.png`) | Bind `BEGINNER_PRESET_MAP` & `TRADING_STYLE_MAP` | Strict 3-preset mapping |
| **SS-12** | 기본 전략군 `SAFE` (`Unverified`) | 5 custom SVGs + `?` help | Preserved inside Step 3 Expert | Visual (`06-expert-params.png`) | Connect `selectedSpaceIds` | >=1 required in `direct` mode |
| **SS-13** | 패턴 영역 `PATTERN` (`Unverified`) | 5 distinct pattern SVGs | Preserved w/ explicit `독립 순위` note | Visual (`06-expert-params.png`) | Connect `StrategyPatternLayerPanel` | Multi-pattern limits apply |
| **SS-14** | 방향성 & 레버리지 규칙 (`Unverified`) | Clean rule selects | Preserved in Expert mode | Manual/Visual (`REXTORA_STRATEGY_SEARCH_V3_1.html`) | Connect `StrategyTradeRulePanel` | Frozen caps enforced |
| **SS-15** | 조합 빌더 & 고정/가변 (`Unverified`) | `고정`/`범위` toggle + formula | Preserved `고정 (1)` + transparent formula breakdown | Automated + Visual (`06-expert-params.png`) | Bind `patternCombinationBlocks` | Adaptive total stays unknown |
| **SS-16** | 후보 순위 기준 (`Unverified`) | Ranking select in Step 4 | Preserved in Expert Step 4 | Manual/Visual (`04-guided-step4.png`) | Bind `rankingObjective` | Intra-family sort only |
| **SS-17** | 합격 프로필 & MDD 한도 (`Unverified`) | Profile select + MDD input | Step 4 MDD drawdown visual + plain definitions | Visual (`04-guided-step4.png`) | Connect `applyQualification` | Error jump to owning step |
| **SS-18** | 비용/스트레스 & 민감도 (`Unverified`) | Inputs + stress toggles | Cost decomposition bar (Gross vs Net vs 1.5x) | Visual (`04-guided-step4.png`) | Connect `costStress`, `jitterEnabled` | Zero profitability promises |
| **SS-19** | 고급 실행 한도 & 시드 (`Unverified`) | Single progressive disclosure | Preserved single disclosure (`#btnToggleAdvanced`) | Automated (`06-expert-params.png`) | Consolidate `#ss-section-engine/expert` | Diagnostics flag gated |
| **SS-20** | 설정 검증 & 오류 피드백 (`Unverified`) | Error banner + red node | Preserved validation rules & step highlights | Manual/Visual (`REXTORA_STRATEGY_SEARCH_V3_1.html`) | Keep `validateStrategySearchForm` | None |
| **SS-21** | 설정 프리셋 저장·불러오기 (`Partial`) | Unoccluded `#modalConfigs` | Preserved modal save/load/delete | Automated (`configSaved: true`) | Move `SearchConfigManager` into modal | Backend `/configs` DB |
| **SS-22** | 5단계 최종 확인 & 실행 (`Partial`) | 3-block review + safety notice | Purpose-specific SVG icons + bottom-right `탐색 시작` | Automated + Visual (`05-guided-step5.png`) | Replace `Step5LaunchPipelineVisual` | Solves `656px` launch trap |
| **SS-23** | 읽기 전용 적용 설정 JSON (`Unverified`) | Expandable JSON disclosure | Preserved in Step 5 | Manual/Visual (`05-guided-step5.png`) | Keep `ss-applied-settings-preview` | Read-only only |
| **SS-24** | 새 탐색 작업 생성/시작 (`Unverified`) | Launches execution view | Deterministic event replay start + live terminal launch | Automated + Visual (`07-research-prep.png`) | Bind `createStrategySearchJob` | Guarded by `can("research:run")` |
| **SS-25** | 실행 상태 제어 (`Unverified`) | Coherent toolbar + `paused` | Distinct icon+text Pause/Resume/Stop (non-reversible note) | Automated + Visual (`13-paused-state.png`) | Keep `visibleJobLifecycleActions` | Valid states only |
| **SS-26** | 권한 게이트 & 실주문 차단 (`Verified`) | Shield topbar + perm toggle | Preserved clean shield topbar + lock state | Automated (`01-guided-step1.png`) | Keep `V3PermissionGate` | No silent escalation |
| **SS-27** | 6단 연구 파이프라인 & 코어 (`Unverified`) | 6-node + active track flow | Upgraded 48px layered SVG Core + active-segment-only flow | Automated + Visual (`08-active-exploration.png`) | Bind `StrategySearchRunningVisual` | Indeterminate when total null |
| **SS-28** | 후보 평가 분포 & 활동 (`Unverified`) | Charts tab scatter | **Promoted above-the-fold Live Scatter + Scroll-safe Activity Feed** | Automated + Visual (`09-new-candidate-event.png`, `10-distribution-interaction.png`) | Bind `StrategySearchActivityEvent` stream | Needs WS/poll event history |
| **SS-29** | 실행 근거 · 상세 인스펙터 (`Unverified`) | Overlay `#drawerRight` | Preserved overlay inspector w/ `기술 작업 ID` | Manual/Visual (`REXTORA_STRATEGY_SEARCH_V3_1.html`) | Map `SearchStatusCard` | Diagnostics gated |
| **SS-30** | 세대 약점 진단 · 변이 (`Unverified`) | Inspector & timeline event | Feed event support & timeline details | Manual/Visual (`08-active-exploration.png`) | Bind `/generations` API | Multi-gen jobs only |
| **SS-31** | 실패 / 중지 원인 진단 (`Unverified`) | Diagnostic notice strip | Honest missing-candle & non-reversible Stop framing | Visual (`16-failed-recovery.png`) | Keep `formatErrorStatusKo` | Honest missing candle error |
| **SS-32** | 중단 작업 복구 제어 (`Partial`) | Contextual recovery strip | Recovery notice + core stopped + manual `복구 후 재개` | Visual (`16-failed-recovery.png`) | Keep `InterruptedRecoverySection` | Restore never auto-runs |
| **SS-33** | 누락 작업 / 권한 복구 (`Unverified`) | Permission & recovery strip | Preserved notice strip | Manual/Visual (`16-failed-recovery.png`) | Keep `ss-recovery-chooser` | None |
| **SS-34** | 탐색 이력 서랍 · 검색 (`Verified`) | 320px overlay `#drawerLeft` | Preserved overlay history drawer w/ `preparing`/`paused` | Automated (`historyCount >= 9`) | Keep `JobList` & 20 retention note | List-view retention only |
| **SS-35** | 확인 모달 (등록/삭제 확인) (`Unverified`) | `#modalConfirm` | Preserved Paper/Live warning confirmation | Manual/Visual (`10-distribution-interaction.png`) | Keep `ConfirmDialog` | Safe pre-mutation guard |
| **SS-36** | 완료 요약 · 후보 평가 (`Partial`) | Table + duplicate top KPI | **Duplicate KPI bar removed**; Gross/Net/1.5x columns explicit | Automated + Visual (`14-completed-research.png`) | Bind `CompletedDashboard` & `QualifiedResultsPanel` | Gate ≠ Paper approval |
| **SS-37** | 후보 평가 퍼널 (`Unverified`) | Charts tab funnel | Paired w/ Cumulative Return & Drawdown curve SVG | Visual (`14-completed-research.png`) | Bind `summary.experiments` | Shows `확인 불가` when null |
| **SS-38** | CSCV/PBO & Holdout 검증 (`Unverified`) | 6-item matrix | Added explicit Gross/Net/1.5x comparison in Cell 4 | Visual (`12-financial-validation.png`) | Bind `heldOutValidationApi`, `cscvEvidence` | Missing evidence stays missing |
| **SS-39** | Walk-Forward 순차 검증 (`Unverified`) | 4-fold bar | Preserved 4-fold progress inside Validation tab | Visual (`12-financial-validation.png`) | Bind `/walk-forward` API | External multi-window run |
| **SS-40** | `NO_RECOMMENDATION` 결과 (`Unverified`) | Calm panel + bars | Non-error outcome + scatter rejected points + breakdown | Visual (`15-no-recommendation.png`) | Keep `ResearchCompletionPanel` | Never forces winning pick |
| **SS-41** | 전략군 독립 순위 (`SAFE` vs `PATTERN`) (`Unverified`) | Separated ranking tables | Separated tables AND separated `SAFE 계열` / `PATTERN 계열` scatter views | Automated + Visual (`10-distribution-interaction.png`) | Keep `ResearchRankingGroups` | Cross-family ranking forbidden |
| **SS-42** | 후보 상세 근거 모달 (`Unverified`) | 4-metric modal | Explicit `비용 차감 전` / `순수익` / `1.5x 스트레스` / `MDD` | Automated + Visual (`10-distribution-interaction.png`) | Bind candidate modal metrics | Sorting scoped to API |
| **SS-43** | 전략 라이브러리 등록 (`Unverified`) | Confirm flow | Preserved draft-only library registration confirmation | Manual/Visual (`REXTORA_STRATEGY_SEARCH_V3_1.html`) | Bind `POST /promote` | Multi-market restrictions |
| **SS-44** | 결과 / 백테스트 Handoff (`Verified`) | Primary + Backtest links | Clean `탐색 결과 열기 ↗` + Backtest handoff | Manual/Visual (`14-completed-research.png`) | Keep Next.js `<Link>` hrefs | Respects menu boundaries |
| **SS-45** | 후속 탐색 연결 (`Unverified`) | Pre-filled draft button | `후속 탐색` CTA returning to pre-filled draft | Manual/Visual (`14-completed-research.png`) | Bind `/follow-up` API | Parent job immutable |
| **SS-46** | 결과 내보내기 메뉴 (`Unverified`) | `내보내기 ▾` dropdown | Preserved icon+text dropdown w/ status guard | Automated (`exportMenuOpened: true`) | Keep `SearchJobExportMenu` | Disabled if unfinished |
| **SS-47** | 인쇄용 보고서 미리보기 (`Unverified`) | `#modalPrint` | Preserved print preview modal | Automated (`printPreviewOpened: true`) | Keep `/strategy-search/report` | Eligible job ID required |
| **SS-48** | 탐색 결과 비교 화면 (`Verified`) | `#modalCompare` | Preserved intra-family compare note modal | Automated (`compareOpened: true`) | Keep `/strategy-search/compare` | `NO_SHARED_GROUP_COPY` |
| **SS-49** | 저장소 요약 · `null` 보존 (`Blocked`) | Subtle readout + inspector | Preserved 250ms budget & `null` fidelity | Manual/Visual (`REXTORA_STRATEGY_SEARCH_V3_1.html`) | Keep `storageSummary.ts` | Admin-auth gated |
| **SS-50** | 과거 탐색 아카이브·복원 (`Unverified`) | Read-only history filter | Preserved `보관` filter & no-auto-resume rule | Manual/Visual (`REXTORA_STRATEGY_SEARCH_V3_1.html`) | Bind `/archive`, `/restore` | Restoring never starts worker |
| **SS-51** | 캔들 가용성 · AI 폴백 (`Blocked`) | Timeline demo caveat | Distinct Step 3 candle silhouette w/ explicit demo label | Visual (`03-guided-step3.png`) | Bind market availability API | Zero fabricated exchange data |
| **SS-52** | 반응형 6뷰포트 레이아웃 (`Partial`) | Guided/Expert 6 viewports | 6 viewports verified (`g=false, e=false`), crisp mobile live viz | Automated + Visual (`17`..`19-mobile-*.png`) | Apply V3.1 responsive CSS | Wide table scroll container |
