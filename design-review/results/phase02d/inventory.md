# Phase 02-D · 78개 기존 기능 확인 범위
원본 매핑의 연결 기준을 유지. 미실행은 성공 판정이 아님. 격리 데이터만 사용.

번호 | 기능 | 연결 기준 | 확인 범위 (02-C 포함)
---|---|---|---
 01 | 결과 요약 이동 | R setResultsTab |격리 브라우저 조작
 02 | 후보 비교 이동 | R goToSection, C onCompareCandidates |격리 브라우저 조작
 03 | 전략 보관함 이동 | R sectionToTab |격리 브라우저 조작
 04 | 탐색 이력 이동 | R goToSection |격리 브라우저 조작
 05 | 저장소 관리 이동 | R advanced |격리 브라우저 조작
 06 | 연구 기록 선택 | R selectResearchJobForView, jobId URL |선택·새로고침 컴포넌트 회귀 검사
 07 | 결과 새로고침 | C refresh, summary GET |선택·새로고침 컴포넌트 회귀 검사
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
 25 | 분포 후보 선택 | C scatter-selected-context |격리 브라우저 포커스·Enter 및 단일 선택 검사
 26 | 추천 후보 보기 | C setShowAllCandidates |기존 매핑 참조 · 개별 동작 미검증
 27 | 전체 후보 보기 | C setShowAllCandidates |격리 브라우저 조작
 28 | 후보 검색 | C setSearch |격리 브라우저 조작
 29 | 후보 정렬 | C setSortKey |격리 브라우저 조작
 30 | 페이지 크기 | C setPageSize |격리 브라우저 조작
 31 | 필터 초기화 | C resetFilters |격리 브라우저 조작
 32 | 등록 상태 필터 | C toggleFilter |기존 매핑 참조 · 개별 동작 미검증
 33 | 안정성 필터 | C toggleFilter |기존 매핑 참조 · 개별 동작 미검증
 34 | 비용 필터 | C toggleFilter |기존 매핑 참조 · 개별 동작 미검증
 35 | 표본 필터 | C toggleFilter |기존 매핑 참조 · 개별 동작 미검증
 36 | 활성 필터 제거 | C activeFilters |기존 매핑 참조 · 개별 동작 미검증
 37 | 처음 페이지 | C setPage |기존 매핑 참조 · 개별 동작 미검증
 38 | 이전 페이지 | C setPage |기존 매핑 참조 · 개별 동작 미검증
 39 | 다음 페이지 | C setPage |기존 매핑 참조 · 개별 동작 미검증
 40 | 마지막 페이지 | C setPage |기존 매핑 참조 · 개별 동작 미검증
 41 | 후보 상세 펼치기 | C RowDetail, setRecDetail |격리 브라우저 조작
 42 | 후보 메뉴 열기 | C RowMenu |기존 매핑 참조 · 개별 동작 미검증
 43 | 선택 후보 등록 | C promoteOne, POST …/promote |격리 등록 서비스 성공·거부
 44 | 대표 후보 일괄 등록 | C promoteTop, promoteSelectedTrialsFromJob |변경 작업 미실행
 45 | 등록 후 백테스트 | C registerThenBacktest |변경 작업 미실행
 46 | 기존 전략 백테스트 이동 | C backtestHref |기존 매핑 참조 · 개별 동작 미검증
 47 | 개선 탐색 이동 | C RowMenu |기존 매핑 참조 · 개별 동작 미검증
 48 | 탐색 간 비교 | Q buildSearchCompareHref |기존 매핑 참조 · 개별 동작 미검증
 49 | PDF 보고서 | E runExport |인쇄 보고서 구조·권한 검사 (파일 출력 미실행)
 50 | CSV 내보내기 | E loadSearchJobExportModel |내보내기 직렬화 검사
 51 | JSON 내보내기 | E serializeCustomerExportJson |내보내기 직렬화 검사
 52 | 보관함 펼침 | R setLibraryOpen |격리 브라우저 접기·펼침 후 연결된 차트 확인
 53 | 보관함 검색 | R setLibrarySearch |격리 브라우저 조작
 54 | 보관함 정렬 | R libraryOrder |격리 브라우저 수익률순 선택
 55 | 보관함 상태 필터 | R setCategory, L |기존 매핑 참조 · 개별 동작 미검증
 56 | 보관함 더 보기 | R setLibraryShowAll |기존 매핑 참조 · 개별 동작 미검증
 57 | 전략 이름 변경 | R renameDisplay |변경 작업 미실행
 58 | 자동 별칭 복원 | R updateAutomaticAlias, hidden |기존 숨김 정책 유지 · 실행 안 함
 59 | 별칭 도구 | R updateAutomaticAlias, hidden |기존 숨김 정책 유지 · 실행 안 함
 60 | 전략 보관 전환 | R setLibraryArchive |보관 태그·복원 단위 검사
 61 | 전략 삭제 | R deleteStrategy |변경 작업 미실행
 62 | 관련 백테스트 조회 | R loadRelatedRuns |기존 매핑 참조 · 개별 동작 미검증
 63 | 관련 백테스트 삭제 | R deleteRelatedRun |변경 작업 미실행
 64 | 모의매매 준비 | R setPaper, paperActionForStrategy |승인 불가 사유 및 중복 차단 검사
 65 | 모의매매 화면 이동 | R paperActionForStrategy |기존 매핑 참조 · 개별 동작 미검증
 66 | 이력 기본/보관 전환 | R switchHistoryView |기존 매핑 참조 · 개별 동작 미검증
 67 | 이력 검색 | R setHistorySearch |격리 브라우저 조작
 68 | 이력 정렬 | R setHistorySort |격리 브라우저 조작
 69 | 이력 미리보기/전체 | R setHistoryOpen |기존 매핑 참조 · 개별 동작 미검증
 70 | 이력 상세/영향 보기 | R previewJobImpact |격리 브라우저 조작
 71 | 이력 결과 선택 | R selectResearchJobForView |선택·새로고침 컴포넌트 회귀 검사
 72 | 이력 탐색 화면 이동 | R strategy-search 링크 |기존 매핑 참조 · 개별 동작 미검증
 73 | 이력 보관 | R archiveJob |임시 데이터 이력 서비스·복구 검사
 74 | 이력 복원 | R restoreJob |임시 데이터 이력 서비스·복구 검사
 75 | 이력 삭제 | R deleteJob |임시 데이터 이력 서비스·복구 검사
 76 | 이력 일괄 관리 | R selectHistoryPreset, bulkArchiveSelected, bulkDeleteSelected |변경 작업 미실행
 77 | 원본 후보 정리 | R previewRawTrials, cleanupRawTrials |실제 정리 금지 · 실행 안 함
 78 | 저장 상태 조회 | R refreshStorageSummary |격리 조회 화면 확인 · 성능은 02-C 증거 유지
