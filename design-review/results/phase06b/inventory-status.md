# PHASE 06-B · 기능 재조정

06-A 근거를 계승한다. VERIFIED는 격리 관찰 범위이며 운영 변경 또는 대표의 시각 승인이 아니다. 58·59·77은 정책 제한으로 분류한다.

| ID | 기능 | 구현 | 검증 | 근거 / 제한 | 일반 사용 영향 | 별도 승인 |
|---|---|---|---|---|---|---|
| 01 | 결과 요약 이동 | 기존 연결(소스) · R setResultsTab | VERIFIED | results-v6-integration.spec.ts | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 02 | 후보 비교 이동 | 기존 연결(소스) · R goToSection, C onCompareCandidates | VERIFIED | results-v6-integration.spec.ts | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 03 | 전략 보관함 이동 | 기존 연결(소스) · R sectionToTab | VERIFIED | results-v6-integration.spec.ts | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 04 | 탐색 이력 이동 | 기존 연결(소스) · R goToSection | VERIFIED | results-v6-integration.spec.ts | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 05 | 저장소 관리 이동 | 기존 연결(소스) · R advanced | VERIFIED | results-v6-integration.spec.ts | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 06 | 연구 기록 선택 | 기존 연결(소스) · R selectResearchJobForView, jobId URL | PARTIAL | resultsDeepLinkP1 / resultsSummaryRefreshRuntime / qualifiedResultsBacktestHandoff; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 07 | 결과 새로고침 | 기존 연결(소스) · C refresh, summary GET | PARTIAL | resultsDeepLinkP1 / resultsSummaryRefreshRuntime / qualifiedResultsBacktestHandoff; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 08 | 요약 평가 수 표시 | 기존 연결(소스) · S evaluatedStrategies | PARTIAL | results-v6-integration.spec.ts; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 09 | 기본 합격 수 표시 | 기존 연결(소스) · S qualifiedStrategies | PARTIAL | results-v6-integration.spec.ts; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 10 | 검토 대상 수 표시 | 기존 연결(소스) · S recommendationEligibleStrategies | PARTIAL | resultsSummaryVisual / researchResultsCompletion; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 11 | 단계별 검증 펼치기 | 기존 연결(소스) · C stage-* details | PARTIAL | resultsFinalUx; 개별 펼침 UI 미검증; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 12 | 대표 후보 판단 근거 | 기존 연결(소스) · C primaryCard, D | PARTIAL | resultsReviewSelection / researchResultsCompletion; 개별 UI 미검증; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 13 | 수익률 표시 | 기존 연결(소스) · C netReturn | PARTIAL | results-v6-integration.spec.ts; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 14 | 최대 낙폭 표시 | 기존 연결(소스) · C maxDrawdown | PARTIAL | results-v6-integration.spec.ts; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 15 | 거래 수 표시 | 기존 연결(소스) · C tradeCount | PARTIAL | results-v6-integration.spec.ts; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 16 | 손익비 표시 | 기존 연결(소스) · C profitFactor | PARTIAL | results-v6-integration.spec.ts; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 17 | 비용 근거 확인 | 기존 연결(소스) · C RowDetail, S costStatus | PARTIAL | researchResultsUx 비용 상태 분류; 개별 UI 미검증; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 18 | 안정성 근거 확인 | 기존 연결(소스) · C RowDetail, S robustnessStatus | PARTIAL | researchResultsUx 안정성 분류; 개별 UI 미검증; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 19 | 표본 신뢰도 확인 | 기존 연결(소스) · S sampleConfidence | PARTIAL | researchResultsUx 표본 기준; 개별 UI 미검증; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 20 | 기간별 결과 확인 | 기존 연결(소스) · C RowDetail marketResults | PARTIAL | researchResultsCompletion 다중 시장 분리; 기간별 UI 미검증; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 21 | TOP 10 열기 | 기존 연결(소스) · C results-top10 | PARTIAL | researchTop10AndConfigMgmt 저장·상한; 열기 UI 미검증; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 22 | TOP 후보 선택 | 기존 연결(소스) · C top10 row | PARTIAL | researchTop10AndConfigMgmt 순위; TOP 선택 UI 미검증; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 23 | 순위 변화 확인 | 부분(그룹 이력 미제공) · C rank-change-list | PARTIAL | researchTop10AndConfigMgmt 순위 변화; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 24 | 후보 분포 확인 | 기존 연결(소스) · C CandidateReturnDrawdownPlot | VERIFIED | results-v6-integration.spec.ts | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 25 | 분포 후보 선택 | 기존 연결(소스) · C scatter-selected-context | VERIFIED | results-v6-integration.spec.ts | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 26 | 추천 후보 보기 | 기존 연결(소스) · C setShowAllCandidates | PARTIAL | results-v6-integration.spec.ts; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 27 | 전체 후보 보기 | 기존 연결(소스) · C setShowAllCandidates | PARTIAL | results-v6-integration.spec.ts; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 28 | 후보 검색 | 기존 연결(소스) · C setSearch | VERIFIED | results-v6-integration.spec.ts | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 29 | 후보 정렬 | 기존 연결(소스) · C setSortKey | PARTIAL | results-v6-integration.spec.ts; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 30 | 페이지 크기 | 기존 연결(소스) · C setPageSize | PARTIAL | results-v6-integration.spec.ts; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 31 | 필터 초기화 | 기존 연결(소스) · C resetFilters | PARTIAL | results-v6-integration.spec.ts; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 32 | 등록 상태 필터 | 기존 연결(소스) · C toggleFilter | PARTIAL | resultsRedesignUx 및 격리 E2E 필터 1종·초기화; 개별 조합 미검증; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 33 | 안정성 필터 | 기존 연결(소스) · C toggleFilter | PARTIAL | resultsRedesignUx 및 격리 E2E 필터 1종·초기화; 개별 조합 미검증; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 34 | 비용 필터 | 기존 연결(소스) · C toggleFilter | PARTIAL | resultsRedesignUx 및 격리 E2E 필터 1종·초기화; 개별 조합 미검증; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 35 | 표본 필터 | 기존 연결(소스) · C toggleFilter | PARTIAL | resultsRedesignUx 및 격리 E2E 필터 1종·초기화; 개별 조합 미검증; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 36 | 활성 필터 제거 | 기존 연결(소스) · C activeFilters | PARTIAL | resultsRedesignUx 및 격리 E2E 필터 1종·초기화; 개별 조합 미검증; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 37 | 처음 페이지 | 기존 연결(소스) · C setPage | PARTIAL | results-v6-integration.spec.ts; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 38 | 이전 페이지 | 기존 연결(소스) · C setPage | PARTIAL | results-v6-integration.spec.ts; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 39 | 다음 페이지 | 기존 연결(소스) · C setPage | VERIFIED | results-v6-integration.spec.ts | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 40 | 마지막 페이지 | 기존 연결(소스) · C setPage | PARTIAL | results-v6-integration.spec.ts; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 41 | 후보 상세 펼치기 | 기존 연결(소스) · C RowDetail, setRecDetail | VERIFIED | results-v6-integration.spec.ts | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 42 | 후보 메뉴 열기 | 기존 연결(소스) · C RowMenu | VERIFIED | results-v6-integration.spec.ts | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 43 | 선택 후보 등록 | 기존 연결(소스) · C promoteOne, POST …/promote | PARTIAL | researchResultsCompletion / researchPromotionRouteConcurrency; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 변경 실행 시 권한·명시적 확인 |
| 44 | 대표 후보 일괄 등록 | 기존 연결(소스) · C promoteTop, promoteSelectedTrialsFromJob | PARTIAL | researchResultsCompletion 일괄 등록; UI 변경 미실행; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 변경 실행 시 권한·명시적 확인 |
| 45 | 등록 후 백테스트 | 기존 연결(소스) · C registerThenBacktest | PARTIAL | researchOutcomeAndClustering 등록 연결; 백테스트 시작 미실행; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 변경 실행 시 권한·명시적 확인 |
| 46 | 기존 전략 백테스트 이동 | 기존 연결(소스) · C backtestHref | PARTIAL | resultsDeepLinkP1 / resultsSummaryRefreshRuntime / qualifiedResultsBacktestHandoff; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 47 | 개선 탐색 이동 | 기존 연결(소스) · C RowMenu | PARTIAL | resultsDeepLinkP1 백테스트 연결; 개선 탐색 이동 미검증; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 48 | 탐색 간 비교 | 기존 연결(소스) · Q buildSearchCompareHref | VERIFIED | results-phase06b.spec.ts · 격리 E2E: 비교 선택 및 로드 | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 49 | PDF 보고서 | 기존 연결(소스) · E runExport | PARTIAL | strategySearchExportReport (PDF 실제 출력 제외); 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 50 | CSV 내보내기 | 기존 연결(소스) · E loadSearchJobExportModel | PARTIAL | strategySearchExportReport (PDF 실제 출력 제외); 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 51 | JSON 내보내기 | 기존 연결(소스) · E serializeCustomerExportJson | PARTIAL | strategySearchExportReport (PDF 실제 출력 제외); 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 52 | 보관함 펼침 | 기존 연결(소스) · R setLibraryOpen | VERIFIED | results-v6-integration.spec.ts | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 53 | 보관함 검색 | 기존 연결(소스) · R setLibrarySearch | VERIFIED | results-v6-integration.spec.ts | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 54 | 보관함 정렬 | 기존 연결(소스) · R libraryOrder | PARTIAL | results-v6-integration.spec.ts; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 55 | 보관함 상태 필터 | 기존 연결(소스) · R setCategory, L | PARTIAL | results-v6-integration.spec.ts; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 56 | 보관함 더 보기 | 기존 연결(소스) · R setLibraryShowAll | VERIFIED | results-phase06b.spec.ts · 격리 E2E: 전체 보기·접기와 6개 표시 | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 57 | 전략 이름 변경 | 기존 연결(소스) · R renameDisplay | PARTIAL | results-v6-integration.spec.ts 메뉴 → 이름 변경 대화상자 → 취소; 저장 및 재조회는 별도 격리 검증 필요 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 변경 실행 시 권한·명시적 확인 |
| 58 | 자동 별칭 복원 | 부분(메뉴 숨김) · R updateAutomaticAlias, hidden | BLOCKED | 격리 E2E에서 복원 버튼 숨김 확인; 실행·노출하지 않음 | 정책 제한; 일반 조회 차단 아님 | 노출 정책 변경 시 별도 승인 |
| 59 | 별칭 도구 | 부분(메뉴 숨김) · R updateAutomaticAlias, hidden | BLOCKED | 격리 E2E에서 재생성 버튼 숨김 확인; 실행·노출하지 않음 | 정책 제한; 일반 조회 차단 아님 | 노출 정책 변경 시 별도 승인 |
| 60 | 전략 보관 전환 | 기존 연결(소스) · R setLibraryArchive | PARTIAL | libraryArchiveManagement (UI 변경 미실행); 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 변경 실행 시 권한·명시적 확인 |
| 61 | 전략 삭제 | 기존 연결(소스) · R deleteStrategy | VERIFIED | results-phase06b.spec.ts · 격리 E2E: 미참조 전략 삭제 확인·목록 제거 | 없음(검증 범위 내) | 실행 시 권한·삭제 확인 필요 |
| 62 | 관련 백테스트 조회 | 기존 연결(소스) · R loadRelatedRuns | PARTIAL | useRelatedBacktestRuns + resultsRelatedBacktestRuns.test.tsx; results-v6-integration.spec.ts 합성 응답 오류/재시도; 오류·빈 결과·응답 순서 검증; 실제 저장된 실행 표시 추가 검증 필요 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 63 | 관련 백테스트 삭제 | 기존 연결(소스) · R deleteRelatedRun | VERIFIED | results-phase06b.spec.ts · 격리 E2E: 저장 백테스트 삭제·재조회 404 | 없음(검증 범위 내) | 실행 시 권한·삭제 확인 필요 |
| 64 | 모의매매 준비 | 기존 연결(소스) · R setPaper, paperActionForStrategy | PARTIAL | resultsFinalUx / resultsRedesignUx; 모의매매 실행 안 함; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 변경 실행 시 권한·명시적 확인 |
| 65 | 모의매매 화면 이동 | 기존 연결(소스) · R paperActionForStrategy | VERIFIED | results-phase06b.spec.ts · 격리 E2E: 승인 대기 세션 링크에서 모의매매 URL 이동 | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 66 | 이력 기본/보관 전환 | 기존 연결(소스) · R switchHistoryView | PARTIAL | results-v6-integration.spec.ts 보관/기본 전환; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 67 | 이력 검색 | 기존 연결(소스) · R setHistorySearch | VERIFIED | results-v6-integration.spec.ts | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 68 | 이력 정렬 | 기존 연결(소스) · R setHistorySort | PARTIAL | results-v6-integration.spec.ts; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 69 | 이력 미리보기/전체 | 기존 연결(소스) · R setHistoryOpen | PARTIAL | results-v6-integration.spec.ts; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 70 | 이력 상세/영향 보기 | 기존 연결(소스) · R previewJobImpact | VERIFIED | results-v6-integration.spec.ts | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 71 | 이력 결과 선택 | 기존 연결(소스) · R selectResearchJobForView | PARTIAL | resultsDeepLinkP1 / resultsSummaryRefreshRuntime / qualifiedResultsBacktestHandoff; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 추가 대표 승인 불필요(일반 인증 유지) |
| 72 | 이력 탐색 화면 이동 | 기존 연결(소스) · R strategy-search 링크 | VERIFIED | results-phase06b.spec.ts · 격리 E2E: 이력에서 해당 탐색 URL 이동 | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |
| 73 | 이력 보관 | 기존 연결(소스) · R archiveJob | PARTIAL | researchHistoryManagement (운영 변경 미실행); 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 변경 실행 시 권한·명시적 확인 |
| 74 | 이력 복원 | 기존 연결(소스) · R restoreJob | PARTIAL | researchHistoryManagement (운영 변경 미실행); 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 변경 실행 시 권한·명시적 확인 |
| 75 | 이력 삭제 | 기존 연결(소스) · R deleteJob | PARTIAL | researchHistoryManagement (운영 변경 미실행); 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 변경 실행 시 권한·명시적 확인 |
| 76 | 이력 일괄 관리 | 기존 연결(소스) · R selectHistoryPreset, bulkArchiveSelected, bulkDeleteSelected | PARTIAL | researchHistoryManagement 일괄 보호; UI 변경 미실행; 일부 경로/기존 증거만 확인; 전체 현재 UI·서비스 경로 별도 검증 | 일반 사용 차단 미확인; 해당 경로 추가 검증 필요 | 변경 실행 시 권한·명시적 확인 |
| 77 | 원본 후보 정리 | 연결(정리 승인 필요) · R previewRawTrials, cleanupRawTrials | BLOCKED | 격리 UI에서 미리보기 전 실행 비활성 확인; rawTrialRetentionRouteScope 권한 시험 통과; 운영 정리 미실행 | 정책 제한; 일반 조회 차단 아님 | 운영 정리 별도 승인 |
| 78 | 저장 상태 조회 | 기존 연결(소스) · R refreshStorageSummary | VERIFIED | results-v6-integration.spec.ts | 없음(검증 범위 내) | 추가 대표 승인 불필요(일반 인증 유지) |

집계: VERIFIED 22 / PARTIAL 53 / NOT_VERIFIED 0 / BLOCKED 3 = 78. 부분 항목은 기존 증거만으로 전체 경로를 검증하지 않았다.

77의 UI 확인 및 서버 접근권·보호 대상 검사는 운영 삭제 실행을 의미하지 않는다. 운영 정리는 실행하지 않았다.
