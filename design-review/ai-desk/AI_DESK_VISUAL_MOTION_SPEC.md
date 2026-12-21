# REXTORA AI Desk — Visual & Motion Specification (V1)

**Baseline Inheritance:** Finalized Menu 01 Workspace V3 (`workspace-v3.css`, `WorkspaceV3Visuals.tsx`)  
**Scope:** Typography, color luminance ladder, 10-state `AiCoreOrb` motion choreography, layout geometry across 6 viewports, and `prefers-reduced-motion: reduce`.

---

## 1. Visual Architecture & Surface Ladder

### Background & Layer Tokens (WCAG AA Validated)
| Token | Value | Purpose | Contrast vs `--bg-0` / Adjacent |
|---|---|---|---|
| `--bg-0` | `#080a0f` | Primary atmospheric canvas | Base surface |
| `--bg-1` | `#0c1017` | Collapsible history rail & inspector drawer surface | +4% luminance lift |
| `--bg-2` | `#121722` | Composer dock, code/evidence blocks, interactive controls | Subtle surface lift |
| `--bg-3` | `#181e2c` | Elevated hover / active row / selected chip | Interactive focus lift |
| `--bg-overlay` | `rgba(16, 21, 31, 0.96)` | Floating candidate modal, review drawer & command overlay | Clear depth separation |
| `--hairline` | `rgba(255, 255, 255, 0.08)` | 1px structural dividers (no thick box walls) | Specular hairline |
| `--hairline-strong` | `rgba(255, 255, 255, 0.16)` | Interactive input/button/tab boundaries | Clear interactive edge |

### Text Contrast Tokens
| Token | Value | Usage | Contrast vs `#121722` / `#080a0f` |
|---|---|---|---|
| `--ink` | `#F1F3F7` | Primary headings, active answer prose, primary financial figures | `> 15:1` (AA/AAA) |
| `--ink-2` | `#C4CAD4` | Standard body text, table cells, sidebar nav, evidence lines | `> 10.5:1` (AA) |
| `--ink-3` | `#B0B9C7` | Secondary descriptions, helper text, subtitles, tab labels | `> 8.6:1` (AA) |
| `--muted` | `#A0A9B8` | Dense metadata headers, timestamps, axis captions | `> 7.0:1` (AA) |

### Semantic State Palette (Directional Restraint)
- **Mint / Emerald (`--brand: #1cd898`):** Active valid completion, approved execution, passed thresholds, online AI core (`--brand-soft: rgba(28, 216, 152, 0.12)`).
- **Amber (`--warn: #e9b456`):** Owner approval pending, Paper preparation caveat, provider fallback / spend cap notice (`--warn-soft: rgba(233, 180, 86, 0.13)`).
- **Violet (`--violet: #9c86f2`):** AI hypothesis exploration, analyzing / thinking telemetry, walk-forward evaluation (`--violet-soft: rgba(156, 134, 242, 0.13)`).
- **Rose (`--danger: #eb6674`):** Safety block, execution/session failure, risk halt, rejected trials (`--danger-soft: rgba(235, 102, 116, 0.13)`).
- **Sky (`--sky: #78a9ff`):** Input listening, saved reports, evidence citations & backtest provenance links.

---

## 2. Typography Hierarchy (`Pretendard Variable`)

Font family: `"Pretendard Variable", "Pretendard", -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", sans-serif`  
Tabular financial figures: `font-variant-numeric: tabular-nums; font-feature-settings: "tnum" 1, "ss01" 1;`

| Role | Size | Weight | Line Height | Tracking |
|---|---|---|---|---|
| **H1 (AI Desk Page Header)** | `26px` | `680` | `1.24` | `-0.03em` |
| **Empty Hero Title (`검증하고 싶은 가설이 있나요?`)** | `24px` | `650` | `1.3` | `-0.025em` |
| **Section H2 (Plan / Report Title / Drawer Head)** | `17px–18px` | `650` | `1.32` | `-0.02em` |
| **Conversation Body & Composer Input** | `15px–16px` | `430` | `1.62` | `-0.008em` |
| **Report Body, Evidence Rows & Parameter Fields** | `14px` | `460` | `1.52` | `-0.005em` |
| **Sidebar Nav, Buttons, Tabs & Badges** | `14px` (`13.5px` compact nav) | `540–620` | `1.35` | `0` |
| **Secondary Descriptions, Timestamps & Warnings** | `13px` (strictly `>= 13px`) | `460–500` | `1.45` | `0` |
| **Dense Comparison Table Headers / Provenance Footnotes** | `12px` floor (never below `12px`) | `520` | `1.35` | `0.01em` |

---

## 3. Focused Workspace Layout & Panel Geometry

- **Left App Sidebar Rail:** Fixed `226px` on `>= 1180px`, inheriting Workspace V3 verbatim (`AI Desk` highlighted active).
- **Top Breadcrumb Header (`52px`):** `Rextora / AI Desk` · status indicator · `작업 상태` popover · Search (`⌘K`) · Alerts · Settings (zero unnecessary technical-debug button).
- **AI Desk Action Bar (`min-height: 58px`):**
  - Left: `AI Desk` (`26px`), compact live `AiCoreOrb` badge (`32px`) + current state label, `승인 후 실행` safety indicator.
  - Right: Provider/Model dropdown group (`OpenAI` / `Google Gemini` / `로컬 폴백` + model), `대화 기록` drawer toggle, `연구 컨텍스트` drawer toggle, `이어서` (conditional), `새 대화`.
