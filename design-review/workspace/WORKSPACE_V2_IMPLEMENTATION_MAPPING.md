# REXTORA — WORKSPACE V2 PRODUCTION IMPLEMENTATION MAPPING

- **승인 원칙**: 본 문서는 소유자 디자인 승인 후 실제 React/Next.js 소스(`app/dashboard/page.tsx`, `components/rextora/dashboard/*`, `components/rextora/v3/operator-center.css`, `app/workspace-v5.css`, `components/rextora/charts/CandlestickChart.tsx`)에 **V2 비주얼·모션 디자인**을 재현하기 위한 정확 매핑 명세다. **현재 단계에서는 프로덕션 소스를 수정하지 않는다.**

---

## 1. V2 커스텀 비주얼 컴포넌트 ↔ 프로덕션 매핑

| V2 커스텀 컴포넌트 / 시각 모듈 | 기존 프로덕션 컴포넌트 | 데이터·API·상태 소스 | V2 구현 시 필요한 프로덕션 작업 | 모션·접근성·보존 불변 계약 |
|---|---|---|---|---|
| **1. 대기 캔버스 & 방향성 조명 (`cosmos-stage`, `#ambientCanvas`)** | `app/dashboard/page.tsx` (`.v3-oc-page`) | 클라이언트 전용 (`prefers-reduced-motion` 미디어 쿼리) | `WorkspaceAtmosphere.tsx` 경량 클라이언트 래퍼(36개 파티클 + CSS 방사형 성운) 추가 | `pointer-events: none`, `reduced-motion: reduce` 시 루프 미실행, 레이아웃 높이 0px |
| **2. 사이드바 광학 비콘 & 52px 글래스 Topbar** | `Sidebar.tsx`, `ContextBar.tsx`, `app/workspace-v5.css`, `shell.css` | `SIDEBAR_NAV_ITEMS`, `useAuth()`, `OperatorPageContext`, `AgentSessionProvider` | 사이드바 활성 좌측 2.5px 발광 비콘, 16px SVG 아이콘, 상단 52px 글래스 바 & `live-badge` 펄스 적용 | `ContextBar` fetch 금지 계약, `rextora-v2*.svg`, `scalp-arena` 폴드 위치, Priority A 프리페치 유지 |
| **3. AI 커맨드 허브 + 7상태 크리스탈 코어 오브 (`AICommandHub`)** | `WorkspaceOverview.tsx` -> `DeskPrompt` + `AgentInput.tsx` | `useSharedAgentSession()` (`isThinking`, `pendingProposedAction`, `turns`, `sessionHydrated`) | `AiCoreOrb.tsx` SVG 궤도 코어 추가 후 `session` 상태(`idle`, `listening`, `analyzing`, `processing`, `approval`, `completed`, `error`)에 자동 매핑, 모따기 컷 코너(`facet-cut`) + 광류 보더 적용 | 한국어 IME 조합 입력 보존, 승인 후 실행 원칙, `readOnly`/로딩 시 입력 비활성 가드 유지 |
| **4. 방향성 조명 시장 터미널 + 캔들 모프 (`MarketTerminalV2`)** | `WorkspaceOverview.tsx` -> `MarketWorkspace` + `CandlestickChart.tsx` | `GET /api/rextora/charts/candles`, `useMarketSelection()`, `requestCache` | 추세 연동 상단 그라데이션 바(`is-up`/`is-down`), 240ms 전환 모프, 플로팅 OHLCV 글래스 HUD, 맥동 현재가 비콘 & 가격축 배지 적용 | 실 Binance 캔들 검증(`parseCandleResponse`), stale 경고, 줌/팬/전체보기/기본구간/전체화면/? 제어 100% 보존 |
| **5. Market Radar 관심 시장 + 범위 위치 AI 브리프** | `MarketWorkspace` (`watch`, `v5-brief`) | `quotes`, `series` 120봉 고가/저가 | 그라데이션 Area Fill SVG 스파크라인 + 끝점 광점, 좌측 방향 엣지 바, 120봉 범위 위치 핀(`range-pin`) 추가 | `변동률 ↕` 정렬, 종목 클릭 전환, 미확인 시 범위 미표시 안전 규칙 유지 |
| **6. 5종 맞춤 요약 시각화 (`SummaryMetricsV2`)** | `WorkspaceOverview.tsx` (`nav.studio-stats`) | `useDashboardData()` (`strategyCount`, `jobs`, `status`, `paperSessionStatus`, `risk`) | 동일 사각형 5개 대신 원형 링(라이브러리), 5막대 스펙트럼(탐색), 4트랙(결과), 3노드 플로우(모의), 반원 실드(실전 게이트) 렌더 | 5개 `<Link>` 목적지 보존, `dataProvenance` / stale 힌트 유지 |
| **7. 연결형 6노드 SVG 전략 파이프라인 (`PipelineV2`)** | `OperatorCenter.tsx` (`operator-pipeline`) | `buildOperatorPipeline()`, `resolveExplicitCurrentStrategy()` | 육각 다면체 노드 6개 + 애니메이션 SVG 광류 경로 + 하단 Contextual Stage Inspector 패널 연결 | `data-testid="operator-pipeline"` 및 6단계(`01`~`06`) 라우트·차단(`실전 차단`) 정확성 유지 |
| **8. 연구 타임라인 (`TimelineV2`) + 익스포저 바 + 방사형 리스크 아크 (`RiskV2`) + 2차 글래스 UI** | `OperatorCenter.tsx`, `FirstRunOnboarding.tsx`, `GlobalAgentAssistant.tsx` | `jobs`, `DashStatus.positions/risk`, `first-run*`, `agent*` | 아코디언 광선 타임라인, 롱/숏 익스포저 밸런스 바, 6개 SVG 반원 리스크 아크(텍스트/아이콘 병행), 4노드 시스템 컨스텔레이션, 글래스 모달·드로어 스킨 적용 | `NO_RECOMMENDATION` 표시, 색상 단독 의존 금지, `dataProvenance` 경고, ESC 포커스 복원, 유료 AI/실전 미호출 불변 |
