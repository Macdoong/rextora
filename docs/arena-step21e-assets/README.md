# Rextora Arena STEP 21-E

실제 투명 그래픽 6종 (512×512 PNG 및 WebP), SVG 카드 소재, CSS 모션 예제와 독립 HTML 시연. 생성 이미지에서 3×2 개별 영역을 분리했습니다. 입체 렌더 이미지이며 실제 3D 모델 파일은 아닙니다.

## 설치
1. 폴더 `arena-step21e-assets` 전체를 `~/Documents/Rextora/docs/`에 복사합니다.
2. `asset-preview.html`을 로컬 브라우저에서 열면 그래픽과 모션을 시연할 수 있습니다. 로컬 파일 접근이 제한되면 프로젝트 루트에서 `python3 -m http.server 3122 --bind 127.0.0.1 --directory docs/arena-step21e-assets`를 실행하고 `http://127.0.0.1:3122/asset-preview.html`에 접속합니다. 포트가 사용 중이면 다른 빈 포트를 사용합니다.
3. Codex에서 `CODEX-PROMPT.txt`를 실행합니다.

`reference/approved-board.png`는 기존 승인 원본입니다. `reference/step21e-visual-direction.png`는 추가적인 아트 참고용이며 실제 시세, 통계, 지원 기능의 근거가 아닙니다. 참고 보드 전체를 앱에 삽입하지 않습니다.

WebP 6종과 arena-material.svg만 실제 앱 public/arena-assets/에 배치하는 것이 권장됩니다. PNG는 원본 보관용입니다. 모션 CSS는 기존 효과 설정과 실제 이벤트에 연결해야 합니다. HTML은 거래 기능이 없습니다. 폰트 파일은 포함하지 않습니다.

기존 프로젝트 수정, 실시간 거래 및 실제 배포는 이 패키지 제작에서 수행하지 않았습니다.
