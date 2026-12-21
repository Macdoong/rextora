# REXTORA — WORKSPACE V3 PRODUCTION IMPLEMENTATION MAPPING

- **승인 원칙**: 소유자 디자인 승인 후 실제 프로덕션 코드(`app/dashboard/page.tsx`, `components/rextora/dashboard/*`, `components/rextora/v3/operator-center.css`, `app/workspace-v5.css`, `components/rextora/Sidebar.tsx`, `components/rextora/shell/ContextBar.tsx`, `components/rextora/charts/CandlestickChart.tsx`)에 **V3 디자인 시스템·타이포그래피·보더리스 워치리스트·인라인 출처 구조**를 그대로 재현하기 위한 매핑이다. **현재 단계에서는 프로덕션 소스를 수정하지 않는다.**

---

## 1. V3 디자인 요소 ↔ 프로덕션 컴포넌트 매핑

| V3 영역 / 디자인 변경 | 기존 프로덕션 대상 | 데이터 / API 의존성 | 필요한 프로덕션 UI 수정 (승인 후) | 필요한 기능 연동 | 보존해야 할 안전/기존 동작 |
|---|---|---|---|---|---|
| **Pretendard Variable 타이포그래피 & 4단계 표면** | `app/layout.tsx`, `app/globals.css`, `components/rextora/v3/tokens.css`, `operator-center.css` | 로컬 `/brand/PretendardVariable.woff2` (`@font-face`) | `--bg-0..3` 명도 계층과 `34px/25px/24px/16px/14.5px/13px` 위계 적용, `tnum` 설정, 모노스페이스는 코드 ID에만 한정 | 기존 CSS 변수 토큰과 다크 셸 호환 유지 | `PretendardVariable.woff2` 오프라인 폰트 및 가독성 규칙(`>=13px`/`14px`) |
| **이모지 0건 · `1.6px` SVG 사이드바/Topbar** | `Sidebar.tsx`, `NavIcons.tsx`, `ContextBar.tsx` | `SIDEBAR_NAV_ITEMS`, `useAuth()`, `OperatorPageContext`, `AgentSessionProvider` | Topbar `52px` 유지, 인라인 `모의 거래 · 실전 차단` 상태 점 + `작업 상태`/`기술 정보` 팝오버 머티리얼 V3 통일 | `ContextBar` fetch 금지 규칙, `⌘K` 팔레트(`dialog.studio-picker`) 유지 | `rextora-v2*.svg` 로고, `scalp-arena` 폴드 위치, Priority A 프리페치 |
| **AI 커맨드 바 + 내장 AI 코어 오브 (칩 제거)** | `WorkspaceOverview.tsx` -> `DeskPrompt`, `AgentInput.tsx` | `useSharedAgentSession()`, `requestOpenAssistant()` | 단일 `52px` 입력 바 내부 좌측에 38px 7상태 `AiCoreOrb` 내장, 하단에는 3개 플레인 텍스트 추천 질문 링크만 배치 | `session.isThinking`·`pendingProposedAction`에 코어 상태 자동 바인딩 | 한국어 IME 조합 입력 보존, 유료 AI 승인 후 실행 가드 |
| **보더리스 차트 터미널 + 아이콘 툴바** | `MarketWorkspace` + `CandlestickChart.tsx` | `GET /api/rextora/charts/candles`, `useMarketSelection()`, `requestCache` | 차트 테두리 제거, `34px` 프라이머리 가격 + 종목 풀네임, OHLCV 인라인 행, `1.6px` 아이콘 7종 툴바(`title`+`aria-label`), 240ms 모프 전환 | `showVolume`, `zoom`, `pan`, `fit`, `reset`, `fullscreen`, `help` 기존 핸들러 그대로 연결 | Binance 실데이터 검증, `stale` 안내, 유저 스코프 캐시 격리 |
| **Apple Stocks형 관심 시장 (세로 막대·박스 제거)** | `MarketWorkspace` (`watch-row` / `studio-quote`) | `quotes`, `select(ticker)`, `rank` | 좌측 세로 색줄·문자 박스·컬러 배지·카드 테두리 전면 제거 → 독립 SVG 암호화폐 심볼 5종 + 축 없는 스파크라인 + 순수 컬러 등락 수치 적용 | `select(ticker)` 및 `변동률순` 정렬 토글 유지 | 미확인 시세 `"—"` 표기, 클릭 전환 동작 |
| **보더리스 5열 요약 스트립** | `WorkspaceOverview.tsx` (`studio-stats`) | `useDashboardData()` | 5개 카드 박스 대신 수직 헤어라인 구분 5열 스트립 + `25px` 수치 + 목적별 5종 마이크로 그래픽 | 기존 5개 `<Link>` 목적지 유지 | `dataProvenance` / `liveAllowed` 정확성 |
| **인라인 데이터 출처 표시 (노란 배너 제거)** | `OperatorCenter.tsx` (`operator-data-provenance`) | `data.status.dataProvenance`, `selectedSnapshot?.stale` | 본문 전체 폭 노란 배너 제거 → 차트 하단/포지션 옆 `예시 데이터 ⓘ` 팝오버 트리거로 이동(비상 정지는 상단 명시적 인라인 알럿 유지) | `samplePositions \|\| accountEquityUnavailable` 시 포지션·자산 옆 인라인 안내 활성화 | 예시/지연/실전/미확인 구분 투명성 보존 |
| **정밀 스퀘어클 6노드 파이프라인 + 타임라인 + 리스크** | `OperatorCenter.tsx`, `FirstRunOnboarding.tsx`, `GlobalAgentAssistant.tsx` | `buildOperatorPipeline`, `jobs`, `DashStatus`, `first-run*`, `agent*` | 육각·파선 폐기 → 스퀘어클+SVG 아이콘 6노드 + Stage Inspector, 헤어라인 타임라인/대기열, 6개 반원 리스크 아크 + V3 글래스 모달/드로어 | 모든 기존 `data-testid`, 3경로 온보딩, `NO_RECOMMENDATION` 표시, 6개 뷰포트 반응형 연결 | 실거래소 주문 차단, `readOnly` 가드, `ESC` 포커스 복원 |