- **Center Conversation Axis (`max-width: 840px`, centered with balanced side margins):**
  - Eliminates the triple-boxed 3-column squeeze from current production `/ai-desk`.
  - **Left History Drawer (`320px` collapsible):** Slides/docks cleanly when opened (`저장된 대화` search + paginated list + switch recovery, `최근 탐색` Strategy Search history + saved report trigger). On desktop `>= 1366px`, smooth CSS width transition; on `<= 1365px`, overlay drawer with backdrop.
  - **Right Research Context Inspector (`380px` collapsible):** 3 clean tabs (`미션·단계`, `실행·모니터링`, `근거·이벤트`) keeping `MissionTimeline`, `EngineStatusPanel`, `SearchActivityFeed`, `WalkForwardResearchStatus`, `PaperMonitoringEvidence`, and `AgentLifecycleActivityFeed` organized without polluting initial chat readability.
  - **Sticky Floating Composer (`max-width: 840px`):** Anchored cleanly at bottom with a subtle `24px` vertical linear gradient mask (`--bg-0` transparent -> solid) so scrollable response cards NEVER clip abruptly behind the composer border!

---

## 4. 10-State `AiCoreOrb` Motion Specification

All 10 states animate smoothly using GPU-composited `transform`, `opacity`, and subtle SVG stroke-dashoffset/hue transitions (`transition-timing-function: cubic-bezier(0.22, 1, 0.36, 1)`):

| # | State Key | Korean Label | Core Ring & Glow Choreography | Motion Timing |
|---|---|---|---|---|
| 1 | `idle` | `대기 · 가설 입력 준비` | Outer violet arc (`16s`), inner mint arc (`9s`), gentle core breath (`3.4s`) | Ambient calm |
| 2 | `listening` | `질문 입력 중` | Sky tint (`#78a9ff`), inner arc speeds up (`3.2s`), responsive glow expand | Immediate on input |
| 3 | `planning` | `가설 · 탐색 계획 수립 중` | Deep violet (`#9c86f2`) counter-rotation (`2.8s` / `2.1s`), crisp scanning pulse | `2.1s` loop |
| 4 | `approval` | `소유자 승인 대기` | Warm amber beacon (`#e9b456`), steady 2-beat alert halo (`2.4s`), outer arc pauses cleanly to signify human gate | Steady gate pause |
| 5 | `executing` | `전략 탐색 실행 중` | High-energy emerald-cyan sweep (`1.6s`), orbital dash flow along progress ring | Continuous `1.6s` |
| 6 | `validating` | `백테스트 · 독립 검증 중` | Dual violet+mint harmonic lock (`2.0s`), crisp precision tick markers | `2.0s` harmonic |
| 7 | `synthesizing` | `증거 기반 보고서 작성 중` | Converging concentric ripple (`1.8s`), bright core focus | `1.8s` converge |
| 8 | `completed` | `연구 완료 · 근거 검토 가능` | Settled bright mint glow (`--brand`), static stabilized rings with single entrance flare (`320ms`) | Settles cleanly |
| 9 | `cancelled` | `중단 / 취소됨` | Cool slate-amber muted ring (`0.45` opacity), stopped rotation signaling safe halt | Immediate decelerate |
| 10 | `error` | `오류 / 로컬 폴백` | Soft rose halo (`#eb6674`), slow diagnostic pulse (`2.6s`) pointing to retry/recovery | Clear diagnostic cue |

### Micro-Interactions & Reduced Motion
- **Message Reveal:** `180ms` translateY(`6px -> 0`) + opacity(`0 -> 1`).
- **Drawer Open/Close:** `220ms cubic-bezier(0.22, 1, 0.36, 1)` slide & backdrop fade.
- **Tab Switch Indicator:** Crisp sliding active underline inside Report & Inspector tabs.
- **`@media (prefers-reduced-motion: reduce)`:** Disables ALL CSS keyframe animations (`animation: none !important; transition: none !important;`), halts SVG ring spin/pulse, switches streaming typing simulation to instant full text reveal, and hides subtle atmospheric ambient canvas if enabled.

---

## 5. Responsive Breakpoints (6 Verified Viewports)

| Viewport | Layout Rules |
|---|---|
| `1920x1080` | Left app sidebar (`226px`), wide centered AI Desk canvas (`max-width: 860px`), optional right/left drawers slide smoothly side-by-side without overlapping |
| `1440x900` | Left app sidebar (`226px`), centered AI Desk (`800px`); History & Inspector slide gracefully as overlays or docked rails without squeezing center below `640px` |
| `1366x768` | Compact vertical header/padding (`16px 24px`) keeping Empty Hero + 2x3 suggestions + Composer cleanly above the `768px` fold |
| `768x1024` | Tablet mode: app sidebar collapses to mobile topbar + bottom nav; History & Context Inspector open as full-height slide-over sheets (`380px`) |
| `390x844` | Mobile primary focus: conversation thread, active Approval card, or Empty Hero + Composer stay immediately inside the initial viewport; header actions condense cleanly with clear readable labels (`기록`, `컨텍스트`, `새 대화`) without overflowing; bottom nav anchored cleanly |
| `360x800` | Narrow mobile safety: all action buttons wrap cleanly cleanly (`flex-wrap`), tables scroll horizontally inside isolated `.table-scroll` wrappers, `0px` horizontal document overflow |
