# REXTORA AI Desk V2 — Production Implementation Mapping (Phase 2 Blueprint)

**Important:** This document specifies how approved **V2** components (`REXTORA_AI_DESK_V2.html`) will translate into Rextora's Next.js / React codebase during **Phase 2 (post explicit owner approval)**. No production source files were modified in Phase 1 / V2 design.

---

## 1. Architecture & Component Mapping

| V2 Design Component | Production Target File(s) | Existing API / State Binding | Phase 2 Refactor Requirements |
|---|---|---|---|
| **Adaptive Workspace Container (`data-content-mode`)** | `components/rextora/agent/AgentPanel.tsx`, `components/rextora/research-workspaces.css` | Derive content mode from `turns.length`, `pendingPlan`, `researchWorkspace`, and active `researchReport` | Replace V1/legacy `max-w-3xl` boxes with CSS custom property `--canvas-max` (`960px` / `1120px` / `1240px`) aligned smoothly with composer dock |
| **124px Hero & 34px Header `AgentCoreOrb`** | New `components/rextora/agent/AgentCoreOrb.tsx`, `AgentPanel.tsx` | Maps from real runtime state (`idle`, `input`, `loading/planning`, `pendingApproval`, `running`, `validating`, `completed`, `cancelled`, `error`) | Pure SVG/CSS keyframes honoring `prefers-reduced-motion: reduce` |
| **Borderless Command-Row Suggestions & Unfinished Continuation** | `components/rextora/agent/AgentSuggestions.tsx`, `AgentPanel.tsx` | `SUGGESTED_QUESTIONS` + `hasRecoverableWork` | Replace rounded badge pills with hairline 2-column command rows + monochrome SVGs |
| **Single Authoritative Context Sync & Clean Title Formatter** | `components/rextora/agent/AgentPanel.tsx`, `src/lib/rextora/agent/missionTimeline.ts` | `useAgentSession`, active `jobId`, `pendingAction` | Ensure Topbar/Header/Timeline/Inspector always read active job metadata first; move raw `jobId` & event codes (`search.progress`) into expandable technical details accordion; tag unrelated past reports as `[과거 기록]` |
| **Connected 6-Node Squircle Pipeline** | Refactor `MissionTimeline.tsx` & `AgentWorkspacePanel.tsx` (`SearchActivityFeed`, `EngineStatusPanel`) | `buildWorkspaceResearchTimeline`, `/api/rextora/strategy-search/[jobId]`, `/api/rextora/agent/session/events` | Reuse Workspace V3 squircle node track for live search/backtest/validation progression; display translated Korean event labels (`formatActivityEventLineKo`) |
| **Unified 3-Column Inline Approval Card** | `components/rextora/agent/ApprovalCenter.tsx` | `pendingAction`, `pendingPlan`, `onApprove` (`approve_pending`), `onExplain`, `onCancel` | Render inside primary conversation stream (adaptive `1120px`), never squeezed in right rail; keep single-use execution & Paper preparation disclaimers intact |
| **Segmented 4-Tab Financial Report & `NO_RECOMMENDATION`** | `components/rextora/agent/AgentMessage.tsx` (`ResearchReportSummary`, `ResearchCandidateReviewAction`) | `response.researchReport`, `facts`, `/api/rextora/strategy-search/[jobId]/candidate-review` | Upgrade `<details>` dump into 4-tab workspace (`요약·평가 퍼널`, `후보 비교`, `검증·과적합 진단`, `데이터·비용·한계`) + equity SVG chart (only from verified series) + neutral `NO_RECOMMENDATION` breakdown |
| **Layered Sticky AI Composer** | `components/rextora/agent/AgentInput.tsx` | Existing `compositionGuard` (`isComposing \|\| keyCode === 229`), `Enter` / `Shift+Enter`, `onStop`, `disabledReason` | Adopt Workspace V3 double-ring focus glow, subtle context bar, sticky bottom positioning inside scrollable main pane (`height: 100dvh`) |
| **Prototype Simulator Bar** | **OMITTED IN PRODUCTION** | N/A | Review-only overlay in `REXTORA_AI_DESK_V2.html`; never ship to production |

---

## 2. Production Integrity & Data Provenance Rules

1. Preserve `src/lib/rextora/scalpArena/judgment.ts`, `src/lib/rextora/liveExecutionEngine.ts`, approved logo SVGs, authentication boundaries, and Menu 01 `/dashboard` implementation completely untouched.
2. Never fabricate positive research reports, synthetic candles, or auto-approve live execution. `NO_RECOMMENDATION` remains a first-class outcome.
3. Keep all existing `data-testid` hooks intact across `AgentPanel`, `ApprovalCenter`, `AgentInput`, `AgentMessage`, and `AgentWorkspacePanel` so existing Vitest & Playwright suites continue passing after Phase 2 integration.
