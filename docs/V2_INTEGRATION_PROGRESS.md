# V2 Production UI Integration — Continuation Checklist

Working baseline at start: `3a4a45d4b142be2142d58fc9ad5c4e713882084b`; dirty tree retained. The approved reference was extracted from `/Users/macdoong/Downloads/REXTORA_V2.zip` (`REXTORA_FINAL_PRODUCT_SIMULATION_V2.html`). Production integration excludes prototype calculations and uses existing route components/services. Statuses: PENDING / IN_PROGRESS / IMPLEMENTED / BROWSER_VERIFIED / BLOCKED. `IMPLEMENTED` requires a code change in the screen, not prior existence.

|Wave / customer screen (route)|Existing UI / functions|V2 reference|Extra source capabilities to retain|Superior existing visuals|Status|Engine/API|Browser evidence / remaining|
|---|---|---|---|---|---|---|---|
|1 Global shell (all authenticated routes)|`AuthenticatedShell`, `Sidebar`, `ContextBar`, `Sidebar` navigation|Dark shell, rail, context header|All 36 routes, role-filtered admin, mobile drawer, context preservation|Existing accessible drawer and Arena effects|BROWSER_VERIFIED|Existing auth/session providers|V2-01 evidence below|
|2 Landing `/`|`app/page.tsx`|V2 premium landing|First-run and auth gates|Existing onboarding|PENDING|Existing auth/onboarding APIs|Actual data and layout pending|
|2 Login `/login`|`app/login/*`|V2 access entry|Authentication and recovery|Current auth protections|PENDING|Auth API|No auth behavior changes|
|2 Dashboard `/dashboard`|`LifecycleDashboard`|V2 workspace|Live account, research/job state, notifications|Existing data health indicators|BROWSER_VERIFIED|Dashboard/market APIs|No demo balances|
|3 AI Desk `/ai-desk`|`AgentPanel`, approval center|V2 research graph|Tool registry, conversations, approvals, cancel|Existing AI trace/progress|PENDING|Agent/session APIs|Graph must bind real state|
|3 AI reports `/ai-reports`|existing report pages/components|V2 evidence panels|Persisted reports and provenance|Existing report details|PENDING|AI/research reports|Inspect route behavior|
|3 Strategy search `/strategy-search/*`|`StrategySearchWorkbench` + guided/advanced/compare/report components|V2 node flow/candidate matrix|Search, optimizer, holdout, walk-forward, recovery|Existing trial visualization|PENDING|Canonical search APIs|No fixed-timer progress|
|4 Builder `/strategies*`|`StrategyBuilderPanel`, event-sequence editors|V2 drawing/rule editor|Full catalog, MTF, sequential rules, IDs, save|Existing chart/drawing interactions|PENDING|Strategy store|Prototype evaluator prohibited|
|4 Backtest `/backtest*`|Safe/review workbenches, chart analysis|V2 terminal|Canonical engine, metrics, evidence, result save/reopen|Existing charts/annotations|PENDING|Backtest APIs|Prototype calculations prohibited|
|5 Results `/results`, `/strategy-performance`, `/ai-candidates`|`ResultsWorkbench`, candidate panels|V2 asset library|Candidate review, promotion gates, archive/restore|Existing evidence panels|PENDING|Research/results APIs|Retain provenance and gates|
|6 Paper `/paper-trading`, `/trades`|Paper dashboard/session workflows|V2 simulated terminal|Session lifecycle, accounting, restart/recovery|Existing trading chart|PENDING|Paper session APIs|No prototype fills|
|7 Arena `/scalp-arena*`|`ArenaV2App` and Arena modules|V2 Arena composition|Public feed, Paper/Live isolation, auth, risk, durable protection|Four-layer ambient light, approved chart, haptics/mobile|PENDING|Existing Arena APIs|Do not replace effects or controls|
|8 Live `/live-trading`, `/trading*`, `/orders`|Live readiness/operations panels|V2 terminal|Account, order/position sync, protection, recovery|Existing fail-closed states|PENDING|Live/exchange APIs|No actual orders or activation|
|8 Settings `/settings`, `/risk`, `/cost-analysis`|Existing settings/risk/cost workbenches|V2 preferences/controls|Global ceilings, Arena namespace, validation|Existing risk read-only affordances|PENDING|Settings/risk APIs|No prototype storage|
|8 Exchange `/system-status`, `/system/api-status`|System status and diagnostics|V2 connection health|Readiness and permission diagnostics|Existing truth-source diagnostics|PENDING|Diagnostics APIs|No credential rendering|
|9 Other customer routes `/alerts*`, `/learning-log`, `/market-watch`, `/portfolio`, `/strategies/discovery`, `/strategies/ranking`, `/admin`|Existing route components|V2 surfaces where applicable|All hidden tabs/actions and role restrictions|Existing specialized views|PENDING|Existing route APIs|36 page routes discovered; review individually|

## V2-01 — shell and dashboard
- Production files: app/{dashboard/page.tsx,layout.tsx,globals.css,icon.svg}, public/brand/{rextora-v2.svg,rextora-v2-horizontal.svg,rextora-v2-mark.svg}, public/brand/{PretendardVariable.woff2,Pretendard-OFL.txt}, components/ui/primitives.tsx; components/rextora/{Sidebar.tsx,charts/CandlestickChart.tsx,shell/{ContextBar,NavIcons}.tsx,dashboard/{OperatorCenter.tsx,WorkspaceOverview.tsx,dashboardData.ts},v3/{tokens,readability,shell,operator-center,settings,backtest}.css}.
- 221px desktop rail, role-filtered navigation, search dialog, mobile drawer, shared component surfaces, approved new angular R symbol and uppercase wordmark reproduced as gradients in scalable SVG (separate stacked and horizontal lockups), workspace metrics, market panel, shared AI assistant input and activity links. Existing operational details, provenance, first-run and risk controls retained below the workspace; emergency warning also above. Shell status controls and chart tools follow actual application capabilities rather than prototype-only actions.
- Data: useDashboardData (strategies, jobs, trading status, Paper session); existing chart-only /api/rextora/charts/candles (only Binance series displayed; missing or synthetic feed → unavailable). Research completion is not a backtest return. No demo performance or invented metrics.
- Targeted regression: 9 Vitest files / 91 passing (operatorCenter, operatorCenterV2, mobileShell, authenticatedShell, dashboardActiveResearch, dashboardAttentionVisibility, firstRunEvidenceUnavailableUi, unifiedCharts, chartOverlayDefaults). ESLint clean on affected TS/TSX.
- Browser verification: isolated production build, local test account, external traffic disabled. Evidence directory: /Users/macdoong/Downloads/Rextora-V2-01/. No live market, authenticated exchange or paid AI execution verification. Other routes remain pending for full V2 integration.

### Visual review and fixes
- Before: before.png (token-only dashboard). Approved HTML: reference.png. The old late global header background overrode the shell; white settings and backtest fields were defined by section CSS. Removed the conflicting header rule and replaced hardcoded field surfaces at source.
- First-run and routine operational detail previously pushed the market view out of the desktop viewport. Moved the summary and chart ahead of those sections. Retained onboarding and operational actions. Dashboard-only market view omits inapplicable trade filters; other callers retain default marker behavior. Reserved right-hand space for the floating assistant.
- workspace*.png: actual unavailable market state under outbound isolation. fixture*.png, candles390.png and markets390.png: browser-only candle response fixture, not real exchange evidence. Login, drawer, search, onboarding, settings fields, backtest and AI Desk are separate captures.

### STEP V2-01-FIX — logo and local authentication
- Supplied mark supersedes the old recolor: new scalable SVG geometry with separate left stroke, angular cutout/diagonal, mint-emerald gradient and uppercase wordmark. Stacked login/social lockup, horizontal shell/drawer, compact favicon. Arena crystal assets untouched.
- Port 3000 had been running the prior QA harness, `node /tmp/rex-prod.WRN9ysF7/serve.cjs`, whose isolated data root was `/tmp/rex-prod.WRN9ysF7/data` and whose auth store contained one active username lock (9 minutes remaining at inspection). The original checkout store `data/rextora/auth-users.json` has two accounts; original auth-attempt store has no active lock. Port 3000 restored to normal `npm run start` reading the checkout configuration. No user rows/passwords printed, changed or deleted. Password validation, session cookie and 8 failures/15-minute limiter preserved. User's actual password not available, so successful owner-account login cannot be claimed.
- Login screenshots recaptured from the restored server: login-desktop.png and login-mobile.png. Authenticated dashboard-logo-isolated.png was recaptured against final build using authorized isolated E2E fixture, not owner credentials or account state. Owner-account login remains unverified until owner confirms.

### Final run
- Next production build passed (116/116 generated); tsc --noEmit --incremental false and git diff --check passed.
- Chromium at 1440×900, 1920×1080 and 390×844: 17 captures, no console/page errors or document horizontal overflow. Five links, non-white topbar and no assistant/research link overlap at the initial scroll position in all three. Computed font stack and loaded faces include Plus Jakarta Sans and Pretendard Variable. Reduced-motion panel duration 0.00001s.
- Verified login, dashboard, mobile drawer → settings, chart refresh, symbol and interval changes with fixtures, search/escape and navigation to backtest, AI Desk quick link. See report.json. Not a full-platform acceptance or pixel identity claim. Reference differences: real product stage badges, recent research rather than a last-backtest metric, existing chart tools instead of simulated EMA controls. No end-to-end live AI or populated owner-history test.

## Next exact action
Superseded by the V2-02–V2-08 continuation recorded below.

## Safety
No production deployment, push, Live activation, real orders, account mutations, or data cleanup. Never import standalone-demo calculations or balances.

