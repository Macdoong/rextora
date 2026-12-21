# REXTORA Menu 03 (Strategy Search) — V3 Visual System, Surface Hierarchy & Motion Spec

## 1. Purposeful Surface Ladder (Anti-Flatness Without Repetitive Cards)
Approved Workspace V3 (`#080a0f`) 및 AI Desk V2 명암 시스템을 계승하되, V2의 지나치게 평면적인 느낌을 해소하기 위해 역할별 4단 표면을 명확히 구분합니다.

| Surface Layer | Hex / Alpha | Role | Usage |
|---|---|---|---|
| **Canvas (`--bg-0`)** | `#080a0f` | Primary workspace backdrop | Main shell backdrop & horizontal hairline flow |
| **Chrome & Drawers (`--bg-1`)** | `#0d1118` | Navigation, top header, slide-over drawers | Sidebar (`224px`), History/Inspector panels, modals |
| **Control Surface (`--bg-2`)** | `#121824` | Grouped configuration planes & metric panels | Builder step plane, Guided objectives, Financial validation grid |
| **Active Surface (`--bg-elevated`)** | `#182030` | Active tabs, hover row, segmented thumb | Segmented mode switcher, active preset/option, hover row highlight |
| **Hairline Rules (`--hairline`)** | `rgba(255,255,255,0.09)` | Structural boundary without card borders | `1px` dividers across header, metrics, tables, pipeline |
| **Brand Accent (`--mint`)** | `#1cd898` (`ink #041d15`) | Primary forward CTAs & active indicators ONLY | Active stage dot, primary button, active selected objective border (`1px`), positive profit |
| **Semantic Status (`--amber`, `--danger`)** | `#e9b456`, `#eb6674` | Warnings, paused/recovery dots, genuine errors, restrained Stop emphasis | Small `7px` status dots, notice left rule, error icon, restrained outline `중지` button |

---

## 2. Desktop & Mobile Typography Scale (`Pretendard Variable` + `tabular-nums`)
| Role | Desktop Target | Mobile Target | Weight | Contrast Target |
|---|---|---|---|---|
| Page Title (`전략 탐색`) | `29px` (`28–30px`) | `24px` | `750` | `>= 15:1` (`#f1f3f7`) |
| Active Research Title | `27px` (`26–30px`) | `21px` | `720` | `>= 15:1` (`#f1f3f7`) |
| Section Heading | `21px` (`20–22px`) | `19px` | `700` | `>= 14:1` (`#f1f3f7`) |
| Primary Research Metrics (`평가 실험`, `1차 통과 후보`, `탈락 기록`) | `33px` (`30–36px`) | `28px` | `760` (`tabular-nums`) | `>= 13:1` |
| Supporting Operational Metrics (`활성 워커`, `경과 시간`, `남은 예산`) | `22px` (`22–24px`) | `20px` | `680` (`tabular-nums`) | `>= 12:1` |
| Body & Config Values | `15px` | `15px` | `450–550` | `>= 9:1` (`#d0d6e0`) |
| Form Labels & Interactive Buttons | `14.5px` | `14.5px` | `600` | `>= 9:1` |
| Navigation & Contextual Help | `14px` / `13.5px` | `13.5px` | `550–600` | `>= 7:1` (`#a5afbf`) |
| Technical Key / Raw Code Disclosure | `12.5px` (`>= 12px`) | `12px` | `500` (`ui-monospace`) | `>= 4.8:1` (`#8b96a8`) |

---

## 3. Badge-Free Status & Coherent Execution Toolbar
- **Status Presentation Rule:** No ordinary lifecycle state may sit inside a colored pill badge (`border-radius: 999px` filled rectangle). Instead render `[16px crisp SVG icon / 7px dot] + readable 14.5px label + plain-language current activity sentence`.
- **Single Authoritative Placement:** Top context header shows compact `[Active Symbol · Timeframe] + real-order safety label`; execution header holds the authoritative current stage & status.
- **Toolbar Button Tiers (Consistent `36px` height, `8px` radius, `14.5px` bold label + `16px` icon):**
  - Primary forward: Solid Mint (`#1cd898` bg / `#041d15` text) -> `탐색 시작`, `승인하고 시작`, `재개`, `복구 후 재개`, `탐색 결과 열기`.
  - Neutral secondary: Elevated dark surface (`--bg-elevated` / `1px solid --hairline-strong`) -> `일시정지`, `후속 탐색`, `비교`, `내보내기 ▾`.
  - Restrained destructive: Transparent dark surface with subtle rose hairline (`rgba(235,102,116,0.34)`) and clear stop-square SVG (`#f29aa3` text) -> `중지`, `계획 거절`. Never loud neon-red solid fill.

---

## 4. Custom Strategy Diagrams & Motion Discipline
- **10 Distinct Custom SVGs (`viewBox="0 0 112 52"`):** Every technical family and pattern strategy displays its own clean illustrative SVG (`EMA`, `RSI`, `Breakout`, `ATR`, `Composite`, `Order Block`, `FVG 3-candle gap`, `Trendline`, `Support/Resistance`, `Supply/Demand`) explicitly tagged `"개념 예시 도식"`.
- **Motion Easing:** `--ease: cubic-bezier(0.22, 1, 0.36, 1)` (`180ms–240ms` crisp step/mode transitions).
- **Active-Only Motion:** SVG computational ring (`running`/`validating`) and pipeline flow dash (`running`/`queued`) animate ONLY while work is active; `completed`, `paused`, `cancelled`, `failed`, `NO_RECOMMENDATION`, and `recovery` stop motion immediately with calm solid state lines.
- **Reduced Motion:** `@media (prefers-reduced-motion: reduce)` sets `animation: none !important; transition-duration: 0.01ms !important;`.
- **Zero Layout Shift:** Hovering charts, strategy buttons, or toolbar icons triggers zero geometry resize or pixel shift.
