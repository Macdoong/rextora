# REXTORA AI Desk V2 — Visual & Motion Specification

**Supersedes:** `AI_DESK_VISUAL_MOTION_SPEC.md` (V1)  
**Baseline:** Owner-Approved Workspace V3 (`REXTORA_WORKSPACE_V3.html`) + V2 Owner Critique Resolutions

---

## 1. Adaptive Content Width System (`data-content-mode`)

V1's fixed `840px` central lane left excessive unused horizontal margin on `1440×900` and `1920×1080`. V2 adapts `--canvas-max` smoothly (`transition: max-width .24s cubic-bezier(0.22, 1, 0.36, 1)`):

| Content Mode | Scenarios Covered | Target Max Width | Purpose |
|---|---|---|---|
| `conversation` | `empty`, `active`, `plan`, `error_recovery` | **`960px`** | Comfortable reading measure (`<= 82ch` prose) paired with a wide `820px` 2-column Command Row empty hero |
| `execution` | `approval`, `progress`, `validation` | **`1120px`** | Gives the 6-node connected squircle pipeline and 3-column Approval parameter grid breathing room without cramped wrapping |
| `report` | `report`, `no_recommendation` | **`1240px`** | Unlocks generous horizontal space for 4-stage Evaluation Funnel bars, cumulative SVG equity curve, multi-candidate tables, and validation diagnostics |

Both `.chat-scroll` and `.composer-dock` share `--canvas-max` so the composer stays aligned with active content at all times. Left History (`320px`) and Right Context Inspector (`380px`) remain collapsible.

---

## 2. Layered AI Research Core (`AiCoreOrb V2`)

- **Hero Empty State Diameter:** **`124px × 124px`** (upgraded from V1's undersized `64px`).
- **Header Sync Indicator:** **`34px × 34px`** compact orb synchronized to the same `data-ai-state`.
- **Visual Construction:** Outer glass boundary (`r=55`), segmented dashed orbital track (`r=50`), counter-rotating mid arc (`r=41`), calibrated inner tick ring (`r=30`), 3 orbiting micro-particles (`#8ff4cf`, `#d4c9ff`, `#78a9ff`), and a faceted diamond crystalline core reflecting Rextora's signature mint-to-violet gradient.
- **10 Authoritative States:**
  1. `idle` — calm breathing aura (`3.6s`), slow `22s` orbit
  2. `listening` — sky-mint focus brighten (`1.8s`), inner ring speeds up (`3.4s`) on typing
  3. `planning` — violet radiance (`1.6s`), accelerated mid orbital sweep (`3.8s`)
  4. `approval` — warm amber alert halo (`2.5s`), outer orbit & particles pause cleanly at human gate
  5. `executing` — energetic mint-cyan pulse (`1.4s`), `5s`/`2.8s` dual ring rotation
  6. `validating` — violet+mint harmonic balance (`2.0s`), `2.6s` inner precision rotation
  7. `synthesizing` — sky-mint focus pulse (`1.6s`)
  8. `completed` — stabilized bright mint glow, calm `34s` idle cruise
  9. `cancelled` — muted desaturated slate-amber (`opacity: 0.5`), paused rotation
  10. `error` — diagnostic rose halo (`2.4s`) pointing directly to retry/recovery notices

---

## 3. Typography & High-Contrast Palette (WCAG AA)

Loaded locally via `@font-face` (`Pretendard Variable`):

| Element | V2 Target Spec | Measured Color | Min Contrast Ratio |
|---|---|---|---|
| Page H1 (`AI Desk`) | `26px`, weight `700`, `-0.03em` | `#F1F3F7` | `> 17:1` |
| Empty Hero Heading (`검증하고 싶은 가설이 있나요?`) | `30px`, weight `700`, `-0.03em` | `#F1F3F7` | `> 17:1` |
| Section H2 / Pipeline / Report Titles | `18px–20px`, weight `680` | `#F1F3F7` | `> 15:1` |
| Conversation Prose & Composer Textarea | `15.5px`, line-height `1.66` / `1.5` | `#F1F3F7` | `> 15:1` |
| Primary Financial Metrics (`+18.42%`, `38개`, `120개`) | `24px–28px`, weight `700`, `tabular-nums` | `#F1F3F7` / `#8FF4CF` | `> 12:1` |
| Buttons, Report Tabs & Sidebar Nav Items | `14px`, weight `560–660` | `#F1F3F7` / `#C8CED8` | `> 10:1` |
| Secondary Descriptions, Labels & Helper Text | `13px–14px` | `#B3BCCB` / `#A0A9B8` | `>= 7.5:1` |
| Dense Table Captions & Technical Headers | `12.5px` (`>= 12px` strictly enforced) | `#A0A9B8` | `>= 7.5:1` |

---

## 4. State Consistency & Identifier Hygiene Rules

- **Single Authoritative Store (`SCENARIO_STORE`):** Header orb, topbar text, symbol/timeframe badge, research title, 6-stage pipeline active index, inspector engine summary, and report availability derive from one scenario state—preventing contradictory labels.
- **No Premature Reports:** `reportAvailable` is strictly `false` during `empty`, `plan`, `approval`, `progress`, `validation`, and `error_recovery`. Separate past reports in Inspector/History are explicitly badged `[과거 기록]`.
- **Zero Raw Identifiers in Headlines:** Primary titles use `심볼 · 타임프레임 · 한글 연구명`. Raw identifiers (`job_eth_live_042`, `search.progress`) live inside an expandable `기술 세부정보` accordion with a copy button.
- **Zero Demo Controls in Product UI:** `+25% 진행 시뮬레이션` / stage jump triggers live exclusively inside the collapsible `프로토타입 검토 시뮬레이터`.
- **`prefers-reduced-motion: reduce`:** Halts all CSS `@keyframes` (`animation: none !important; transition: none !important;`), preserves state colors and static focus states cleanly.
