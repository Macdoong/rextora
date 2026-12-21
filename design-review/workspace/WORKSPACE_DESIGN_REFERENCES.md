# REXTORA — MENU 01: WORKSPACE DESIGN REFERENCES

본 문서는 실제 브라우저/웹 리서치를 통해 조사한 전문 금융 터미널, 트레이딩 대시보드, AI 리서치 워크스페이스, 프리미엄 SaaS 인터페이스 **10개 레퍼런스**와 Rextora `워크스페이스` 적용 원칙을 정리한다. 모든 레퍼런스는 Rextora 고유 브랜드 정체성과 기존 승인 로고를 유지하면서 인터랙션·정보 밀도·타이포그래피 원칙만 합성했다.

---

## 1. 조사 레퍼런스 목록 (10건)

| # | 제품 / 프로젝트명 | 실제 출처 URL | 관찰한 핵심 디자인 특징 | 적용할 Workspace 영역 | 선정 이유 |
|---|---|---|---|---|---|
| 1 | **TradingView Supercharts** | https://www.tradingview.com/ | • 차트 상단 단일 라인 툴바(티커·타임프레임·지표·레이아웃)<br>• 차트 캔버스 내 Floating OHLCV Status Line 및 동적 우측 가격축<br>• 우측 Watchlist + 하단 거래 패널 분리 구조 | `MarketWorkspace` 캔들 차트, OHLCV HUD, 상단 차트 툴바, 우측 관심 시장 | 글로벌 표준 금융 차트 UX의 정보 위계(차트 중심 65%+, 슬림 툴바, 시인성 높은 크로스헤어)를 가장 명확히 보여줌 |
| 2 | **Hypx — Pro Crypto Trading Terminal** *(Dribbble / Mondaysys)* | https://dribbble.com/tags/dark-mode-trading | • `#0b0e11` 계열 깊은 다크 캔버스 위 모듈형 패널 분리<br>• 불필요한 장식 그라디언트 배제, 미묘한 `1px` 슬레이트 보더와 명도 대비로 위계 형성<br>• 고밀도 데이터를 스크롤 없이 뷰포트 내 정렬 | 전체 페이지 표면 계층(`#090d12` 베이스 / `#0f151e` 패널) 및 2열 비대칭 그리드 | Rextora의 과도한 카드 중첩과 세로 길이(`3556px`)를 금융 터미널형 모듈 밀도로 압축하기 위한 핵심 레퍼런스 |
| 3 | **Cryptowall / Coinstax** *(Dribbble / Plainthing Studio)* | https://dribbble.com/tags/crypto-trading-dashboard | • 티커 심볼 + 미니 스파크라인 + 우측 정렬 현재가 + pill형 등락 배지가 조합된 워치리스트 행<br>• 시장 변동/심리 지표의 간결한 인라인 게이지화 | `관심 시장` 5종목 워치리스트, 변동률 정렬, 등락 컬러 배지 | 좁은 우측 레일 안에서 `BTC/ETH/SOL/BNB/XRP` 스캔 속도와 등락 인지성을 높이는 데 최적화됨 |
| 4 | **Trading Dashboard for Market Data & Analysis** *(Dribbble / Shakuro)* | https://dribbble.com/tags/trading-chart | • 캔들스틱·거래량·기관형 멀티 메트릭을 한 화면에 통합<br>• 상승/하락 시맨틱 컬러(에메랄드 그린 vs 크림슨 레드) 절제된 사용 | 캔들/거래량 차트 배색 및 성과 지표(손익·승률·낙폭) | Rextora V5 에메랄드 시그니처와 금융 데이터의 높은 가독성을 해치지 않는 대비 비율 기준 |
| 5 | **Behance — Fintech Dark Mode Portfolio Analytics UI/UX** | https://www.behance.net/galleries/ui-ux | • 벤토(Bento) 스타일 메트릭 스트립과 탭 기반 상세 전환(전체 스크롤 적층 방지)<br>• Inter/Pretendard(UI) + 모노스페이스 `tabular-nums`(가격/수익률) 명확한 이중 폰트 스케일 | 상단 `워크스페이스 요약` + `운영 허브` 탭 구조(`연구·파이프라인` / `포지션·실행` / `위험·시스템`) | 기존 `OperatorCenter` 8개 거대 카드를 3개 목적별 탭으로 정리해 스크롤을 50% 이상 줄이는 해법 |
| 6 | **Mobbin — Finance / Crypto App UI Patterns** *(Coinbase / Robinhood / Webull 패턴)* | https://mobbin.com/ | • 모바일에서 차트 툴바의 수평 컴팩트 배치와 엄지손가락 44px 터치 타깃 보장<br>• 스파크라인+현재가+변동 배지의 모바일 1행 스캔 패턴<br>• 하단 고정 내비게이션과 오버레이 시트의 명확한 여백 분리 | 모바일 `390x844` / `360x800` 반응형 재배치, 하단 바 및 모바일 시트 | 데스크톱 카드를 단순 세로 적층해 `5607px`가 되던 기존 모바일 UX를 실제 앱 수준으로 개선 |
| 7 | **Koyfin Financial Terminal** | https://www.koyfin.com/ *(공식 제품 패턴 분석 포함)* | • "Dense by Design": 중첩 카드 박스 없이 미세한 행 구분선과 타이포그래피 강약으로 10개 이상 금융 지표 동시 표출<br>• 데이터 출처와 타임스탬프의 일관된 메타 표기 | `시장 · 실행`, `위험 · 실전`, `시스템 상태` 내부 지표 그리드 | 기존 Rextora의 "메트릭마다 개별 라운드 박스" 문제를 해결하고 프로페셔널 터미널 밀도를 달성 |
| 8 | **Linear Workspace & Command Palette** | https://linear.app/ | • `Cmd+K` 커맨드 팔레트 중심의 즉시 탐색과 키보드 포커스 이동<br>• 최소화된 상단 크롬(Chrome), 명확한 브레드크럼(`Rextora / 워크스페이스`)<br>• 미세한 상태 전환 애니메이션(`prefers-reduced-motion` 존중) | 상단 헤더(52px), `⌘K 화면 검색` 모달, 상태 필터 및 탭 전환 | 기존 `<details>`에 숨어 있던 상태 파악과 잦은 화면 이동 마찰을 줄이는 빠른 인터랙션 구조 |
| 9 | **Perplexity AI Research Workspace** | https://www.perplexity.ai/ | • 확률적 AI 브리프/제안 영역과 확정적 실시간 데이터 영역의 명확한 시각적 분리<br>• 프롬프트 입력창 + 예시 질의 칩 + 우측 근거 타임라인/인용 연동 | `DeskPrompt` AI 리서치 커맨드 바, `AI DESK 시장 검토`, `AI 트레이딩 직원` 드로어 | Rextora의 핵심 가치("근거 기반 AI 연구 및 승인 후 실행")를 챗봇 장식이 아닌 연구 보조 파일럿 UX로 표현 |
| 10 | **Vercel / Stripe & Coinbase Advanced Dark Design System** | https://vercel.com/design / https://stripe.com/ | • 톤 기반 표면 위계(`#090d12` → `#0e141c` → `#141c27`), 강한 14px+ 본문·13px 보조 가독성<br>• Coinbase Advanced형 위험 행동 방어 설계(실전 게이트 차단 이유, 일일 손실/낙폭 게이지, 모의/실전 상태 명시 구분) | 전체 다크 토큰 시스템, 실전 게이트 차단 카드, `위험 · 실전` 한도 게이지 바 | Rextora의 안전성(`실전 차단`, `모의 전용`, `데이터 출처 배너`)을 신뢰감 있고 명료하게 전달 |

