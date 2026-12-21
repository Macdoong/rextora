# Menu 04 / Phase 01 — 기능 인벤토리

범위: `/results`와 `/results?tab=library` (Menu 07도 동일 화면). 기능 수는 아래 **독립 사용자 작업 78개** 기준이다. 같은 작업의 행별 반복, 필터 값별 옵션, 반응형 중복은 별도 기능으로 세지 않았다. 전략 탐색 자체의 52개 기능은 포함하지 않는다.

상태: V = 격리된 인증 브라우저에서 실제 조작 확인, P = 코드 경로 확인/부분 검증(서버 변경·다운로드 등 미실행), U = 데이터나 조건이 없어 런타임 미확인, X = 외부 권한 필요, B = 확인된 기능 고장. V는 전체 백엔드 성공 보증이 아니다. 검증 환경은 3113 H27-C 빌드이며 현재 작업 트리와 동일 빌드라고 가정하지 않는다.

소스 약어:
- R: `components/rextora/results/ResultsWorkbench.tsx`
- C: `components/rextora/results/CurrentResearchResultsPanel.tsx`
- G: `components/rextora/results/ResultsDecisionGuide.tsx`
- L: `components/rextora/results/libraryFilterUtils.ts`
- E: `components/rextora/strategySearch/SearchJobExportMenu.tsx`, `searchJobExport.ts`
- Q: `components/rextora/strategySearch/searchJobComparison.ts`
- S: `src/lib/rextora/strategySearch/researchResultsSummary.ts`
- D: `src/lib/rextora/results/eligibility.ts`, `researchDisplay.ts`, `recommendation.ts`
- API: `app/api/rextora/strategy-search/[jobId]/results-summary/route.ts`, `app/api/rextora/strategies/route.ts`, `app/api/rextora/backtest/run/route.ts`

