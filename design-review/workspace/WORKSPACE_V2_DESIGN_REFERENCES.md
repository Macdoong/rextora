# REXTORA WORKSPACE V2 — VISUAL & MOTION DESIGN REFERENCES

본 문서는 **WORKSPACE V2 전면 시각·모션 리디자인**을 위해 조사한 프리미엄 비주얼·모션·HUD 레퍼런스 **10건**과, 기존 **Rextora Arena V2**의 크리스탈·방사형 계측기·방향성 조명 언어를 Workspace로 승화시킨 구체적 기법을 정리한다.

---

## 1. 검증된 비주얼 & 모션 레퍼런스 (10건)

| # | 레퍼런스 / 출처 | 실제 URL | 관찰한 시각·모션 기법 | V2 Workspace 적용 지점 | 선정 이유 |
|---|---|---|---|---|---|
| 1 | **Rextora Arena V2** *(자체 브랜드 자산: `ArenaV2RadialHUD`, `arena-v2-polish.css`)* | 내부 컴포넌트 (`components/rextora/scalpArenaV2/ArenaV2RadialHUD.tsx`) | • **아메시스트 바이올렛(`#9f85eb`/`#c5b4ff`) + 에메랄드(`#39d8af`)** 이중 스펙트럼<br>• SVG `feGaussianBlur` 글로우 포인터 + 방사형 눈금 아크 게이지<br>• 크리스탈 받침 타원 광환 + 상단 Specular Rim(`inset 0 1px rgba(236,228,255,0.08)`) | 전체 조명 언어, AI 코어 광환, 요약·리스크 반원 아크 게이지, 크리스탈 컷 패널 모서리 | Rextora 고유 브랜드 정체성(크리스탈·정밀 관측)을 유지하면서 일반 관리자 웹페이지 느낌을 탈피하는 핵심 DNA |
| 2 | **Autonomous Finances** *(Awwwards Honorable Mention)* | https://www.awwwards.com/ | • 정적 그라데이션 대신 부유하는 미세 입자 네트워크 & 방향성 광원 캔버스<br>• 자율 파이프라인의 연속 노드 흐름 애니메이션 | 배경 Ambient Particle Canvas + 연결형 6노드 SVG 전략 파이프라인 광류 | AI 연구·자율 파이프라인의 "살아있는 지능형 플랫폼" 인상 구현 |
| 3 | **AI in Banking UX Design** *(Awwwards Site of the Day)* | https://www.awwwards.com/ | • 예측/분석 데이터를 5종의 서로 다른 목적별 마이크로 시각화(링·스펙트럼·트랙·노드)로 표현<br>• 층위가 분리된 반투명 유리 패널 깊이감 | `워크스페이스 요약` 5종 비대칭 맞춤 시각화 (단순 사각 박스 5개 완전 폐기) | V1의 "동일 사각형 카드 5개" 결함을 근본 해결 |
| 4 | **Command Center & Cortex AI Orb Concepts** *(Dribbble / Orizon & Outcrowd)* | https://dribbble.com/tags/command-center | • 중앙 **AI Nucleus / Orbital Core**: 대기·입력·분석·처리·승인대기·완료·오류의 7가지 상태를 회전 궤도·파동 링·코어 색조 변화로 시각화<br>• 명령 입력 시 엣지 라이트 스윕 피드백 | `AI 커맨드 허브` 내 인터랙티브 7상태 AI 인텔리전스 코어 오브 + 드로어 미니 코어 | "AI 입력창이 평범하다"는 지적을 해결하고, AI 상태를 직관적으로 전달 |
| 5 | **Futuristic UI & Dark Data Dashboard** *(Dribbble)* | https://dribbble.com/tags/futuristic-ui | • 단순 `border-radius` 사각형 대신 모따기(Chamfered / Cut-corner `clip-path`) 실루엣<br>• HUD 코너 브래킷 및 좌표 눈금 마커 | AI 커맨드 허브·차트 터미널·온보딩·파이프라인 노드의 다면체(Faceted) 컷 코너 기하학 | 모든 컨테이너가 똑같은 둥근 사각형으로 보이는 V1 문제 제거 |
| 6 | **Hypx — Pro Crypto Terminal & Shakuro Market Dashboard** *(Dribbble)* | https://dribbble.com/tags/dark-mode-trading | • 차트 상단 플로팅 OHLCV 글래스 HUD, 크로스헤어 스냅 타깃, 현재가 펄싱 비콘 및 가격축 라벨 태그<br>• 캔들 아래 그라데이션 영역 + 거래량 대비 | `시장 터미널` 430px 고해상도 캔버스 + 캔들 모프 전환 애니메이션 + 맥동 가격 비콘 | 일반 차트 라이브러리 기본 외관을 초월한 기관형 금융 터미널 감성 |
| 7 | **SiteInspire & Lapa.ninja — Dark Motion Fintech / HUD Systems** | https://www.siteinspire.com/ · https://www.lapa.ninja/ | • 호버 시 좌→우 Specular Light Sweep 마이크로 인터랙션<br>• `prefers-reduced-motion: reduce` 대응 스프링/큐빅 베지어 트랜지션 | 사이드바 네비 활성 광학 비콘, 카드 호버 스윕, 탭 인디케이터 슬라이드 | 과도한 깜빡임 없이 정교하고 절제된 모션 완성도 확보 |
| 8 | **Behance — Futuristic Fintech Portfolio Motion** | https://www.behance.net/galleries/ui-ux | • 최근 활동 목록을 수직 광선 타임라인으로 전환 + 클릭 시 부드러운 아코디언 전개<br>• 롱/숏 익스포저 밸런스 바 시각화 | `최근 탐색 타임라인`, `포지션·실행` 익스포저 밸런스 바 & 원형 승률 링 | 반복 리스트 행(`activity-row`)을 벗어난 직관적 연구/실행 스토리텔링 |
| 9 | **TradingView Supercharts & Kinetic Watchlist Patterns** | https://www.tradingview.com/ | • 그라데이션 Area Fill 스파크라인 + 끝점 광점(Glow Dot)<br>• 방향성 좌측 컬러 인디케이터 바 + 시세 갱신 플래시 | 우측 레일 `Market Radar` 관심 시장 + 120봉 범위 위치 인디케이터 | 워치리스트 스캔 속도와 시장 방향성 직관 극대화 |
| 10 | **Linear & Perplexity Motion Feedback Patterns** | https://linear.app/ | • `⌘K` 글래스 모달 진입/퇴장 스케일 애니메이션, 키보드 포커스 링<br>• 결정론적 데이터와 AI 추론 상태(검증 대기 vs 승인)의 명확한 시각 구분 | `⌘K` 팔레트, `작업 상태`/`기술 정보` 글래스 팝오버, `시작 안내` 크리스탈 온보딩 모달 | 2차 UI(모달·드로어·팝오버)까지 V2 일관성 유지 |

---

## 2. V1 대비 핵심 시각 도약 요약
- **형태(Geometry)**: 모든 요소 동일 사각형 → **모따기 컷 코너(Chamfered Polygon) + 크리스탈 코너 크로스헤어 + 원형/육각 노드**.
- **조명/깊이(Depth & Lighting)**: 단색 `#101720` → **딥 사파이어 코스모스(`#06090f`) + 바이올렛/에메랄드 2중 방향성 앰비언트 글로우 + 미세 파티클 캔버스 + Specular Top Rim**.
- **AI 표현**: 일반 텍스트 입력창 → **7상태 애니메이션 다면체 AI 코어 오브(궤도 링·에너지 파동·스펙트럼 반응)** + 광류 포커스 보더.
- **요약/파이프라인/리스크**: 5개 동일 박스 + 6개 작은 박스 → **5종 개별 맞춤 데이터 시각화** + **애니메이션 SVG 경로로 연결된 6노드 인터랙티브 워크플로우** + **방사형 반원 리스크 아크 게이지**.