---

## 2. Rextora Workspace 합성 설계 원칙

1. **Above-the-Fold 시장·연구 집중**: 첫 화면(`1440x900`)에 **AI 리서치 커맨드 바 + 440px 인터랙티브 캔들 차트(OHLCV HUD 포함) + 5종목 관심 시장 + 5-타일 운영/연구 요약**이 한눈에 들어오도록 구성한다.
2. **이중 구조 통합으로 스크롤 `~60%` 절감**: 상단 `WorkspaceOverview`와 하단 `OperatorCenter`가 겹치던 `워크스페이스 요약`·`안전 상태`·`AI 배너`를 통합하고, 8개 운영/연구/위험 패널은 **`연구 · 파이프라인` / `포지션 · 실행` / `위험 · 시스템`** 3탭(전체 펼치기 토글 병행)으로 재편한다.
3. **중첩 박스(Box-in-Box) 제거**: `Koyfin` 원칙에 따라 카드 내부의 개별 메트릭 테두리를 제거하고 얇은 헤어라인 디바이더와 `tabular-nums` 정렬을 적용해 숫자 판독성을 극대화한다.
4. **모바일 의도적 재구성 (`390x844` / `360x800`)**: 차트 툴바를 1줄 가로 스크롤 가능한 콤팩트 컨트롤로 압축하고, 플로팅 `AI` 버튼이 차트·콘텐츠를 가리지 않도록 헤더/전용 실행 바 또는 비간섭 슬롯으로 정리한다.
5. **안전 및 데이터 출처 투명성**: `Coinbase Advanced` 방어적 UX 원칙을 따라 `예시 데이터`, `이전 시세`, `모의 거래`, `실전 차단` 상태를 프로토타입 내에서도 명확히 구분하며 어떤 실전 주문·유료 AI 호출도 발생시키지 않는다.
