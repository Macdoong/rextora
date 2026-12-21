# V6 요구사항 대응표 · 운영 검증 아님
원본 FUNCTION_INVENTORY.md 번호 기준. 현재 위치는 구현 컴포넌트/핸들러 기준. 동작은 항목명 기준이며 외부 실행은 연결하지 않음.

|번호|기존 동작|현재 위치·데이터|V6 위치|의존성|범위|
|---|---|---|---|---|---|
| 01 | 결과 요약 이동 | R setResultsTab |상단 탭| 기존 URL tab 유지 |시안 표시/조작|
| 02 | 후보 비교 이동 | R goToSection, C onCompareCandidates |상단 탭| 기존 선택 작업 유지 |시안 표시/조작|
| 03 | 전략 보관함 이동 | R sectionToTab |상단 탭| 기존 library URL |시안 표시/조작|
| 04 | 탐색 이력 이동 | R goToSection |상단 탭| 기존 history URL |시안 표시/조작|
| 05 | 저장소 관리 이동 | R advanced |상단 탭| 기존 관리자 권한 확인 |시안 표시/조작|
| 06 | 연구 기록 선택 | R selectResearchJobForView, jobId URL |탐색 선택| 기존 jobId·소유권 |시안 표시/조작|
| 07 | 결과 새로고침 | C refresh, summary GET |탐색 선택| summary 재조회 |미구현/대체 필요|
| 08 | 요약 평가 수 표시 | S evaluatedStrategies |요약·상세| 저장 집계 사용 |시안 표시/조작|
| 09 | 기본 합격 수 표시 | S qualifiedStrategies |요약·상세| 최종 추천과 구별 |시안 표시/조작|
| 10 | 검토 대상 수 표시 | S recommendationEligibleStrategies |요약·상세| 저장 자격 집계 |시안 표시/조작|
| 11 | 단계별 검증 펼치기 | C stage-* details |요약·상세| 단계별 실제 값 |미구현/대체 필요|
| 12 | 대표 후보 판단 근거 | C primaryCard, D |요약·상세| 실제 설명·경고 사용 |시안 표시/조작|
| 13 | 수익률 표시 | C netReturn |요약·상세| null 유지 |시안 표시/조작|
| 14 | 최대 낙폭 표시 | C maxDrawdown |요약·상세| 부호·단위 유지 |시안 표시/조작|
| 15 | 거래 수 표시 | C tradeCount |요약·상세| 실제 거래 수 |시안 표시/조작|
| 16 | 손익비 표시 | C profitFactor |요약·상세| 실제 값 없으면 — |미구현/대체 필요|
| 17 | 비용 근거 확인 | C RowDetail, S costStatus |요약·상세| 비용·스트레스 근거 |시연·일부 인계|
| 18 | 안정성 근거 확인 | C RowDetail, S robustnessStatus |요약·상세| 비용과 별도 표시 |시연·일부 인계|
| 19 | 표본 신뢰도 확인 | S sampleConfidence |요약·상세| 표본 기준 그대로 |미구현/대체 필요|
| 20 | 기간별 결과 확인 | C RowDetail marketResults |요약·상세| 시장·기간별 저장값 |미구현/대체 필요|
| 21 | TOP 10 열기 | C results-top10 |요약·상세| 저장 TOP 10 |미구현/대체 필요|
| 22 | TOP 후보 선택 | C top10 row |요약·상세| 동일 후보 식별자 |시연·일부 인계|
| 23 | 순위 변화 확인 | C rank-change-list |요약·상세| 이전 스냅샷 없으면 미확인 |미구현/대체 필요|
| 24 | 후보 분포 확인 | C CandidateReturnDrawdownPlot |비교 표·산점도| 실제 수익·낙폭 좌표 |시안 표시/조작|
| 25 | 분포 후보 선택 | C scatter-selected-context |비교 표·산점도| 표와 동일 후보 키 |시안 표시/조작|
| 26 | 추천 후보 보기 | C setShowAllCandidates |비교 표·산점도| 기존 추천 집합 |시안 표시/조작|
| 27 | 전체 후보 보기 | C setShowAllCandidates |비교 표·산점도| 기존 전체 집합 |시안 표시/조작|
| 28 | 후보 검색 | C setSearch |비교 표·산점도| 클라이언트 필터 |시안 표시/조작|
| 29 | 후보 정렬 | C setSortKey |비교 표·산점도| 실제 정렬 키 보존 |시안 표시/조작|
| 30 | 페이지 크기 | C setPageSize |비교 표·산점도| 기존 허용 크기 |시안 표시/조작|
| 31 | 필터 초기화 | C resetFilters |비교 표·산점도| 상태 초기화 |시안 표시/조작|
| 32 | 등록 상태 필터 | C toggleFilter |비교 표·산점도| 등록 상태 근거 |시안 표시/조작|
| 33 | 안정성 필터 | C toggleFilter |비교 표·산점도| 실제 안정성 결과 |시안 표시/조작|
| 34 | 비용 필터 | C toggleFilter |비교 표·산점도| 실제 비용 결과 |시안 표시/조작|
| 35 | 표본 필터 | C toggleFilter |비교 표·산점도| 실제 표본 분류 |시안 표시/조작|
| 36 | 활성 필터 제거 | C activeFilters |비교 표·산점도| 동일 상태 갱신 |미구현/대체 필요|
| 37 | 처음 페이지 | C setPage |비교 표·산점도| 페이지 상태 |시안 표시/조작|
| 38 | 이전 페이지 | C setPage |비교 표·산점도| 페이지 상태 |시안 표시/조작|
| 39 | 다음 페이지 | C setPage |비교 표·산점도| 페이지 상태 |시안 표시/조작|
| 40 | 마지막 페이지 | C setPage |비교 표·산점도| 페이지 상태 |시안 표시/조작|
| 41 | 후보 상세 펼치기 | C RowDetail, setRecDetail |비교 표·산점도| 저장 근거 식별 |시안 표시/조작|
| 42 | 후보 메뉴 열기 | C RowMenu |비교 표·산점도| 조건별 메뉴 유지 |미구현/대체 필요|
| 43 | 선택 후보 등록 | C promoteOne, POST …/promote |전략 상세| 기존 등록 API·자격 검사 |시연·일부 인계|
| 44 | 대표 후보 일괄 등록 | C promoteTop, promoteSelectedTrialsFromJob |전략 상세| 기존 서버 자격 검사 |미구현/대체 필요|
| 45 | 등록 후 백테스트 | C registerThenBacktest |전략 상세| 등록 응답 ID로 이동 |시연·일부 인계|
| 46 | 기존 전략 백테스트 이동 | C backtestHref |전략 상세| canonical strategyId·출처 |시연·일부 인계|
| 47 | 개선 탐색 이동 | C RowMenu |전략 상세| jobId·iteration 전달 |시연·일부 인계|
| 48 | 탐색 간 비교 | Q buildSearchCompareHref |상단 작업| 정상 완료·동일군 기준 |시연·일부 인계|
| 49 | PDF 보고서 | E runExport |상단 작업| 기존 보고서 라우트 |시연·일부 인계|
| 50 | CSV 내보내기 | E loadSearchJobExportModel |상단 작업| 기존 고객용 직렬화 |시연·일부 인계|
| 51 | JSON 내보내기 | E serializeCustomerExportJson |상단 작업| 기존 고객용 직렬화 |시연·일부 인계|
| 52 | 보관함 펼침 | R setLibraryOpen |보관함| UI 상태 |시연·일부 인계|
| 53 | 보관함 검색 | R setLibrarySearch |보관함| 기존 목록 필터 |시연·일부 인계|
| 54 | 보관함 정렬 | R libraryOrder |보관함| 수익/거래 수 |시연·일부 인계|
| 55 | 보관함 상태 필터 | R setCategory, L |보관함| 기존 분류 함수 |시연·일부 인계|
| 56 | 보관함 더 보기 | R setLibraryShowAll |보관함| 미리보기 제한 유지 |미구현/대체 필요|
| 57 | 전략 이름 변경 | R renameDisplay |보관함| strategies rename |시연·일부 인계|
| 58 | 자동 별칭 복원 | R updateAutomaticAlias, hidden |보관함| 숨김 정책·기존 API |시연·일부 인계|
| 59 | 별칭 도구 | R updateAutomaticAlias, hidden |보관함| 실제 허용 작업 재확인 |미구현/대체 필요|
| 60 | 전략 보관 전환 | R setLibraryArchive |보관함| strategies archive |시연·일부 인계|
| 61 | 전략 삭제 | R deleteStrategy |보관함| 참조·영향 확인 |시연·일부 인계|
| 62 | 관련 백테스트 조회 | R loadRelatedRuns |보관함| backtest/run?allSymbols |시연·일부 인계|
| 63 | 관련 백테스트 삭제 | R deleteRelatedRun |보관함| runId 권한·확인 |시연·일부 인계|
| 64 | 모의매매 준비 | R setPaper, paperActionForStrategy |보관함| 백테스트 근거·멱등키·승인 대기 |시연·일부 인계|
| 65 | 모의매매 화면 이동 | R paperActionForStrategy |보관함| 기존 승인 링크 |시연·일부 인계|
| 66 | 이력 기본/보관 전환 | R switchHistoryView |이력| archivedOnly 조회 |시연·일부 인계|
| 67 | 이력 검색 | R setHistorySearch |이력| 이름·심볼·상태 |시연·일부 인계|
| 68 | 이력 정렬 | R setHistorySort |이력| 기존 정렬 |시연·일부 인계|
| 69 | 이력 미리보기/전체 | R setHistoryOpen |이력| 기존 페이지 범위 |미구현/대체 필요|
| 70 | 이력 상세/영향 보기 | R previewJobImpact |이력| deletion-impact |시연·일부 인계|
| 71 | 이력 결과 선택 | R selectResearchJobForView |이력| jobId 동기화 |시연·일부 인계|
| 72 | 이력 탐색 화면 이동 | R strategy-search 링크 |이력| 기존 jobId 링크 |시연·일부 인계|
| 73 | 이력 보관 | R archiveJob |이력| archive·보호 정책 |시연·일부 인계|
| 74 | 이력 복원 | R restoreJob |이력| restore |시연·일부 인계|
| 75 | 이력 삭제 | R deleteJob |이력| 보호·참조 검사 |시연·일부 인계|
| 76 | 이력 일괄 관리 | R selectHistoryPreset, bulkArchiveSelected, bulkDeleteSelected |이력| 개별 영향 검사·확인 유지 |시연·일부 인계|
| 77 | 원본 후보 정리 | R previewRawTrials, cleanupRawTrials |저장소| raw-trials dry-run·보호 확인 |시연·일부 인계|
| 78 | 저장 상태 조회 | R refreshStorageSummary |저장소| storage-summary 관리자 전용 |시연·일부 인계|
