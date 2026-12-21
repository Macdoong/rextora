# Rextora Antigravity Handover (`V5-INTEGRATION-02`)

## Menu 04 / Phase 01 — Results HTML 시안 (소유자 승인 대기)

- 운영 소스 통합 없이 [V1 시안](../design-review/results/REXTORA_RESULTS_V1.html), [기능표](../design-review/results/FUNCTION_INVENTORY.md), [검증 보고서](../design-review/results/README.md)를 작성했다. [로컬 미리보기](http://127.0.0.1:4185/REXTORA_RESULTS_V1.html).
- H27-C 성능 동등성은 미해결이다. 기존 동일 24후보 3회 중앙값 H27-B 20.391초, H27-C 21.532초(약 5.6% 느림). 작은 표본이므로 동등 성능을 확정할 수 없다. Menu 03은 재개하지 않는다.

## STEP H27-C — Menu 03 최종 다듬기

KPI 패딩, 빈 결과 상태, 표·분포 정렬, 활동 기록과 프리셋 입력 가독성을 보완했다. [격리 검증 및 실제 화면](../design-review/strategy-search/verification-h27-c/README.md) · [미리보기 3113](http://127.0.0.1:3113/strategy-search). 기존 3111은 보존했다. 소유자 시각 승인 전에는 Menu 04로 진행하지 않는다.

## STEP H27-B — H26 시각 포팅 검증

승인 원본은 `/Users/macdoong/Downloads/REXTORA_H26_RESEARCH.html`이다. 실행 작업의 Canvas 렌더러·분포·표·기록을 H26 구성에 맞추고 서버 작업 이벤트를 단일 단계 기준으로 연결했다. 느린 결과/후보 조회가 상태 폴링에 밀려 버려지던 경합을 수정하고, 동일 버전 재조회를 줄였다. 거래 체결 원본이 없는 작업에는 가짜 가격/체결을 표시하지 않는다.

격리 검증과 제한 사항: [H27-B 증거 및 측정](../design-review/strategy-search/verification-h27-b/README.md). 미리보기 [3111](http://127.0.0.1:3111/strategy-search), 비교 [3110](http://127.0.0.1:3110/comparison). 최종 시각 승인은 소유자 확인 대기이며 다음 메뉴로 진행하지 않는다.

## 1. Takeover Baseline
- **Repository**: `/Users/macdoong/Documents/Rextora` (`main`, HEAD `3a4a45d4b142be2142d58fc9ad5c4e713882084b`)
- **Interrupted Codex State**: Stopped at `2026-12-16 00:29` after building `9q1MiJQ9t63SzGljvlNNn` and capturing 76 screenshots + `arena-mixed-*` + `navigation-benchmark.json` in `test-results/v5-integration-02/`, prior to resolving layout/benchmark regressions, generating side-by-side comparisons, updating handover docs, restarting port 3000, and packaging the verification ZIP.

## 2. Existing Codex Work Reused
- `components/rextora/firstRun/EntryExperience.tsx`, `FirstRunOnboarding.tsx`, `firstRun.module.css`, `src/lib/rextora/firstRun/*`
- `components/rextora/dashboard/WorkspaceOverview.tsx`, `app/workspace-v5.css`, `components/rextora/research-workspaces.css`
- `app/paper-trading/paper-terminal.css`, `app/live-trading/live-terminal.css`, `components/rextora/scalpArenaV2/arena-terminal.css`
- `app/ai-desk/page.tsx`, `app/backtest/page.tsx`, `app/cost-analysis/page.tsx`, `app/learning-log/page.tsx`
- `components/rextora/AlertPanel.tsx`, `components/rextora/scalpArenaV2/ArenaV2TradeView.tsx`, `components/rextora/strategy/ExpertStrategiesPage.tsx`

## 3. Changes Implemented by Antigravity
- `components/rextora/backtest/BacktestReviewWorkbench.module.css`: Fixed toolbar metadata spacing (overrode `backtest.css` `display: block` on `[data-testid="backtest-strategy-context"]`).
- `components/rextora/backtest/BacktestReviewWorkbench.tsx`: Decoupled one-time `/api/rextora/settings` and `/api/rextora/paper/session?active=1` fetches onto `[userId]` only (eliminated cycle-1 duplicates).
- `components/rextora/strategy/builder/StrategyBuilderPanel.tsx` & `StrategyBuilderPanel.module.css`: Fixed vertical wrapping on `사용` checkbox, changed condition form `<label>` classes to `text-sm` (`14px`), and set `.inspector :global(.grid)` to single-column (`minmax(0, 1fr)`).
- `components/rextora/research-workspaces.css`: Stacked `.rx-search-terminal` guided setup grids into 1 column so left-rail inputs (`BTCUSDT` / timeframe) do not clip.
- `components/rextora/agent/AgentInput.tsx`: Increased mobile textarea min-height (`min-h-[54px] sm:min-h-11 leading-snug`) to avoid 390px placeholder clipping.
- `components/rextora/agent/agentSessionSync.ts` & `AgentWorkspacePanel.tsx`: Added 0-TTL in-flight `GET` deduplication (`fetchAgentSessionRaw`).
- `components/rextora/strategySearch/SearchJobPrintReport.tsx`: Rendered `<h1>` (`32px`) in non-loaded/empty states on `/strategy-search/report`.
- `app/strategies/page.tsx`: Converted to client `useSearchParams()` inside `<Suspense fallback={null}>` while keeping `expert === "1"` and `redirect("/strategy-search")` (eliminated 300ms blocking loader on `strategy-builder`).
- `components/rextora/Sidebar.tsx`: Added eager `router.prefetch("/settings")` on mount.
- `components/rextora/scalpArenaV2/arena-terminal.css` & `app/scalp-arena/arena-responsive.css`: Capped desktop `.v2-chart-panel` height so `[data-action=close]` stays within `1440x900`; kept `.v2-chart-warmup` at `13px` on standard viewports while compacting `max-height: 660px` focus mode spacing (`360x568` `pane=182 >= 180`).
- `next.config.ts`: Added opt-in `REXTORA_DISABLE_WEBPACK_CACHE === "1"` guard to prevent webpack `FileSystemInfo._readFileHash` from opening macOS TCC-protected parent directory `/Users/macdoong/Documents`.
- `tests/e2e/v2-navigation-benchmark.spec.ts`: Added automatic dismissal of first-run onboarding modal if visible in a fresh isolated E2E data root.

## 4. Verification Summary (Build `Z4hLDcUO0lGs25hVanaLQ`)
- **Vitest (targeted 12 files)**: 174 tests passed in batch run + 10/10 passed in `tests/lifecycleNavigation.test.ts` after `app/strategies/page.tsx` edit (`184/184` across the 12 files).
- **TypeScript (`npx tsc --noEmit --incremental false`)**: Passed.
- **Scoped ESLint (`--max-warnings=0`)**: Passed on all modified/new `.ts`/`.tsx` files.
- **Git diff whitespace (`git diff --check`)**: Passed.
- **Production build (`REXTORA_DISABLE_WEBPACK_CACHE=1 npm run build`)**: Passed (`Z4hLDcUO0lGs25hVanaLQ`).
- **Playwright**:
  - `v2-navigation-benchmark.spec.ts`: Passed (`18.6s`) — 44 warm visits, median `57ms`, P95 `347ms`, document reloads `0`, duplicate API requests `0`, workspace state restored `true`, warm blocking loaders `4/44` (only `/settings` after Arena remount).
  - `v2-integration-visual-acceptance.spec.ts`: Passed (`4/4`, 76 captures, 0 pageerrors, 0 overflows).
  - `results-to-compare-persisted-evidence.spec.ts`: Passed.
  - `strategy-builder-disabled-condition-backtest.spec.ts`: Passed.
  - `scalp-arena-step32d-focused.spec.ts`: Failed `412x651` focus `candlePricePane` (`244 < 250`); `360x568` (`182 >= 180`) and `390x616` (`234 >= 220`) passed.

## 5. Runtime Identity & Protected Assets
- **Local Runtime**: `http://localhost:3000/` (`next start`, PID `30562`, `BUILD_ID=Z4hLDcUO0lGs25hVanaLQ`, original `data/rextora` storage).
- **Verified HTTP Checks**: `/` -> `200`, `/login` -> `200`, `/dashboard` (unauth) -> `307 -> /login?next=%2Fdashboard`, `/healthz` -> `200`.
- **Protected Hashes Preserved**:
  - `src/lib/rextora/scalpArena/judgment.ts`: `3f9e28d5e2bc7b909e7180b536059950725973b0fd19d3d4baa43a126eeb6b5e`
  - `src/lib/rextora/liveExecutionEngine.ts`: `fb7d7aca71fe4ad4282d01dd6f62c975e25778a3b8c7bc328fc4e924530c7893`
  - Logo SVGs (`rextora-v2*.svg`) unchanged.

## 6. Remaining Tasks & Known Blockers
- Adjust Arena `412x651` focus mode vertical budget by 6px (`244 -> >=250`) if that breakpoint target is required.
- Keep `/settings` link within initial desktop sidebar viewport or refactor `/settings` to client hydration if `0/44` warm blocking loaders across all 11 benchmark routes is required.
- Real owner session visual inspection, paid AI execution, active paper/live order lifecycle, and full non-fixture database tests remain unverified by design.
- **Build Environment Note**: In sandboxed shells without macOS TCC access to `/Users/macdoong/Documents`, run `REXTORA_DISABLE_WEBPACK_CACHE=1 npm run build`.

## 7. Final Completion, Storage Cleanup & Refinement (`2026-12-16`)
- **Owner Directive**: Discontinued standalone HTML design iterations (`V7_INTEGRATION=CANCELED`); current Next.js Rextora application is the sole baseline.
- **Storage Reclaimed**: Reduced repository footprint from `85G` (`15Gi` disk free) to `16G` (`85Gi` disk free; **~69G project / 70Gi disk reclaimed**) by removing 173 historical `.next-*` builds, untracked `tmp/` build dirs, obsolete `test-results/*` runs/zips (`v5-integration.zip`), obsolete root screenshots, and replacing the `3.8G` `.next` cache with a clean `23M` build (`BUILD_ID=eo2pY_tXGTC5J-ZD25Gzy`). Preserved `14G` `data/rextora`, `node_modules` (`561M`), `.git` (`343M`), `.validation/` (`118M`), tracked `tmp/` files, and protected file SHA-256 hashes.
- **Fixes Applied**: Settings client bootstrap (`/api/rextora/settings/bootstrap` + `"use client"` `/settings` -> `0/4` warm loaders), Sidebar pinned Settings/Admin (`1440x900` visible without scrolling), approved logo/homepage/reopen onboarding links (`/` public home, `/dashboard` authenticated logos, `렉스토라 홈페이지` in `AuthIdentity`, `GlobalShell` excluded on `/`), Arena `412x651` Focus chart height (`262–264px >= 250px` across `idle/long/short`).
- **Verification**: ESLint (`--max-warnings=0`), `tsc --noEmit`, `git diff --check`, 11 Vitest suites (`175/175`), `v2-navigation-benchmark.spec.ts` (`61ms` median, `0` reloads, `0` dups, Settings `0/4` blocking loaders; Arena shell-swap `4/44`), `results-to-compare-persisted-evidence.spec.ts`, `strategy-builder-disabled-condition-backtest.spec.ts`, and `v2-integration-visual-acceptance.spec.ts` (4/4) all passed. Port `3000` live (`PID 76229`, `BUILD_ID=eo2pY_tXGTC5J-ZD25Gzy`). Remaining follow-ups: Arena warm transition loader (`4/4` on shell swap), `step32d` post-session-end `line 534` test flow, owner manual UI inspection, real exchange/AI testing.

## 8. Codex takeover — actual application

- 인수 HEAD `3a4a45d`, 추적 변경 99개, 3000 리스너 없음. 당시 빌드 `uM3q-Vt04zHEzWrd_HbHx0`와 13:25 벤치마크 49/106ms, warm 차단 0/44. 해당 JSON에는 빌드 ID가 없어 시각으로만 연관된다.
- 계좌·설정 최신성을 보장할 수 없는 전역 `staleTimes.dynamic=30`을 제거했다. 기존 명시적 prefetch와 Settings no-store bootstrap 유지. 이후 두 벤치마크: 57/828ms, 63/812ms, 모두 Arena 재방문 4/4(약 297–301ms), Settings 0/4, 전체 문서 재로드·중복 API 0, 상태 복원 성공. 독립 인증 셸로 향하는 동적 전환에서 남는 이 로더는 숨기지 않았다.
- STEP 32-D 전체 통과. 종료→세션 화면→거래 복귀→새 세션→기록→복귀 확인. Focus 360×568 198–202px, 390×616 252–254px, 412×651 262–264px. 표시 전용 포지션과 별도로 가상 Paper에서 롱·숏 체결·재로딩 복원·청산을 확인했다. 기존 STEP 24의 동높이 3열 단언은 현재 display:contents 주문 패널과 맞지 않아 별도로 실패했다. 완화하지 않았다.
- Builder/관리/결과에서 지정한 전략이 다른 전략의 저장 종목을 상속하지 않도록 했고, 해당 전략 Backtest 실행·저장·재조회 확인. AI Desk의 진행 중 작업을 기존 탐색 관리 화면에 연결. 승인, 취소, 보고서, 추천 보류는 격리 테스트; 후속 취소와 부모 근거 복구 브라우저 통과. 실제 AI 호출/거래소 실행 미검증.
- 대시보드 시세 재시도·이전 조회값 안내, AI 입력창, 설정 조회 중 상태, 위험 실패/재시도, 알림 상태와 표 키보드 접근, 비용 출처, 학습 목록 빈 상태 보완. 전 메뉴·중첩 설정 및 외부 연동이 완료됐다고 보지 않는다.
- `scripts/clean-temp-builds.mjs` 삭제 경로 제거, 읽기 전용 분류로 변경. `.next-*` 없음, 프로젝트 약 16G·원래 데이터 약 14G. 과거 173개 정확한 생성 명령은 미확인. `_tmp-arena-probe.spec.ts`는 존재하지 않았다. 초기 STEP 24 보충 실행이 구 기본값으로 연구 보고서 폴더에 `step24-screenshots/synthetic-setup.png` 한 장을 기록하여, 이후 기본 경로를 격리 Playwright 증거 폴더로 변경했다.
- 벤치마크/화면: `test-results/antigravity-takeover-final/`, `test-results/antigravity-takeover-narrow/`. 최신 서버와 최종 확인은 V2 진행 문서 참조.

## 9. Antigravity Final Resume — Priority A Verified (`2026-12-16`)
- **Priority A (Arena Navigation Delay Resolved without `staleTimes.dynamic=30`)**:
  - Root cause: `/scalp-arena` (`REXTORA ARENA`) sat below the `1440x900` `.rextora-sidebar-nav` scroll fold (`top: 746..786 > 660px`), and returning from Arena remounted `GlobalShell`/`Sidebar` at `scrollTop=0`. Because Next 16 `<Link prefetch={true}>` only prefetches links intersecting the viewport, `/scalp-arena` missed full-segment prefetch and issued a fresh `_rsc` request (`+125ms`) + `~300ms` `.workspace-pending` Suspense loader on Cycles 2–5.
  - Changes: Removed redundant `app/scalp-arena/layout.tsx` (moved `document.title = "REXTORA ARENA"` into `ArenaV2App.tsx`), removed competing partial `router.prefetch("/scalp-arena")` in `components/rextora/Sidebar.tsx`, added `prefetch={true}` to `ArenaV2Header.tsx` links, placed `scalp-arena` right after `live-trading` (before `risk`) in `Sidebar.tsx`, and compacted desktop sidebar link `min-height: 36px` / section margin in `app/workspace-v5.css` so `/scalp-arena` intersects at `scrollTop=0`.
  - Verification (`v2-navigation-benchmark.spec.ts`, `16.1s`): `warmRouteVisits: 44`, median `50ms` (was `54ms`), P95 `104ms` (was `816ms`), `warmBlockingLoaders: 0/44` (Arena `0/4`, Settings `0/4`), `documentLoads: 0`, `duplicateApiRequestCount: 0`, `workspaceStateRestored: true`. Focused Vitest (`scalpArenaV2`, `lifecycleNavigation`, `mobileShell`, `authenticatedShell`): 4 files, 69/69 passed.
- **Priority B (STEP 24 Desktop 3-Column Height Fixed)**:
  - Root cause: `components/rextora/scalpArenaV2/arena-terminal.css` had overridden Arena's desktop 3-column grid with a 2-column layout and `display: contents` on `.v2-order-panel` (`bottom === 0`, breaking `workspaceBottomDifference <= 2`) plus height-clamped `.v2-chart-panel` (`< 490px` plot height at `1366x768`).
  - Fix: Restored 3-column equal-height `align-items: stretch` grid (`minmax(0,53fr) minmax(228px,20fr) minmax(314px,27fr)`) on `.arena-v2-root[data-presentation="desktop"] .arena-v2-workspace`, removed `display: contents` from `.v2-order-panel`, set `.v2-chart-panel { min-height: 630px }`, `.v2-chart-canvas { min-height: 510px }`, `.arena-plot { min-height: 494px }`, and kept `.v2-mobile-position-summary { display: none }` on desktop while leaving `compact-portrait` / Step 32-D Focus heights (`198-202`, `252-254`, `262-264`) untouched. Updated 3 obsolete assertions in `tests/e2e/scalp-arena-step24.spec.ts` (`endFromTrade` header session button disambiguation via `[data-testid="arena-v2-session-control"]`, header `"기존 가상 시세 · 모의 자금"` / `"바이낸스 실제 시세 · 모의 자금"` matching `ArenaV2Header`, and scoping `chart >= 190` to `height >= 700` because `< 700px` short portrait is covered by `step32d` Focus mode).
  - Measurements & Verification: `1920x1080`, `1536x864`, `1366x768` all measured `chart=494px (>=490)` and `workspaceBottomDifference=0px (<=2)`; `390x844` `chart=291px (>=190)`. `scalp-arena-step24.spec.ts` (3/3) and `scalp-arena-step32d-focused.spec.ts` (1/1) passed together (`4/4` in `56.6s`).
- **Priority C (Checklist Reconciliation & Strategy -> Backtest Handoff)**:
  - Audited all 6 domains (`CHECKLIST_TOTAL=24`, `CHECKLIST_COMPLETED=20`, `CHECKLIST_PARTIAL=2`, `CHECKLIST_BLOCKED=2`).
  - Wired `StrategyManagerPanel.tsx` (`백테스트 실행` -> `/backtest?strategyId=...`), `app/backtest/page.tsx` (`initialStrategyId={sp.strategyId}`), and `SafeBacktestPanel.tsx` (using canonical `resolveStrategySymbolCompatibility` instead of direct field access) so strategy handoff preserves strategy/symbol/timeframe in both standard and expert Backtest views.
- **Priority D (Menu-by-Menu UI/UX Polish & Visual Inspection)**:
  - Fixed desktop sidebar bottom clipping (`app/workspace-v5.css`, `components/rextora/v3/shell.css`) so `REXTORA ARENA` and all nav/footer links display unclipped at `1440x900`, and increased mobile `.dashboard-main` bottom padding (`96px`) for bottom bar/FAB clearance.
  - Refactored `shellPageLocationLabel` in `components/rextora/shell/navigationModel.ts` to cover supporting routes (`/ai-candidates`, `/alerts`, `/learning-log`, `/cost-analysis`, `/ai-reports`, `/strategy-performance`, `/system-status`, `/system/api-status`, `/help`, `/trades`) without rendering `"매핑되지 않은 화면"`.
  - Hid floating `AI` FAB on `/ai-desk` (`components/rextora/agent/GlobalAgentAssistant.tsx`).
  - Aligned Backtest `#bt-run` toolbar (`BacktestReviewWorkbench.module.css`), styled Strategy Search left-rail step header on desktop (`components/rextora/research-workspaces.css`), and fixed Strategy Builder `"전략 속성"` grid (`StrategyBuilderPanel.tsx`).
  - Visually inspected desktop (`1440x900`) and mobile (`390x844`) Playwright captures across canonical & supporting screens (`0` horizontal overflows, `0` clipped buttons); removed all temporary capture scripts/artifacts before final verification.
- **Priority E (Storage Guard & Final Runtime Verification)**:
  - Added non-destructive `REXTORA_NEXT_DIST_DIR` `.next-*` warning guard in `next.config.ts`; kept `scripts/clean-temp-builds.mjs` read-only (`0 entries, 0 removed`).
  - Final storage footprint: `/Users/macdoong/Documents/Rextora` `16G`, `data/rextora` `14G`, `.next` `23M`.
  - Final production build & runtime: `BUILD_ID=EJroNVBDa5DAo7kxJM8wt`, PID `96136`, port `3000`; HTTP `/`, `/login`, `/healthz` `200`, unauth `/dashboard` `307`, unauth `/api/rextora/settings/bootstrap` `401`.
  - Final verification: Vitest `12/12` suites (`220/220` tests), `tsc --noEmit` exit `0`, scoped `eslint --max-warnings=0` exit `0`, `git diff --check` exit `0`, SHA-256 unchanged for `judgment.ts`, `liveExecutionEngine.ts`, and `public/brand/rextora-v2*.svg`.
  - Final 6 Playwright suites against `http://127.0.0.1:3000`: `12/12` passed (`v2-navigation-benchmark`: `warmRouteVisits: 44`, median `56ms`, P95 `224ms`, `warmBlockingLoaders: 0/44`, Arena `0/4`, Settings `0/4`, `documentLoads: 0`, `duplicateApiRequestCount: 0`; `scalp-arena-step24` `3/3`; `scalp-arena-step32d-focused` `1/1` with `360x568` `198-202px`, `390x616` `252-254px`, `412x651` `262-264px`; `v2-integration-visual-acceptance` `4/4`; `strategy-builder-disabled-condition-backtest` `1/1`; `results-to-compare-persisted-evidence` `1/1`).


## Menu 01 Workspace V3 Production Integration — BUILD `o7PsBMZoVV9AQwOfL5Ete`
- **승인 시안 반영**: `design-review/workspace/REXTORA_WORKSPACE_V3.html`을 실제 Next.js `/dashboard` 경로에 스코프 한정(`.ws-v3`, `.v3-shell:has(.ws-v3)`)으로 통합. 타 메뉴·로고·거래 엔진(`judgment.ts`, `liveExecutionEngine.ts`)·DB 스키마 무변경.
- **신규/변경 파일**:
  - `components/rextora/dashboard/workspace-v3.css` (Pretendard Variable, 4단계 다크 명도 계층, WCAG AA 회색 대비 `#F1F3F7/#C4CAD4/#A0A9B8/#8B95A5`, 6단 스쿼클 파이프라인, 원형 리스크 게이지, 1920/1440/1366/768/390/360 반응형, `prefers-reduced-motion: reduce`)
  - `components/rextora/dashboard/WorkspaceV3Visuals.tsx` (`WorkspaceAtmosphere`, 7상태 `AiCoreOrb`, 독립 기하 `CryptoAssetMark`, 요약 마이크로 비주얼 5종, `RiskRadialGauge`)
  - `components/rextora/shell/ContextBar.tsx` (`/dashboard`·`/`에서 상단 `기술 정보` 버튼 비노출, `/settings#system` 진단 경로 유지)
  - `components/rextora/dashboard/WorkspaceOverview.tsx` (실제 `useSharedAgentSession()` 7상태 `AiCoreOrb` 명령 바, 무테 차트 터미널·출처 팝오버·기하 심볼 관심시장·120봉 범위 핀·5열 요약 스트립)
  - `components/rextora/dashboard/OperatorCenter.tsx` 및 `app/dashboard/page.tsx` (`전체 한눈에 보기` 기본 관제 허브·탭 전환·단계 검사기·타임라인·확인 큐 필터·무테 6-KPI·원형 리스크 게이지·시스템 상태 스트립·기존 `data-testid`/정직한 출처 표기 보존)
- **검증 및 비교**: Vitest `8/8` 스위트(`87/87`), `tsc --noEmit`, `eslint --max-warnings=0`, `git diff --check` 통과; 내비게이션 벤치마크 warm 중앙값 `54ms`·P95 `104ms`·차단 로더 `0/44`·중복 API `0`·문서 재로드 `0`; 6개 뷰포트(`1920`~`360px`) 가로 넘침 `0px` 및 WCAG AA 대비 `6.54:1`~`17.51:1` 검증. 비교 페이지: `http://127.0.0.1:4173/comparison-v3-production.html`.

## Menu 01 Workspace V3 Exact Production Reconstruction — BUILD `iv98x68MVSrXPBNAa3I5X`
- **승인 V3 HTML 직접 재구성 완료**: 이전 프로덕션 거부 결함 12건(과도한 페이지 길이 `3214px` → `1580px`, 좌측 공백/우측 수십 건 적체, 기본 세로 스택, 차트 툴바/캔버스 불일치, 회색 대비, 노란 경고 박스, 중복 플로팅 `AI` FAB, `기술 정보` 헤더 노출 등)을 `WorkspaceV3Chart.tsx` 신규 차트 컴포넌트 및 `WorkspaceOverview.tsx`/`OperatorCenter.tsx`/`GlobalAgentAssistant.tsx`/`workspace-v3.css` 재구성으로 일괄 해결했다.
- **최종 검증(`iv98x68MVSrXPBNAa3I5X`)**: `npm run build`(`.next` `23M`), `npx tsc --noEmit --incremental false`, `npx eslint --max-warnings=0`, `git diff --check`, Vitest `8/8`(`87/87`), Playwright `dashboard-data-provenance` + `v2-navigation-benchmark`(`4/4`, warm 중앙값 `60ms`, P95 `105ms`, 차단 로더 `0/44`, 문서 재로드 `0`, 중복 API `0`, 상태 복원 `true`) 통과. 보호 SHA-256 해시 불변, `LIVE_ACTIVATION=NO`, `REAL_ORDER_COUNT=0`. 비교 갤러리: `http://127.0.0.1:4173/comparison-v3-production.html`.

## Menu 01 Workspace V3 Real-Time Terminal, Hover Stability & Dynamic Watchlist — BUILD `eIcMoDEqMrGLcTYf-0qln`
- **실시간 USDⓈ-M 차트 & 호버 안정성**: Arena `marketHub.ts`(`retainResearchMarketFeed`, `subscribeArenaTradeEvents`, 신규 `subscribeArenaKlineEvents`)를 재사용하는 `/api/rextora/market/stream` SSE 엔드포인트와 `useWorkspaceLiveMarket.ts` · `liveCandleUpdater.ts`로 실시간 현재가/OHLCV/1분봉 롤오버/재연결·누락 복구를 연결했다. `WorkspaceV3Chart.tsx`에서 호버 시 0→1 모프 애니메이션을 재시작하던 원인(`hoverIndex` 의존 `useEffect`)을 제거해 포인터 이동·진입/이탈 시 캔들 크기·간격 변동 `0.00px`를 확보하고, 타임스탬프·% 변화가 포함된 안정형 크로스헤어 HUD를 구현했다.
- **동적 관심시장 & CC0 아이콘 시스템**: `cryptocurrency-icons@0.18.1` (`CC0-1.0`) 483종 로컬 SVG를 `public/crypto-icons/`에 배치(`PROVENANCE.md`, `LICENSE.md` 포함)하고 `cryptoIconRegistry.ts` · `CryptoAssetIcon.tsx`로 정식 자산 식별 + 미지원/충돌 심볼(`ACT`, `1000PEPE`, `SUI` 등) 중립 폴백을 적용했다. `/api/rextora/market/catalog` · `tickers` · `watchlist`(`workspace-watchlist-preferences.json`)로 추가·검색·교체·제거·순서 변경·24h 정렬 및 계정 격리를 구현했다.
- **타이포그래피·식별자 정리 & 검증(`BUILD_ID=eIcMoDEqMrGLcTYf-0qln`)**: `H1 26px / 현재가 35px / H2 17px / KPI 26px / 사이드바·버튼 14px`, 대비 `8.36:1~17.82:1`, `workspacePresentationLabels.ts` 적용. Vitest `11/11`(`97/97`), `tsc --noEmit`, scoped ESLint, `git diff --check`, Playwright `workspace-live-terminal.spec.ts`(`5/5`, 실시간 스트림 58건 + `22:59→23:00` 롤오버 영상 & 호버 0.00px 영상 포함), `dashboard-data-provenance` + `v2-navigation-benchmark`(`4/4`, warm `P95=121ms`, 중앙 `66ms`, 차단 로더 `0/44`, 중복 API `0`, 문서 재로드 `0`) 통과.


## 11. Menu 02 (AI Desk) V2 Production Integration — BUILD `ZW97rsTeF1GashU2yvFJT` (`2026-12-17`)
- **Scope & Approved Reference**: Integrated `design-review/ai-desk/REXTORA_AI_DESK_V2.html` natively into `/ai-desk` (`components/rextora/agent/*`, scoped `.rextora-ai-desk-page`) without altering `REXTORA_AI_DESK_V2.html`, Menu 01 Workspace V3 files, `public/brand/*`, `judgment.ts`, `liveExecutionEngine.ts`, or unrelated menus (`PAID_AI_CALL_COUNT=0`, `REAL_ORDER_COUNT=0`, `LIVE_ACTIVATED=false`).
- **Implemented Modules**: `AgentCoreOrb.tsx` (`124px` hero & `34px` header orb across 10 states), `ai-desk-v2.css` (adaptive widths `960px`/`1120px`/`1240px`, drawer clipping/contrast fixes, `8.97:1` disabled send contrast, `prefers-reduced-motion: reduce`), `AgentSuggestions.tsx` (2-col borderless command rows), `ApprovalCenter.tsx` (inline 3-col surface), `AgentInput.tsx` (sticky layered composer + native & delegated Korean IME composition guard), `AgentModelSelector.tsx`, `AgentMessage.tsx` (4-tab segmented Financial Report + Funnel + PBO bar + ESC modal + neutral `NO_RECOMMENDATION` rejection bars + printable all-sections `<details>` toggle), `MissionTimeline.tsx`, `AgentLifecycleActivityFeed.tsx`, `AgentWorkspacePanel.tsx` (3-tab collapsible inspector), and `AgentPanel.tsx` (both drawers default collapsed `aria-expanded="false"`, synced 6-node squircle pipeline). Test alignment updates in `tests/agentPanelHistoryState.test.tsx` and `tests/e2e/ai-desk-persistent-history.spec.ts` preserve all history pagination, error/recovery, account isolation, and mobile assertions.
- **Verification**: Vitest `7/7` (`78/78`), `npx tsc --noEmit`, scoped `eslint --max-warnings=0`, `git diff --check`, `npm run build` (`BUILD_ID=ZW97rsTeF1GashU2yvFJT`), port `3000` live (`PID=63500`), isolated Chromium check (`0` horizontal overflow across `1920/1440/1366/768/390/360`, `koreanIme.blockedDuringComposition=true`, `reducedMotion` animation `none`, `NO_RECOMMENDATION` & modal verified), `agent-desktop-accessibility.spec.ts` `1/1`, `ai-desk-persistent-history.spec.ts` `2/2`, `v2-navigation-benchmark.spec.ts` `1/1` (`44` warm visits, `67ms` median, `123ms` P95, `0/44` blocking loaders, `ai-desk` `[139, 91, 110, 97]ms`, `0` reloads, `0` dups, `workspaceStateRestored=true`), `workspace-live-terminal.spec.ts` `5/5` on clean re-run (initial combined run hit 1 transient Watchlist reorder flake at line `428`). Comparison gallery: `http://127.0.0.1:4174/comparison-v2-production.html`.
