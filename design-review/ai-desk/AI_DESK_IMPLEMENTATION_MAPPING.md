# REXTORA AI Desk — Production Implementation Mapping (Phase 2 Blueprint)

**Note:** This document maps every component and interaction in `design-review/ai-desk/REXTORA_AI_DESK_V1.html` to its authoritative Next.js/React source file, API route, and safety contract for **Phase 2 (post owner approval)**. No production files have been modified in Phase 1.

---

## 1. Container & Component Mapping

| HTML Prototype Module | Target Production File(s) | Existing API / State Binding | Phase 2 Refactor Scope |
|---|---|---|---|
| **App Shell (`sidebar`, `topbar`, `mobile-topbar`, `mobile-bottom-nav`)** | `components/rextora/Sidebar.tsx`, `components/rextora/shell/GlobalShell.tsx`, `ContextBar.tsx`, `app/ai-desk/page.tsx` | `navigationModel.ts`, `AuthSessionProvider` | Inherit Menu 01 Workspace V3 shell class/tokens on `/ai-desk` without altering trading/menu routing |
| **AI Desk Workspace Header & 10-State `AiCoreOrb`** | `components/rextora/agent/AgentPanel.tsx` (`variant="workspace"`), new `AgentCoreOrb.tsx`, `AgentModelSelector.tsx` | `useAgentSession`, `/api/rextora/settings/ai-providers`, `/api/rextora/settings/ai-providers/models` | Replace squeezed top header + basic icon with compact header + `AiCoreOrb` state machine mapped from real session status |
| **Left Collapsible History Drawer (`저장된 대화` & `최근 탐색`)** | `AgentPanel.tsx` (`#rextora-agent-conversation-history`), `AgentResearchJobReport.tsx` | `/api/rextora/agent/sessions`, `listStrategySearchJobs`, `/api/rextora/strategy-search/[jobId]/research-report` | Change default `historyOpen` from always-open split wall on desktop/mobile to crisp slide-over/docked drawer so conversation centers cleanly; improve row contrast & search filter |
| **Right Collapsible Context Inspector Drawer (`미션·단계`, `실행·모니터링`, `근거·이벤트`)** | `AgentWorkspacePanel.tsx`, `MissionTimeline.tsx`, `AgentLifecycleActivityFeed.tsx`, `WalkForwardResearchStatus.tsx`, `EngineStatusPanel` | `/api/rextora/agent/session/events`, `/api/rextora/agent/workspace-status`, `/api/rextora/strategy-search/[jobId]`, `walk-forward` | Organize 5 stacked right cards into 3 clean segmented tabs inside a collapsible inspector drawer (`detailsOpen`); keep compact active mission indicator at top of thread |
| **Unified Inline Approval Plan Card** | `components/rextora/agent/ApprovalCenter.tsx`, `ActionCard.tsx` | `pendingAction`, `pendingPlan`, `handleApprovePending` (`approve_pending`), `cancelPendingPlan` | Render Approval Center directly in the primary focal axis (not trapped in a narrow `310px` side strip!) with 2-column readable Korean fields & immediately visible `승인하고 실행` / `계획 검토` / `화면 열기` / `취소` actions |
| **Observable Execution Progress Card** | `AgentPanel.tsx`, `AgentWorkspacePanel.tsx` (`SearchActivityFeed`) | Polling `/api/rextora/strategy-search/[jobId]` + `session/events` | Surface live stage stepper, iteration counter, active elapsed vs limit, and `일시 정지`/`중단`/`관리 화면` links directly in stream |
| **Segmented Research Report & `NO_RECOMMENDATION` View** | `components/rextora/agent/AgentMessage.tsx` (`ResearchReportSummary`, `ResearchHypotheses`, `AgentBacktestResultCard`, `AgentCandidatePairComparisonCard`) | `response.researchReport`, `facts`, `decision`, `executionResult`, `/results?jobId=...`, `/backtest?runId=...` | Replace giant monolithic `<details>` text block with 4-tab layout (`요약·퍼널`, `후보 비교`, `검증·과적합·국면`, `데이터·비용·한계`) while preserving 100% of fields, disclaimers & follow-up buttons |
| **Candidate Detail & Exclusion Drawer/Modal** | `ResearchCandidateReviewAction.tsx`, `AgentMessage.tsx` (`CandidateBacktestFollowUp`, `CandidatePaperFollowUp`) | `GET/POST /api/rextora/strategy-search/[jobId]/candidate-review`, `onFollowUp` | Provide structured modal/drawer for deep candidate inspection + review exclusion toggle + `백테스트 계획 요청` / `독립 검증 계획 요청` / `Paper 준비 계획 검토` |
| **Korean IME-Safe Floating Composer** | `components/rextora/agent/AgentInput.tsx` | `isComposing \|\| nativeEvent.isComposing \|\| keyCode === 229`, `onSend`, `onStop`, `disabledReason` | Preserve exact `AgentInput` IME composition guard and add sticky gradient fade cushion so chat evidence toggles never clip under composer |
| **Prototype Simulator Bar (Dev/Design Review Only)** | **DO NOT PORT TO PRODUCTION** | Prototype-only state switcher | Strictly omitted in Phase 2 production build (`RUNTIME` drives all 10 states exclusively) |

---

## 2. Preserved Safety & Quantitative Integrity Rules

1. **Zero Auto-Execution:** All `승인하고 실행`, `백테스트 계획 요청`, `독립 검증 계획 요청`, `Paper 준비 계획 검토`, and `예약된 워크포워드 계획 보기` triggers route strictly through explicit user confirmation (`approve_pending` / plan drafting). Never bypass `ApprovalCenter`.
2. **`NO_RECOMMENDATION` First-Class Outcome:** When 0 candidates pass held-out/search risk criteria or evidence is incomplete, present `NO_RECOMMENDATION` cleanly with exact rejection counts and missing-evidence checklist—never fabricate positive performance or override `judgment.ts`.
3. **Provenance & Paper ≠ Live Boundary:** Preserve explicit origin badges (`AI 모델 제안` vs `로컬 규칙 기반 초안`), provider spend budget ceilings (`/settings#ai` link), `데모 예시 데이터` warning when `isDemoFixture`, and Paper preparation disclaimer (`이 승인은 AI 추천이나 독립 검증 통과를 의미하지 않습니다`).
4. **Menu 01 Workspace Protection:** Phase 2 CSS/component changes for AI Desk must remain scoped under `.rextora-ai-desk-page` / `components/rextora/agent/` and reuse Workspace V3 shared tokens read-only without breaking `/dashboard`.

---

## 3. Phase 2 Acceptance Test Gates

- Preserve existing `tests/agentPanelHistoryState.test.tsx`, `tests/agentWorkspaceActivity.test.tsx`, `tests/aiDeskRoute.test.ts`, plus all `tests/e2e/agent-*.spec.ts` `data-testid` contracts (`dashboard-agent-workspace`, `agent-model-selector`, `agent-input-textarea`, `agent-input-send`, `agent-conversation-history`, `agent-approval-center`, `agent-approval-approve`, `agent-approval-explain`, `agent-research-report-summary`, `agent-workspace-panel`).
- Verify zero Korean IME double/premature submission regressions on `Enter` during `compositionstart` (`keyCode === 229`).
- Verify mobile `390x844` keeps active conversation + approval controls + composer accessible in the initial fold without stacking full-height drawers inline above the chat.
- Verify WCAG AA contrast (`>= 4.5:1`) across every dark surface & control in Chromium computed-style checks.
