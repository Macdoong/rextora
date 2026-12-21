# H01 · 현재 상태와 재현 결과

## H06 상태

평가 전 실제 준비 작업과 최근 서버 이벤트의 표시, 일시정지·재개·통신 실패 표시를 보완했다. 기존 기능 집계는 검증 42, 부분 7, 미검증 2, 외부 제약 1이다. [검증표](../../design-review/strategy-search/verification-h06/SS_52_VERIFICATION_MATRIX.md) · [실행 근거](../../design-review/strategy-search/verification-h06/PRODUCTION_INTEGRATION_REPORT.md).

## H05 상태

메뉴 03 V5의 화면과 기존 검증 옵션을 연결했다. 검증 42(과거 증거 포함), 부분 7, 미검증 2, 외부 제약 1이다. 실제 소유자 승인과 운영 3000 전환은 완료되지 않았다. [기능표](../../design-review/strategy-search/verification-h05/SS_52_VERIFICATION_MATRIX.md) · [실행 근거](../../design-review/strategy-search/verification-h05/PRODUCTION_INTEGRATION_REPORT.md).

## H04 상태

전략 탐색 헤더·교육 차트·기간/위험 시각화·연구 코어를 개선하고 완료 탐색의 후속 원본 연결을 추가했다. 전체 52개 기능 재검증 완료는 아니다. [기능표](../../design-review/strategy-search/verification-h04/SS_52_VERIFICATION_MATRIX.md)와 [검증 보고서](../../design-review/strategy-search/verification-h04/PRODUCTION_INTEGRATION_REPORT.md)를 기준으로 확인한다.

H03: 격리 빌드 `OiI6WBdtRMRffpQ59pDBg`에서 Playwright 9 통과/2 스킵, 빌드·타입·대상 린트 통과. 3000번은 기존 빌드 유지. 기능 매트릭스는 검증 42(승계 포함), 부분 4, 미검증 5, 외부 제약 1. [상세](../../design-review/strategy-search/verification-h03/BUILD_RUNTIME_ACTIVATION.md).

## H02 최신 상태

작업 상세와 후보·요약 응답을 동일 job ID/요청 세대에 귀속하고, 조회 실패를 빈 집계나 작업 누락으로 대체하지 않도록 했다. V5에 기존 중단 복구 목록을 연결했다. 브라우저 여섯 크기, 격리 작업 생성·완료·새로고침, 보고서, 비교, 보관/복원 및 이전 응답 격리를 확인했다. 운영 3000번은 기존 빌드 그대로 유지했다. 미검증·부분·직접 미연결 기능은 [52개 매트릭스](../../design-review/strategy-search/verification-h02/SS_52_PRODUCTION_VERIFICATION_MATRIX.md)에 별도 구분했다.

- HEAD `3a4a45d4b142be2142d58fc9ad5c4e713882084b`, branch main. 인수 당시 121 tracked modified, 83 untracked (porcelain 항목 기준, 디렉터리 아래 파일 합계 아님). 기존 변경·증거 보존. 루트 및 상위에서 적용 AGENTS.md 미발견.
- PID 54887 (macdoong, Rextora CWD), 3000: health 200, login 200, 비인증 전략 탐색 307 → /login?next=%2Fstrategy-search. 디스크와 로그인 HTML 모두 `sFfo3rC6_e7O3RI21OxkM`; 확인한 V5 소스 수정 시각은 빌드보다 앞선다. 전체 dirty 트리와 산출물의 바이트 동일성은 증명하지 않음. PID 196/33970/36286은 Rextora CWD의 Python 4173/4174/4175. 각각 루트/루트/비교 페이지 200. 프로세스 재시작 없음.
- 01 Workspace, 02 AI Desk 승인, 03 HTML만 승인. Phase 02 현재. 기존 인증 브라우저 사용 및 로그인 이후의 현재 동작은 이번에 독립 재실행하지 않음.
- 매트릭스에는 52개 ID가 모두 존재하고, **38 verified / 3 partial / 10 unverified / 1 external**은 역사적 분류다. 53 평가/3개 1차 통과와 별도 NO_RECOMMENDATION 기록 확인; 기본 jobs 경로에서 그 두 ID의 원본을 찾지 못했으므로 현재 소유자 저장소와 연결해 주장하지 않는다.
- 녹화 WebM 8개 존재, 기록 바이트 8/8, ffprobe 길이 71.96초 포함 8개 일치. 프로덕션 스크린샷 18개, 키프레임 63개, 비교 HTML 존재. 6/6 뷰포트·IME·키보드·동작 줄이기는 과거 보고. 4개의 404가 요약에 실제 기록되어 있지만 각 요청과 원인을 연결하는 네트워크 증거는 없으므로 “모두 의도된 복구”는 미확인.
- 과거 보호 17/17 주장과 달리 현재 해시 대조는 **14/17**. 불일치: Strategy Search V1, V3.1 HTML 및 `components/rextora/dashboard/workspace-v3.css`. 3개 승인 HTML과 두 보호 엔진은 일치. 차이의 시점/의도를 단정하지 않음.
- 현재 집중 7파일 88검사: **80 통과, 8 실패(6파일)**. V5 Production 테스트 파일 통과. 과거 집중 57/57 및 전체 1188 통과/11 실패·skip 3는 보고서 수치만 확인. 과거 총계와 skip 집계 방식은 원 로그 없이는 확정 불가. 이번 빌드, 타입 검사, 전체 테스트는 새로 실행하지 않음.

## 실패 재현 (현재 실제 경로)

| 파일 (tests/) | 원인 관찰 |
|---|---|
| strategySearchCompletedFinalDesign.test.tsx:156,273 | 완료 화면 추천 타일 배경 및 액션 계층 CSS 문자열 불일치 |
| strategySearchCompletedLastVisualCorrection.test.tsx:236,246 | 3차 액션 override / AI 질문 violet 규칙 미일치 |
| strategySearchCompletedVisualizationOverhaul.test.tsx:357 | 완료 화면 보조 액션 색상 계약 미일치 |
| strategySearchUi.test.ts:62 | 기존 Workbench 이름을 페이지에서 요구, 실제 V5 엔트리 |
| strategySearchVisualBuilder.test.ts:277 | 기존 Workbench 이름을 페이지에서 요구, 실제 V5 엔트리 |
| strategySearchVisualFeedback.test.ts:66 | launch 패널에 흰 배경 CSS 요구, 현재 없음 |

보고서가 처음 세 확장자를 .ts로 적었으나 실제 .tsx다. 문자열 단언이 바뀌었다는 사실은 동작·접근성 회귀가 없다는 증거가 아니다. 새 테스트로 의미를 보존하고 실제 화면 및 기존 하위 경로를 각각 대조해야 한다.

## 검증 경계

폼·API·상태 표시 연결 확인 ≠ 권한 있는 사용자의 실제 동작 확인. 중단/재개는 액션과 기록상 전환이 있으나, 백엔드 일시정지 중 평가 증가 중단 및 같은 ID 재개를 새로 검증하지 않았다. URL/localStorage 복원 및 missing-job 초기화/복구 발견 경로 존재; 워커 프로세스 사망 후 복원은 미검증. 저장소 권한별 표시와 API 수치의 의미(완료 여부/unknown)도 검증 필요. H01에서는 주문·운영 구성을 수정하지 않았다.
