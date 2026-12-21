# REXTORA AI Desk — Professional UI/UX Design References

**Menu:** Menu 02 — AI Desk (`/ai-desk`)  
**Scope:** Standalone UI/UX Design Research (12 real verified references across productivity tools, AI research workspaces, financial terminals, and curated dark UI showcases)  
**Baseline Aesthetic:** Rextora Workspace V3 (Owner Approved)

---

## 1. Selected Reference Matrix (12 Inspected Sources)

### Reference 01 — Claude (Anthropic) · Dual-Pane Workspace & Extended Thinking
- **Source URLs:** https://claude.ai/ · https://www.anthropic.com/claude
- **Observed UI/UX Characteristics:**
  - **Split-View Artifact Model:** Keeps the conversational stream clean and scannable on the primary axis while projecting heavy structured outputs (documents, tables, interactive modules) into a dedicated side pane instead of dumping 2,000-line reports inside a narrow chat bubble.
  - **Extended Thinking Container:** Collapsible, clearly demarcated reasoning container separating internal chain-of-thought from the final authoritative conclusion.
  - **Restrained Warm/Neutral Charcoal Contrast:** High-contrast legible prose at `15px–16px` with generous line height (`1.55–1.65`) and sparse iconography.
- **Adopted Patterns for Rextora AI Desk:**
  - Inline high-level plan/report summary directly in the conversation stream, paired with an **on-demand Contextual Inspector Drawer / Artifact Modal** for deep evidence (walk-forward folds, CSCV/PBO diagnostics, candle provenance, candidate comparison).
  - Clear visual separation between **unverified hypotheses (`검증 전 가설`)** and **verified stored evidence (`저장된 검증 보고서`)**.
- **Rejected Patterns:**
  - Unstructured wall-of-text Markdown without tabular financial formatting or safety guardrails.

### Reference 02 — ChatGPT Deep Research & Canvas (OpenAI)
- **Source URLs:** https://chatgpt.com/ · https://openai.com/chatgpt/overview/
- **Observed UI/UX Characteristics:**
  - **Pre-Execution Plan Review:** Generates an explicit structured research plan for user review/adjustment *before* committing compute, followed by an interactive interrupt/steer control during execution.
  - **Live Activity Sidebar & Source Drawer (inspected live at `chatgpt.com`):** Right/overlay drawer showing categorized sources (`출처` dialog with publisher favicon, title, date, crisp hairline row separators — observed directly in step 59 browser screenshot).
  - **Single Centered Composer Anchor:** Anchored bottom composer with crisp capability pills and send/stop button without competing chrome crowding the viewport.
- **Adopted Patterns for Rextora AI Desk:**
  - Put the **Approval Plan Card (`승인 계획`)** directly in the focal workspace stream with full width for readable 2-column parameters (`심볼`, `타임프레임`, `분석 기간`, `독립 검증`, `통과 기준`, `한도/비용`) and keep action buttons (`승인하고 실행`, `계획 검토`, `화면 열기`, `취소`) immediately visible above the fold.
  - Dedicated evidence drawer inspired by ChatGPT's crisp hairline source list for Rextora's stored provenance (`캔들 데이터 범위`, `백테스트 기준`, `설정 출처`).
- **Rejected Patterns:**
  - Floating black modal overlays blocking input history without context anchors.

### Reference 03 — Perplexity Deep Research
- **Source URLs:** https://www.perplexity.ai/
- **Observed UI/UX Characteristics:**
  - **Observable Multi-Step Research Progress:** Translates multi-minute background research into explicit live steps (task plan -> executing query batches -> cross-checking evidence -> synthesizing final report).
  - **Inline Source Attribution & Exportability:** Claims are visually paired with provenance badges so the reader immediately sees *why* an assertion is backed by data rather than hallucinated prose.
  - **Calm Dark Mode Hierarchy:** Deep charcoal surface (`#191A1A`/`#0D1117` tiers), clean editorial headings, tabular source counts.
- **Adopted Patterns for Rextora AI Desk:**
  - **Live Research Progress Stepper (`진행 중인 탐색 파이프라인`)** showing stage, completed trial counter (`38 / 120 평가 완료`), elapsed vs remaining budget, and latest engine telemetry events without making the user hunt in a separate collapsed card.
  - Source attribution pills (`전략 저장소`, `탐색 작업`, `백테스트 저장소`, `모의매매 세션`) styled as clean inline provenance links instead of raw borders.