## STEP V2-01-FIX-02 — logo proportions and authentication follow-up
- Replaced arbitrary glyph sizing with tightly bounded stacked mark/wordmark SVG tracing the supplied silhouette and reference proportions; login artwork is centered at a 195px max width. Shell uses the same geometry in horizontal lockup; compact mark and favicon share the path. Removed the legacy hue filter after browser inspection showed it shifted the new mint gradient yellow.
- First screenshot bundle was removed after the browser unexpectedly populated login fields. Replacement login captures were taken after explicitly clearing and blurring both fields. Do not use or redistribute the prior images.
- Auth tracing: source handler is `app/api/rextora/auth/login/route.ts`; `loginRateLimit.ts` has username-only persistent attempts (8 failures in a 15-minute window; lockout 15 minutes), no IP or in-memory limiter. It checks existing lock before password verification and does not extend an active lock on blocked requests. Expired lock reports unlocked; next failure resets a window older than 15 minutes. `verifyPassword` uses scrypt. Original runtime root `data/rextora`; user store has two existing rows, no active lock, one disabled account. No usernames or hashes logged. Original lock file unmodified. Correction (FIX-03): the earlier restore was temporary; see below. The intended runtime is `npm run start` from repository cwd, normal Next environment and original checkout storage; prior temporary process used isolated `/tmp/rex-prod.WRN9ysF7/data`. Current login GET is 200 and dashboard GET redirects to login.
- No owner credential was available, and no actual credential POST was made. Consequently actual-account successful login and precise reported 429 source cannot be verified; the supplied screen reflects an earlier lock response, while current original store is not locked. Password and rate-limit protections retained. User confirmation still required.
- Focused auth/shell tests: 61/61; TypeScript, ESLint, build (116 routes), diff check pass. Dashboard logo screenshot is the final-build isolated E2E screenshot, not owner account data.
- Evidence: `/Users/macdoong/Downloads/Rextora-V2-01/login-desktop.png`, `login-mobile.png`, `dashboard-logo-isolated.png`.

## STEP V2-01-FIX-03 — owner login verified; visual approval pending
- Supersedes previous final runtime claims. Port 3000 was still owned by PID 35652, parent 35651 (temporary QA launcher), cwd /private/tmp/rex-prod.WRN9ysF7. Its separate data store lacked the target user and had 2 failures without current lock. The previous run restarted that harness after restoring the checkout. It cannot authenticate the owner. No historical HTTP status inferred from a screenshot.
- Stopped only that launcher. The optional dev webpack check hit node:crypto (HTTP 500). Final npm run start on loopback: PID 37167, cwd /Users/macdoong/Documents/Rextora, production, .env.local, default data/rextora; build djPW9AyHesG6asRq4yGVs. Existing target active, scrypt format valid, no target lock, zero valid sessions at baseline. No changes to account, password, lock, or auth rules. Only /icon.svg added as a public asset. Temporary local response diagnostics omit bodies, values and query strings.
- Actual logo-only source: 412×388. Traced symbol and letters into public/brand/rextora-v2.svg. scripts/build-rextora-brand.mjs derives shell, mobile, social preview, app icons and favicon from that file. No font dependency. After translation to source coordinates, green >100 mask IoU: 99.59% symbol, 97.23% wordmark. Login gaps 14/12 px. At 1440×900 and 390×844, visible center offsets vs card (symbol/wordmark): −1/0 and −0.5/0 px. Captures: /Users/macdoong/Downloads/Rextora-V2-01-FIX-03/{reference,brand-1440,brand-390,login-1440,login-390}.png.
- 29/29 focused Vitest tests, scoped ESLint, tsc --noEmit --incremental false, production build and diff check passed. Owner reported successful login. Original target active sessions 0 → 1 at 2026-12-15 00:54:16 KST, no lock. Same local production PID 37167. Owner browser /dashboard showed strategy records and activity. GET /api/rextora/strategies and /api/rextora/trading/dashboard both 200; initial POST status not retained in available log. Captured owner-sidebar.jpg and owner-header.jpg in FIX-03 evidence folder without account details. No fixture substitution. No V2-02, deployment, orders or Live activation.

## STEP V2-02–V2-08 — production integration continuation (2026-12-15 KST)

**Status: PARTIAL / implementation and focused verification completed; owner visual acceptance is still pending.** This section supersedes the older pending labels for waves 2–8. It does not claim every route or interaction is pixel-approved.

### Implemented in this continuation

- **V2-02 AI Desk / Strategy Search:** scoped dark V2 surfaces and status colors; Strategy Search progress reads existing persisted events, not a fabricated timer. Existing search, pause, resume and cancellation behavior remains canonical.
- **V2-03 Backtest / Builder:** added scoped layout and contrast styles to the existing `BacktestReviewWorkbench` and `StrategyBuilderPanel`; did not replace the canonical engine, strategy catalog, builder state, or save flow. Populated chart data was used only as an isolated UI fixture, not copied into product data.
- **V2-04 Results / strategy library:** retained the existing Results and strategy-management paths and aligned their presentation with the V2 dark tokens. Existing archive, restore, review and promotion gates were not changed.
- **V2-05 Paper / Live / settings:** retained existing APIs, validation, account/session state and fail-closed behavior; aligned legacy form, table, status and panel surfaces with V2 tokens. No session was started and no Live configuration was changed.
- **V2-06 Arena:** the approved Arena UI, chart, observation gauge, effects and controls were preserved. No Paper or Live session was started.
- **V2-07 onboarding:** first-run experience level, research objective, progress, dismissal and completion are stored per authenticated user in the existing first-run store. Reopen remains available; no account credential source, demo session, AI call, strategy run or order was added.
- **V2-08 integration:** applied common V2 tokens and scoped legacy-route styling without changing financial state or engines. Fixed the observed Builder shell label/selection defect: `/strategies` now displays “전략 빌더” and does not select “시스템 설정”. Screenshot testing now waits for route loading to finish and recognizes Arena's dedicated header and existing canonical redirects.

### Route-level inventory

`Captured` means an authenticated isolated browser fixture rendered at the listed viewport. It does not mean a workflow was executed or owner/production data was shown. `Redirect` means a legacy path resolved to the existing canonical screen. Existing APIs and engines remain the source of trading/research behavior; no prototype calculations or balances were imported.

| Route | Existing behavior / mapping | This pass | Isolated browser evidence | Remaining scope |
|---|---|---|---|---|
| `/` | Redirects to `/ai-desk` | AI Desk view | Redirect captured at `/ai-desk` | No landing redesign |
| `/admin` | Role-protected account console | Dark surfaces | 1440×900 | No mutation |
| `/ai-candidates` | Candidate ranking | Shared dark tokens | 1440×900 | No promotion |
| `/ai-desk` | Existing Agent panel/approvals | V2 dark work area; stored events | 1440×900, 390×844 | No provider/action call |
| `/ai-reports` | Redirects to `/results` | Results view | Redirect captured | No report detail opened |
| `/alerts` | Alert settings | Shared dark forms | 1440×900 | No save |
| `/alerts/history` | Redirects to `/alerts` | Alert settings/history view | Redirect captured at `/alerts` | No alert mutation |
| `/alerts/rules` | Redirects to `/alerts` | Alert settings/rules view | Redirect captured at `/alerts` | No rule mutation |
| `/backtest` | Canonical Backtest workbench | Scoped layout/contrast module | 1440×900, 390×844; separate populated fixture | No product backtest run |
| `/backtests` | Redirects to `/dashboard` | Dashboard view | Redirect captured at `/dashboard` | No separate Backtests page |
| `/cost-analysis` | Cost analysis | Dark token alignment | 1440×900 | No account fee verification |
| `/dashboard` | Existing dashboard/chart | V2-01 workspace retained | 1440×900, 390×844 | Fixture has no owner data |
| `/learning-log` | Existing analysis view | Shared dark shell | 1440×900 | Legacy view remains |
| `/live-trading` | Live readiness gates | Dark token alignment; gates unchanged | 1440×900, 390×844 | No Live activation/mutation |
| `/login` | Authenticated fixture redirects to `/ai-desk` | Existing authentication unchanged | Redirect captured; unauthenticated login screenshots are in prior FIX-03 evidence | No credential submitted here |
| `/market-watch` | Redirects to `/strategy-search` | Search view | Redirect captured | No separate screen |
| `/paper-trading` | Existing Paper workflow | Dark token alignment; engine unchanged | 1440×900, 390×844 | No session started |
| `/results` | Results/candidate library | Dark panels/table/status | 1440×900, 390×844 | No promotion/archive action |
| `/risk` | Existing risk view | Dark risk/status surfaces | 1440×900 | No limit changed |
| `/scalp-arena` | Existing `ArenaV2App` | Preserved, not redesigned | 1440×900, 390×844 | Emulation only |
| `/settings` | Existing settings views | Dark forms/segmented controls | 1440×900, 390×844 | No setting saved |
| `/strategies` | Library alias → `/strategy-search` | Canonical search view | Redirect captured | No separate library screen |
| `/strategies?expert=1` | Existing nine-step builder | Scoped module + shell label fix | 1440×900, 390×844 | No strategy saved |
| `/strategies/[id]` | Existing strategy detail | No route-specific change | Empty/missing fixture ID captured at 1440×900 | Populated detail state pending |
| `/strategies/discovery` | Redirects through `/market-watch` to `/strategy-search` | Search view | Redirect captured at `/strategy-search` | No separate discovery screen |
| `/strategies/ranking` | Redirects to `/ai-candidates` | Ranking view | Redirect captured at `/ai-candidates` | No ranking mutation |
| `/strategy-performance` | Redirects to `/results` | Results view | Redirect captured | No separate screen |
| `/strategy-search` | Existing workbench | V2 dark work area; persisted events | 1440×900, 390×844 | No job launched |
| `/strategy-search/advanced` | Redirects to `/strategy-search#ss-section-engine` | Search view | Redirect captured at `/strategy-search` | No separate advanced page |
| `/strategy-search/compare` | Existing comparison view | Shared search tokens | Captured 1440×900; empty because no completed jobs | Populated comparison pending |
| `/strategy-search/report` | Existing print/report view | Shared search tokens | Captured 1440×900; empty/error state because no saved report | Populated report pending |
| `/system-status` | Redirects to `/settings#system` | Settings view | Redirect captured | No diagnostics mutation |
| `/system/api-status` | Redirects to `/settings#system` | Settings view | Redirect captured | No connection test submitted |
| `/trades` | Redirects to `/paper-trading` | Paper view | Redirect captured | Trade details not opened |
| `/trading` | Redirects to `/paper-trading` | Paper view | Redirect captured at `/paper-trading` | No separate legacy trading page |
| `/trading/bot` | Redirects through `/trading` to `/paper-trading` | Paper view | Redirect captured at `/paper-trading` | No bot action |
| `/trading/orders` | Redirects through `/trading` to `/paper-trading` | Paper view | Redirect captured at `/paper-trading` | No order action |

