# PHASE 03 · 기능별 검증 범위

원본 78개 매핑 기준. 격리 테스트는 운영 데이터 변경을 뜻하지 않는다. 부분·미검증 항목은 개별 실행 완료로 간주하지 않는다.

번호 | 기능 | 검증 범위 | 근거
---|---|---|---
| 01 | 결과 요약 이동 | 격리 브라우저 | results-v6-integration.spec.ts |
| 02 | 후보 비교 이동 | 격리 브라우저 | results-v6-integration.spec.ts |
| 03 | 전략 보관함 이동 | 격리 브라우저 | results-v6-integration.spec.ts |
| 04 | 탐색 이력 이동 | 격리 브라우저 | results-v6-integration.spec.ts |
| 05 | 저장소 관리 이동 | 격리 브라우저 | results-v6-integration.spec.ts |
| 06 | 연구 기록 선택 | 단위·연결 | resultsDeepLinkP1 / resultsSummaryRefreshRuntime / qualifiedResultsBacktestHandoff |
| 07 | 결과 새로고침 | 단위·연결 | resultsDeepLinkP1 / resultsSummaryRefreshRuntime / qualifiedResultsBacktestHandoff |
| 08 | 요약 평가 수 표시 | 격리 브라우저 | results-v6-integration.spec.ts |
| 09 | 기본 합격 수 표시 | 격리 브라우저 | results-v6-integration.spec.ts |
| 10 | 검토 대상 수 표시 | 단위·부분 | resultsSummaryVisual / researchResultsCompletion |
| 11 | 단계별 검증 펼치기 | 구조·부분 | resultsFinalUx; 개별 펼침 UI 미검증 |
| 12 | 대표 후보 판단 근거 | 단위·부분 | resultsReviewSelection / researchResultsCompletion; 개별 UI 미검증 |
| 13 | 수익률 표시 | 격리 브라우저 | results-v6-integration.spec.ts |
| 14 | 최대 낙폭 표시 | 격리 브라우저 | results-v6-integration.spec.ts |
| 15 | 거래 수 표시 | 격리 브라우저 | results-v6-integration.spec.ts |
| 16 | 손익비 표시 | 격리 브라우저 | results-v6-integration.spec.ts |
| 17 | 비용 근거 확인 | 단위·부분 | researchResultsUx 비용 상태 분류; 개별 UI 미검증 |
| 18 | 안정성 근거 확인 | 단위·부분 | researchResultsUx 안정성 분류; 개별 UI 미검증 |
| 19 | 표본 신뢰도 확인 | 단위·부분 | researchResultsUx 표본 기준; 개별 UI 미검증 |
| 20 | 기간별 결과 확인 | 단위·부분 | researchResultsCompletion 다중 시장 분리; 기간별 UI 미검증 |
| 21 | TOP 10 열기 | 격리 서비스·부분 | researchTop10AndConfigMgmt 저장·상한; 열기 UI 미검증 |
| 22 | TOP 후보 선택 | 단위·부분 | researchTop10AndConfigMgmt 순위; TOP 선택 UI 미검증 |
| 23 | 순위 변화 확인 | 격리 서비스 | researchTop10AndConfigMgmt 순위 변화 |
| 24 | 후보 분포 확인 | 격리 브라우저 | results-v6-integration.spec.ts |
| 25 | 분포 후보 선택 | 격리 브라우저 | results-v6-integration.spec.ts |
| 26 | 추천 후보 보기 | 격리 브라우저 | results-v6-integration.spec.ts |
| 27 | 전체 후보 보기 | 격리 브라우저 | results-v6-integration.spec.ts |
| 28 | 후보 검색 | 격리 브라우저 | results-v6-integration.spec.ts |
| 29 | 후보 정렬 | 격리 브라우저 | results-v6-integration.spec.ts |
| 30 | 페이지 크기 | 격리 브라우저 | results-v6-integration.spec.ts |
| 31 | 필터 초기화 | 격리 브라우저 | results-v6-integration.spec.ts |
| 32 | 등록 상태 필터 | 부분 확인 | resultsRedesignUx 및 격리 E2E 필터 1종·초기화; 개별 조합 미검증 |
| 33 | 안정성 필터 | 부분 확인 | resultsRedesignUx 및 격리 E2E 필터 1종·초기화; 개별 조합 미검증 |
| 34 | 비용 필터 | 부분 확인 | resultsRedesignUx 및 격리 E2E 필터 1종·초기화; 개별 조합 미검증 |
| 35 | 표본 필터 | 부분 확인 | resultsRedesignUx 및 격리 E2E 필터 1종·초기화; 개별 조합 미검증 |
| 36 | 활성 필터 제거 | 부분 확인 | resultsRedesignUx 및 격리 E2E 필터 1종·초기화; 개별 조합 미검증 |
| 37 | 처음 페이지 | 격리 브라우저 | results-v6-integration.spec.ts |
| 38 | 이전 페이지 | 격리 브라우저 | results-v6-integration.spec.ts |
| 39 | 다음 페이지 | 격리 브라우저 | results-v6-integration.spec.ts |
| 40 | 마지막 페이지 | 격리 브라우저 | results-v6-integration.spec.ts |
| 41 | 후보 상세 펼치기 | 격리 브라우저 | results-v6-integration.spec.ts |
| 42 | 후보 메뉴 열기 | 격리 브라우저 | results-v6-integration.spec.ts |
| 43 | 선택 후보 등록 | 격리 서비스 | researchResultsCompletion / researchPromotionRouteConcurrency |
| 44 | 대표 후보 일괄 등록 | 격리 서비스·부분 | researchResultsCompletion 일괄 등록; UI 변경 미실행 |
| 45 | 등록 후 백테스트 | 격리 서비스·부분 | researchOutcomeAndClustering 등록 연결; 백테스트 시작 미실행 |
| 46 | 기존 전략 백테스트 이동 | 단위·연결 | resultsDeepLinkP1 / resultsSummaryRefreshRuntime / qualifiedResultsBacktestHandoff |
| 47 | 개선 탐색 이동 | 단위·부분 | resultsDeepLinkP1 백테스트 연결; 개선 탐색 이동 미검증 |
| 48 | 탐색 간 비교 | 미검증 | 비교 링크 연결 유지; 개별 이동 미검증 |
| 49 | PDF 보고서 | 격리 직렬화 | strategySearchExportReport (PDF 실제 출력 제외) |
| 50 | CSV 내보내기 | 격리 직렬화 | strategySearchExportReport (PDF 실제 출력 제외) |
| 51 | JSON 내보내기 | 격리 직렬화 | strategySearchExportReport (PDF 실제 출력 제외) |
| 52 | 보관함 펼침 | 격리 브라우저 | results-v6-integration.spec.ts |
| 53 | 보관함 검색 | 격리 브라우저 | results-v6-integration.spec.ts |
| 54 | 보관함 정렬 | 격리 브라우저 | results-v6-integration.spec.ts |
| 55 | 보관함 상태 필터 | 격리 브라우저 | results-v6-integration.spec.ts |
| 56 | 보관함 더 보기 | 개별 실행 미검증 | 기존 연결 유지; 운영 변경 미실행 |
| 57 | 전략 이름 변경 | 개별 실행 미검증 | 기존 연결 유지; 운영 변경 미실행 |
| 58 | 자동 별칭 복원 | 개별 실행 미검증 | 기존 연결 유지; 운영 변경 미실행 |
| 59 | 별칭 도구 | 개별 실행 미검증 | 기존 연결 유지; 운영 변경 미실행 |
| 60 | 전략 보관 전환 | 격리 태그 | libraryArchiveManagement (UI 변경 미실행) |
| 61 | 전략 삭제 | 개별 실행 미검증 | 기존 연결 유지; 운영 변경 미실행 |
| 62 | 관련 백테스트 조회 | 개별 실행 미검증 | 기존 연결 유지; 운영 변경 미실행 |
| 63 | 관련 백테스트 삭제 | 개별 실행 미검증 | 기존 연결 유지; 운영 변경 미실행 |
| 64 | 모의매매 준비 | 부분 확인 | resultsFinalUx / resultsRedesignUx; 모의매매 실행 안 함 |
| 65 | 모의매매 화면 이동 | 개별 실행 미검증 | 기존 연결 유지; 운영 변경 미실행 |
| 66 | 이력 기본/보관 전환 | 격리 브라우저 | results-v6-integration.spec.ts 보관/기본 전환 |
| 67 | 이력 검색 | 격리 브라우저 | results-v6-integration.spec.ts |
| 68 | 이력 정렬 | 격리 브라우저 | results-v6-integration.spec.ts |
| 69 | 이력 미리보기/전체 | 격리 브라우저 | results-v6-integration.spec.ts |
| 70 | 이력 상세/영향 보기 | 격리 브라우저 | results-v6-integration.spec.ts |
| 71 | 이력 결과 선택 | 단위·연결 | resultsDeepLinkP1 / resultsSummaryRefreshRuntime / qualifiedResultsBacktestHandoff |
| 72 | 이력 탐색 화면 이동 | 개별 실행 미검증 | 기존 연결 유지; 운영 변경 미실행 |
| 73 | 이력 보관 | 격리 서비스 | researchHistoryManagement (운영 변경 미실행) |
| 74 | 이력 복원 | 격리 서비스 | researchHistoryManagement (운영 변경 미실행) |
| 75 | 이력 삭제 | 격리 서비스 | researchHistoryManagement (운영 변경 미실행) |
| 76 | 이력 일괄 관리 | 단위·부분 | researchHistoryManagement 일괄 보호; UI 변경 미실행 |
| 77 | 원본 후보 정리 | 실행 금지 | 운영 정리 미실행 |
| 78 | 저장 상태 조회 | 격리 브라우저 | results-v6-integration.spec.ts |