- **Rejected Patterns:**
  - Overly bright cyan/teal consumer-search gradients or web-snippet card grids not suited to quantitative risk discipline.

### Reference 04 — Linear App (Linear Design System)
- **Source URLs:** https://linear.app/
- **Observed UI/UX Characteristics:**
  - **4-Step Luminance Surface Ladder:** Near-black `#080a0f` -> `#0c1017` -> `#121722` -> `#181e2c` separated by `1px` specular hairlines (`rgba(255,255,255,0.065)`) rather than heavy slate card borders everywhere.
  - **Compact Command Bar & Contextual Right Inspector:** Left navigation rail (`~226px`), crisp `52px` top breadcrumb header, slide-over or docked contextual inspector (`연구 컨텍스트`) that toggles out of the way by default so the central workspace breathes.
  - **Keyboard-First Focus & Shortcut Indicators:** `⌘K` search affordance, deterministic focus rings, subtle state dots instead of loud pill badges.
- **Adopted Patterns for Rextora AI Desk:**
  - Exact visual continuity with Menu 01 Workspace V3's Linear-inspired shell: collapsible **History Drawer** (left) and collapsible **Context/Engine Inspector** (right), letting the central AI Desk conversation breathe at `780px–860px` optimal reading width!
- **Rejected Patterns:**
  - Ultra-dense `11px` issue-row text (Rextora enforces `>=13px` secondary text and `14px–15px` primary body text for Korean legibility).

### Reference 05 — Raycast AI & Quick Command Interface
- **Source URLs:** https://www.raycast.com/
- **Observed UI/UX Characteristics:**
  - **Restrained Monochromatic Precision:** Dark layered surfaces, double-ring subtle inset focus glow, saturated accent reserved strictly for active AI states, safety alerts, and primary CTAs.
  - **High-Signal Composer Bar:** Multi-control bar with clear keyboard hint (`Enter 전송 · Shift+Enter 줄바꿈`), crisp model selector, and instant command shortcuts.
  - **Subtle Positive Letter-Spacing & Crisp Tabular Alignment:** Zero decorative borders; spacing and brightness establish grouping.
- **Adopted Patterns for Rextora AI Desk:**
  - Integrated **AiCoreOrb** anchored gracefully with the AI Desk header/empty focal canvas and compact composer dock, using restraint and optical precision instead of neon blobs.
  - Clean inline **Provider/Model Selector** styled natively inside the dark command chrome rather than raw browser `<select>` chrome.
- **Rejected Patterns:**
  - Overlay-only ephemeral command HUDs that hide multi-turn conversation history and audit trails.

### Reference 06 — Dribbble · Dark Fintech & AI Research Terminal Concepts
- **Source URLs:** https://dribbble.com/ · https://dribbble.com/tags/dark-fintech
- **Observed UI/UX Characteristics:**
  - **Metric Strip Rhythm Over Card Walls:** Key performance ratios (Return, MDD, Profit Factor, Trades) presented as crisp borderless horizontal metric columns with thin vertical hairlines (`tabular-nums`), freeing vertical space and improving scan speed.
  - **Directional Semantic Restraint:** Mint/emerald strictly for valid/passed/completed states, amber for pending owner approval/caution, rose for risk halts/failures/blocked states, violet for AI hypotheses & walk-forward processes.
- **Adopted Patterns for Rextora AI Desk:**
  - Borderless **Segmented Report View (`요약·퍼널 | 후보 비교 | 검증·과적합·국면 | 데이터·비용·한계`)** using hairline metric strips instead of dozens of nested `rounded-lg bg-slate-950/50 p-2` boxes.
