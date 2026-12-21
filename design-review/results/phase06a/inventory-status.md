# PHASE 06-A · Results 기능별 검증

원본 ID는 [78개 기능 목록](../FUNCTION_INVENTORY.md)과 동일하다. VERIFIED는 관찰된 격리 UI 범위이며 운영 변경 성공이나 대표 디자인 승인이 아니다. 과거 증거는 현재 빌드의 실행 증거와 구분한다.

| ID | 기능 | 구현 / 경로 (원본 약어) | 검증 | 근거 | 남은 사항 / 승인 |
|---|---|---|---|---|---|
| 01 | 결과 요약 이동 | 기존 연결(소스) · R setResultsTab | VERIFIED | results-v6-integration.spec.ts | 격리 관찰 범위에 한정; 운영 승인 별도 |
| 02 | 후보 비교 이동 | 기존 연결(소스) · R goToSection, C onCompareCandidates | VERIFIED | results-v6-integration.spec.ts | 격리 관찰 범위에 한정; 운영 승인 별도 |
| 03 | 전략 보관함 이동 | 기존 연결(소스) · R sectionToTab | VERIFIED | results-v6-integration.spec.ts | 격리 관찰 범위에 한정; 운영 승인 별도 |
| 04 | 탐색 이력 이동 | 기존 연결(소스) · R goToSection | VERIFIED | results-v6-integration.spec.ts | 격리 관찰 범위에 한정; 운영 승인 별도 |
| 05 | 저장소 관리 이동 | 기존 연결(소스) · R advanced | VERIFIED | results-v6-integration.spec.ts | 격리 관찰 범위에 한정; 운영 승인 별도 |
| 06 | 연구 기록 선택 | 기존 연결(소스) · R selectResearchJobForView, jobId URL | PARTIAL | resultsDeepLinkP1 / resultsSummaryRefreshRuntime / qualifiedResultsBacktestHandoff | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 07 | 결과 새로고침 | 기존 연결(소스) · C refresh, summary GET | PARTIAL | resultsDeepLinkP1 / resultsSummaryRefreshRuntime / qualifiedResultsBacktestHandoff | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 08 | 요약 평가 수 표시 | 기존 연결(소스) · S evaluatedStrategies | PARTIAL | results-v6-integration.spec.ts | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 09 | 기본 합격 수 표시 | 기존 연결(소스) · S qualifiedStrategies | PARTIAL | results-v6-integration.spec.ts | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 10 | 검토 대상 수 표시 | 기존 연결(소스) · S recommendationEligibleStrategies | PARTIAL | resultsSummaryVisual / researchResultsCompletion | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 11 | 단계별 검증 펼치기 | 기존 연결(소스) · C stage-* details | PARTIAL | resultsFinalUx; 개별 펼침 UI 미검증 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 12 | 대표 후보 판단 근거 | 기존 연결(소스) · C primaryCard, D | PARTIAL | resultsReviewSelection / researchResultsCompletion; 개별 UI 미검증 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 13 | 수익률 표시 | 기존 연결(소스) · C netReturn | PARTIAL | results-v6-integration.spec.ts | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 14 | 최대 낙폭 표시 | 기존 연결(소스) · C maxDrawdown | PARTIAL | results-v6-integration.spec.ts | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 15 | 거래 수 표시 | 기존 연결(소스) · C tradeCount | PARTIAL | results-v6-integration.spec.ts | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 16 | 손익비 표시 | 기존 연결(소스) · C profitFactor | PARTIAL | results-v6-integration.spec.ts | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 17 | 비용 근거 확인 | 기존 연결(소스) · C RowDetail, S costStatus | PARTIAL | researchResultsUx 비용 상태 분류; 개별 UI 미검증 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 18 | 안정성 근거 확인 | 기존 연결(소스) · C RowDetail, S robustnessStatus | PARTIAL | researchResultsUx 안정성 분류; 개별 UI 미검증 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 19 | 표본 신뢰도 확인 | 기존 연결(소스) · S sampleConfidence | PARTIAL | researchResultsUx 표본 기준; 개별 UI 미검증 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 20 | 기간별 결과 확인 | 기존 연결(소스) · C RowDetail marketResults | PARTIAL | researchResultsCompletion 다중 시장 분리; 기간별 UI 미검증 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 21 | TOP 10 열기 | 기존 연결(소스) · C results-top10 | PARTIAL | researchTop10AndConfigMgmt 저장·상한; 열기 UI 미검증 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 22 | TOP 후보 선택 | 기존 연결(소스) · C top10 row | PARTIAL | researchTop10AndConfigMgmt 순위; TOP 선택 UI 미검증 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 23 | 순위 변화 확인 | 부분(그룹 이력 미제공) · C rank-change-list | PARTIAL | researchTop10AndConfigMgmt 순위 변화 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 24 | 후보 분포 확인 | 기존 연결(소스) · C CandidateReturnDrawdownPlot | VERIFIED | results-v6-integration.spec.ts | 격리 관찰 범위에 한정; 운영 승인 별도 |
| 25 | 분포 후보 선택 | 기존 연결(소스) · C scatter-selected-context | VERIFIED | results-v6-integration.spec.ts | 격리 관찰 범위에 한정; 운영 승인 별도 |
| 26 | 추천 후보 보기 | 기존 연결(소스) · C setShowAllCandidates | PARTIAL | results-v6-integration.spec.ts | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 27 | 전체 후보 보기 | 기존 연결(소스) · C setShowAllCandidates | PARTIAL | results-v6-integration.spec.ts | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 28 | 후보 검색 | 기존 연결(소스) · C setSearch | VERIFIED | results-v6-integration.spec.ts | 격리 관찰 범위에 한정; 운영 승인 별도 |
| 29 | 후보 정렬 | 기존 연결(소스) · C setSortKey | PARTIAL | results-v6-integration.spec.ts | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 30 | 페이지 크기 | 기존 연결(소스) · C setPageSize | PARTIAL | results-v6-integration.spec.ts | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 31 | 필터 초기화 | 기존 연결(소스) · C resetFilters | PARTIAL | results-v6-integration.spec.ts | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 32 | 등록 상태 필터 | 기존 연결(소스) · C toggleFilter | PARTIAL | resultsRedesignUx 및 격리 E2E 필터 1종·초기화; 개별 조합 미검증 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 33 | 안정성 필터 | 기존 연결(소스) · C toggleFilter | PARTIAL | resultsRedesignUx 및 격리 E2E 필터 1종·초기화; 개별 조합 미검증 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 34 | 비용 필터 | 기존 연결(소스) · C toggleFilter | PARTIAL | resultsRedesignUx 및 격리 E2E 필터 1종·초기화; 개별 조합 미검증 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 35 | 표본 필터 | 기존 연결(소스) · C toggleFilter | PARTIAL | resultsRedesignUx 및 격리 E2E 필터 1종·초기화; 개별 조합 미검증 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 36 | 활성 필터 제거 | 기존 연결(소스) · C activeFilters | PARTIAL | resultsRedesignUx 및 격리 E2E 필터 1종·초기화; 개별 조합 미검증 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 37 | 처음 페이지 | 기존 연결(소스) · C setPage | PARTIAL | results-v6-integration.spec.ts | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 38 | 이전 페이지 | 기존 연결(소스) · C setPage | PARTIAL | results-v6-integration.spec.ts | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 39 | 다음 페이지 | 기존 연결(소스) · C setPage | VERIFIED | results-v6-integration.spec.ts | 격리 관찰 범위에 한정; 운영 승인 별도 |
| 40 | 마지막 페이지 | 기존 연결(소스) · C setPage | PARTIAL | results-v6-integration.spec.ts | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 41 | 후보 상세 펼치기 | 기존 연결(소스) · C RowDetail, setRecDetail | VERIFIED | results-v6-integration.spec.ts | 격리 관찰 범위에 한정; 운영 승인 별도 |
| 42 | 후보 메뉴 열기 | 기존 연결(소스) · C RowMenu | VERIFIED | results-v6-integration.spec.ts | 격리 관찰 범위에 한정; 운영 승인 별도 |
| 43 | 선택 후보 등록 | 기존 연결(소스) · C promoteOne, POST …/promote | PARTIAL | researchResultsCompletion / researchPromotionRouteConcurrency | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 44 | 대표 후보 일괄 등록 | 기존 연결(소스) · C promoteTop, promoteSelectedTrialsFromJob | PARTIAL | researchResultsCompletion 일괄 등록; UI 변경 미실행 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 45 | 등록 후 백테스트 | 기존 연결(소스) · C registerThenBacktest | PARTIAL | researchOutcomeAndClustering 등록 연결; 백테스트 시작 미실행 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 46 | 기존 전략 백테스트 이동 | 기존 연결(소스) · C backtestHref | PARTIAL | resultsDeepLinkP1 / resultsSummaryRefreshRuntime / qualifiedResultsBacktestHandoff | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 47 | 개선 탐색 이동 | 기존 연결(소스) · C RowMenu | PARTIAL | resultsDeepLinkP1 백테스트 연결; 개선 탐색 이동 미검증 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 48 | 탐색 간 비교 | 기존 연결(소스) · Q buildSearchCompareHref | NOT_VERIFIED | 비교 링크 연결 유지; 개별 이동 미검증 | 개별 실행 미검증; 허용된 격리 조건 필요 |
| 49 | PDF 보고서 | 기존 연결(소스) · E runExport | PARTIAL | strategySearchExportReport (PDF 실제 출력 제외) | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 50 | CSV 내보내기 | 기존 연결(소스) · E loadSearchJobExportModel | PARTIAL | strategySearchExportReport (PDF 실제 출력 제외) | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 51 | JSON 내보내기 | 기존 연결(소스) · E serializeCustomerExportJson | PARTIAL | strategySearchExportReport (PDF 실제 출력 제외) | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 52 | 보관함 펼침 | 기존 연결(소스) · R setLibraryOpen | VERIFIED | results-v6-integration.spec.ts | 격리 관찰 범위에 한정; 운영 승인 별도 |
| 53 | 보관함 검색 | 기존 연결(소스) · R setLibrarySearch | VERIFIED | results-v6-integration.spec.ts | 격리 관찰 범위에 한정; 운영 승인 별도 |
| 54 | 보관함 정렬 | 기존 연결(소스) · R libraryOrder | PARTIAL | results-v6-integration.spec.ts | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 55 | 보관함 상태 필터 | 기존 연결(소스) · R setCategory, L | PARTIAL | results-v6-integration.spec.ts | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 56 | 보관함 더 보기 | 기존 연결(소스) · R setLibraryShowAll | NOT_VERIFIED | 기존 연결 유지; 운영 변경 미실행 | 개별 실행 미검증; 허용된 격리 조건 필요 |
| 57 | 전략 이름 변경 | 기존 연결(소스) · R renameDisplay | PARTIAL | results-v6-integration.spec.ts 메뉴 → 이름 변경 대화상자 → 취소 | 저장 및 재조회는 별도 격리 검증 필요 |
| 58 | 자동 별칭 복원 | 부분(메뉴 숨김) · R updateAutomaticAlias, hidden | BLOCKED | 기존 연결 유지; 운영 변경 미실행 | 기존 숨김 정책 유지; 노출 승인 필요 |
| 59 | 별칭 도구 | 부분(메뉴 숨김) · R updateAutomaticAlias, hidden | BLOCKED | 기존 연결 유지; 운영 변경 미실행 | 기존 숨김 정책 유지; 노출 승인 필요 |
| 60 | 전략 보관 전환 | 기존 연결(소스) · R setLibraryArchive | PARTIAL | libraryArchiveManagement (UI 변경 미실행) | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 61 | 전략 삭제 | 기존 연결(소스) · R deleteStrategy | NOT_VERIFIED | 기존 연결 유지; 운영 변경 미실행 | 개별 실행 미검증; 허용된 격리 조건 필요 |
| 62 | 관련 백테스트 조회 | 기존 연결(소스) · R loadRelatedRuns | PARTIAL | useRelatedBacktestRuns + resultsRelatedBacktestRuns.test.tsx; results-v6-integration.spec.ts 합성 응답 오류/재시도 | 오류·빈 결과·응답 순서 검증; 실제 저장된 실행 표시 추가 검증 필요 |
| 63 | 관련 백테스트 삭제 | 기존 연결(소스) · R deleteRelatedRun | NOT_VERIFIED | 기존 연결 유지; 운영 변경 미실행 | 개별 실행 미검증; 허용된 격리 조건 필요 |
| 64 | 모의매매 준비 | 기존 연결(소스) · R setPaper, paperActionForStrategy | PARTIAL | resultsFinalUx / resultsRedesignUx; 모의매매 실행 안 함 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 65 | 모의매매 화면 이동 | 기존 연결(소스) · R paperActionForStrategy | NOT_VERIFIED | 기존 연결 유지; 운영 변경 미실행 | 개별 실행 미검증; 허용된 격리 조건 필요 |
| 66 | 이력 기본/보관 전환 | 기존 연결(소스) · R switchHistoryView | PARTIAL | results-v6-integration.spec.ts 보관/기본 전환 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 67 | 이력 검색 | 기존 연결(소스) · R setHistorySearch | VERIFIED | results-v6-integration.spec.ts | 격리 관찰 범위에 한정; 운영 승인 별도 |
| 68 | 이력 정렬 | 기존 연결(소스) · R setHistorySort | PARTIAL | results-v6-integration.spec.ts | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 69 | 이력 미리보기/전체 | 기존 연결(소스) · R setHistoryOpen | PARTIAL | results-v6-integration.spec.ts | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 70 | 이력 상세/영향 보기 | 기존 연결(소스) · R previewJobImpact | VERIFIED | results-v6-integration.spec.ts | 격리 관찰 범위에 한정; 운영 승인 별도 |
| 71 | 이력 결과 선택 | 기존 연결(소스) · R selectResearchJobForView | PARTIAL | resultsDeepLinkP1 / resultsSummaryRefreshRuntime / qualifiedResultsBacktestHandoff | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 72 | 이력 탐색 화면 이동 | 기존 연결(소스) · R strategy-search 링크 | NOT_VERIFIED | 기존 연결 유지; 운영 변경 미실행 | 개별 실행 미검증; 허용된 격리 조건 필요 |
| 73 | 이력 보관 | 기존 연결(소스) · R archiveJob | PARTIAL | researchHistoryManagement (운영 변경 미실행) | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 74 | 이력 복원 | 기존 연결(소스) · R restoreJob | PARTIAL | researchHistoryManagement (운영 변경 미실행) | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 75 | 이력 삭제 | 기존 연결(소스) · R deleteJob | PARTIAL | researchHistoryManagement (운영 변경 미실행) | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 76 | 이력 일괄 관리 | 기존 연결(소스) · R selectHistoryPreset, bulkArchiveSelected, bulkDeleteSelected | PARTIAL | researchHistoryManagement 일괄 보호; UI 변경 미실행 | 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 |
| 77 | 원본 후보 정리 | 연결(정리 승인 필요) · R previewRawTrials, cleanupRawTrials | BLOCKED | 운영 정리 미실행 | 운영 정리 금지; 별도 승인 필요 |
| 78 | 저장 상태 조회 | 기존 연결(소스) · R refreshStorageSummary | VERIFIED | results-v6-integration.spec.ts | 격리 관찰 범위에 한정; 운영 승인 별도 |

집계: VERIFIED 16 / PARTIAL 53 / NOT_VERIFIED 6 / BLOCKED 3 = 78. 57번은 대화상자, 62번은 오류·빈 결과에 한해 신규 증거가 있어 PARTIAL로 이동했다. 기존 서비스 증거는 [05-E](../phase05e/inventory-status.md) 및 [03](../phase03/inventory-review.md) 참조.
