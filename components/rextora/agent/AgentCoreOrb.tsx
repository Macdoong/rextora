"use client";

import type { PipelineLifecycleStage } from "@/src/lib/rextora/agent/lifecycleStage";
import type { ProposedAction } from "@/src/lib/rextora/agent/proposedAction";
import type { AgentResponse } from "@/src/lib/rextora/agent/types";
import type { ResearchWorkspaceSummary } from "@/src/lib/rextora/agent/researchWorkspace";

export type AgentCoreVisualState =
  | "idle"
  | "listening"
  | "planning"
  | "approval"
  | "executing"
  | "validating"
  | "synthesizing"
  | "completed"
  | "cancelled"
  | "error";

export const AGENT_CORE_STATE_LABEL_KO: Record<AgentCoreVisualState, string> = {
  idle: "대기 · 가설 입력 준비",
  listening: "가설 입력 감지",
  planning: "가설 · 탐색 계획 수립 중",
  approval: "소유자 승인 대기",
  executing: "전략 탐색 실행 중",
  validating: "재무 · 강건성 검증 중",
  synthesizing: "저장 근거 보고서 작성 중",
  completed: "연구 완료 · 근거 검토 가능",
  cancelled: "중단 · 기록 보존됨",
  error: "오류 · 확인 및 복구 필요",
};

export const AGENT_CORE_SHORT_LABEL_KO: Record<AgentCoreVisualState, string> = {
  idle: "대기",
  listening: "입력",
  planning: "계획",
  approval: "승인 대기",
  executing: "탐색 중",
  validating: "검증 중",
  synthesizing: "보고서",
  completed: "완료",
  cancelled: "중단됨",
  error: "복구 필요",
};

interface DeriveCoreStateInput {
  sessionHydrated: boolean;
  sessionHydrationError: boolean;
  sessionPersistenceError: boolean;
  isThinking: boolean;
  isComposerTyping: boolean;
  hasPendingApproval: boolean;
  pendingAction?: ProposedAction | null;
  lastResponse?: AgentResponse | null;
  lastError?: string | null;
  workspace?: ResearchWorkspaceSummary | null;
  lifecycleStage?: PipelineLifecycleStage | null;
}

/**
 * Derive one of the 10 authoritative visual AI Core states strictly from live session state.
 * Never fabricates progress or artificial intermediate states.
 */
export function deriveAgentCoreState(input: DeriveCoreStateInput): AgentCoreVisualState {
  if (input.sessionHydrationError || input.sessionPersistenceError || Boolean(input.lastError)) {
    return "error";
  }
  if (!input.sessionHydrated) {
    return "planning";
  }
  if (input.hasPendingApproval || input.pendingAction?.requiresApproval) {
    return "approval";
  }
  if (input.isThinking) {
    return "planning";
  }
  if (input.isComposerTyping) {
    return "listening";
  }
  if (input.lifecycleStage === "search_failed" || input.lastResponse?.safetyBlocked) {
    return "error";
  }
  if (input.lastResponse?.executionResult?.executionStatus === "cancelled") {
    return "cancelled";
  }
  if (input.lifecycleStage === "search_running") {
    return "executing";
  }
  if (input.lifecycleStage === "backtest_review" || input.lifecycleStage === "live_review") {
    return "validating";
  }
  if (input.workspace?.searchJobId && input.lifecycleStage === "results_review") {
    return "completed";
  }
  if (input.lastResponse?.researchReport) {
    return "completed";
  }
  if (input.lastResponse) {
    return "completed";
  }
  return "idle";
}

interface AgentCoreOrbProps {
  state: AgentCoreVisualState;
  size: "hero" | "compact";
  idPrefix?: string;
}

export function AgentCoreOrb({
  state,
  size,
  idPrefix = "rxCore",
}: AgentCoreOrbProps) {
  const gradId = `${idPrefix}-${size}`;
  return (
    <div
      className={`rx-ai-core ${size === "hero" ? "is-hero" : "is-compact"}`}
      data-ai-state={state}
      data-testid={size === "hero" ? "agent-hero-core-orb" : "agent-header-core-orb"}
      aria-hidden="true"
    >
      <div className="rx-core-halo" />
      <svg className="rx-core-svg" viewBox="0 0 120 120">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#9c86f2" />
            <stop offset="52%" stopColor="#5ce7b5" />
            <stop offset="100%" stopColor="#1cd898" />
          </linearGradient>
        </defs>
        {size === "hero" ? (
          <>
            <circle cx="60" cy="60" r="55" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
            <circle cx="60" cy="60" r="50" fill="none" stroke="rgba(156,134,242,0.42)" strokeWidth="1.5" strokeDasharray="18 8 4 8" className="rx-ring-outer" />
            <circle cx="60" cy="60" r="41" fill="none" stroke="rgba(28,216,152,0.52)" strokeWidth="1.6" strokeDasharray="28 12" className="rx-ring-mid" />
            <circle cx="60" cy="60" r="30" fill="none" stroke="rgba(255,255,255,0.14)" strokeWidth="1" strokeDasharray="3 6" className="rx-ring-inner" />
            <g className="rx-core-particles">
              <circle cx="60" cy="10" r="2.3" fill="#8ff4cf" />
              <circle cx="106" cy="76" r="1.9" fill="#d4c9ff" />
              <circle cx="20" cy="84" r="1.7" fill="#78a9ff" />
            </g>
            <g className="rx-core-crystal">
              <polygon points="60,37 79,60 60,83 41,60" fill={`url(#${gradId})`} opacity="0.92" />
              <polygon points="60,44 71,60 60,76 49,60" fill="rgba(8,10,15,0.45)" />
              <circle cx="60" cy="60" r="4.2" fill="#f1f3f7" />
            </g>
          </>
        ) : (
          <>
            <circle cx="60" cy="60" r="52" fill="none" stroke="rgba(156,134,242,0.45)" strokeWidth="3" strokeDasharray="26 12" className="rx-ring-outer" />
            <circle cx="60" cy="60" r="38" fill="none" stroke="rgba(28,216,152,0.65)" strokeWidth="3" strokeDasharray="32 16" className="rx-ring-mid" />
            <polygon points="60,36 80,60 60,84 40,60" fill={`url(#${gradId})`} className="rx-core-crystal" />
          </>
        )}
      </svg>
    </div>
  );
}