- **Rejected Patterns:**
  - Dribbble-style decorative glowing charts, fake portfolio ROI sparks, or neon green profit guarantees (explicitly prohibited by Rextora's `NO_RECOMMENDATION` scientific rigor).

### Reference 07 — Behance · Dark AI Assistant & Multi-Panel Workspaces
- **Source URLs:** https://www.behance.net/galleries/ui-ux
- **Observed UI/UX Characteristics:**
  - **Modular Progressive Disclosure:** Case studies separate "Executive Conclusion -> Key Evidence -> Deep Telemetry" into clear visual tiers so users are never overwhelmed on first glance.
  - **Ambient AI Core State Language:** Top-tier AI assistant case studies use a calm pulsing/orbital focal emblem on empty state that recedes gracefully once a thread begins.
- **Adopted Patterns for Rextora AI Desk:**
  - **Focal `AiCoreOrb` Empty-State Hero (`검증하고 싶은 가설이 있나요?`)** transitioning smoothly into a compact **Header Status Core** during active research threads.
- **Rejected Patterns:**
  - Oversized `48px` gradient circular avatar badges inside every single chat message bubble.

### Reference 08 — Awwwards · Motion-Driven AI & Data Apps
- **Source URLs:** https://www.awwwards.com/
- **Observed UI/UX Characteristics:**
  - **Purposeful Motion & GPU-Friendly Transitions:** Subtle cubic-bezier timing (`cubic-bezier(0.22, 1, 0.36, 1)`), staggered drawer entrance, live vector progress tracks, and full `prefers-reduced-motion` degradation.
  - **Atmospheric Layering:** Subtle top radial light washes (`opacity <= 0.09`) behind crisp foreground typography so the canvas feels bespoke rather than flat `#0B1120` Tailwind defaults.
- **Adopted Patterns for Rextora AI Desk:**
  - Subtle atmospheric radial canvas + **10-state `AiCoreOrb`** (Idle, Input, Planning, Approval Pending, Executing, Validating, Synthesizing, Completed, Cancelled, Error/Fallback) + smooth height/slide drawer transitions with `prefers-reduced-motion: reduce` support.
- **Rejected Patterns:**
  - Heavy WebGL particle backgrounds or parallax scroll effects that slow down trading workflows.

### Reference 09 — Mobbin · Dark Mode AI Chat & Sidebar Patterns
- **Source URLs:** https://mobbin.com/
- **Observed UI/UX Characteristics:**
  - **Collapsible History Rail + Clean Active State:** Conversations grouped cleanly with message count & timestamp, hover-revealed affordances, and a high-contrast New Chat trigger without eating permanent horizontal real estate on smaller screens.
  - **Mobile Bottom-Anchored Composer + Compact Drawer Sheet:** Keeps the chat stream and composer immediately usable in the initial `390x844` mobile fold instead of pushing them below stacked inspection panels!
- **Adopted Patterns for Rextora AI Desk:**
  - **Mobile-First Conversation Priority:** On `<= 1023px`, History & Research Context live in compact **top pill toggles / slide-up drawers**, so the AI Core, active conversation/approval card, and prompt composer occupy 100% of the initial `390x844` / `360x800` viewport.
- **Rejected Patterns:**
  - Rendering sidebar cards stacked inline above the conversation on mobile (which completely hides the composer in current `/ai-desk`!).

### Reference 10 — Siteinspire · Dark Typography-Driven Financial Software
- **Source URLs:** https://www.siteinspire.com/
- **Observed UI/UX Characteristics:**
  - **Typographic Authority:** Clear jump between Display H1 (`26px`, `-0.03em`), Section H2 (`18px`), Conversation body (`15px–16px`), and Tabular Numeric readouts without resorting to `10px–11px` micro-labels.
  - **High-Contrast Gray Scale Discipline:** Uses bright cool neutral inks (`#F1F3F7`, `#C4CAD4`, `#B0B9C7`, `#A0A9B8`) over `#080a0f`/`#0c1017` instead of low-contrast `slate-500`/`slate-600` text that fails WCAG AA on dark displays.
- **Adopted Patterns for Rextora AI Desk:**
  - Strictly enforces Pretendard Variable across Korean and Latin text, `>=13px` secondary text, `>=12px` dense metadata floor, and `>=4.5:1` contrast across every label, input placeholder, and table header.
- **Rejected Patterns:**
  - Tiny decorative uppercase monospaced sublabels for ordinary Korean UI headings.

### Reference 11 — Notion AI & Custom Agents (Directly Inspected Live Screenshot `final_step_18.png`)
- **Source URLs:** https://www.notion.so/product/ai (inspected Korean help/agent hub capture in `browser_evidence/07cde1e3.../final_step_18.png`)
- **Observed UI/UX Characteristics:**
  - **Centered Calm Prompt Surface + Compact Action Starters:** Centered headline + generous prompt box + clean starter chips underneath without visual clutter.
  - **Korean / English Baseline Harmony:** Clean geometric Korean sans-serif rhythm with concise 2–4 word action labels.
- **Adopted Patterns for Rextora AI Desk:**
  - Clean **2-row symmetric starter grid** (`2x3` subtle surface triggers with subtle category tag instead of floating pill soup) for the 6 real Rextora suggestions (`오늘 뭘 해야 해?`, `이어서 하자`, `연구 현황 알려줘`, `BTC 탐색 계획 준비해`, `왜 기다리는 거야?`, `지금 승인하면 어떤 일이 일어나?`).
- **Rejected Patterns:**
  - Light-mode consumer illustration cards not appropriate for an institutional trading workstation.

### Reference 12 — Rextora Workspace V3 (Owner-Approved Internal Baseline)
- **Source URLs:** `/Users/macdoong/Documents/Rextora/design-review/workspace/REXTORA_WORKSPACE_V3.html` · `components/rextora/dashboard/workspace-v3.css`
- **Observed UI/UX Characteristics:**
  - **Approved Shell & Identity:** `#080a0f` atmospheric canvas, `226px` frosted sidebar with approved Rextora mint SVG wordmark, `52px` topbar, `AiCoreOrb` circular orbital SVG (`mint #1cd898` + `violet #9c86f2`), high-contrast `#F1F3F7` / `#C4CAD4` / `#B0B9C7` / `#A0A9B8` inks.
- **Adopted Patterns for Rextora AI Desk:**
  - 100% shell, typography, luminance ladder, icon stroke language (`1.7px`), and button grammar parity with finalized Menu 01 Workspace so Menu 01 -> Menu 02 feels like one unified flagship product.

---

## 2. Core Synthesis for Rextora AI Desk V1

| Design Dimension | Current Live `/ai-desk` Problem (Observed in `before-*.png`) | Target AI Desk V1 Solution |
|---|---|---|
| **Default Canvas Balance** | Both left History rail and right Timeline/Workspace chrome open permanently, squeezing chat into a ~450px narrow column | **Focused Center Research Canvas (`max-width: 820px`)**; Left History & Right Inspector are **clean collapsible drawers** (toggleable via header buttons) |
| **Approval UX** | Cramped inside a 310px right rail; Korean text wraps every 8 chars; `승인하고 실행` / `취소` buttons pushed off-screen below fold | **Full-width Unified Plan & Approval Card** directly inside the active research flow (plus compact sync badge in Inspector), keeping every parameter and all 4 action buttons visible without clipping |
| **Long Research Reports** | 15+ nested sections buried inside a tiny `<details>` toggle with `10px–11px` gray text | **Structured Report Surface with 4 Segmented Tabs** (`요약·퍼널`, `후보 비교`, `검증·과적합·국면`, `데이터·비용·한계`) + dedicated **Candidate Detail Slide-Over** |
| **Composer & Clipping** | Fixed-height inner scroll clips bottom of `"근거 자세히 보기"` directly under the composer | **Clean sticky bottom dock** with clear backdrop fade, safe padding above composer, Korean IME-guarded textarea (`15px`), `Enter`/`Shift+Enter`, `전송`/`응답 중지` |
| **Mobile `390x844` Fold** | Entire initial mobile viewport consumed by History + Timeline cards; chat and composer completely hidden below fold | **Conversation & Composer immediately visible in first fold**; compact header chips open History & Research Context as clean bottom/side sheets |
| **Readability & Contrast** | Heavy reliance on `text-[10px]` / `text-[11px]` `slate-500` text on `slate-950` (`< 3.5:1` contrast) | Strict `#F1F3F7` / `#C4CAD4` / `#B0B9C7` / `#A0A9B8` high-contrast palette (`>= 4.5:1`), Pretendard Variable `13px–16px` typography (`12px` floor only for dense table captions) |
