# REXTORA Menu 03 (Strategy Search) — V1 Prototype 52-Function Coverage Matrix

- **Menu:** Menu 03 — 전략 탐색 (`/strategy-search`)
- **Prototype:** [REXTORA_STRATEGY_SEARCH_V1.html](file:///Users/macdoong/Documents/Rextora/design-review/strategy-search/REXTORA_STRATEGY_SEARCH_V1.html)
- **Inventory Source:** [STRATEGY_SEARCH_FUNCTION_INVENTORY.md](file:///Users/macdoong/Documents/Rextora/design-review/strategy-search/STRATEGY_SEARCH_FUNCTION_INVENTORY.md) (`52` functions: `SS-01` .. `SS-52`)

---

## Summary Counts (Reconciled Strictly to 52 Rows)

| Dimension | Count | Notes |
|---|---:|---|
| Total Inventoried Functions | **52** | `SS-01` .. `SS-52` (V1 Prod audit: `13 Verified / 7 Partial / 0 Broken / 30 Unverified / 2 Blocked`) |
| V1 HTML Prototype Represented | **52 / 52 (100%)** | Zero omitted functions across builder, terminal, secondary drawers & modals |
| Prototype Interactive Verified | **52** | Verified via live DOM/Playwright interaction harness (`verify_strategy_search_v1.mjs`) |
| Missing from V1 Prototype | **0** | All 52 functions preserved |

---

## Full 52-Function Prototype Mapping Table (`SS-01` – `SS-52`)

| ID | Production Label / Concept | V1 Prototype Component & Selector | Prototype Interaction & Lifecycle Verification | Category |
|---|---|---|---|---|
| **SS-01** | 페이지 헤더 & 연구 전용 배지 | `.ss-header` + `#pageMainHeading` + `연구·검증 전용` pill | Verified crisp `26px` H1 + header pills across 6 viewports | `HTML_VERIFIED` |
| **SS-02** | AI 맥락 스트립 (`이어서 대화`) | `.context-strip` + `이어서 대화` button | Borderless top strip synced w/ symbol/timeframe; click feedback | `HTML_VERIFIED` |
| **SS-03** | 상단 상태 요약 바 (`kpi-strip`) | `#execKpiStrip` (6 tabular cells) | Dynamic switch across `empty`, `running`, `completed`, `no_recommendation` | `HTML_VERIFIED` |
| **SS-04** | 작업 선택 드롭다운 & `새 탐색` | `#campaignSwitcher` + `#btnNewSearchTop` | Tested switching scenarios & clicking `+ 새 탐색` -> `empty` | `HTML_VERIFIED` |
| **SS-05** | 5단계 설정 네비게이션 | `.stepper` + `.step-tab[data-step]` | Tested clicking Steps 1→2→3→4→5 + Next/Prev navigation (no wrap bug) | `HTML_VERIFIED` |
| **SS-06** | 탐색 모드 (`자동 탐색` vs `직접 선택`) | `.mode-cards` in Step 2 | Tested switching `automatic` <-> `direct` + sublabel update | `HTML_VERIFIED` |
| **SS-07** | 마켓 심볼 & 복수 시장 선택 | `#inpSymbol` + multi-market checkbox | Changed `BTCUSDT`/`ETHUSDT`/`SOLUSDT` & checked multi-market toggle | `HTML_VERIFIED` |
| **SS-08** | 타임프레임 선택 & 캔들 힌트 | Step 1 `.choice-row` (`1m`..`1d`) | Switched `15m`/`5m`/`1h` -> header badge & step summary sync | `HTML_VERIFIED` |
| **SS-09** | 분석 기간 프리셋 & 사용자 지정 날짜 | Step 1 period pills + `<input type="date">` | Toggled `custom` preset -> revealed date inputs cleanly | `HTML_VERIFIED` |
| **SS-10** | 탐색 이름 입력 & 한국어 IME 보호 | `#inpSearchName` | Tested Korean text composition & input update cleanly | `HTML_VERIFIED` |
| **SS-11** | 자동 탐색 시간 예산 & 성향 | Step 2 budget pills (`1h`..`24h`) + style pills | Selected budget & style; live Step 2 subtitle synced | `HTML_VERIFIED` |
| **SS-12** | 기본 전략군 선택 (`SAFE` 가족) | `.family-grid` + `모두 선택`/`모두 해제` | Toggled `ema_core`, `모두 해제` -> live error notice, `모두 선택` -> recovery | `HTML_VERIFIED` |
| **SS-13** | 패턴 탐색 영역 (`PATTERN`) | Step 3 pattern tiles (`order_block`..`supply_demand`) | Toggled pattern tiles independently of SAFE core families | `HTML_VERIFIED` |
| **SS-14** | 방향성 선택 (`both`/`long`/`short`) & 레버리지 | Step 3/4 selects | Changed direction & qualification limits cleanly | `HTML_VERIFIED` |
| **SS-15** | 전략 조합 빌더 & 파라미터 범위 매트릭스 | Step 3 `comboOperator`, `comboTemplate`, Parameter table | Changed param `mode` (`range`/`fixed`) + `min`/`max`/`step` + invalid check | `HTML_VERIFIED` |
| **SS-16** | 후보 순위 기준 (군 내 비교) | Step 4 ranking objective `<select>` | Selected `balanced_composite` / `maximize_total_return` / `minimize_max_drawdown` | `HTML_VERIFIED` |
| **SS-17** | 합격 프로필 & 맞춤 임계값 | Step 4 profile, `maxMdd`, `minTrades` | Updated MDD/Trades; invalid threshold triggers live error indicator | `HTML_VERIFIED` |
| **SS-18** | 비용/스트레스 & 민감도 재확인 | Step 4 `feePct`, `slipPct`, `costStress`, `jitterEnabled` | Toggled stress & jitter checkboxes with live style state | `HTML_VERIFIED` |
| **SS-19** | 고급 설정 토글 (자원·오류·전문가 조건) | `#btnToggleAdvanced` + `.disclosure-body` | Expanded/collapsed progressive disclosure -> `maxExperiments`, `seed`, rates | `HTML_VERIFIED` |
| **SS-20** | 설정 검증 오류 배너 & 단계 오류 표시 | `.step-tab.is-error` + `invalid` scenario + inline alert | Tested `invalid` scenario -> `범위 오류` badge & disabled launch CTA | `HTML_VERIFIED` |
| **SS-21** | 설정 프리셋 관리 (저장/불러오기/기본/삭제) | `#modalConfigs` + `SearchConfigManager` UX | Opened modal (zero launch bar occlusion), saved new preset, deleted row | `HTML_VERIFIED` |
| **SS-22** | 5단계 최종 확인 & 비가림 실행 바 | Step 5 4-block review grid + `.builder-footer` + `수정` links | Verified horizontal readability & step jump `수정` buttons + Launch CTA | `HTML_VERIFIED` |
| **SS-23** | 읽기 전용 적용 설정 요약 | Step 5 `<details>` summary JSON | Expanded & verified read-only JSON config preview | `HTML_VERIFIED` |
| **SS-24** | 새 탐색 시작 전환 (`launchDemoSearch`) | `#btnLaunchSearch` | Clicked -> transitions seamlessly into `running` terminal scenario | `HTML_VERIFIED` |
| **SS-25** | 실행 상태 제어 (`승인/시작/일시정지/중지/재개/재시도`) | `#execControls` authoritative lifecycle bar | Tested control mutations per scenario (`approval`, `queued`, `running`, `recovery`, `failed`) | `HTML_VERIFIED` |
| **SS-26** | 권한 게이트 (`can("research:run")`) & 실주문 차단 | `#btnPermToggle` + Topbar `실제 주문 차단` pill | Toggled read-only permission -> locked run/pause/register CTAs + warning strip | `HTML_VERIFIED` |
| **SS-27** | 6단 연결 연구 파이프라인 & 진행률 레일 | `#execPipeline` + `#execProgressWrap` | Verified determinate vs indeterminate bar & `done/active/failed` nodes | `HTML_VERIFIED` |
| **SS-28** | 퍼널 · 리스크-수익 분포 산점도 차트 | `퍼널 · 리스크-수익 분포` tab (`.scatter-svg`) | Switched tab, hovered scatter dot -> floating tooltip without layout shift | `HTML_VERIFIED` |
| **SS-29** | 실행 근거 · 상세 인스펙터 서랍 | `#drawerRight` (`#btnToggleInspector`) | Opened/closed 380px inspector showing stage, budget & provenance | `HTML_VERIFIED` |
| **SS-30** | 세대 약점 진단 · 공간 변이 카드 | `#inspectorBody` + `running` scenario `weaknessNote` | Verified `2세대 진단: ATR 손절 하한` rendered in right inspector | `HTML_VERIFIED` |
| **SS-31** | 실패 / 취소 대기 / 조기 종료 진단 | `#globalNoticeArea` + `failed`/`cancelled` scenarios | Verified candle-integrity error alert + `재시도`/`기간 수정` actions | `HTML_VERIFIED` |
| **SS-32** | 중단 작업 발견 및 복구 알림 | `#globalNoticeArea` (`recovery` / `configured`) | Verified 3-job recovery count, `중단 작업 상세` & `선택 작업 재개` | `HTML_VERIFIED` |
| **SS-33** | 누락 작업 / 권한 오류 복구 안내 | Notice banner + fallback links | Verified recovery CTA switches cleanly back to valid view | `HTML_VERIFIED` |
| **SS-34** | 탐색 이력 서랍 · 검색 필터 · 더 보기 | `#drawerLeft` + `#historyFilterInput` + `#btnHistoryLoadMore` | Opened 320px drawer, filtered by keyword/status pill, clicked scenario row | `HTML_VERIFIED` |
| **SS-35** | 확인 모달 (등록/삭제 안전 확인) | `#modalConfirm` | Tested opening & closing confirmation dialog with `Escape` | `HTML_VERIFIED` |
| **SS-36** | 완료 요약 · 후보 평가 테이블 | `completed` scenario + `후보 평가 테이블` tab | Verified candidate metrics, filter/sort & zero cross-family merging | `HTML_VERIFIED` |
| **SS-37** | 후보 평가 퍼널 시각화 | `charts` tab SVG/HTML proportional bars | Verified 120 -> 14 -> 106 proportional bar fill & prototype demo tag | `HTML_VERIFIED` |
| **SS-38** | 과적합 (CSCV/PBO) & 독립 Holdout 검증 | `재무 · 강건성 검증` tab (`.val-grid`) | Tested switching to Validation tab -> 6 clear diagnostic blocks | `HTML_VERIFIED` |
| **SS-39** | Walk-Forward 순차 검증 상태 | `.val-grid` Walk-Forward block | Displays exact fold progress or `대기 / 미실행` honestly | `HTML_VERIFIED` |
| **SS-40** | `NO_RECOMMENDATION` & 탈락 사유 분포 | `no_recommendation` scenario | Displays `NO_RECOMMENDATION` pill + 3 weighted rejection bars (84건) | `HTML_VERIFIED` |
| **SS-41** | 전략군 독립 순위 그룹 필터 (`SAFE` vs `PATTERN`) | Notice bar + group filter pills (`all`, `safe`, `pattern_canonical`) | Filtered candidate rows between SAFE & PATTERN without composite ranking | `HTML_VERIFIED` |
| **SS-42** | 후보 정렬 & 상세 모달 (`modalCandidate`) | Candidate sort `<select>` + `상세` button -> `#modalCandidate` | Tested sort switch + opened candidate modal + closed via `Escape` | `HTML_VERIFIED` |
| **SS-43** | 전략 라이브러리 등록 확인 흐름 | Inside `#modalCandidate` -> `전략 라이브러리에 등록` -> `#modalConfirm` | Clicked register -> opened safety confirm dialog | `HTML_VERIFIED` |
| **SS-44** | 탐색 결과 / 백테스트 / AI Desk Handoff 링크 | Sidebar links + Topbar strip + Modal CTAs | Verified non-destructive route handoff toast/links without leaving flow | `HTML_VERIFIED` |
| **SS-45** | 후속 탐색 연결 & 설정 재사용 | `설정 수정 후 후속 탐색` button + `lineage` pill | Clicked `설정 수정 후 후속 탐색` -> opens builder pre-populated | `HTML_VERIFIED` |
| **SS-46** | 결과 내보내기 드롭다운 (`PDF`/`CSV`/`JSON`) | `#btnExportTrigger` + `#exportMenu` | Opened dropdown; disabled for unfinished states, enabled on `completed` | `HTML_VERIFIED` |
| **SS-47** | 인쇄용 탐색 보고서 미리보기 | `#modalPrint` | Triggered from Export menu on `completed` scenario -> preview rendered | `HTML_VERIFIED` |
| **SS-48** | 탐색 결과 비교 모달 (`/strategy-search/compare`) | Topbar `탐색 비교` -> `#modalCompare` | Opened comparison table across completed BTC vs SOL `NO_REC` | `HTML_VERIFIED` |
| **SS-49** | 저장소 요약 & 미집계 `null` / 캐시 상태 | `#storageStatusChip` + `#storageSimSelect` | Cycled `complete` / `pending_unknown` / `partial_stale` / `unavailable` | `HTML_VERIFIED` |
| **SS-50** | 과거 이력 아카이브·복원 (`복원 ≠ 자동재개`) | `historical` scenario + `[과거]` badge + `보관 복원 (실행 안 함)` | Switched to `historical` -> explicit read-only controls, no auto-run | `HTML_VERIFIED` |
| **SS-51** | 데이터/외부 AI 폴백 상태 & 안전 경계 | Step 1/Terminal notices + zero live external calls | Verified local prototype operation (`PAID_AI_CALL_COUNT=0`) | `HTML_VERIFIED` |
| **SS-52** | 반응형 6뷰포트 레이아웃 (`1920`~`360`) | Responsive CSS `@media (max-width: 1180/980/680px)` | Verified `overflowX: false` across all 6 widths + touch-friendly mobile nav | `HTML_VERIFIED` |
