# H01 · Rextora 프로젝트 맥락

## H06 인수 메모

전략 탐색 실행 터미널에 실제 워커의 준비·데이터 범위·후보 평가 작업 기록을 연결했다. 기존 작업 체크포인트와 인증된 상세 API를 재사용하며 별도 연구 엔진은 만들지 않았다. 3105의 실행 작업을 보존하고 H06은 별도 계정 사본의 3106 미리보기에서 검토한다. [H06 보고서](../../design-review/strategy-search/verification-h06/PRODUCTION_INTEGRATION_REPORT.md).

## H05 인수 메모

메뉴 03의 V5 가이드·연구 터미널을 개선했다. 인증·거래 엔진·연구 워커는 변경하지 않았다. 3103의 기존 연구를 보존했고 3105는 격리 미리보기다. [H05 보고서](../../design-review/strategy-search/verification-h05/PRODUCTION_INTEGRATION_REPORT.md) 참조.

## H04 인수 메모

메뉴 03의 V5 실화면을 개선했다. 기존 3103 연구가 실행 중이어서 중단하지 않았다. 별도 격리 미리보기와 검증 범위는 [H04 보고서](../../design-review/strategy-search/verification-h04/PRODUCTION_INTEGRATION_REPORT.md)를 참조한다.

H03: 메뉴 03 V5의 삭제 영향 확인과 패턴 블록 편집을 연결했다. 공통 거래·인증·승인 HTML은 유지한다. [H03 근거](../../design-review/strategy-search/verification-h03/OWNER_REVIEW.md).

H02 업데이트: 메뉴 03의 Next.js V5 화면을 직접 수정했다. 공통 셸·계정·거래·연구 엔진은 범위 밖이며, 승인 시안도 변경하지 않았다. 현재 메뉴는 **03 Strategy Search / 소유자 검토 대기**다. [H02 결과](../../design-review/strategy-search/verification-h02/PRODUCTION_INTEGRATION_REPORT.md)

소유자 승인 범위: 구현을 바꾸지 않는 인수 단계. 01 Workspace V3, 02 AI Desk V2 승인 유지. 현재 Menu 03 / Phase 02(Strategy Search V5 실제 앱 보완)이며 실제 앱 승인 전이다. 다른 메뉴와 새 디자인 버전은 시작하지 않는다. 기존 메뉴 조사 → 업계 레퍼런스 → 인터랙티브 디자인 → 소유자 승인 → 실제 구현/연결 → 실측·기능 검증 → 실제 앱 승인 → 다음 메뉴. 이번에는 이미 승인된 V5를 사용한다.

## 실제 구조

- Next.js App Router 16.2.6, React 19.2.6, TypeScript 6.0.3, Tailwind 4.3.0, Lightweight Charts 5.0.9 선언, Vitest 4.1.8, Playwright 1.60.0. `package.json`, 설치 패키지와 `next.config.ts` 확인. 앱은 `npm run start`; webpack 빌드 및 별도 Backtest worker 스크립트 존재. `proxy.ts`, `AppShellGate` 및 API의 사용자/객체 접근 보호는 다른 층이다.
- 브라우저: `app/` → 인증 셸 및 `components/rextora/` → `app/api/rextora/` → `src/lib/rextora/`. 환경 키 구조는 `.env.example`과 소스에서 확인했다. 거래소 키/네트워크, 로컬 저장 경로, 제공자 및 서버 Live 승인/위험 한도가 분리된다. 실제 비밀값 미열람.
- 목적→계획/승인: `agent/`와 AI Desk가 대화·작업 문맥을 보유. 탐색 작성/시작은 `strategy-search` 라우트와 `jobApiService`의 인증·범위·예산 제약을 사용. 평가 단계에서 후보를 canonical Backtest에 연결하고 비용·위험·강건성 및 근거를 기록한다. 후보가 없으면 NO_RECOMMENDATION도 정상 결과. 후보 상세/등록/후속 작업의 라우트 존재는 확인했으나 실제 최종 분기·등록은 재실행하지 않았다.
- 탐색 상태 전달: V5는 작업 ID별 조회·trial 요약을 **폴링**하고 서버 상태를 UI/Canvas에 매핑. V5 경로에서 SSE로 추정하지 않는다. Workspace/Arena의 시장 스트림, 탐색 작업 상태, 백그라운드 Backtest worker는 별도 역할. `instrumentation.ts`와 시작 복구 정책을 보존한다.
- 파일 지속성: `strategySearch/jobStore.ts`의 jobs/trials/index와 요약, `strategy/`, Backtest 결과 저장, Paper/Live/Arena 세션, `auth/`가 분리된다. `storage-summary/route.ts`는 관리자 권한, `storageSummary.ts`는 비동기·제한된 집계 경로. 대량 trial 재스캔 금지. 앱이 제공하는 저장 경로를 기본 로컬 저장소라고 단정하지 않는다.
- 거래 경계: Paper는 모의 세션 실행·복구. Live는 별도 인증 및 명시 승인·사전 상태 대조·리스크·TP/SL 정책이 관여. 해당 기능은 소스에 존재하며 실제 주문 가능/불가능 상태는 이번 H01에서 판정하지 않음. 수수료·슬리피지·적용 가능한 펀딩과 비용 스트레스/검증은 일반 전략 연구 설정 및 실행 계약에 속한다. 역사적 Arena LEV/STOP/BE/TRAIL/EMA 등의 값은 현재 기본값이나 연구 제약으로 사용하지 않는다.

| 메뉴 | 현재 경로·소유자 |
|---|---|
| 01 Workspace | /dashboard → LifecycleDashboard / WorkspaceOverview / workspace-v3.css |
| 02 AI Desk | /ai-desk → AgentPanel(workspace/shared), AgentWorkspacePanel |
| 03 Strategy Search | /strategy-search → StrategySearchV5Workbench (Builder·Terminal·Canvases·Overlays) |
| 04 Search Results | /results → ResultsWorkbench |
| 05 Backtest | /backtest → BacktestReviewWorkbench; expert → SafeBacktestPanel |
| 06 Strategy Builder | /strategies?expert=1 → ExpertStrategiesPage / StrategyBuilderPanel; 기본 /strategies는 탐색으로 이동 |
| 07 Strategy Management | /results?tab=library → ResultsWorkbench; 독립 canonical 경로로 중복 집계하지 않음 |
| 08 Paper | /paper-trading → 앱 페이지 / paper 모듈 |
| 09 Live | /live-trading → 앱 페이지 / liveExecutionEngine |
| 10 Arena | /scalp-arena → ArenaV2App / scalpArena 모듈 |
| 11 Settings | /settings → LifecycleSettingsShell / settings/bootstrap |

`README.md`, `docs/REXTORA_{DEVELOPMENT_ROADMAP,MODULE_CLASSIFICATION,TARGET_SCOPE,PRE_LIVE_CHECKLIST,LIVE_ORDER_READINESS_REVIEW}.md`, 진행/인수 문서와 실제 코드가 서로 다른 시점의 증거임에 주의. README의 “Backtest 스냅샷만/TP·SL 미구현” 문구는 현재 모듈의 구현 여부를 판정하는 기준이 아니다.
