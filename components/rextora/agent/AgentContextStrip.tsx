"use client";

import { useEffect, useState } from "react";
import { BrainCircuit, Pin, MessageSquare } from "lucide-react";
import type { ConversationEntityMemory } from "@/src/lib/rextora/agent/conversationContext";
import {
  LIFECYCLE_LABEL_KO,
  type PipelineLifecycleStage,
} from "@/src/lib/rextora/agent/lifecycleStage";
import { sanitizePrimaryUserText } from "@/src/lib/rextora/agent/v2/reasoning/userVisibleSanitizer";
import {
  MEMORY_KEY,
  WORKSPACE_KEY,
  requestOpenAssistant,
  type PersistedAgentWorkspace,
} from "./agentPersistence";
import { useOperatorPageContext } from "@/components/rextora/shell/OperatorPageContext";
import { paperOperatorStatusLabel } from "@/src/lib/rextora/paper/paperOperatorPresentation";

function readMemory(): ConversationEntityMemory | null {
  if (typeof window === "undefined") return null;
  try {
    const hot = sessionStorage.getItem(MEMORY_KEY);
    if (hot) return JSON.parse(hot) as ConversationEntityMemory;
    const durable = localStorage.getItem(WORKSPACE_KEY);
    if (!durable) return null;
    const parsed = JSON.parse(durable) as PersistedAgentWorkspace;
    return parsed.entityMemory ?? null;
  } catch {
    return null;
  }
}

interface AgentContextStripProps {
  /** Current page label for context, e.g. "전략 탐색" */
  pageLabelKo: string;
}

/**
 * Lightweight working-session strip on lifecycle pages.
 * Opens the global AI assistant — same shared conversation session.
 */
