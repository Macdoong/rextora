# Phase 02-C · 78개 기존 기능 확인 범위
원본 매핑의 연결 기준을 유지. 미실행은 성공 판정이 아님. 격리 데이터만 사용.

번호 | 기능 | 연결 기준 | 이번 확인
---|---|---|---
 01 | 결과 요약 이동 | R setResultsTab |격리 브라우저 탭 이동
 02 | 후보 비교 이동 | R goToSection, C onCompareCandidates |격리 브라우저 탭 이동
 03 | 전략 보관함 이동 | R sectionToTab |격리 브라우저 탭 이동
 04 | 탐색 이력 이동 | R goToSection |격리 브라우저 탭 이동
 05 | 저장소 관리 이동 | R advanced |격리 브라우저 탭 이동
 06 | 연구 기록 선택 | R selectResearchJobForView, jobId URL |기존 매핑 참조 · 개별 동작 미검증
 07 | 결과 새로고침 | C refresh, summary GET |새로고침 회귀 테스트
 08 | 요약 평가 수 표시 | S evaluatedStrategies |격리 화면 표시 확인 (빈 상태 포함)
 09 | 기본 합격 수 표시 | S qualifiedStrategies |격리 화면 표시 확인 (빈 상태 포함)
 10 | 검토 대상 수 표시 | S recommendationEligibleStrategies |기존 매핑 참조 · 개별 동작 미검증
 11 | 단계별 검증 펼치기 | C stage-* details |기존 매핑 참조 · 개별 동작 미검증
 12 | 대표 후보 판단 근거 | C primaryCard, D |기존 매핑 참조 · 개별 동작 미검증
 13 | 수익률 표시 | C netReturn |격리 화면 표시 확인 (빈 상태 포함)
 14 | 최대 낙폭 표시 | C maxDrawdown |격리 화면 표시 확인 (빈 상태 포함)
 15 | 거래 수 표시 | C tradeCount |격리 화면 표시 확인 (빈 상태 포함)
 16 | 손익비 표시 | C profitFactor |격리 화면 표시 확인 (빈 상태 포함)
 17 | 비용 근거 확인 | C RowDetail, S costStatus |기존 매핑 참조 · 개별 동작 미검증
 18 | 안정성 근거 확인 | C RowDetail, S robustnessStatus |기존 매핑 참조 · 개별 동작 미검증
 19 | 표본 신뢰도 확인 | S sampleConfidence |기존 매핑 참조 · 개별 동작 미검증
 20 | 기간별 결과 확인 | C RowDetail marketResults |기존 매핑 참조 · 개별 동작 미검증
 21 | TOP 10 열기 | C results-top10 |기존 매핑 참조 · 개별 동작 미검증
 22 | TOP 후보 선택 | C top10 row |기존 매핑 참조 · 개별 동작 미검증
 23 | 순위 변화 확인 | C rank-change-list |기존 매핑 참조 · 개별 동작 미검증
 24 | 후보 분포 확인 | C CandidateReturnDrawdownPlot |격리 화면 표시 확인 (빈 상태 포함)
 25 | 분포 후보 선택 | C scatter-selected-context |기존 매핑 참조 · 개별 동작 미검증
 26 | 추천 후보 보기 | C setShowAllCandidates |기존 매핑 참조 · 개별 동작 미검증
 27 | 전체 후보 보기 | C setShowAllCandidates |기존 매핑 참조 · 개별 동작 미검증
 28 | 후보 검색 | C setSearch |기존 매핑 참조 · 개별 동작 미검증
 29 | 후보 정렬 | C setSortKey |기존 매핑 참조 · 개별 동작 미검증
 30 | 페이지 크기 | C setPageSize |기존 매핑 참조 · 개별 동작 미검증
 31 | 필터 초기화 | C resetFilters |기존 매핑 참조 · 개별 동작 미검증
 32 | 등록 상태 필터 | C toggleFilter |기존 매핑 참조 · 개별 동작 미검증
 33 | 안정성 필터 | C toggleFilter |기존 매핑 참조 · 개별 동작 미검증
 34 | 비용 필터 | C toggleFilter |기존 매핑 참조 · 개별 동작 미검증
 35 | 표본 필터 | C toggleFilter |기존 매핑 참조 · 개별 동작 미검증
 36 | 활성 필터 제거 | C activeFilters |기존 매핑 참조 · 개별 동작 미검증
 37 | 처음 페이지 | C setPage |기존 매핑 참조 · 개별 동작 미검증
 38 | 이전 페이지 | C setPage |기존 매핑 참조 · 개별 동작 미검증
 39 | 다음 페이지 | C setPage |기존 매핑 참조 · 개별 동작 미검증
 40 | 마지막 페이지 | C setPage |기존 매핑 참조 · 개별 동작 미검증
 41 | 후보 상세 펼치기 | C RowDetail, setRecDetail |격리 브라우저 전략 상세 버튼
 42 | 후보 메뉴 열기 | C RowMenu |기존 매핑 참조 · 개별 동작 미검증
 43 | 선택 후보 등록 | C promoteOne, POST …/promote |변경 작업 미실행
 44 | 대표 후보 일괄 등록 | C promoteTop, promoteSelectedTrialsFromJob |변경 작업 미실행
 45 | 등록 후 백테스트 | C registerThenBacktest |변경 작업 미실행
 46 | 기존 전략 백테스트 이동 | C backtestHref |기존 매핑 참조 · 개별 동작 미검증
 47 | 개선 탐색 이동 | C RowMenu |기존 매핑 참조 · 개별 동작 미검증
 48 | 탐색 간 비교 | Q buildSearchCompareHref |기존 매핑 참조 · 개별 동작 미검증
 49 | PDF 보고서 | E runExport |기존 매핑 참조 · 개별 동작 미검증
 50 | CSV 내보내기 | E loadSearchJobExportModel |기존 매핑 참조 · 개별 동작 미검증
 51 | JSON 내보내기 | E serializeCustomerExportJson |기존 매핑 참조 · 개별 동작 미검증
 52 | 보관함 펼침 | R setLibraryOpen |격리 화면 표시 확인 (빈 상태 포함)
 53 | 보관함 검색 | R setLibrarySearch |기존 매핑 참조 · 개별 동작 미검증
 54 | 보관함 정렬 | R libraryOrder |기존 매핑 참조 · 개별 동작 미검증
 55 | 보관함 상태 필터 | R setCategory, L |기존 매핑 참조 · 개별 동작 미검증
 56 | 보관함 더 보기 | R setLibraryShowAll |기존 매핑 참조 · 개별 동작 미검증
 57 | 전략 이름 변경 | R renameDisplay |변경 작업 미실행
 58 | 자동 별칭 복원 | R updateAutomaticAlias, hidden |변경 작업 미실행
 59 | 별칭 도구 | R updateAutomaticAlias, hidden |기존 매핑 참조 · 개별 동작 미검증
 60 | 전략 보관 전환 | R setLibraryArchive |변경 작업 미실행
 61 | 전략 삭제 | R deleteStrategy |변경 작업 미실행
 62 | 관련 백테스트 조회 | R loadRelatedRuns |기존 매핑 참조 · 개별 동작 미검증
 63 | 관련 백테스트 삭제 | R deleteRelatedRun |변경 작업 미실행
 64 | 모의매매 준비 | R setPaper, paperActionForStrategy |변경 작업 미실행
 65 | 모의매매 화면 이동 | R paperActionForStrategy |기존 매핑 참조 · 개별 동작 미검증
 66 | 이력 기본/보관 전환 | R switchHistoryView |기존 매핑 참조 · 개별 동작 미검증
 67 | 이력 검색 | R setHistorySearch |기존 매핑 참조 · 개별 동작 미검증
 68 | 이력 정렬 | R setHistorySort |기존 매핑 참조 · 개별 동작 미검증
 69 | 이력 미리보기/전체 | R setHistoryOpen |기존 매핑 참조 · 개별 동작 미검증
 70 | 이력 상세/영향 보기 | R previewJobImpact |기존 매핑 참조 · 개별 동작 미검증
 71 | 이력 결과 선택 | R selectResearchJobForView |기존 매핑 참조 · 개별 동작 미검증
 72 | 이력 탐색 화면 이동 | R strategy-search 링크 |기존 매핑 참조 · 개별 동작 미검증
 73 | 이력 보관 | R archiveJob |변경 작업 미실행
 74 | 이력 복원 | R restoreJob |변경 작업 미실행
 75 | 이력 삭제 | R deleteJob |변경 작업 미실행
 76 | 이력 일괄 관리 | R selectHistoryPreset, bulkArchiveSelected, bulkDeleteSelected |변경 작업 미실행
 77 | 원본 후보 정리 | R previewRawTrials, cleanupRawTrials |변경 작업 미실행
 78 | 저장 상태 조회 | R refreshStorageSummary |격리 요약 조회 및 성능 측정
