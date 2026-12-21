# Menu 04 — Phase 01 결과

**상태: V1 HTML 시안 검토 대기. 운영 통합 미시작.**

- [시안](http://127.0.0.1:4185/REXTORA_RESULTS_V1.html) · [동일 뷰포트 비교](http://127.0.0.1:4185/REXTORA_RESULTS_V1.html?compare=1)
- [기존 인증 화면](http://127.0.0.1:3113/results) · [기능별 78행 매핑](FUNCTION_INVENTORY.md)
- 로컬 전용 서버: 4185, PID 49215. 기존 인증 화면은 H27-C 격리 빌드이며 현재 작업 트리의 운영 소스와 동일하다고 보장하지 않는다.

## 확인한 구조

`/results` → `ResultsWorkbench` → `CurrentResearchResultsPanel`. `/results?tab=library`가 전략 관리에도 쓰인다. 선택 작업은 `jobId`와 URL 상태를 공유한다. 목록은 strategies / strategy-search / paper-session, 상세는 작업별 results-summary에서 온다. 서버 요약은 저장 trial, 계획, 등록·비용·안정성 근거를 사용한다. 전체 equity 시계열은 보장되지 않으며 저장 miniSeries가 없으면 운영에서는 표시하지 않아야 한다. 기존 요약 GET은 내부적으로 TOP 10 스냅샷을 저장할 수 있다. 이번에는 격리된 3113만 조회했으며 운영 데이터에 직접 쓰기 요청을 보내지 않았다.

기존 화면의 다음 단계 안내, 탭, 작업 선택, 후보 표, 라이브러리, 이력이 서로 떨어져 있다. 선택 후보의 금융 근거와 검증 상태를 한눈에 비교하기 어렵고, 관리/정리 작업은 별도 영역에 있다. 화면 이동과 필터 등 비변경 동작을 실제 인증 브라우저에서 확인했다. 변경·내보내기·권한별 분기는 코드 확인과 실제 실행 검증을 구분했다.

## 조사한 레퍼런스

| 실제 확인 | 적용한 원칙 |
|---|---|
| [QuantConnect Results](https://www.quantconnect.com/docs/v2/cloud-platform/backtesting/results) — 문서와 내장 결과 화면 이미지, 차트 선택·확대 설명. 확대 GIF는 접근 실패. | 성과 추이와 통계 분리, 선택 후보 근거, 누락 데이터 표시. |
| [TradingView Strategy Report](https://www.tradingview.com/support/solutions/43000764138-tradingview-strategy-report-how-to-start/) — 보고서 본문과 [차트 이미지](evidence/reference-tradingview-chart.png) 직접 확인. | 핵심 지표 우선, 수익/낙폭 전환, 차트 포인터 값 피드백. |
| [Portfolio Visualizer 결과](https://www.portfoliovisualizer.com/backtest-portfolio?s=y&sl=7TTdksihm0vDubzdShzw0l) — 결과 본문과 위험/수익 표 확인. 브라우저 화면은 이용 약관 창으로 가려져 차트 조작은 미검증. | 수익과 위험의 분리, 기간·위험 수치의 일관된 표기. |
| [Highcharts 라이브 차트](https://www.highcharts.com/demo/stock/live-candlestick) — 페이지 접근 확인, 브라우저 내 차트 로딩 실패. | 애니메이션 성능이나 실제 동작은 검증 근거로 사용하지 않음. |

레퍼런스 이미지는 조사 증거일 뿐 시안에 복제하지 않았다. 브랜드와 색상은 Rextora를 유지한다.

## 정보 구조

1. 결과 요약: 연구 선택, 평가/검토 수, 선택 후보 수익·낙폭, 추이와 위험/수익 분포.
2. 후보 비교: 검색·정렬·필터·페이지, 행/점 선택 동기화, 상세 서랍의 금융·강건성·판단 근거.
3. 전략 보관함: 등록된 전략 검색·정렬·상태, 이름·관련 실행·보관·삭제·모의매매 준비.
4. 탐색 이력: 기본/보관, 검색·정렬, 영향 미리보기, 선택·복원·보관·삭제.
5. 저장소: 관리자 집계와 원본 정리 미리보기. 내보내기와 비교는 별도 확인 경로.

기본 합격, 검토 가능, 최종 추천은 구분한다. SAFE/PATTERN은 비교 호환군이며 권한이 아니다. NO_RECOMMENDATION은 정상 결과일 수 있다. 어떠한 상태도 실전 주문 승인이 아니다.

## 검증과 증거

- Chromium 실제 렌더링: 1920×1080, 1440×900, 1366×768, 768×1024, 390×844, 360×800. 각 화면 수평 넘침 없음, 페이지 오류 0. [데스크톱](evidence/v1-1440.png) · [모바일](evidence/v1-390.png) · [분포](evidence/v1-distribution.png) · [상세](evidence/v1-detail.png).
- 실제 기존 화면: [데스크톱](evidence/existing-1440.png) · [모바일](evidence/existing-390.png) · [조작 결과](evidence/existing-interaction-checks.json). 요약→비교, 전체 후보·검색·정렬·초기화, 상세 메뉴, 보관함 검색·필터, 이력 검색·보관 전환 확인.
- 시안 조작: 낙폭 전환, 차트 호버, 연구 비교, 후보 검색·상세, 이름 변경, 이력 선택, NO_RECOMMENDATION, 오류 재시도, 로딩을 확인했다. [연속 녹화](evidence/v1-interactions.webm) · [비교 화면](evidence/v1-comparison.png).
- [후보](evidence/v1-explorer.png) · [보관함](evidence/v1-library.png) · [이력](evidence/v1-history.png) · [저장소](evidence/v1-storage.png).
- 검증 스크립트: `inspect-existing.cjs`, `verify-existing.cjs`, `verify-prototype.cjs`. 실제 소유자 승인이나 물리 기기 검증을 대체하지 않는다.

## 제한

V1의 모든 숫자와 시계열은 명시된 데모이며 실제 성과가 아니다. 예시 전체 시계열 UI는 저장 시계열이 있을 때만 연결해야 한다. 작업 확인은 브라우저 메모리에서만 동작한다. PDF는 브라우저 인쇄, CSV/JSON은 데모 내보내기다. 실제 등록·Paper 승인·삭제·권한·보고서·상세 백테스트 이동은 운영 통합 시 기존 API 및 정책에 다시 연결해야 한다. 숨김 별칭 도구와 이전 순위는 실제 데이터에 따라 미확인이다. 저장소 관리자 권한 및 모든 변경 작업의 서버 성공은 검증하지 않았다. 생산 코드, 연구 엔진, 금융 계산, 계정 설정은 수정하지 않았다.