### Verification and evidence

- Focused Vitest: shared theme/navigation **13/13**; V2 presentation/onboarding/search **110/110**; V2-02 search visual **47/47**; V2-03 Backtest/Builder **137/137**; V2-07 onboarding **5/5**. Not a full-project test run.
- Scoped ESLint passed on changed TS/TSX and E2E files. `npx tsc --noEmit --incremental false` passed. `git diff --check` and `git diff --cached --check` passed. Final `npm run build` passed; app build emitted 117 routes.
- Final Playwright acceptance: **1 spec passed**, 49 viewport screenshots across all 36 distinct page route paths plus 2 query states, resolving to 20 canonical destinations. Desktop 1440×900; core routes 390×844; CSS pixels, DPR 1. `metadata.json` records requested/resolved path, viewport, dimensions, DPR, fixture source and heading.
- Evidence: `test-results/v2-through-08-visual-acceptance/` (screenshots and `metadata.json`). Additional V2-03 review: `/Users/macdoong/Downloads/Rextora-V2-03/` (Backtest/Builder desktop and mobile, plus isolated populated Backtest screenshots). The approved reference package was visually compared; synthetic metrics, fills and AI output were not transplanted.
- Screenshots use a temporary isolated CEO fixture/data root, not the owner account. Browser egress to Binance/AI provider hosts was blocked; server-side read-only market routes may still render. No exchange order, Live activation, session start, settings save, paid AI action or production mutation was invoked.
- The first screenshot attempt showed Next loading branding rather than settled pages. The test was corrected to await the loading fallback, check canonical destinations, and verify onboarding/Arena content. Final rerun passed. Captures are viewport screenshots, not full-page screenshots; some requested paths intentionally share canonical destinations.
- The owner reported successful login before this task. The normal local production process on port 3000 (PID 37167) remained running and untouched; unauthenticated `/dashboard` returns its expected login redirect.
- **Remaining visual acceptance:** all 36 page route paths were visited, including redirects and empty states, but deeper states (saved/failed AI work, populated result details, Live connected state, etc.) were not exercised. Synthetic Backtest fixtures are UI evidence only. No physical device test was performed. Owner screenshot review remains the final gate.

## Next exact action
+## STEP V2 최종 제품 개선 이어가기 · 2026-12-15

소유자가 이전 개선을 승인하지 않아, 단순 로고 로더 숨김 및 글자 크기 조정만 반복하지 않고 실제 탐색·데이터 수명주기와 폼 상태를 추적했다. 아래는 후속 결과이며 제품 전체 시각 승인을 의미하지 않는다.

### 탐색 원인과 수정

- 루트 인증은 AppShellGate에서 유지된다. 비 Arena 메뉴 이동은 동일 GlobalShell 아래의 Next 클라이언트 라우팅이다. 이전 단축 실험에서도 전체 문서 재로드가 0회였으므로 이를 개선 성과로 주장하지 않는다.
- 각 페이지의 mount-effect가 페이지를 벗어났다 돌아올 때 재호출되어 데이터 재초기화가 발생했다. 대시보드의 종목/시간 간격은 사용자별 셸 상태로 보존한다. 캔들과 계좌 데이터 자체는 사용자별 최신 조회 정책을 유지한다.
- 기존 requestCache는 URL만 키로 사용해 교차 계정의 사용자 응답이 섞일 여지가 있었다. 인증 사용자 ID를 캐시 범위에 포함하고 계정 변경 시 이전 범위를 제거한다. 전략 목록 2~5초, 탐색 목록 2초만 사용자 범위에서 재사용한다. Paper 활성 상태, Live/계좌/포지션/주문 및 위험 정보는 캐시하지 않는다.
- 결과 화면의 전략 및 탐색 이력만 캐시하며, Paper 활성 세션과 선택된 탐색 작업 상세는 직접 최신 조회한다. 수정을 마치면 사용자 캐시를 무효화하고 권위 서버에서 다시 읽는다.
- 전략 탐색 임시 초안은 사용자 ID별 sessionStorage로 분리한다. 인증 ID가 없는 상태는 기존 범위 없는 키를 읽지 않는다. 빌더 임시 초안은 사용자별 보존하고 해당 전략이 계속 존재할 때만 복원하며 저장 시 자기 초안만 지운다.
- AI Desk 모바일 이력은 열었을 때 조회한다. Live 실패는 오류와 재시도 버튼을 표시한다. 일반 페이지 오류를 숨기지 않는다.

### 실제 탐색 성능 측정

5회 반복 시퀀스 40개 화면 전환, 1440×900 격리 로그인 브라우저. 클릭 시작부터 주제목 표시까지 중앙값 31ms, p95 40ms였다. 데이터 전체 수신 완료 시간이 아니다. 전체 문서 재로드 0, 전체 경로 로더 표시 0, 같은 전환 구간에서 동일 URL 중복 0, 총 API 요청 220, 워밍 사이클 요청 163. 요청 감소 목표는 미충족이며 종전 30회 단축 탐색과는 서로 다른 시퀀스라 전후 요청량을 직접 비교하지 않는다. 실제 수치는 navigation-benchmark.json 참조.

### 승인 HTML / 이전 / 이후 화면

참조 패키지 1440 캡처와 실제 앱 1440×900 캡처를 나란히 비교한다. HTML은 정적 시뮬레이션이고 앱 캡처는 격리 사용자 데이터다.

| 화면 | 승인 HTML | 기존 실제 화면 | 이번 실제 화면 |
|---|---|---|---|
| 대시보드 | [home](/tmp/rextora-v2-ref.OaIdMe/REXTORA_V2/검증/1440/home.png) | [이전](/Users/macdoong/Documents/Rextora/test-results/v2-through-08-visual-acceptance/dashboard-1440x900.png) | [이후](/Users/macdoong/Documents/Rextora/test-results/v2-final-polish/dashboard-1440x900.png) |
| AI Desk | [ai](/tmp/rextora-v2-ref.OaIdMe/REXTORA_V2/검증/1440/ai.png) | [이전](/Users/macdoong/Documents/Rextora/test-results/v2-through-08-visual-acceptance/ai-desk-1440x900.png) | [이후](/Users/macdoong/Documents/Rextora/test-results/v2-final-polish/ai-desk-1440x900.png) |
| 탐색 | [running](/tmp/rextora-v2-ref.OaIdMe/REXTORA_V2/검증/1440/running.png) | [이전](/Users/macdoong/Documents/Rextora/test-results/v2-through-08-visual-acceptance/strategy-search-1440x900.png) | [이후](/Users/macdoong/Documents/Rextora/test-results/v2-final-polish/strategy-search-1440x900.png) |
| 백테스트 | [back](/tmp/rextora-v2-ref.OaIdMe/REXTORA_V2/검증/1440/back.png) | [이전](/Users/macdoong/Documents/Rextora/test-results/v2-through-08-visual-acceptance/backtest-1440x900.png) | [이후](/Users/macdoong/Documents/Rextora/test-results/v2-final-polish/backtest-1440x900.png) |
| 빌더 | [builder](/tmp/rextora-v2-ref.OaIdMe/REXTORA_V2/검증/1440/builder.png) | [이전](/Users/macdoong/Documents/Rextora/test-results/v2-through-08-visual-acceptance/strategy-builder-1440x900.png) | [이후](/Users/macdoong/Documents/Rextora/test-results/v2-final-polish/strategy-builder-1440x900.png) |
| 결과 | [results](/tmp/rextora-v2-ref.OaIdMe/REXTORA_V2/검증/1440/results.png) | [이전](/Users/macdoong/Documents/Rextora/test-results/v2-through-08-visual-acceptance/results-1440x900.png) | [이후](/Users/macdoong/Documents/Rextora/test-results/v2-final-polish/results-1440x900.png) |
| Paper | [paper](/tmp/rextora-v2-ref.OaIdMe/REXTORA_V2/검증/1440/paper.png) | [이전](/Users/macdoong/Documents/Rextora/test-results/v2-through-08-visual-acceptance/paper-1440x900.png) | [이후](/Users/macdoong/Documents/Rextora/test-results/v2-final-polish/paper-1440x900.png) |
| Live | [live](/tmp/rextora-v2-ref.OaIdMe/REXTORA_V2/검증/1440/live.png) | [이전](/Users/macdoong/Documents/Rextora/test-results/v2-through-08-visual-acceptance/live-1440x900.png) | [이후](/Users/macdoong/Documents/Rextora/test-results/v2-final-polish/live-1440x900.png) |
| Arena | [arena](/tmp/rextora-v2-ref.OaIdMe/REXTORA_V2/검증/1440/arena.png) | [이전](/Users/macdoong/Documents/Rextora/test-results/v2-final-polish/arena-390x844.png) | [이후](/Users/macdoong/Documents/Rextora/test-results/v2-final-polish/arena-fixed-390.png) |
| Settings | [settings](/tmp/rextora-v2-ref.OaIdMe/REXTORA_V2/검증/1440/settings.png) | [이전](/Users/macdoong/Documents/Rextora/test-results/v2-through-08-visual-acceptance/settings-1440x900.png) | [이후](/Users/macdoong/Documents/Rextora/test-results/v2-final-polish/settings-1440x900.png) |

