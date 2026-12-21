# REXTORA WORKSPACE V2 — VISUAL & MOTION DESIGN SPECIFICATION

## 1. 시각 시스템 (Atmosphere, Lighting & Faceted Geometry)

1. **대기 캔버스 & 이중 방향성 조명**:
   - 배경(`#06090f`) 위에 Rextora Arena DNA에서 가져온 **바이올렛 성운(`rgba(138, 108, 232, 0.14)`)** 과 **에메랄드 광원(`rgba(20, 216, 159, 0.10)`)** 을 배치하고, `42`개의 초저채도 미세 부유 파티클(`canvas#ambientCanvas`)이 초당 60fps 미만 부드러운 부유(drift)를 수행한다(`prefers-reduced-motion: reduce` 시 자동 정지).
2. **크리스탈 컷 실루엣 (Faceted Chamfer Geometry)**:
   - 주요 허브(AI 커맨드 코어, 시장 터미널, 파이프라인 스테이지, 모달)는 일반 `border-radius: 12px` 대신 **우측 상단·좌측 하단 모따기(`clip-path: polygon(...)`)** 와 상단 Specular 엣지 하이라이트를 사용해 정밀 금융 장비·크리스탈 프리즘 인상을 부여한다.
3. **색상 위계 및 가독성**:
   - 본문 `>= 14px`, 보조 텍스트 `>= 13px`, 모든 금융 수치·시간·퍼센트는 `JetBrains Mono` / `tabular-nums` 정렬.
   - 위험/경고는 색상 단독 의존을 피하고 아이콘(`⚠`, `⛔`, `✓`), 패턴(점선 차단 경로), 텍스트 배지(`차단`, `주의`, `정상`)를 동시 제공한다.

---

## 2. 핵심 커스텀 비주얼 컴포넌트 (8대 재설계)