export function AgentContextStrip({ pageLabelKo }: AgentContextStripProps) {
  const [memory, setMemory] = useState<ConversationEntityMemory | null>(null);
  const [backtestProposalPending, setBacktestProposalPending] = useState(false);
  const [backtestProposalError, setBacktestProposalError] = useState<string | null>(null);
  const pageContext = useOperatorPageContext();
  const paperPageContext =
    pageContext?.source === "paper" ? pageContext : null;
  const backtestPageContext =
    pageContext?.source === "backtest" ? pageContext : null;
  const liveGatePageContext =
    pageContext?.source === "live_gate" ? pageContext : null;

  useEffect(() => {
    const initialRead = window.setTimeout(() => setMemory(readMemory()), 0);
    const onStorage = (e: StorageEvent) => {
      if (e.key === MEMORY_KEY || e.key === WORKSPACE_KEY) {
        setMemory(readMemory());
      }
    };
    window.addEventListener("storage", onStorage);
    const t = window.setInterval(() => {
      const next = readMemory();
      setMemory((prev) => {
        const prevJson = JSON.stringify(prev);
        const nextJson = JSON.stringify(next);
        return prevJson === nextJson ? prev : next;
      });
    }, 2000);
    return () => {
      window.clearTimeout(initialRead);
      window.removeEventListener("storage", onStorage);
      window.clearInterval(t);
    };
  }, []);

  const paperObjective = paperPageContext
    ? [
        paperPageContext.strategyId
          ? `전략 ${paperPageContext.strategyId}`
          : "선택된 모의 전략 없음",
        paperPageContext.paperSessionId
          ? `세션 ${paperPageContext.paperSessionId}`
          : "모의매매 세션 없음",
        paperPageContext.paperSessionStatus
          ? paperOperatorStatusLabel(
              paperPageContext.paperSessionStatus as
                | "pending_approval"
                | "ready"
                | "active"
                | "paused"
                | "risk_halted"
                | "stopped"
                | "failed"
                | "idle",
            )
          : null,
        paperPageContext.symbol,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
  const backtestObjective = backtestPageContext
    ? [
        backtestPageContext.runLabel || backtestPageContext.runId
          ? backtestPageContext.runLabel || "저장된 실행 결과"
          : "백테스트 결과 검토",
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
  const liveGateObjective = liveGatePageContext
    ? [
        liveGatePageContext.strategyId
          ? `전략 ${liveGatePageContext.strategyId}`
          : "선택된 실전 검토 대상 없음",
        liveGatePageContext.runId
          ? `백테스트 ${liveGatePageContext.runId}`
          : null,
        liveGatePageContext.symbol,
        liveGatePageContext.readinessLabel,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
  const objective =
    paperObjective ??
    backtestObjective ??
    liveGateObjective ??
    memory?.pinnedObjectiveKo ??
    memory?.previousRecommendation ??
    "AI 직원과 다음 단계를 이어서 확인하세요.";
  const pending = memory?.pendingProposedAction?.summary;
  const stage = memory?.pipelineStage ?? memory?.lifecycleStage;
  const stageLabel =
    stage && stage in LIFECYCLE_LABEL_KO
      ? LIFECYCLE_LABEL_KO[stage as PipelineLifecycleStage]
      : null;

  const requestBacktestFollowUp = async (intent: "review" | "plan") => {
    if (!backtestPageContext?.runId || backtestProposalPending) return;
    setBacktestProposalPending(true);
    setBacktestProposalError(null);
    try {
      const response = await fetch("/api/rextora/strategy-search/follow-up", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: "backtest",
          backtestRunId: backtestPageContext.runId,
          strategyId: backtestPageContext.strategyId,
        }),
      });
      const payload = await response.json() as {
        ok?: boolean;
        error?: string;
        data?: {
          suggestedCreateJobBody?: {
            symbols?: unknown;
            timeframe?: unknown;
            dataRef?: unknown;
            operatorPlan?: unknown;
            researchBasis?: { source?: unknown; backtestRunId?: unknown };
          };
        };
      };
      const proposal = payload.data?.suggestedCreateJobBody;
      if (
        !response.ok || !payload.ok || !proposal ||
        proposal.researchBasis?.source !== "backtest" ||
        proposal.researchBasis.backtestRunId !== backtestPageContext.runId ||
        !Array.isArray(proposal.symbols) ||
        typeof proposal.timeframe !== "string" || !proposal.operatorPlan
      ) {
        throw new Error(payload.error || "저장된 백테스트 근거로 후속 탐색안을 확인할 수 없습니다.");
      }
      const operatorPlan = proposal.operatorPlan as Record<string, unknown>;
      const dataRef = proposal.dataRef && typeof proposal.dataRef === "object"
        ? proposal.dataRef as Record<string, unknown>
        : {};
      const formatUtc = (value: unknown) =>
        typeof value === "number" && Number.isFinite(value)
          ? new Date(value).toISOString()
          : null;
      const reviewDraft = {
        backtestRunId: backtestPageContext.runId,
        symbols: proposal.symbols,
        timeframe: proposal.timeframe,
        analysisPeriodUtc: {
          from: formatUtc(dataRef.availableFrom),
          to: formatUtc(dataRef.availableTo),
        },
        researchPlan: {
          searchName: typeof operatorPlan.searchName === "string" ? operatorPlan.searchName : null,
          depthProfile: typeof operatorPlan.depthProfile === "string" ? operatorPlan.depthProfile : null,
          qualificationProfile: typeof operatorPlan.qualificationProfile === "string" ? operatorPlan.qualificationProfile : null,
          candidateBudget: typeof operatorPlan.candidateBudget === "number" ? operatorPlan.candidateBudget : null,
          maxRuntimeMs: typeof operatorPlan.maxRuntimeMs === "number" ? operatorPlan.maxRuntimeMs : null,
        },
      };
      requestOpenAssistant({
        query: intent === "plan"
          ? "선택한 저장 백테스트를 근거로 후속 탐색 계획을 준비해줘. 심볼, 기간, 예산, 비용 가정을 검토 가능한 승인안으로 보여줘. 승인 전에는 탐색을 생성하거나 시작하지 마."
          : "방금 저장한 백테스트의 근거와 결과를 설명해줘. 함께 받은 검색안의 심볼·기간·예산 가정도 짚어줘. " + JSON.stringify(reviewDraft),
        context: {
          route: "/backtest",
          strategyId: backtestPageContext.strategyId,
          runId: backtestPageContext.runId,
          symbol: backtestPageContext.symbol,
          timeframe: backtestPageContext.timeframe,
        },
      });
    } catch (error) {
      setBacktestProposalError(
        error instanceof Error ? error.message : "후속 탐색안을 확인할 수 없습니다.",
      );
    } finally {
      setBacktestProposalPending(false);
    }
  };

  return (
    <div
      className="mb-4 flex flex-col gap-2 rounded-xl border border-emerald-500/20 bg-emerald-950/15 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
      data-testid="agent-context-strip"
      data-context-source={backtestPageContext ? "backtest" : undefined}
      aria-label="AI 트레이딩 직원 작업 컨텍스트"
    >
      <div className="min-w-0 flex items-start gap-2.5">
        <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-emerald-600/15 ring-1 ring-emerald-500/30">
          <BrainCircuit className="size-3.5 text-emerald-400" />
        </div>
        <div className="min-w-0">
          <p className="text-xs text-slate-500">
            AI 직원 · {pageLabelKo}
            {stageLabel ? ` · ${stageLabel}` : ""}
          </p>
          <p className="mt-0.5 flex items-start gap-1.5 text-sm">
            <Pin className="mt-0.5 size-3.5 shrink-0 text-emerald-400" />
            <span className="leading-snug">
              {paperObjective || backtestObjective || liveGateObjective
                ? objective
                : sanitizePrimaryUserText(objective)}
            </span>
          </p>
          {pending && !paperPageContext && !backtestPageContext && !liveGatePageContext ? (
            <p className="mt-1 text-xs">
              승인 대기: {sanitizePrimaryUserText(pending)} · 엔진 자동 실행 없음
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => {
          if (paperPageContext?.paperSessionId) {
            requestOpenAssistant({
              query:
                "이 모의매매 세션의 실제 기록을 검토해서 후속 탐색안을 제안해줘. 탐색을 생성하거나 시작하지 마.",
              context: { paperSessionId: paperPageContext.paperSessionId },
            });
            return;
          }
          if (backtestPageContext?.runId) {
            void requestBacktestFollowUp("review");
            return;
          }
          requestOpenAssistant({
            resume: Boolean(memory?.pendingProposedAction || memory?.pinnedObjectiveKo),
          });
        }}
        className="inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-emerald-500/35 px-3 py-1.5 text-sm font-semibold text-emerald-100 transition hover:bg-emerald-900/40"
        data-testid="agent-context-strip-open"
        disabled={backtestProposalPending}
        aria-busy={backtestProposalPending}
      >
        <MessageSquare className="size-3.5" />
        {backtestProposalPending
          ? "근거 확인 중…"
          : paperPageContext?.paperSessionId || backtestPageContext?.runId
            ? backtestPageContext?.runId ? "백테스트 분석" : "후속 탐색 제안 받기"
            : "이어서 대화"}
      </button>
      {backtestPageContext?.runId ? (
        <button
          type="button"
          onClick={() => void requestBacktestFollowUp("plan")}
          className="inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-sky-400/45 bg-sky-500/10 px-3 py-1.5 text-sm font-semibold text-sky-100 transition hover:bg-sky-500/20"
          data-testid="agent-context-strip-backtest-plan"
          disabled={backtestProposalPending}
          aria-busy={backtestProposalPending}
        >
          <MessageSquare className="size-3.5" />
          {backtestProposalPending ? "근거 확인 중…" : "후속 탐색 계획"}
        </button>
      ) : null}
      </div>
      {backtestProposalError ? (
        <p role="alert" className="text-xs text-rose-200" data-testid="agent-context-strip-backtest-error">
          {sanitizePrimaryUserText(backtestProposalError)}
        </p>
      ) : null}
    </div>
  );
}
