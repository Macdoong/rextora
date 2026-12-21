# H01 · 디자인 보호 기준

## H06 전략 탐색 실행 화면

가이드 1–5단계와 승인 V5 HTML은 유지했다. 실행 화면의 현재 작업·실시간 활동·실제 관측 수치에 우선순위를 부여했다. [실화면 비교](http://127.0.0.1:4176/h06-evidence/comparison.html). 소유자 시각 승인은 대기 중이다.

## H05 전략 탐색

승인 V5 HTML은 변경하지 않았다. 실제 앱의 가이드 차트 크기·타이포그래피와 연구 코어 배치를 조정했다. [H04/H05 실화면 비교](http://127.0.0.1:4176/h05-evidence/comparison.html). 소유자 시각 승인은 대기 중이다.

## H04 전략 탐색

V5 HTML은 보존했다. 실제 화면의 교육용 상대값 차트와 검증되지 않은 데이터 범위를 구분한다. 연구 코어는 실행 상태에만 회전하며 감소 모션 설정을 따른다. [전후 비교](../../design-review/strategy-search/verification-h04/comparison.html). 소유자 시각 승인은 대기 중이다.

H03: 승인 V5 디자인 원본과 보호 파일 17/17 지문 유지. 새 편집기와 삭제 확인은 기존 V5 스타일을 사용한다. 소유자 실제 앱 승인은 대기 중이다.

H02: V5 승인 HTML 지문 동일. 전략 탐색 상단의 전용 AI 맥락 진입점은 유지하고 해당 경로의 중복 FAB만 표시하지 않는다. 84 CSS px 코어를 격리 브라우저에서 확인했다. [6개 뷰포트 비교](http://127.0.0.1:4175/verification-h02/comparison.html). 픽셀 동일성 및 소유자 승인은 미확정이다.

- `design-review/workspace/REXTORA_WORKSPACE_V3.html` — SHA-256 `5b9116898155844dc87f7bb35b0a625d8e10d75c7e533f8bd5083bd08207f5c5`
- `design-review/ai-desk/REXTORA_AI_DESK_V2.html` — SHA-256 `f0a7ad803305d66feaa83bbdc2106b3c57421e3a396e5bafbb937f3916f0962f`
- `design-review/strategy-search/REXTORA_STRATEGY_SEARCH_V5.html` — SHA-256 `f1c7df39ac0bb81ec86275e021ca97e2e80014703965ab91704c6c59b50ea8ad`

Workspace V3 → /dashboard(시장 차트/관심 목록/AI 진입 및 작업 영역), AI Desk V2 → /ai-desk(대화·계획·승인·작업 타임라인), Strategy Search V5 → /strategy-search(가이드/전문가 구성, 활성 탐색 터미널, 근거 및 기록). 원본 HTML은 참고이며 운영에 예시 계산이나 진행 타이머를 도입하지 않는다.

`app/strategy-search/page.tsx`의 공유 셸·AgentContextStrip·ClientHydrated 아래에 V5 엔트리. Workbench는 데이터/상태·액션, Builder는 가이드/전문가 폼과 마켓 카탈로그, Terminal은 작업/지표/탭, Canvases는 설명·실제 지표 그래픽, Overlays는 이력/비교/근거/확인, v5Constants는 라벨 및 상태·선택 표현, scoped CSS는 터미널 형상이다. `tests/strategySearchV5Production.test.tsx` 존재·실행 확인. 기존 `StrategySearchWorkbench.tsx`는 보존되나 주 경로에서 마운트되지 않는다. 모든 레거시 기능 도달성은 미승인.
 
현재 HTML과 CSS, 캔버스 논리 치수 모두 **84px**. 역사적 parity 문서의 96px는 현재 소스와 불일치하며 실제 렌더의 CSS 픽셀을 새로 계측하지 않음. 임의 크기 되돌림 금지. 저장 캡처에서 특히 모바일의 공통 상단·AI 맥락 카드·도구행이 연구 본문을 아래로 미루며, UI 상 AI 맥락 CTA와 FAB가 공존한다. 저장 활성 프레임에서 실제 카운터/단계/분포가 보이지만 초기 분포의 빈 공간·보조 대비·엔진의 낮은 비중은 후속 검토 대상이다. 안내 시세 미리보기와 실제 카탈로그/연구 데이터 혼동 금지.

활성 상태에서만 지속 프레임 예약(현재 Canvas는 queued/running/backtesting/validating/preparing); paused/error/terminal 및 reduced-motion에서 반복 금지 유지. 실제 이벤트·상태 변화와만 포인트 도착/처리량/카운트 연동. 전체 화면 픽셀 일치·최종 소유자 승인 미검증. 참조·비교 링크는 기존 `design-review/strategy-search/verification-production-v5/`를 사용한다.