| 컴포넌트 | V1 구조 | V2 커스텀 비주얼 & 모션 구조 | 인터랙션 & 접근성 |
|---|---|---|---|
| **1. AI 커맨드 코어 (`AICommandHub`)** | 단조로운 녹색 입력 바 | **7상태 SVG/CSS 궤도형 AI 코어 오브**: 2겹 회전 아크 링, 내부 크리스탈 다면체(Rextora 마크 기하학), 맥동 코어 헤일로, 상단 흐르는 빛(light-sweep) 보더. | `idle` → `listening`(타이핑 감지 시 가속) → `analyzing`(스캔 파동) → `processing`(듀얼 회전) → `approval`(앰버 경고 펄스) → `completed`(에메랄드 체크 버스트) → `error`(크림슨 흔들림 + 점선). 상단 상태 칩으로 모든 상태 즉시 시연 가능. |
| **2. 시장 터미널 (`MarketTerminalV2`)** | 일반 다크 차트 카드 | 트렌드 방향에 따라 상단 광원이 바뀌는 글래스 터미널(`is-up` 에메랄드 글로우 / `is-down` 크림슨 글로우), 캔들 + 미묘한 에리어 그라데이션 + 볼륨 바, **맥동 현재가 비콘 점 & 가격축 컬러 태그**, **종목/간격 변경 시 260ms 캔들 모프(Eased Interpolation)**, 플로팅 글래스 OHLCV HUD. | 호버 스냅 크로스헤어, 휠 줌, 드래그 `차트 탐색`, 확대/축소/전체보기/기본구간/전체화면 모달, `?` 도움말 팝오버 100% 보존. |
| **3. Market Radar 관심 시장 (`WatchlistV2`)** | 평면 목록 행 | 종목별 기하학 배지, **에리어 그라데이션 SVG 스파크라인 + 우측 끝 광점**, 좌측 방향성 엣지 바(에메랄드/크림슨), `시세 새로고침` 시 값 하이라이트 플래시. | 종목 클릭 전환, `변동률 ↕` 정렬 토글 및 `aria-pressed` 상태 유지. |
| **4. 5종 맞춤 요약 시각화 (`SummaryMetricsV2`)** | 동일한 사각형 텍스트 박스 5개 | 5개 지표가 각기 다른 전용 그래픽으로 표현:<br>① `전략 라이브러리`: **원형 진행 링(Circular Progress Ring)**<br>② `탐색 작업`: **5막대 라이브 연구 스펙트럼(Animated Spectrum Bars)**<br>③ `최근 연구 결과`: **4단계 검증 트랙 마커**<br>④ `모의매매`: **3노드 세션 플로우**<br>⑤ `실전 게이트`: **반원 안전 실드 게이지(Shield Arc)** | 클릭 시 각 목적지 라우트 프리뷰 연결 및 상태 시뮬레이터(`loading`, `empty`, `emergency`)와 실시간 연동. |
| **5. 연결형 6노드 전략 파이프라인 (`PipelineV2`)** | 작은 사각형 6개 나열 | **SVG 애니메이션 광류 경로**로 연결된 6개 육각·다면체 노드(`01 전략 탐색` → `06 실전 진입`). 완료/진행 경로는 `stroke-dashoffset` 흐르는 빛, 차단 경로(`05`→`06`)는 크림슨 파선 + 잠금 배지. | 각 노드(`01`~`06`) 클릭 선택 시 활성 링 확산 및 하단 **Contextual Stage Inspector**가 선택한 단계 설명·핵심 지표·바로가기 버튼으로 동적 전환. |
| **6. 연구 타임라인 (`TimelineV2`)** | 반복 리스트 박스 | 수직 광선 줄기(`spine`) + 상태별 발광 노드(`완료`/`진행중`/`추천 보류 NO_RECOMMENDATION`) + 부드러운 아코디언 상세 확장 패널. | 행 클릭 시 인라인 근거 확장 및 `/results`·`/strategy-search` 링크 프리뷰. |
| **7. 포지션 & 실행 익스포저 (`ExecutionV2`)** | 평면 KPI + 단일 행 | 원형 승률 링, **롱/숏/대기 비중 익스포저 밸런스 바**, 4노드 실행 큐, 손절/익절 보호 배지 포함 포지션 카드. | `empty` 시 간결한 빈 상태 + 모의 시작 안내, `normal` 시 실시간 스타일 손익 수치 표시. |
| **8. 방사형 리스크 & 2차 UI (`RiskV2` + Modals)** | 가로 막대 + 1세대 모달 | **6개 반원 방사형 리스크 아크 게이지(SVG `stroke-dashoffset` 애니메이션 + 비색상 상태 배지)** + **4노드 시스템 컨스텔레이션(핑 펄스)**. 모든 모달(`시작 안내` 3경로+10단계, `⌘K`, `작업 상태`/`기술 정보`, `AI 드로어`)에 유리 반사 + 모따기 디자인 시스템 일관 적용. | 키보드 `ESC`/`Cmd+K`, reduced-motion 즉시 비활성화, 6개 뷰포트 무오류 동작. |

---

## 3. 모션 디자인 원칙 & `prefers-reduced-motion` 준수
- **타이밍**: 마이크로 hover/press `140ms–180ms cubic-bezier(0.22, 1, 0.36, 1)`, 패널/모달 진입 `240ms`, 캔들 모프 보간 `260ms`, 궤도/광류 루프는 눈의 피로를 주지 않는 저속(`6s–14s linear/ease-in-out`).
- **레이아웃 시프트 방지**: 애니메이션은 `transform`, `opacity`, `stroke-dashoffset`, Canvas 프레임으로만 구동하며 높이/너비 reflow를 유발하지 않는다.
- **Reduced Motion**: `@media (prefers-reduced-motion: reduce)`에서 모든 CSS `animation`/`transition` 비활성화, 파티클 루프(`requestAnimationFrame`) 및 캔들 모프 보간 시간 `0ms` 즉시 스냅 처리.
