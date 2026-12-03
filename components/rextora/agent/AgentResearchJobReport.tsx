"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentResponse } from "@/src/lib/rextora/agent/types";
import {
  formatActivityEventLineKo,
  sanitizeRecentActivityEvents,
  type StrategySearchActivityEvent,
} from "@/src/lib/rextora/strategySearch/activityTelemetry";
import { AgentMessage } from "./AgentMessage";

interface ResearchReportPayload {
  ok?: boolean;
  data?: {
    jobId?: unknown;
    response?: AgentResponse;
    activity?: {
      status?: unknown;
      executionActive?: unknown;
      updatedAt?: unknown;
      events?: unknown;
    };
  };
}

interface LoadedResearchJobReport {
  response: AgentResponse;
  status: string;
  executionActive: boolean | null;
  updatedAt: string | null;
  events: StrategySearchActivityEvent[];
}

const REPORT_JOB_STATUS_KO: Record<string, string> = {
  queued: "대기 중",
  running: "실행 중",
  pause_requested: "일시 정지 요청 중",
  cancel_requested: "취소 요청 중",
  cancelling: "취소 처리 중",
  paused: "일시 정지",
  completed: "완료",
  failed: "실패",
  cancelled: "취소됨",
  interrupted: "중단됨",
};

function formatReportTimestamp(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString("ko-KR") : "";
}

export function AgentResearchJobReport({
  jobId,
  sessionId,
  onReportPersisted,
}: {
  jobId: string;
  sessionId?: string;
  onReportPersisted?: () => Promise<boolean>;
}) {
  const [snapshot, setSnapshot] = useState<LoadedResearchJobReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [persistenceWarning, setPersistenceWarning] = useState(false);
  const requestId = useRef(0);

  const refresh = useCallback(async () => {
    const currentRequest = ++requestId.current;
    setLoading(true);
    setError(false);
    try {
      if (sessionId) {
        try {
          const persisted = await fetch(
            `/api/rextora/strategy-search/${encodeURIComponent(jobId)}/research-report`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              credentials: "same-origin",
              body: JSON.stringify({ sessionId }),
            },
          );
          const persistencePayload = await persisted.json() as {
            ok?: boolean;
            data?: { jobId?: unknown; persisted?: unknown };
          };
          setPersistenceWarning(
            !persisted.ok || !persistencePayload.ok ||
            persistencePayload.data?.jobId !== jobId ||
            persistencePayload.data?.persisted !== true,
          );
          if (
            persisted.ok && persistencePayload.ok &&
            persistencePayload.data?.jobId === jobId &&
            persistencePayload.data?.persisted === true
          ) {
            await onReportPersisted?.();
          }
        } catch {
          setPersistenceWarning(true);
        }
      }
      const result = await fetch(
        `/api/rextora/strategy-search/${encodeURIComponent(jobId)}/research-report`,
        { cache: "no-store", credentials: "same-origin" },
      );
      const payload = (await result.json()) as ResearchReportPayload;
      if (!result.ok || !payload.ok || payload.data?.jobId !== jobId || !payload.data.response?.researchReport) {
        throw new Error("RESEARCH_REPORT_UNAVAILABLE");
      }
      const activity = payload.data.activity;
      if (currentRequest === requestId.current) setSnapshot({
        response: payload.data.response,
        status: typeof activity?.status === "string" ? activity.status : "unavailable",
        executionActive: typeof activity?.executionActive === "boolean"
          ? activity.executionActive
          : null,
        updatedAt: typeof activity?.updatedAt === "string" ? activity.updatedAt : null,
        events: sanitizeRecentActivityEvents(activity?.events),
      });
    } catch {
      if (currentRequest === requestId.current) {
        setSnapshot(null);
        setError(true);
      }
    } finally {
      if (currentRequest === requestId.current) setLoading(false);
    }
  }, [jobId, onReportPersisted, sessionId]);

  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => {
      window.clearTimeout(timer);
      requestId.current += 1;
    };
  }, [refresh]);

  if (loading) {
    return <p role="status" className="mt-2 text-xs text-slate-400">저장된 증거에서 보고서를 불러오는 중입니다.</p>;
  }
  if (error || !snapshot) {
    return (
      <div className="mt-2 rounded-lg border border-amber-500/20 bg-amber-950/20 p-3" role="alert">
        <p className="text-xs text-amber-100">이 탐색의 보고서를 확인할 수 없습니다. 연결 상태나 조회 권한을 확인하세요.</p>
        <button type="button" onClick={() => void refresh()} className="mt-2 min-h-8 rounded-md border border-amber-500/30 px-2 text-xs text-amber-100 hover:bg-amber-900/30">
          다시 시도
        </button>
      </div>
    );
  }

  return (
    <div
      className="mt-3 rounded-lg border border-slate-700/70 bg-slate-950/50 p-2"
      data-testid="agent-research-job-report"
      data-job-id={jobId}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 px-2">
        <p
          className={`text-[11px] ${snapshot.status === "running" && snapshot.executionActive === false ? "text-amber-200" : "text-slate-400"}`}
          data-testid="agent-research-job-report-status"
          role={snapshot.status === "running" && snapshot.executionActive === false ? "status" : undefined}
        >
          작업 상태: {snapshot.status === "running" && snapshot.executionActive === false
            ? "실행 상태 확인 필요"
            : REPORT_JOB_STATUS_KO[snapshot.status] ?? "확인 불가"}
          {snapshot.updatedAt ? ` · 기록 갱신 ${formatReportTimestamp(snapshot.updatedAt)}` : ""}
        </p>
        <button type="button" onClick={() => void refresh()} className="min-h-8 rounded-md border border-slate-700 px-2 text-[11px] text-slate-300 hover:border-slate-500">
          새로고침
        </button>
      </div>
      {snapshot.events.length ? (
        <details className="mx-2 mb-2 rounded-md border border-slate-800 px-2 py-1.5" data-testid="agent-research-job-events">
          <summary className="cursor-pointer text-[11px] text-slate-400">저장된 최근 활동 {snapshot.events.length}개</summary>
          <ol className="mt-2 space-y-2 border-l border-slate-700 pl-3">
            {snapshot.events.slice(-8).reverse().map((event, index) => (
              <li key={`${event.at}-${event.type}-${index}`} className="text-xs text-slate-300">
                {formatActivityEventLineKo(event)}
                <time className="ml-2 text-[10px] text-slate-500" dateTime={event.at}>
                  {formatReportTimestamp(event.at)}
                </time>
              </li>
            ))}
          </ol>
        </details>
      ) : null}
      {sessionId && persistenceWarning ? (
        <p className="mx-2 mb-2 rounded-md border border-amber-500/25 bg-amber-950/20 px-2 py-1.5 text-[11px] text-amber-100" role="status" data-testid="agent-research-report-persistence-warning">
          보고서는 불러왔지만 대화 기록 저장을 확인하지 못했습니다. 다시 시도해 주세요.
        </p>
      ) : null}
      <AgentMessage
        query="저장된 탐색 보고서"
        response={snapshot.response}
        error={null}
        isLoading={false}
        hideApprovalActions
      />
    </div>
  );
}