| # | 기존 작업 | 구현 / 데이터 | V1 위치 | 운영 연결 요구 | 상태 |
|---:|---|---|---|---|:---:|
| 01 | 결과 요약 이동 | R setResultsTab | 결과 요약 탭 | 기존 URL tab 유지 | V |
| 02 | 후보 비교 이동 | R goToSection, C onCompareCandidates | 후보 비교 탭 | 기존 선택 작업 유지 | V |
| 03 | 전략 보관함 이동 | R sectionToTab | 전략 보관함 탭 | 기존 library URL | V |
| 04 | 탐색 이력 이동 | R goToSection | 탐색 이력 탭 | 기존 history URL | V |
| 05 | 저장소 관리 이동 | R advanced | 저장소 탭 | 기존 관리자 권한 확인 | P |
| 06 | 연구 기록 선택 | R selectResearchJobForView, jobId URL | 연구 선택 | 기존 jobId·소유권 | P |
| 07 | 결과 새로고침 | C refresh, summary GET | 요약 새로고침 설계 | summary 재조회 | P |
| 08 | 요약 평가 수 표시 | S evaluatedStrategies | 요약 KPI | 저장 집계 사용 | P |
| 09 | 기본 합격 수 표시 | S qualifiedStrategies | 요약 단계 | 최종 추천과 구별 | P |
| 10 | 검토 대상 수 표시 | S recommendationEligibleStrategies | 요약 KPI | 저장 자격 집계 | P |
| 11 | 단계별 검증 펼치기 | C stage-* details | 순위·근거 펼침 | 단계별 실제 값 | P |
| 12 | 대표 후보 판단 근거 | C primaryCard, D | 후보 상세 / 판단 근거 | 실제 설명·경고 사용 | P |
| 13 | 수익률 표시 | C netReturn | 성과 KPI·차트 | null 유지 | P |
| 14 | 최대 낙폭 표시 | C maxDrawdown | 성과 KPI·차트 | 부호·단위 유지 | P |
| 15 | 거래 수 표시 | C tradeCount | 후보 표 | 실제 거래 수 | P |
| 16 | 손익비 표시 | C profitFactor | 후보 상세 | 실제 값 없으면 — | P |
| 17 | 비용 근거 확인 | C RowDetail, S costStatus | 강건성 검토 | 비용·스트레스 근거 | P |
| 18 | 안정성 근거 확인 | C RowDetail, S robustnessStatus | 강건성 검토 | 비용과 별도 표시 | P |
| 19 | 표본 신뢰도 확인 | S sampleConfidence | 강건성 검토 | 표본 기준 그대로 | P |
| 20 | 기간별 결과 확인 | C RowDetail marketResults | 후보 상세 | 시장·기간별 저장값 | P |
| 21 | TOP 10 열기 | C results-top10 | TOP 10 펼침 | 저장 TOP 10 | P |
| 22 | TOP 후보 선택 | C top10 row | 순위 목록 | 동일 후보 식별자 | P |
| 23 | 순위 변화 확인 | C rank-change-list | TOP 10 기록 | 이전 스냅샷 없으면 미확인 | U |
| 24 | 후보 분포 확인 | C CandidateReturnDrawdownPlot | 위험/수익 분포 | 실제 수익·낙폭 좌표 | P |
| 25 | 분포 후보 선택 | C scatter-selected-context | 분포 점 선택 | 표와 동일 후보 키 | P |
| 26 | 추천 후보 보기 | C setShowAllCandidates | 후보 비교 모드 | 기존 추천 집합 | P |
| 27 | 전체 후보 보기 | C setShowAllCandidates | 후보 비교 모드 | 기존 전체 집합 | V |
| 28 | 후보 검색 | C setSearch | 후보 표 검색 | 클라이언트 필터 | V |
| 29 | 후보 정렬 | C setSortKey | 후보 표 정렬 | 실제 정렬 키 보존 | V |
| 30 | 페이지 크기 | C setPageSize | 후보 표 크기 | 기존 허용 크기 | P |
| 31 | 필터 초기화 | C resetFilters | 후보 표 초기화 | 상태 초기화 | V |
| 32 | 등록 상태 필터 | C toggleFilter | 등록됨/미등록 | 등록 상태 근거 | P |
| 33 | 안정성 필터 | C toggleFilter | 추가 필터 | 실제 안정성 결과 | P |
| 34 | 비용 필터 | C toggleFilter | 추가 필터 | 실제 비용 결과 | P |
| 35 | 표본 필터 | C toggleFilter | 추가 필터 | 실제 표본 분류 | P |
| 36 | 활성 필터 제거 | C activeFilters | 필터 칩 | 동일 상태 갱신 | P |
| 37 | 처음 페이지 | C setPage | 표 하단 | 페이지 상태 | P |
| 38 | 이전 페이지 | C setPage | 표 하단 | 페이지 상태 | P |
| 39 | 다음 페이지 | C setPage | 표 하단 | 페이지 상태 | P |
| 40 | 마지막 페이지 | C setPage | 표 하단 | 페이지 상태 | P |
| 41 | 후보 상세 펼치기 | C RowDetail, setRecDetail | 후보 상세 서랍 | 저장 근거 식별 | V |
| 42 | 후보 메뉴 열기 | C RowMenu | 표 작업 메뉴 | 조건별 메뉴 유지 | V |
| 43 | 선택 후보 등록 | C promoteOne, POST …/promote | 상세 등록 확인 | 기존 등록 API·자격 검사 | P |
| 44 | 대표 후보 일괄 등록 | C promoteTop, promoteSelectedTrialsFromJob | 등록 확인 | 기존 서버 자격 검사 | P |
| 45 | 등록 후 백테스트 | C registerThenBacktest | 상세 다음 단계 | 등록 응답 ID로 이동 | P |
| 46 | 기존 전략 백테스트 이동 | C backtestHref | 후보 상세 | canonical strategyId·출처 | P |
| 47 | 개선 탐색 이동 | C RowMenu | 상세 개선 탐색 | jobId·iteration 전달 | P |
| 48 | 탐색 간 비교 | Q buildSearchCompareHref | 탐색 비교 서랍 | 정상 완료·동일군 기준 | P |
| 49 | PDF 보고서 | E runExport | 내보내기 / 인쇄 | 기존 보고서 라우트 | P |
| 50 | CSV 내보내기 | E loadSearchJobExportModel | 내보내기 CSV | 기존 고객용 직렬화 | P |
| 51 | JSON 내보내기 | E serializeCustomerExportJson | 내보내기 JSON | 기존 고객용 직렬화 | P |
| 52 | 보관함 펼침 | R setLibraryOpen | 보관함 접기 | UI 상태 | P |
| 53 | 보관함 검색 | R setLibrarySearch | 보관함 검색 | 기존 목록 필터 | V |
| 54 | 보관함 정렬 | R libraryOrder | 보관함 정렬 | 수익/거래 수 | P |
| 55 | 보관함 상태 필터 | R setCategory, L | 보관함 칩 | 기존 분류 함수 | V |
| 56 | 보관함 더 보기 | R setLibraryShowAll | 보관함 목록 | 미리보기 제한 유지 | P |
| 57 | 전략 이름 변경 | R renameDisplay | 관리 메뉴 | strategies rename | P |
| 58 | 자동 별칭 복원 | R updateAutomaticAlias, hidden | 관리 별칭 상세 | 숨김 정책·기존 API | U |
| 59 | 별칭 도구 | R updateAutomaticAlias, hidden | 관리 별칭 상세 | 실제 허용 작업 재확인 | U |
| 60 | 전략 보관 전환 | R setLibraryArchive | 관리 메뉴 | strategies archive | P |
| 61 | 전략 삭제 | R deleteStrategy | 관리 확인 | 참조·영향 확인 | P |
| 62 | 관련 백테스트 조회 | R loadRelatedRuns | 관리 근거 서랍 | backtest/run?allSymbols | P |
| 63 | 관련 백테스트 삭제 | R deleteRelatedRun | 근거 삭제 확인 | runId 권한·확인 | P |
| 64 | 모의매매 준비 | R setPaper, paperActionForStrategy | 관리 모의매매 준비 | 백테스트 근거·멱등키·승인 대기 | P |
| 65 | 모의매매 화면 이동 | R paperActionForStrategy | 관리 다음 단계 | 기존 승인 링크 | P |
| 66 | 이력 기본/보관 전환 | R switchHistoryView | 이력 탭 | archivedOnly 조회 | V |
| 67 | 이력 검색 | R setHistorySearch | 이력 검색 | 이름·심볼·상태 | V |
| 68 | 이력 정렬 | R setHistorySort | 이력 정렬 | 기존 정렬 | P |
| 69 | 이력 미리보기/전체 | R setHistoryOpen | 이력 목록 | 기존 페이지 범위 | P |
| 70 | 이력 상세/영향 보기 | R previewJobImpact | 이력 상세 | deletion-impact | P |
| 71 | 이력 결과 선택 | R selectResearchJobForView | 이력 → 요약 | jobId 동기화 | P |
| 72 | 이력 탐색 화면 이동 | R strategy-search 링크 | 이력 상세 | 기존 jobId 링크 | P |
| 73 | 이력 보관 | R archiveJob | 이력 확인 | archive·보호 정책 | P |
| 74 | 이력 복원 | R restoreJob | 보관 이력 | restore | P |
| 75 | 이력 삭제 | R deleteJob | 삭제 영향/확인 | 보호·참조 검사 | P |
| 76 | 이력 일괄 관리 | R selectHistoryPreset, bulkArchiveSelected, bulkDeleteSelected | 이력 일괄 선택 | 개별 영향 검사·확인 유지 | P |
| 77 | 원본 후보 정리 | R previewRawTrials, cleanupRawTrials | 저장소 미리보기 | raw-trials dry-run·보호 확인 | P |
| 78 | 저장 상태 조회 | R refreshStorageSummary | 저장소 | storage-summary 관리자 전용 | X |