- 브라우저에서 불러온 글꼴은 Pretendard Variable과 Plus Jakarta Sans, 주요 제목 computed size는 29.28~32px다. 일부 기술 레이블은 작게 유지되며 전 구역 가독성 승인은 아니다.
- 실제 구현: 온보딩 4단계 흐름과 기존 상세 안내, 모바일 AI 대화 접기, 사용자별 미저장 초안, 결과 쿼리 탭 복구, 빌더/백테스트 선택 상태, Arena 대기 헤더 정렬, 시세 선택 보존, Live 오류 재시도. 기존 Arena 효과와 reduced-motion 동작은 유지했고 전체 앱의 새 상시 애니메이션은 추가하지 않았다.
- 전체 36개 실제 page 경로와 쿼리 상태 캡처. 기능 동작은 별도 Playwright 검사에서만 확인; 빈 결과와 미연결 계좌는 실제 기능 통과가 아니다.

### 안전 및 검증

- 집중 테스트 10개 파일 165개 통과. ESLint, TypeScript, production build 통과. 실제 계정/시장 조회와 결제형 AI 호출을 하지 않았다.
- judgment.ts 해시는 3f9e28d5e2bc7b909e7180b536059950725973b0fd19d3d4baa43a126eeb6b5e 유지. 로고와 거래 엔진 미변경. 기존 사용자 데이터 유지.
- 마지막으로 사용자 시각 승인 대기. 저장 백테스트 전체 재열기, 탐색 후보 비교·복원, 실계정 데이터, 실물 기기, 모든 중첩 대화상자는 미검증. 모든 메뉴를 상용 완성형으로 재구축했다고 보고하지 않는다.
- 최신 로컬 프로덕션 프로세스 포트 3000, 원본 저장 경로 data/rextora. 로그인 HTTP 200 및 비인증 대시보드 307 확인. Build ID와 최종 browser result는 아래 follow-up에서 추가한다.

## 2026-12-15 · Final product polish — 부분 검증

