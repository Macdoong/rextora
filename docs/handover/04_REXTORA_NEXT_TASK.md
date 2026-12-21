# H01 · 다음 구현 범위 (소유자 승인 대기)

## H06 이후

[3106 H06 격리 미리보기](http://127.0.0.1:3106/strategy-search)와 [전후 비교](http://127.0.0.1:4176/h06-evidence/comparison.html)를 검토한다. 3105·3103의 기존 연구는 중단하지 않는다. 명시 승인 전 메뉴 04는 시작하지 않는다.

## H05 이후

[3105 격리 미리보기](http://127.0.0.1:3105/strategy-search)와 [H05 비교](http://127.0.0.1:4176/h05-evidence/comparison.html)를 소유자가 검토한다. 3103의 기존 작업을 중단하지 않는다. 미검증 기능은 [H05 기능표](../../design-review/strategy-search/verification-h05/SS_52_VERIFICATION_MATRIX.md) 기준으로 구분한다. 명시 승인 전 메뉴 04를 시작하지 않는다.

## H04 이후

메뉴 03 최종 시각 승인과 기존 3103 연구 종료 후 안전한 빌드 전환을 확인한다. 미검증 기능과 외부 제약은 [H04 기능표](../../design-review/strategy-search/verification-h04/SS_52_VERIFICATION_MATRIX.md)에 남겼다. 다음 메뉴는 시작하지 않는다.

H03 이후: [격리 미리보기](http://127.0.0.1:3103/strategy-search)를 검토한다. 3000번 운영 전환은 활성 작업 안전 확인 전 보류한다. [잔여 기능](../../design-review/strategy-search/verification-h03/REMAINING_FUNCTION_RESOLUTION.md)을 별도 검증하고 소유자 명시 승인 전 메뉴 04를 시작하지 않는다.

## H02 이후 가장 먼저 할 일

메뉴 03의 [실제 빌드 비교](http://127.0.0.1:4175/verification-h02/comparison.html)와 [최종 보고서](../../design-review/strategy-search/verification-h02/PRODUCTION_INTEGRATION_REPORT.md)로 소유자 검토를 진행한다. 활성 소유자 작업을 확인하기 전 3000번 프로세스를 교체하지 않는다. 미검증된 개발 항목은 매트릭스의 근거대로 분리하고, 화면과 기능에 대한 최종 승인을 받기 전 메뉴 04에 착수하지 않는다. 아래는 H01에서 제시한 역사적 작업 목록이다.

Menu 03 Strategy Search / Phase 02만. 새 HTML 버전이나 Menu 04 착수 금지. [원본 기능 정의](../../design-review/strategy-search/STRATEGY_SEARCH_FUNCTION_INVENTORY.md)와 [프로덕션 매트릭스](../../design-review/strategy-search/verification-production-v5/SS_52_PRODUCTION_VERIFICATION_MATRIX.md) 52개 ID 대조 완료. 아래는 과거 분류에 따른 정확한 미완 목록이며, 이 확인이 통과 전환을 뜻하지 않는다.

| ID | 기능 (프로덕션 매트릭스) | 상태 |
|---|---|---|
| SS-15 | 복합 패턴 조합 블록 · 연산자 · 실패 정책 | Unverified |
| SS-19 | 고급 실행 한도 · 오류 자동 일시정지 비율 · 시드 설정 | Unverified |
| SS-30 | 다세대 약점 진단 및 탐색 공간 변이 추적 | Unverified |
| SS-32 | 중단 작업 발견 및 복구 (`InterruptedRecoverySection` / `/recover`) | Unverified |
| SS-35 | 삭제 영향 확인 & 영구 삭제 모달 (`/deletion-impact`) | Unverified |
| SS-38 | 과적합(CSCV/PBO), Holdout, Walk-Forward, 비용/민감도 6종 검증 그리드 | Partially working |
| SS-39 | Walk-Forward 순차 검증 예약 및 실행 (`/walk-forward`) | Unverified |
| SS-42 | 통과 후보 목록 · 필터 · 정렬 · 후보 상세 모달 | Partially working |
| SS-43 | 후보 전략 라이브러리 등록 확인 모달 (`/promote`) | Unverified |
| SS-45 | 후속 탐색 연결 (`/follow-up`) & `설정 수정 후 다시 탐색` | Unverified |
| SS-47 | 인쇄용 탐색 보고서 (`/strategy-search/report` & 모달) | Unverified |
| SS-48 | 탐색 결과 비교 모달 & `/strategy-search/compare` | Partially working |
| SS-50 | 과거 탐색 아카이브 및 복원 (`/archive`, `/restore`) | Unverified |
| SS-51 | 외부 거래소 캔들 백필 & 유료 외부 AI 해석 호출 | Externally blocked |

## 순서와 완료 기준

1. [현재 상태](02_REXTORA_CURRENT_STATUS.md)의 여섯 실패 파일/8개 단언을 각각 판정한다. 이전 색·컴포넌트 이름이 그대로 필요한 계약인지 확인한 뒤 레거시와 V5 테스트를 구분한다. 단언 삭제로 처리하지 않는다.
2. 모바일/데스크톱에서 공통 헤더·AI CTA 중복, 상태와 비용의 우선순위, 밀도, 초반 빈 분포를 개선한다. 시장 선택의 실제 허용 집합과 검색 카탈로그를 구분하고 예시 캔들·예상 봉 수·실제 역사 범위를 독립 표시. 전략 설명, 위험·비용 및 최종 검토 모션을 검증한다.
3. 경계가 있는 격리 환경에서 활성→일시정지(평가 증가 중단)→같은 ID 재개, 새로고침, 잘못된 ID와 재발견/중단 복구를 검증한다. 브라우저 폴링과 서버 job lifecycle을 비교하고, 늦은 응답이 선택을 되돌리지 않는지 확인. Canvas·지표·처리량·후보 도착은 서버 데이터만 사용; 일시정지/종료/reduced-motion에서 지속 애니메이션을 중지한다.
4. 완료된 격리 다중 trial 기록으로 SS-38/42/48 및 연결된 비교·보고·검증을 확인. 승인/쓰기 필요 동작(등록, 삭제, 보관 등)은 사용자 실제 데이터에 수행하지 않고 격리 전용. 권한별 저장소 집계 미완·unknown, 다중 전략/seed/한도/후속 분기와 NO_RECOMMENDATION을 검증한다. SS-51은 유료 AI 권한과 역사 캔들 가용성 별도.
5. 6개 지정 화면 크기 및 활성/일시정지/완료 스크린샷·이벤트 기록, 의미 기반 E2E 및 집중 테스트, 타입/린트/빌드. 거래·연구·계좌 경계 및 승인된 Workspace/AI Desk 회귀 확인. 현재 앱 사용성 소유자 승인 전 다음 메뉴 금지.

예상 변경은 `app/strategy-search/page.tsx`, `components/rextora/strategySearch/v5/{StrategySearchV5Workbench,StrategySearchV5Builder,StrategySearchV5Terminal,StrategySearchV5Canvases,StrategySearchV5Overlays}.tsx`, 해당 scoped CSS 및 필요시 v5Constants, 관련 테스트. 공통 셸과 엔진 변경은 승인 범위 밖으로 본다. Workbench 약 1100줄 규모 및 폼/선택/시험/복구·폴링 집중, Builder/Terminal과 기존 Workbench의 병렬 표현, localStorage 선택 키 및 다수 비동기 응답은 상태 경합·사용자 전환 점검 대상. 리팩터링을 H01에서 하지 않는다.

보호: 승인 HTML 3개, 로고/Workspace/AI Desk, `src/lib/rextora/scalpArena/judgment.ts`, `src/lib/rextora/liveExecutionEngine.ts`, canonical Backtest, 비용/검증 규칙, 전체 운영 저장소와 기록.
