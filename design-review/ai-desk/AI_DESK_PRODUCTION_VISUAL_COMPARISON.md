# REXTORA Menu 02 (AI Desk) — Approved V2 vs Production Visual & Interaction Comparison

- **Approved Reference:** `design-review/ai-desk/REXTORA_AI_DESK_V2.html` (`http://127.0.0.1:4174/REXTORA_AI_DESK_V2.html`)
- **Production URL:** `http://localhost:3000/ai-desk` (`BUILD_ID=ZW97rsTeF1GashU2yvFJT`)
- **Visual Comparison Gallery:** `design-review/ai-desk/comparison-v2-production.html` (`http://127.0.0.1:4174/comparison-v2-production.html`)

---

## 1. Visual Fidelity Matrix (V2 Prototype vs Live Production)

| Surface / State | Approved V2 Spec | Live Production Outcome | Visual Inspection Result |
|---|---|---|---|
| **Empty Session & Hero Orb** | `960px` canvas, `124px` multi-ring crystalline AI Core orb, `30px` H2, 2-col borderless command rows, sticky composer (`44x44` CTA) | Matches (`heroOrbBox: 124x124`, `hdrOrbBox: 34x34`, `h2: 30px` desktop / `24px` mobile, `cmdTitle: 14.5px`) | Passed (`prod-empty-1440x900.png`, `prod-empty-390x844.png`) |
| **Global Shell & Header** | Existing V3 dark shell + synced `34px` orb + status pill + `승인 후 실행` + fallback badge; floating AI FAB hidden on `/ai-desk` | Matches; `global-agent-fab` hidden on `/ai-desk`, left & right drawers default collapsed (`aria-expanded="false"`) | Passed (`prod-empty-1440x900.png`) |
| **Left History Drawer (`320px`)** | Collapsible drawer with `저장된 대화` hairline items + `최근 탐색` section, non-clipped titles | Fixed initial flex-shrink clipping (`min-height: 54px`, `flex: none !important`) & CSS specificity override; unclipped crisp rows | Passed (`prod-history-drawer-1440x900.png`) |
| **Right Context Inspector (`380px`)** | Collapsible 3-tab drawer (`미션·단계`, `실행·모니터`, `근거·이벤트`) | Fixed `research-workspaces.css` override; all 3 tabs switch cleanly with hairline `MissionTimeline` | Passed (`prod-inspector-drawer-1440x900.png`) |
| **Research Planning & Inline Approval** | `1120px` adaptive execution width, 6-node squircle pipeline (`desk-mission-nodes`), 3-col inline `ApprovalCenter` above composer | Live query `BTC 탐색 계획 준비해` transitions to `mode="execution"`, renders 6-node pipeline & inline approval with `왜 대기?` | Passed (`prod-approval-inline-1440x900.png`) |
| **4-Tab Financial Report + Funnel + PBO** | `1240px` adaptive report width, segmented tabs (`요약·평가 퍼널`, `후보 비교`, `검증·과적합 진단`, `데이터·비용·한계`), proportional funnel bars, PBO diagnostics | Rendered from persisted JSON schema with zero synthetic metrics; `<summary>상세 연구 보고서 보기</summary>` reveals full printable view when toggled | Passed (`prod-report-4tab-summary-1440x900.png`, `prod-report-4tab-candidates-1440x900.png`, `prod-report-4tab-validation-1440x900.png`) |
| **Candidate Detail Modal** | Centered overlay inspecting candidate rules/parameters/evidence, closed via `Escape` or close CTA | `후보 #1 근거·규칙 상세` opens crisp modal and dismisses cleanly with `Escape` | Passed (`prod-candidate-modal-1440x900.png`) |
| **`NO_RECOMMENDATION` Neutral State** | Clear `NO_RECOMMENDATION` pill + proportional rejection distribution bars, zero forced positive recommendation | SOLUSDT `84` rejected trials rendered with `NO_RECOMMENDATION` badge + 3 amber bars (`42건`, `27건`, `15건`) | Passed (`prod-no-recommendation-1440x900.png`) |
| **Mobile Responsive (`390x844` / `360x800`)** | Zero horizontal overflow, legible sticky composer (`15.5px`), compact `24px` hero title, clean report stacking | `scrollWidth === innerWidth` across all 6 viewports (`1920`, `1440`, `1366`, `768`, `390`, `360`); `composerVisible: true` | Passed (`prod-empty-390x844.png`, `prod-report-mobile-390x844.png`) |
| **Reduced Motion & Korean IME** | `prefers-reduced-motion: reduce` disables halo/ring animations (`none`); IME composition Enter guarded | `haloAnimation: "none"`, `ringAnimation: "none"`; `blockedDuringComposition: true`, `submittedAfterCompositionEnd: true` | Passed (`prod-reduced-motion-1440x900.png`) |

---

## 2. Production Fixes Applied During Visual & Verification Polish

1. **History Drawer Item Vertical Collapse:** Overrode legacy `[data-desk-expanded="true"]` height/flex constraints causing `.rx-drawer-list button` titles to squeeze or clip vertically.
2. **Disabled Send CTA Contrast:** Upgraded disabled `.rx-composer-send` colors to `rgb(200, 206, 216)` on `rgb(35, 43, 59)` (`8.97:1` contrast, WCAG AAA), while active state uses crisp `#1cd898` with `#041d15` icon.
3. **Duplicate Footer & Drawer Overlap Guard:** Removed duplicate explanatory copy above the composer and ensured right-hand context drawer buttons align cleanly across desktop and mobile.
4. **Native IME Composition Listener:** Added direct `compositionstart`/`compositionend` listeners on the `<textarea>` ref alongside React delegated handlers so both native macOS/Windows Korean IMEs and non-bubbling synthetic DOM composition events safely block accidental Enter submission mid-character.