합계: V 14, P 60, U 3, X 1, B 0. 분류는 위 행 기준이며 실제 변경 API의 성공은 검증하지 않았다. R의 문맥 대화(G requestOpenAssistant), 탐색 설정 링크, 상세 접기 등은 보조 탐색으로 별도 기능 수에서 제외한다. 이 대화는 유료 AI 요청 없이 시안에서 안내만 표시한다.

## 데이터와 경계

R은 strategies, strategy-search 목록, paper/session을 읽고 선택 작업의 C는 results-summary를 읽는다. S는 저장 trial·계획·등록 전략·비용/민감도/CSCV 근거를 요약한다. 저장된 miniSeries가 있을 때만 시계열을 쓸 수 있다. 임의 전체 equity 이력은 보장되지 않는다. SAFE와 PATTERN은 비교 호환군이지 실행 권한이 아니다. Q는 정상 완료된 작업을 비교하고 동일 호환군이 없으면 승자를 만들지 않는다. 추천/최종 추천은 실전 승인과 다르다.

실제 변경 API는 이번 검증에서 호출하지 않았다. 시안은 메모리 내 데모만 변경하며 운영 연결, 실제 주문, AI 호출은 없다. 일부 관리 작업은 운영 경로 안내/확인으로 표현되므로 실제 통합 시 원본 권한·멱등성·영향 검사와 연결해야 한다.