기준: 기존 V2 작업 트리와 로컬 프로덕션 빌드 bZ9Gsw3UkOwn3aPsy4xUr. 압축 해제된 REXTORA_FINAL_PRODUCT_SIMULATION_V2.html의 시작 메뉴와 화면 자료를 참고했다. 별도 가입·결제·가상 실적은 이식하지 않았다. [Linear](https://linear.app/)의 워크스페이스 탐색과 [QuantConnect](https://www.quantconnect.com/)의 연구 흐름은 보조 참고이며, 외부 계정 내 화면을 검증한 것이 아니다.

### 화면별 전후 비교

최종 빌드 8bbfolRD8A-Zc1L_TZR28: production build, TypeScript, scoped ESLint, diff 검사 통과. Arena 390px에서 첫 교정 후에도 grid-column:2 / grid-row:1이 암시적 열을 생성해 글자가 겹쳤다. 대기 상태만 2행 1열로 지정하고 실제 브랜드 글자와 모드 영역을 비교했다. 최종 Playwright 조작 3/3 (14.1초), 별도 CSS 주입 없이 Arena 4개 크기 및 설정 화면 재캡처. 기존 데이터 루트 data/rextora 확인. PID 68167 프로젝트 cwd, localhost:3000 로그인 응답 200에 빌드 ID 일치, 비인증 dashboard 307. 서버 기동 직후에는 응답 지연이 관찰됐다.

이전 열은 기존 V2-02~08 브라우저 자료, 이후 열은 이번 격리된 인증 브라우저 자료다. 실제 사용자 거래 데이터가 아니다. 링크는 로컬 파일이며 동적인 화면은 시세나 로딩 시점이 다를 수 있다.

| 메뉴 | 이전 | 이후 | 변경점 |
|---|---|---|---|
| dashboard | [이전](../test-results/v2-through-08-visual-acceptance/dashboard-390x844.png) | [이후](../test-results/v2-final-polish/dashboard-390x844.png) | 시세 갱신 중 차트 유지 · 종목/봉 선택 유지 |
| onboarding | [이전](../test-results/v2-through-08-visual-acceptance/onboarding-390x844.png) | [이후](../test-results/v2-final-polish/onboarding-390x844.png) | 시작 경로 3개 · 사용자별 진행 · 설정 재진입 |
| ai-desk | [이전](../test-results/v2-through-08-visual-acceptance/ai-desk-390x844.png) | [이후](../test-results/v2-final-polish/ai-desk-390x844.png) | 모바일 기록 기본 접기 및 지연 조회 · 한글 입력 보호 |
| strategy-search | [이전](../test-results/v2-through-08-visual-acceptance/strategy-search-390x844.png) | [이후](../test-results/v2-final-polish/strategy-search-390x844.png) | 등록 경로 수정 · 선택 상태 표시 |
| results | [이전](../test-results/v2-through-08-visual-acceptance/results-390x844.png) | [이후](../test-results/v2-final-polish/results-390x844.png) | 탭 URL 복원 · 빈 결과에서 다음 행동 연결 |
| backtest | [이전](../test-results/v2-through-08-visual-acceptance/backtest-390x844.png) | [이후](../test-results/v2-final-polish/backtest-390x844.png) | 전략/실행 검색 · 선택 항목 유지 |
| strategy-builder | [이전](../test-results/v2-through-08-visual-acceptance/strategy-builder-390x844.png) | [이후](../test-results/v2-final-polish/strategy-builder-390x844.png) | 단계 이동 시 선택 탭 위치 보정 |
| paper | [이전](../test-results/v2-through-08-visual-acceptance/paper-390x844.png) | [이후](../test-results/v2-final-polish/paper-390x844.png) | 보조 문구와 지표 서체 조정 |
| live | [이전](../test-results/v2-through-08-visual-acceptance/live-390x844.png) | [이후](../test-results/v2-final-polish/live-390x844.png) | 조회 실패 및 재시도 · 오래된 응답 무시 |
| settings | [이전](../test-results/v2-through-08-visual-acceptance/settings-390x844.png) | [이후](../test-results/v2-final-polish/settings-390x844.png) | 도움말 연결 · 레이블 조정 |
| arena | [이전](../test-results/v2-through-08-visual-acceptance/arena-390x844.png) | [이후](../test-results/v2-final-polish/arena-fixed-390.png) | 대기 화면 헤더 겹침 및 설정 진입 수정 |

[이전 메타데이터](../test-results/v2-through-08-visual-acceptance/metadata.json) · [이번 화면별 메타데이터](../test-results/v2-final-polish/metadata.json) · [Arena 설정](../test-results/v2-final-polish/arena-settings.png)

기존 경로 목록의 36개 page.tsx 및 쿼리 3개, 최종 URL 21개(쿼리 포함). 격리된 1440×900 전체, 주요 11개 화면은 추가로 1920×1080, 768×1024, 390×844. 72장에 document 가로 초과 0, pageerror 0. /scalp-arena-v2는 별도의 리디렉션 핸들러. 캡처만으로 기능 통과로 간주하지 않는다. Arena는 이 측정에서 390px 헤더 내부 겹침 발견. 이후 수정본은 arena-fixed-*.png로 별도 검증하며 기존 metadata.json의 arena-* 원본은 진단용이다.

### 구현 및 확인

- 전역: Pretendard Variable과 Plus Jakarta Sans 로드 확인. 1440px에서 주요 제목 29.28~31px. 표·금융 숫자 정렬, 보조 문구, 포커스, 모션 축소 대응. 로고 SVG 3종과 judgment.ts, liveExecutionEngine.ts SHA-256 시작/종료 일치.
- 메뉴: 기존 Link와 지속되는 셸은 유지. 인증 후 라우트 로딩 전체 로고를 작은 상태 문구로 교체. 키보드 검색, 무결과, Enter 이동, ETH/1h 재방문 보존 확인. 선택값만 사용자별 셸 메모리에 보관하며 가격과 계좌는 재조회한다.
- 격리 Chromium 결과→전략 검색→대시보드 2회. 클릭 시작~제목 표시(데이터 완료 아님), 이후 600ms까지 API 요청 집계. 이전 첫 회 346/824/35ms, 반복 31/24/32ms. 첫 통합 수정 후 355/832/32ms, 반복 25/30/39ms. 문서 로드 0→0, 로고 삽입 감지 2→0, API 30→30. 검색 목록 동일 경로가 매회 두 번 관찰됐지만 query·본문 동일성은 미검증. 캔들은 5종목별 요청. 속도나 중복 요청 감소 입증 안 됨.
- 기능 조작: 설정→시작 안내→Esc, AI 모바일 기록 열기, Live 상태 503 및 복구, 빌더 단계 전환, 결과 보관함 탭 새로고침, 백테스트 필터 입력, Arena 세션 전 설정·효과 탭·복귀. UI 저장·주문은 실행하지 않음. 백테스트는 격리된 단위 테스트에서 저장 전략 재조회 및 기존 runConfiguredBacktest 실행. 브라우저에서 전체 저장 결과 재열기는 미검증.
- 집중 Vitest: 공통 39/39, AI·연구 54/54, 빌더·백테스트 133/133, 안내 5/5, Arena 설정 11/11. 작업별 결과이며 고유 테스트 합계가 아님.
- 남은 검수: 인증된 소유자 실제 기록, 다양한 실패/유료 AI 응답, 저장 결과·거래 상세, 후보 비교/복원·강건성 검증, 계정 연결 및 실전 상태, Arena 보유·청산 효과, 실제 기기, 모든 중첩 대화상자와 권한별 조작은 미검증. 기존 화면 인벤토리의 제한 유지. 원본 계정과 인증 경로 유지. 배포·푸시·실주문·Live 활성화 없음.

### 최종 로컬 런타임 확인 · 2026-12-15

- `npm run build` 산출물 ID: `7eYJhT4N8EubIYqVq-_XC`. 포트 3000의 `next-server` PID 70762는 프로젝트 디렉터리에서 실행 중이며 시작 시각(10:01)은 빌드 산출물 시각(10:00) 이후다. `/login`은 HTTP 200, 비인증 `/dashboard`는 인증 리디렉션 HTTP 307을 반환한다.
- 앱은 원래 프로젝트 `/Users/macdoong/Documents/Rextora`의 `data/rextora` 저장소 경로를 사용한다. 격리 UI 테스트 서버/테스트 계정은 실제 포트 3000 서버와 분리되어 있고, 테스트가 소유자 데이터를 쓰지 않았다.
- 마지막 Playwright 실행 요약은 `test-results/.last-run.json`에서 `passed`; 갤러리 메타데이터와 탐색 측정 파일은 `test-results/v2-final-polish/`에 있다. 탐색 중앙값 31ms, p95 40ms는 클릭부터 제목 렌더까지의 값이지 API 전체 완료 시간은 아니다. 요청 감소는 입증되지 않았다.
- 타입 검사, scoped ESLint, 프로덕션 빌드, staged/unstaged diff whitespace 검사가 통과했다. 포트 3000은 계속 실행 중이다.
- 전체 UX와 기능 완성에 대한 최종 승인 상태는 여전히 **소유자 확인 대기**다. 격리 화면, 비활성/빈 상태, 부분 기능 조작을 실사용 계정의 완전한 검증으로 간주하지 않는다.
- 실제 인증된 로컬 앱에서 대시보드로 이동 직후에는 요약 카드가 `조회 중`으로 보였지만, 같은 화면에서 데이터 로딩이 끝난 뒤 BTCUSDT 차트·관심 종목 시세·연구 기록·운영 상태가 렌더되는 것을 브라우저로 확인했다. 기존 갤러리 캡처는 제목 후 350ms에 촬영하므로 이 비동기 영역의 최종 상태를 증명하지 않는다. 실제 소유자 브라우저 화면은 별도 파일로 저장하지 않았고, 갤러리 이미지는 격리 fixture 자료로만 취급한다.

## STEP V3 최종 제품 점검 · 실제 내비게이션 재방문 복구 · 2026-12-15

### 실제 앱 변경

- 실제 앱의 페이지 전환은 이미 Next client navigation이었고 전체 문서 이동은 기존 0회였다. 반복 이동 시 페이지 mount 효과가 데이터 요청을 다시 시작하고, Arena 전용 shell을 나갔다 돌아오면 전역 `MarketSelectionProvider`가 재생성되는 것이 문제였다. V3 새 디자인은 적용하지 않았다.
- Sidebar 및 LifecycleNavigation 링크에 전체 경로 prefetch를 명시했다. `requestCache`는 사용자 ID 범위, 짧은 TTL, 안전한 읽기 경로 allowlist, stale snapshot 표기와 대상 키 무효화를 지원한다. 전략·연구 이력·공개 캔들, 저장된 과거 백테스트 표시만 가능하다. 잔액, 포지션, 주문, 활성 세션, 권한, 위험/승인 등 권위 상태는 0-TTL 최신 조회를 유지한다.
- ETH/1h 대시보드 보기 상태는 사용자별 sessionStorage에 저장해 Arena shell 왕복 후 복원한다. 시세 데이터는 저장하지 않고 새로 요청한다. `AuthSessionProvider`의 계정 변경/로그아웃 캐시 제거 정책은 유지한다. 저장 초안, 사용자 계정, 재무 데이터는 캐시 키/시안에 넣지 않았다.
- 숨겨진 탭에서는 대시보드 반복 조회를 건너뛰고 다시 보일 때 갱신한다. 결과 수정 후 영향받는 읽기 경로만 무효화한다. 저장된 Research/Backtest 스냅샷은 stale임을 표시하고 재검증 실패 시 사용자가 최신 값으로 오인하지 않도록 한다.

### 5회 반복 성능 검증

- `tests/e2e/v2-navigation-benchmark.spec.ts`: 격리 CEO fixture/임시 데이터 루트에서 11개 실제 경로·탭을 5회 반복, 55개 이동. 44개 warm revisit의 의미 있는 콘텐츠 준비 중앙값 50ms, p95 104ms. 전체 문서 reload 0회, 전환별 동일 API method+URL 중복 0건, 상태 복원(ETH/1h 및 탐색 초안) 통과.
- 재방문 로더 0/44회. 최초 이동에는 4/11 경로에서 짧은 로더 노출(총 1,216ms)이 있어 cold load까지 제거했다고 보고하지 않는다.
- 264 API 요청(4.8/이동). 종전 benchmark는 8개 상태를 5회, 40개 이동으로만 재고 220 요청(5.5/이동), warm 제목 렌더 31ms/40ms를 기록했으나 의미 있는 화면 준비가 아닌 제목만 측정했고 로더 관찰도 약했다. 경로 집합과 계측 기준이 서로 달라 이번 수치로 요청·속도 개선의 직접 인과를 주장하지 않는다. 원시 측정: `test-results/v2-navigation-repair/navigation-benchmark.json`.
- 격리 fixture 1440×900 화면 캡처는 `test-results/v2-navigation-repair/desktop/`에 저장했다. 이는 소유자 거래 데이터나 실계정 기능 검증이 아니다.

### 독립형 V3 인터랙션 시안

- `/Users/macdoong/Downloads/REXTORA_V3/`에 오프라인 HTML, 실제 앱 기능 매핑, 단계별 통합 계획, 검증 보고서 및 screenshots를 만들었다. 프로토타입은 37개 route key를 전환하며 connect-src를 차단하고, 데모 수치·주문·AI·시장 동작을 실제 기능으로 표시하지 않는다.
- Chromium에서 1920×1080, 1440×900, 768×1024, 390×844 CSS viewport를 확인했다. 모두 가로 overflow와 page error는 0이다. 768px 상단/열 배치 과밀을 발견해 컴팩트 내비게이션과 단일 열로 조정 후 최종 캡처했다. 수정 전/후는 `screenshots/diagnostics/before-tablet-layout-768x1024.png` 및 `screenshots/final-dashboard-768x1024.png`다. 추가 동작 검증에서 빌더 조건 1→2, 차트 줌 76→64→76 SVG candle, 비용 시나리오 및 검색 결과 변경, Arena preview-only 안내를 확인했다. 물리 기기 승인은 아니다.
- 실제 프로덕션 V3 통합은 승인 대기다. HTML의 시안 동작은 운영 앱 기능이 아니다.

### 검증 및 로컬 런타임

- 집중 Vitest 3개 파일 25/25; 5회 Playwright benchmark 1/1; scoped ESLint, `npx tsc --noEmit --incremental false`, `npm run build`, `git diff --check`, `git diff --cached --check` 통과.
- 최종 빌드 후 포트 3000 서버를 프로젝트의 원래 런타임 명령과 설정으로 재시작했다. `http://localhost:3000/login` 200, 비인증 `/dashboard` 307(정상 인증 리디렉션), `/healthz` 200. 프로젝트 CWD와 `data/rextora` 저장 경로 유지. 실제 소유자 로그인/비밀번호는 재검증하거나 변경하지 않았다.
- 전체 화면·외부 AI·실계정·실거래·실기기 성능 검증은 미수행. 배포/푸시/Live 활성화/주문 없음. 최종 V3 시각 승인 소유자 확인 대기.
- 상세 증거: `/Users/macdoong/Downloads/REXTORA_V3/REXTORA_V3_VERIFICATION_REPORT.md` 및 `/Users/macdoong/Downloads/REXTORA_V3/REXTORA_V3_PROTOTYPE_VERIFICATION.md`.

## 2026-12-15 · 승인 기준 V2 진입 + V5 앱 통합 (로컬, 부분 완료)

기준: Downloads/REXTORA_V2.zip 내 V2 HTML과 Downloads/REXTORA_V5의 V5 HTML·디자인 시스템·매핑. 독립 V2 HTML은 별도로 발견되지 않았다. 모델에서 제시한 잔고, 체결, 연구 및 AI 응답은 앱으로 가져오지 않았다.

| 단계 | 앱에 적용한 내용 | 확인 범위와 차이 |
|---|---|---|
| A/B | 공개 /, 캔버스 파동, Lab 4단계, 로그인 연결, 첫 안내 3경로와 기존 사용자별 가이드 | Lab 전환, 비인증 이동, 다음 안내 확인. 가입·가상 로그인 대신 기존 인증 유지. 안내 배경은 실제 대시보드 |
| C/D | 탐색 검색·연구 링크, 터미널 색/활자, 차트 위 AI 입력, 24봉 변동률 정렬, 거래량 토글, 보이는 동안 분 단위 시세 갱신 | 심볼·주기·거래량 조작 확인. 기존 차트 도구와 위험 표시 유지. 유료 AI 전송 미수행 |
| E/H | AI 대화와 보조 패널, 실행 중인 탐색의 설정/진행/근거, 라이브러리 표·정렬 | 대화·초안·결과 탭 복원 확인. 실제 후보 발견, 등록, 검증·취소 전체 흐름은 미확인 |
| F/G | 백테스트 개요 및 차트, 전략 편집 단계에서 차트와 속성 연결 | 격리 전략 저장 및 백테스트 실행·저장·재조회 확인. 입력·결과 유무에 따라 첫 화면은 시안과 다름 |
| I/J | Paper·Live 작업 헤더와 설정/기록/위험 링크, Arena 시세 카드·차트·HUD 표면 | 실제 거래 게이트·세션 준비 및 독립 Arena 헤더 유지. 실계정 미검증. 데스크톱 별도 제어열 유지 |
| K | 설정·위험·관리·알림 등 공통 테마 | 개별 설정 양식·하위 대화상자 전체를 V5로 재구성하거나 모두 조작한 것은 아님 |

비교: test-results/v5-integration/ 아래 ref-* (원본), comparison-* (왼쪽 원본/오른쪽 격리 앱), review-* (모음), metadata.json (초기 빌드). 36개 page 경로, 쿼리 포함 39개 경우, 리디렉션 후 20개 경로. 12개 화면은 1920×1080, 1440×900, 768×1024, 390×844. 75개 캡처에서 문서 가로 넘침과 pageerror 없음. 개별 요소 충돌 여부와 기능 통과를 의미하지 않음.

test-results/v2-navigation-repair/navigation-benchmark.json: 11개 메뉴 × 5회, 재방문 44회 중앙 56ms, p95 114ms, 차단 로더와 문서 재로드 0, 백테스트 중복 요청 2. 초기 캡처에서 대시보드 제목 32, 패널 19, 메뉴 15, 표와 폼 레이블 14, 보조 13px. 백테스트 31px 및 390px 격리 Arena 헤더 겹침 발견 후 수정.

최종 빌드 `ZGss8K1r1oMZwGnx9DUj6` (PID 17881, 원래 프로젝트에서 next start, 3000). / 및 /login 응답에 빌드 ID 일치, 비인증 /dashboard → /login?next=%2Fdashboard 307. /healthz 최초 5초 초과 후 재확인 200. 원래 data/rextora/auth-users.json 유지, 소유자 세션 재로그인 미수행. 3100 격리 인증으로만 변경성 테스트 실행.

Vitest 분할 실행 9, 25, 56, 200개 통과(중복 포함). Playwright 초기 4건 및 격리 Arena 1건 통과, 수정 후 5건 통과(동작 줄이기 2, 저장 근거 비교, 격리 Arena 헤더·차트, 안내 재진입·백테스트 제목). TypeScript, 수정 파일 ESLint, production build, diff 검사 통과. 최종 비교는 verified-review-*.jpg와 verified-*.png(왼쪽 원본, 오른쪽 앱). 수정한 두 화면만 최종 빌드에서 재촬영: arena-mixed-*, final-backtest-*. 다른 화면은 초기 통합 빌드의 캡처다. Arena는 격리된 가상 시세이며 실계정이 아니다. 로고·판단식·거래 엔진 변경, Live 활성화, 실주문, 커밋·푸시·배포 없음. 최종 시각 승인 보류.

## 2026-12-16 · STEP V5-INTEGRATION-02 복구 및 검증 (Codex → Antigravity 인계 완료)

- **인계 기준선**: Codex가 `v5-integration-02` 작업 중 `00:29`(`BUILD_ID=9q1MiJQ9t63SzGljvlNNn`, `test-results/v5-integration-02/` 76개 캡처·벤치마크)에서 중단된 워킹트리를 `git reset`/`restore` 없이 그대로 승계하여 검증·복구·보완했다.
- **재사용한 Codex 작업**: `EntryExperience.tsx`, `FirstRunOnboarding.tsx`, `firstRunStateStore.ts`, `WorkspaceOverview.tsx`, `workspace-v5.css`, `research-workspaces.css`, `paper-terminal.css`, `live-terminal.css`, `arena-terminal.css`, `app/ai-desk/page.tsx`, `app/backtest/page.tsx`, `app/cost-analysis/page.tsx`, `app/learning-log/page.tsx`, `AlertPanel.tsx`, `ArenaV2TradeView.tsx`, `ExpertStrategiesPage.tsx`.
- **Antigravity 수정 사항**:
  - Backtest 툴바 메타데이터 간격(`BacktestReviewWorkbench.module.css`), Strategy Builder `사용` 체크박스·파라미터 단열 배치·조건 레이블 14px(`StrategyBuilderPanel.tsx`, `StrategyBuilderPanel.module.css`), Strategy Search 좌측 설정 단열 배치(`research-workspaces.css`), 모바일 대시보드 AI 입력창 높이(`AgentInput.tsx`), 탐색 보고서 빈 상태 `<h1>`(`SearchJobPrintReport.tsx`), Arena `1440x900` 데스크톱 종료 버튼 뷰포트 수용(`arena-terminal.css`) 및 `360x568` 포커스 모드 차트 높이 보정(`arena-responsive.css`).
  - 내비게이션 회귀 수정: `app/strategies/page.tsx` 클라이언트 `useSearchParams()` 전환(`strategy-builder` 300ms 차단 로더 제거, `41ms`), `agentSessionSync.ts`/`AgentWorkspacePanel.tsx` 0-TTL 인플라이트 GET 중복 제거, `BacktestReviewWorkbench.tsx` 초기 settings/paper/session 재조회 분리(`duplicateApiRequestCount: 3 -> 0`), `Sidebar.tsx` `/settings` eager prefetch.
  - 빌드 환경 보완: `next.config.ts`에 `REXTORA_DISABLE_WEBPACK_CACHE=1` 옵트인 가드 추가(macOS TCC 상위 디렉터리 `/Users/macdoong/Documents` `FileSystemInfo._readFileHash` 대기 회피).
- **검증 결과 (빌드 `Z4hLDcUO0lGs25hVanaLQ`)**:
  - Vitest 12개 파일 184개 통과(수정 전 174 + `lifecycleNavigation` 10/10), `tsc --noEmit`, scoped ESLint, `git diff --check`, `npm run build` 통과.
  - Playwright 5개 스펙(8건) 중 7건 통과: `v2-navigation-benchmark.spec.ts`(재방문 중앙 `57ms`, P95 `347ms`, 문서 재로드 `0`, 중복 요청 `0`, 상태 복원 `true`, 차단 로더 `4/44` — `/settings`만 사이드바 900px 스크롤 아래 위치로 인해 Arena 복귀 직후 300ms 로더 발생), `v2-integration-visual-acceptance.spec.ts`(4/4, 76장, overflow 0, pageerror 0), `results-to-compare-persisted-evidence.spec.ts`, `strategy-builder-disabled-condition-backtest.spec.ts`. `scalp-arena-step32d-focused.spec.ts`는 `360x568`(`pane=182>=180`)·`390x616`(`234>=220`) 통과, `412x651`에서 `pane=244`로 기준 `250`에 6px 미달.
  - 비교 자료: `test-results/v5-integration-02/comparison-*-1440x900.png` 12종, `screen-inventory.md`, `typography-report.json`, `VERIFICATION_REPORT.md` 및 `/Users/macdoong/Downloads/REXTORA_V5_INTEGRATION_02.zip`.
- **런타임 및 보호 자산**: 포트 3000 `next start`(PID 30562, 원래 `data/rextora` 경로) 가동, `/` 200·`/login` 200·비인증 `/dashboard` 307·`/healthz` 200 및 빌드 ID(`Z4hLDcUO0lGs25hVanaLQ`) 일치. `judgment.ts`·`liveExecutionEngine.ts`·로고 SVG SHA-256 해시 유지. Live 활성화·실주문·커밋·푸시·외부 배포 없음.

## 2026-12-16 · 최종 기능 완결, UI/UX 보완 및 프로젝트 용량 정리 (실행 기준선 확정)

- **소유자 결정 반영**: 독립 HTML 시안(`V7` 등) 프로덕션 통합을 취소(`V7_INTEGRATION=CANCELED`)하고, 현재 가동 중인 Rextora Next.js 애플리케이션을 유일한 구현 기준선으로 확정했다.
- **스토리지 정리 (85G → 16G, 약 69G·볼륨 여유 70Gi 확보)**:
  - 삭제(비추적 산출물만 Canonical 절대경로 검증 후 제거): 과거 빌드 `.next-*` 173개(`~63G`), 비추적 `tmp/rextora-*`/`tmp/codex-master-run`/`tmp/regression`/`tmp/scalp-arena-review`, 비추적 `test-results/*` 임시 캡처·아카이브(`v5-integration`, `v5-integration.zip` 등), `guided-visual-audit-screenshots/`(`4.7M`), `live-qa-screenshots/`(`880K`), 기존 비대 `.next`(`3.8G` → 클린 재빌드 `23M`).
  - 보존(무손상): `data/rextora`(`14G`), `.validation/`(`118M`), `node_modules`(`561M`), `.git`(`343M`), `tmp/` 내 Git 추적 파일 5,389개, 보호 파일 SHA-256 일치(`judgment.ts`, `liveExecutionEngine.ts`, `rextora-v2*.svg`).
- **기능·내비게이션·UI/UX 수정**:
  - `app/api/rextora/settings/bootstrap/route.ts` 신규(인증 필수·`cached: false`) 및 `app/settings/page.tsx` 클라이언트 전환으로 설정 재방문 차단 로더 제거(`4/4 → 0/4`, `41~47ms`), 사용자 스코프 기반 권위 위험·거래소·Live 게이트 상태 즉시 재조회 및 실패 시 재시도 배너 제공.
  - `components/rextora/Sidebar.tsx`, `components/rextora/v3/shell.css`: `시스템 설정`/`운영자 관리`를 데스크톱 사이드바 하단(`.v3-shell-sidebar-pinned`)에 고정해 `1440x900` 무스크롤 노출, 데스크톱/모바일/드로어 인증 로고 → `/dashboard`, 도움말 링크 → `도움말 · 시작 가이드 다시 보기`(`/dashboard?firstRun=1`).
  - `components/rextora/firstRun/EntryExperience.tsx` 공개 로고 → `/`, `components/rextora/auth/AuthIdentity.tsx` 계정 영역에 `렉스토라 홈페이지`(`/`) `<Link>` 추가, `components/rextora/shell/AuthenticatedShell.tsx`에서 `/` 경로 시 `GlobalShell` 제외.
  - `app/scalp-arena/arena-responsive.css`: 단신 세로(`<=660px`) Focus 모드 여백/헤더/계좌 스트립 미세 조정으로 `412x651` 실제 차트 높이 `244px → 262–264px` (`>=250px` 기준 충족).
- **검증 결과 (빌드 `eo2pY_tXGTC5J-ZD25Gzy`, `.next` 23M)**:
  - Scoped ESLint(`--max-warnings=0`), `npx tsc --noEmit --incremental false`, `git diff --check`, Vitest 11개 파일(175/175) 통과.
  - Playwright 격리 E2E(포트 `3100`): `v2-navigation-benchmark.spec.ts` 통과(`19.1s`, warm 44회 중앙 `61ms`, P95 `818ms`, 문서 재로드 `0`, 중복 API `0`, 상태 복원 `true`, `/settings` 차단 로더 `0/4`; 단, `GlobalShell`과 분리된 Arena 셸 전환 `2~5:arena` `299~304ms` 4건 잔존), `results-to-compare-persisted-evidence.spec.ts`·`strategy-builder-disabled-condition-backtest.spec.ts`·`v2-integration-visual-acceptance.spec.ts`(4/4) 통과.
  - `scalp-arena-step32d-focused.spec.ts`: `idle/long/short` 3개 상태 모두 `360x568`(`198–202>=180`), `390x616`(`252–254>=220`), `412x651`(`262–264>=250`) 통과; 단, 세션 종료 후 `sessions` 화면에서 `trade` 전용 `집중 매매 메뉴 열기` 버튼을 찾는 후속 단계(`line 534`)는 600s 타임아웃으로 미완료.
  - 포트 `3000` 라이브 확인(`PID 76229`): `/` `200`, `/login` `200`, `/healthz` `200`, 비인증 `/dashboard` `307`, `/api/rextora/settings/bootstrap` `401`. 실주문(`0`), Live 활성화(`NO`), 유료 AI 호출, Git 커밋/푸시/외부 배포 없음.

## Antigravity 중단 인계 후속 — 현재 Rextora 기준

상세 인수 근거와 수정 이력은 [ANTIGRAVITY_HANDOVER.md](ANTIGRAVITY_HANDOVER.md#8-codex-takeover--actual-application)에 기록했다. V7은 취소되었고 추가 HTML 시안을 만들지 않았다. 이전 작업 트리와 원래 계정 저장소를 유지했다.

| 이번 검증 단위 | 상태 | 운영 경계 |
|---|---|---|
| Arena Focus·종료·재시작 및 가상 Paper 체결 | 격리 통과 | 실제 거래소 오더 없음 |
| 전략별 백테스트 전달·결과 저장·재조회 | 격리 통과 | 저장 전략과 실제 엔진 사용, 별도 모델 없음 |
| Paper 프로세스 재시작 복구 | 격리 통과 | 원래 소유자 세션 아님 |
| 탐색·AI Desk 후속 취소 | 부분 | 기존 단위 테스트·저장 근거 보존 통과; 실외부 제공자와 모든 운영 분기 미검증 |
| 금융 검증 | 부분 | 보고서·보호 계약 회귀 검증; 각 Holdout/Walk-Forward/Jitter/비용 스트레스 전체 재실행 안 함 |
| 화면 및 접근성 | 부분 | 76개 캡처 레코드에서 페이지 오류·문서 가로 넘침 0; 4가지 해상도 및 Arena Focus 대표 화면 육안 확인, 전체 메뉴와 모든 저장 분기 미확인 |
| Arena 따뜻한 재방문 | 부분 | 전역 30초 캐시에 의존하지 않도록 복구; P95/차단 로더 목표는 미달 |
| 실계정 Live·실거래 및 유료 AI | 범위 외 | 별도 승인이 필요함, 기능을 임의로 활성화하지 않음 |

대시보드(시세 재시도/출처), AI Desk(현재 작업 관리 링크 및 모바일 입력), 백테스트(전략별 종목 상태), 설정·위험(조회 상태 및 복구), 알림·학습·비용(표 탐색·상태·추정치 출처)을 보완했다. 탐색·빌더·결과·Paper·Live·Arena 화면은 인수본을 기준으로 시험했으며, 모든 화면을 새로 고쳤다고 간주하지 않는다.

보호 확인: `judgment.ts` SHA-256 `3f9e28d5e2bc7b909e7180b536059950725973b0fd19d3d4baa43a126eeb6b5e`; `liveExecutionEngine.ts` SHA-256 `fb7d7aca71fe4ad4282d01dd6f62c975e25778a3b8c7bc328fc4e924530c7893`. 기존 로고 소스 미수정. 보호 주문 테스트의 거래소 필터 fixture만 완성하여 엔진 변경 없이 재검증했다.

검증 레코드: [메뉴 측정](../test-results/antigravity-takeover-release/navigation-benchmark.json), [화면 캡처 메타데이터](../test-results/antigravity-takeover-final/visual/metadata.json). 측정·캡처의 빌드는 별도로 구분하며, 정식 승인과 동일시하지 않는다.

최종 확인: `EZ7JG_dO8j_QurssWegQp`, PID `86095`, 프로젝트 본래 저장 경로로 3000 실행. 시작 직후 첫 요청에는 일시적인 지연이 있었고 준비 후 /·/login·/healthz 200, 비로그인 /dashboard 307, 설정 bootstrap 401, HTML 빌드 ID 일치 확인. 3100 격리 서버 종료. [최종 벤치마크](../test-results/antigravity-takeover-latest/navigation-benchmark.json) 54ms/P95 816ms, 차단 4/44(Arena 4/4, Settings 0/4), 문서 재로드 0, 중복 0, 상태 복원. 로그아웃 후 이전 화면 및 bootstrap 차단과 별도 사용자로 재로그인 확인. [최종 390px AI Desk](../test-results/antigravity-takeover-release/visual/ai-desk-composer-390x844.png)에서 입력창과 대화 시작 문구를 모두 확인.

집중 Vitest 최종 통과 배치: 런타임·보호 138, 인증 54+2(인벤토리 보완 후), UI 46, 보관 2, 연구/전략 70+55(2 중복), 최종 AgentPanel 19. Playwright는 고유 검사 12개 통과, 구형 STEP 24 데스크톱 레이아웃 검사 1개 미통과(별도 롱·숏 체결 테스트 통과). ESLint 범위 검사, TypeScript, production build, staged/unstaged whitespace 통과. 서버 재기동 전 Paper 활성 0·탐색 실행 중 0, Live 승인과 고아 연구 자동 재개는 이 로컬 프로세스에서 비활성. Git 커밋·푸시·배포 및 실주문 없음.

## 최종 완료 재개 (Priority A–E) — BUILD `EJroNVBDa5DAo7kxJM8wt`

- **빌드·런타임**: `BUILD_ID=EJroNVBDa5DAo7kxJM8wt`, PID `96136`, 포트 `3000` (`npm run start`). `/`·`/login`·`/healthz` `200`, 미인증 `/dashboard` `307`, `/api/rextora/settings/bootstrap` `401`, 서빙 빌드 ID 일치 확인.
- **Priority A (Arena 내비게이션 복구)**: 전역 `staleTimes.dynamic=30` 미사용 유지. `app/scalp-arena/layout.tsx` 제거(제목 관리 `ArenaV2App.tsx` 이관), `Sidebar.tsx` 내 `scalp-arena`를 뷰포트 폴드 내(`live-trading` 다음)로 배치 및 부분 `router.prefetch` 제거, `ArenaV2Header.tsx` `<Link prefetch={true}>` 보완, `app/workspace-v5.css` 사이드바 간격 정리. 최종 벤치마크(`navigation-benchmark.json`, `warmRouteVisits: 44`): warm 중앙값 `56ms`, P95 `224ms`, 차단 로더 `0/44`(Arena `0/4`, Settings `0/4`), 문서 재로드 `0`, 중복 API `0`, 상태 복원 `true`.
- **Priority B (STEP 24 데스크톱 3열 & Focus 보존)**: `arena-terminal.css` 데스크톱 3열 동높이 그리드·주문 패널·차트 최소 높이(`plot 494px`, `workspaceBottomDifference 0px`) 복구 및 `scalp-arena-step24.spec.ts` 구 단언 3건 현행화. `scalp-arena-step24` `3/3` 및 `scalp-arena-step32d-focused` `1/1`(Focus `360x568` `198–202px`, `390x616` `252–254px`, `412x651` `262–264px`) 동시 통과.
- **Priority C (기능 체크리스트 24건 정합성)**: `COMPLETED=20`, `PARTIAL=2`, `BLOCKED=2`(유료 AI 호출/실거래소 Live 주문). `StrategyManagerPanel.tsx`→`/backtest?strategyId=...` 연결, `app/backtest/page.tsx` 및 `SafeBacktestPanel.tsx`(`resolveStrategySymbolCompatibility` 연동) 보완.
- **Priority D (메뉴별 UI/UX 점검 및 다듬기)**: `navigationModel.ts` 보조 화면 브레드크럼 보완(`"매핑되지 않은 화면"` 해소), `GlobalAgentAssistant.tsx` AI Desk 플로팅 `AI` 버튼 숨김, `BacktestReviewWorkbench.module.css` `#bt-run` 수직 정렬, `research-workspaces.css` 전략 탐색 좌측 단계 헤더 정렬, `StrategyBuilderPanel.tsx` `"전략 속성"` 그리드(`grid-cols-2`) 정리, 데스크톱 사이드바 클리핑 해소 및 모바일 하단 여백 확보(`96px`). 임시 캡처/스크립트 삭제 완료.
- **Priority E (스토리지 방지 및 최종 검증)**: `next.config.ts`에 `.next-*` 빌드 경고 가드 추가(`scripts/clean-temp-builds.mjs` 읽기 전용 유지, `.next-*` `0 entries, 0 removed`). 최종 용량: 프로젝트 `16G`, `data/rextora` `14G`, `.next` `23M`. Vitest `12/12` 스위트(`220/220` 통과), `tsc --noEmit`·범위 `eslint --max-warnings=0`·`git diff --check` 통과, Playwright `6`개 스위트(`12/12`) 통과. `judgment.ts`·`liveExecutionEngine.ts`·로고 SVG 해시 불변, `LIVE_ACTIVATION=NO`, `REAL_ORDER_COUNT=0`.


## 2026-12-16 — Menu 01: Workspace V3 Production Integration (`BUILD_ID=o7PsBMZoVV9AQwOfL5Ete`)
- **Approved Reference**: `design-review/workspace/REXTORA_WORKSPACE_V3.html` integrated natively into `app/dashboard/page.tsx`, `OperatorCenter.tsx`, `WorkspaceOverview.tsx`, `WorkspaceV3Visuals.tsx`, `workspace-v3.css`, and `ContextBar.tsx` (scoped `.ws-v3` only; other menus untouched).
- **Authorized Adjustments Applied**:
  - **Contrast (WCAG AA)**: Raised gray/secondary typography to `#F1F3F7` / `#C4CAD4` / `#A0A9B8` / `#8B95A5`; Playwright verified `6.54:1`–`17.51:1` across all 12 audited UI selectors.
  - **Technical Info Removed from Workspace Header**: Expanded `hideTechnicalShell` in `ContextBar.tsx` for `/dashboard` & `/` (`기술 정보` count `0` on Workspace, diagnostics preserved on `/settings#system` and non-Workspace routes).
  - **Prototype Controls Removed**: Zero review toolbars or manual AI demo toggles; 7-state `AiCoreOrb` reads real `useSharedAgentSession()`, market data reads real Binance OHLCV cache, and unavailable account equity/sample positions retain honest provenance labels.
- **Verification**: Vitest `87/87`, `tsc`, `eslint --max-warnings=0`, `git diff --check` passed; Navigation Benchmark (`44` warm visits) `54ms` median / `104ms` P95 / `0/44` blocking loaders / `0` duplicate APIs / `0` reloads; Playwright multi-viewport check (`1920x1080`, `1440x900`, `1366x768`, `768x1024`, `390x844`, `360x800`) passed with `0` horizontal overflow and `0` console/page errors. Side-by-side comparison served at `http://127.0.0.1:4173/comparison-v3-production.html`.

## 2026-12-16 — Menu 01: Workspace V3 Exact Production Reconstruction (`BUILD_ID=iv98x68MVSrXPBNAa3I5X`)
- **HTML-to-React Exact Reconstruction**: Added `components/rextora/dashboard/WorkspaceV3Chart.tsx` (V3 7-tool toolbar, OHLCV HUD, tick collision avoidance around current price pill, `240ms` interval morph, centered portal fullscreen modal) and reconstructed `WorkspaceOverview.tsx`, `OperatorCenter.tsx` (`hubTab="research"`, `expandAll=false`, 4-row bounded timeline & attention queue with `360px` scrollable expand, inline borderless provenance, equal 4-column system strip), `GlobalAgentAssistant.tsx` (no floating FAB on `/dashboard`), and `workspace-v3.css` (`#F1F3F7/#D0D6E0/#B2BBC9/#98A2B3`, crisp `#041d15` on `#1cd898` CTAs).
- **Verification (`BUILD_ID=iv98x68MVSrXPBNAa3I5X`)**: `rm -rf .next && REXTORA_DISABLE_WEBPACK_CACHE=1 npm run build` (`23M`), `npx tsc --noEmit --incremental false`, `npx eslint --max-warnings=0` (8 touched files), `git diff --check`, Vitest `8/8` (`87/87`), Playwright `dashboard-data-provenance.spec.ts` + `v2-navigation-benchmark.spec.ts` (`4/4`; `warmRouteVisits: 44`, median `60ms`, P95 `105ms`, `warmBlockingLoaders: 0/44`, `documentLoads: 0`, `duplicateApiRequestCount: 0`, `workspaceStateRestored: true`). Prior box/contrast/20-job stress audit (`audit-comparison.json`): `1440x900` page height reduced `3214px -> 1580px` (V3 `1606px`), contrast `7.55:1`–`17.51:1`, 20-job stress `tlCount=4`, `queueCount=4`, `1964px`. Protected SHA-256 unchanged, `LIVE_ACTIVATION=NO`, `REAL_ORDER_COUNT=0`.

## 2026-12-16 — Menu 01: Real-Time Terminal, Hover Stability & Dynamic Watchlist (`BUILD_ID=eIcMoDEqMrGLcTYf-0qln`)
- **Real-Time Binance USDⓈ-M Feed**: Added `subscribeArenaKlineEvents` in `marketHub.ts`, `/api/rextora/market/stream` SSE sharing `retainResearchMarketFeed`, `liveCandleUpdater.ts`, and `useWorkspaceLiveMarket.ts` (live prices, OHLCV updates, 1m rollover, gap backfill, backoff reconnect, abort-safe active symbol priority).
- **Hover Resizing Root Cause Fixed**: Eliminated morph restart on `hoverIndex` / live ticks in `WorkspaceV3Chart.tsx`; verified 0.00px geometry drift across 12 candles (`hover-stability-verification.webm`) + OHLCV/timestamp/`%` crosshair HUD restoration on leave.
- **Dynamic Watchlist & CC0 Icons**: Installed `cryptocurrency-icons@0.18.1` (`CC0-1.0`, 483 SVGs in `public/crypto-icons/`), added `cryptoIconRegistry.ts` & `CryptoAssetIcon.tsx` (`20px`/`22px` flat icons + neutral fallback), `instrumentMetadata.ts` / `exchangeCatalog.ts`, `watchlistStore.ts`, `/api/rextora/market/{catalog,tickers,watchlist}`, bounded 4-column watchlist UI with search/add/replace/remove/drag-or-menu reorder/24h sort, per-user persistence, typography (`26/35/17/26/14px`, contrast `8.36:1–17.82:1`), and `workspacePresentationLabels.ts`.
- **Verification**: Vitest `11/11` (`97/97`), `tsc --noEmit`, scoped `eslint --max-warnings=0`, `git diff --check`, `workspace-live-terminal.spec.ts` `5/5` (live Binance `58` events + `22:59->23:00` rollover video `live-chart-verification.webm`, reconnect/stale switch, frozen hover 0.00px video, full watchlist CRUD + logout/login + second-account isolation, 6-viewport + 12-row alignment + reduced-motion audit with `0` JS errors), `dashboard-data-provenance` + `v2-navigation-benchmark` `4/4` (`warmBlockingLoaders: 0/44`, `median: 66ms`, `P95: 121ms`, `documentLoads: 0`, `duplicateApiRequestCount: 0`, `workspaceStateRestored: true`).


## 2026-12-17 — Menu 02: AI Desk Approved V2 Production Integration (`BUILD_ID=ZW97rsTeF1GashU2yvFJT`)
- **Design & Components**: Reconstructed `/ai-desk` workspace UI directly from `design-review/ai-desk/REXTORA_AI_DESK_V2.html` (`AgentCoreOrb.tsx`, `ai-desk-v2.css`, `AgentPanel.tsx`, `AgentWorkspacePanel.tsx`, `AgentSuggestions.tsx`, `ApprovalCenter.tsx`, `AgentInput.tsx`, `AgentModelSelector.tsx`, `AgentMessage.tsx`, `MissionTimeline.tsx`, `AgentLifecycleActivityFeed.tsx`). Preserved `GlobalAgentAssistant.tsx` FAB exclusion on `/dashboard` & `/ai-desk`.
- **Reconciliation & Polish**: Reconciled V1 52-function audit discrepancy (`27/7/17/1` actual vs `29/11/7/5` header -> Phase 02 `30 FULLY_VERIFIED / 16 FIXTURE_VERIFIED / 3 PARTIAL / 0 UNVERIFIED / 3 EXTERNAL_BLOCKED = 52`), fixed drawer vertical clipping (`54px` rows), raised disabled send contrast (`8.97:1`), hardened native Korean IME composition listeners, and verified default-collapsed drawer interaction tests (`tests/agentPanelHistoryState.test.tsx`, `tests/e2e/ai-desk-persistent-history.spec.ts`).
- **Verification**: Vitest `7/7` (`78/78`), `tsc --noEmit`, scoped `eslint --max-warnings=0`, `git diff --check`, `npm run build` (`BUILD_ID=ZW97rsTeF1GashU2yvFJT`), port `3000` live (`PID=63500`), Playwright `agent-desktop-accessibility` `1/1`, `ai-desk-persistent-history` `2/2`, `v2-navigation-benchmark` `1/1` (`44` warm visits, median `67ms`, P95 `123ms`, `warmBlockingLoaders: 0/44`, `documentLoads: 0`, `duplicateApiRequestCount: 0`), `workspace-live-terminal` `5/5` re-run, 6-viewport visual + Korean IME + reduced-motion telemetry (`design-review/ai-desk/AI_DESK_PRODUCTION_VERIFICATION_REPORT.json`). Protected baseline SHA-256 unchanged; `PAID_AI_CALL_COUNT=0`, `REAL_ORDER_COUNT=0`.

## 2026-12-19 — Menu 03: Strategy Search V5 local production verification

- **Build and focused checks**: The current `/strategy-search` route builds with `StrategySearchV5Workbench`. `REXTORA_DISABLE_WEBPACK_CACHE=1 npm run build` passed (`BUILD_ID=eQO59qI_gXuMufWIlgdi9`, static page generation `118/118`); `npx tsc --noEmit --incremental false` passed. Scoped ESLint passed for `app/strategy-search/page.tsx`, `components/rextora/strategySearch/v5/`, and the three focused V5/H27C test files. Focused Vitest passed `3/3` files, `26/26` tests (`strategySearchV5Production`, `strategySearchResearchStudioScene`, `strategySearchH27CResultsPresentation`).
- **Local runtime**: Started `npm run start` from the project root; PID `44729`, port `3000`, build ID matched. `/login` and `/healthz` returned `200`; unauthenticated `/dashboard` and `/strategy-search` returned `307` to login, preserving route authorization. The initial health request timed out during startup and a later retry returned `200`; startup recovery is a possible cause but was not isolated. No owner-account login was performed.
- **Boundary**: This is a local production build/runtime, not a deployment. The existing worktree contains many unrelated modified and untracked files; no commit, push, cleanup, Live activation, paid AI call, or order was made. Menu 03 remains **PARTIAL — owner visual approval pending**; real owner-account review, actual long-running research, and physical-device approval remain outstanding. H27-B isolated evidence is recorded in `design-review/strategy-search/verification-h27-b/README.md`.
