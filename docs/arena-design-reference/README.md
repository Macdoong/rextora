# Rextora Arena 디자인 참고 파일

1. ZIP을 풀어 `arena-design-reference` 폴더 전체를 `~/Documents/Rextora/docs/` 아래에 복사합니다. 기존 파일과 충돌하면 덮어쓰지 말고 별도 이름으로 보존합니다.
2. `arena-motion.html`을 Chrome에서 열어 레이아웃과 버튼 시각 효과를 확인합니다. 브라우저 크기를 바꾸면 화면이 달라집니다. 실제 매매·API·소리·진동 호출은 없습니다.
3. Cursor에 `CURSOR-PROMPT.txt` 전체를 붙여 넣습니다. `arena-design-spec.md`와 이미지들을 읽도록 지시되어 있습니다.
4. 구현 후 맥북의 정상 렉스토라에서 실제 화면을 검수합니다. 참고 HTML은 렉스토라 자체가 아닙니다.

## 구성
- `approved/`: 승인된 생성 이미지 원본 및 PC/모바일 영역 크롭. 모든 시세와 성과 수치는 시안용입니다. 펼친 화면 원본은 가로형 표현이므로 실제 구현의 세로 모드 기준은 별도 PNG/명세를 따릅니다.
- `arena-desktop.png`: HTML 시연 1440×900 화면
- `arena-mobile-folded.png`: HTML 시연 390×844 화면
- `arena-mobile-unfolded.png`: HTML 시연 720×900 세로 화면
- `arena-mobile-compact.png`: HTML 시연 360×568 화면
- `arena-motion.html`: 외부 의존성 없는 인터랙션 참고 파일
- `arena-design-spec.md`: 디자인 규격과 기능 보존·검수 기준
- `CURSOR-PROMPT.txt`: 구현 지시

이미지 시안은 픽셀 단위 복제를 요구하지 않습니다. 승인된 시각 방향, 실측 레이아웃 기준 및 실제 엔진 상태의 일관성을 우선합니다. 기존 프로젝트 소스에 적용하거나 배포하지 않았습니다.
