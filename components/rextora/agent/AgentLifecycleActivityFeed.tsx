"use client";

import { useEffect, useState } from "react";

type LifecycleEvent = {
  eventId: string;
  type: string;
  occurredAt: string;
  status?: string;
  progress?: number;
};

type EventPageResponse = {
  ok?: boolean;
  error?: string;
  resetRequired?: boolean;
  data?: {
    events?: LifecycleEvent[];
    nextCursor?: string | null;
    hasMore?: boolean;
    olderAvailable?: boolean;
    integrity?: { status?: string; unreadableRecords?: number; truncated?: boolean };
  };
};

interface LifecycleFeedState {
  sessionId: string;
  events: LifecycleEvent[];
  integrityPartial: boolean;
  olderAvailable: boolean;
  error: boolean;
}

const EVENT_LABELS: Record<string, string> = {
  "search.created": "탐색 작업 생성",
  "search.started": "탐색 시작",
  "search.progress": "탐색 진행",
  "search.paused": "탐색 일시 정지",
  "search.interrupted": "탐색 중단",
  "search.cancelled": "탐색 취소",
  "search.completed": "탐색 완료",
  "search.failed": "탐색 실패",
  "backtest.started": "백테스트 시작",
  "backtest.completed": "백테스트 결과 저장",
  "backtest.failed": "백테스트 실패",
  "backtest.cancelled": "백테스트 취소",
  "paper.prepared": "모의매매 준비 · 승인 대기",
  "paper.activated": "모의매매 시작",
  "paper.paused": "모의매매 일시 정지",
  "paper.risk_halted": "모의매매 위험 한도 중지",
  "paper.stopped": "모의매매 중지",
  "paper.failed": "모의매매 처리 실패",
  "approval.created": "승인 요청 생성",
  "approval.approved": "사용자 승인 완료",
  "approval.cancelled": "승인 요청 취소",
  "approval.expired": "승인 만료",
  "strategy.promoted": "전략 후보 등록",
  "strategy.renamed": "전략 이름 변경",
  "strategy.archived": "전략 보관",
  "strategy.restored": "전략 복원",
  "strategy.deleted": "전략 삭제",
};

function eventLabel(event: LifecycleEvent): string {
  const label = EVENT_LABELS[event.type] ?? "연구 상태 갱신";
  if (event.type === "search.progress" && typeof event.progress === "number") {
    return `${label} · ${event.progress}회 평가 완료`;
  }
  if (event.status === "risk_halted" && event.type !== "paper.risk_halted") {
    return `${label} · 위험 한도로 중지`;
  }
  return label;
}

function eventTime(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("ko-KR", { dateStyle: "short", timeStyle: "short" }).format(date)
    : "시각 확인 불가";
}

export function AgentLifecycleActivityFeed({
  sessionId,
  variant = "drawer",
}: {
  sessionId: string;
  variant?: "drawer" | "embedded" | "workspace";
}) {
  const isWorkspace = variant === "workspace";
  const [feed, setFeed] = useState<LifecycleFeedState>({
    sessionId,
    events: [],
    integrityPartial: false,
    olderAvailable: false,
    error: false,
  });
  const visibleFeed = feed.sessionId === sessionId
    ? feed
    : { sessionId, events: [], integrityPartial: false, olderAvailable: false, error: false };

  useEffect(() => {
    let active = true;
    let cursor: string | null = null;
    let timer: number | null = null;
    const controller = new AbortController();

    const schedule = (delay: number) => {
      if (active) timer = window.setTimeout(() => void poll(), delay);
    };

    const poll = async () => {
      if (!active) return;
      const query = new URLSearchParams({ sessionId, limit: "100" });
      if (cursor) query.set("afterEventId", cursor);
      try {
        const response = await fetch(`/api/rextora/agent/session/events?${query}`, {
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
        });
        const payload = await response.json() as EventPageResponse;
        if (response.status === 409 && payload.resetRequired && cursor) {
          cursor = null;
          setFeed({ sessionId, events: [], integrityPartial: false, olderAvailable: false, error: false });
          schedule(0);
          return;
        }
        if (!response.ok || !payload.ok || !payload.data || !Array.isArray(payload.data.events)) {
          throw new Error("LIFECYCLE_EVENT_READ_FAILED");
        }
        if (!active) return;
        const incoming = payload.data.events.filter((event) =>
          typeof event.eventId === "string" && typeof event.type === "string" &&
          typeof event.occurredAt === "string",
        );
        cursor = typeof payload.data.nextCursor === "string" ? payload.data.nextCursor : cursor;
        setFeed((current) => {
          const currentEvents = current.sessionId === sessionId ? current.events : [];
          const combined = cursor && currentEvents.length > 0
            ? [...currentEvents, ...incoming]
            : incoming;
          const unique = [...new Map(combined.map((event) => [event.eventId, event])).values()];
          return {
            sessionId,
            events: unique.slice(-100),
            integrityPartial: payload.data?.integrity?.status !== "complete",
            olderAvailable: payload.data?.olderAvailable === true,
            error: false,
          };
        });
        schedule(payload.data.hasMore ? 0 : 5000);
      } catch (cause) {
        if (active && !(cause instanceof DOMException && cause.name === "AbortError")) {
          setFeed((current) => ({
            sessionId,
            events: current.sessionId === sessionId ? current.events : [],
            integrityPartial: current.sessionId === sessionId && current.integrityPartial,
            olderAvailable: current.sessionId === sessionId && current.olderAvailable,
            error: true,
          }));
          schedule(5000);
        }
      }
    };

    schedule(0);
    return () => {
      active = false;
      controller.abort();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [sessionId]);

  return (
    <section
      className={isWorkspace ? "rx-ins-section" : "rounded-lg border border-slate-800/80 bg-slate-900/45 p-2.5"}
      aria-label="저장된 작업 이벤트"
      data-testid="agent-lifecycle-event-feed"
    >
      <div className={isWorkspace ? "rx-ins-title" : "flex items-center justify-between gap-2"}>
        <h3 className={isWorkspace ? "text-[13.5px] font-semibold text-[#f1f3f7]" : "text-xs font-medium text-slate-200"}>
          저장된 작업 이벤트
        </h3>
        <span className={isWorkspace ? "text-[12.5px] text-[#a0a9b8]" : "text-[10px] text-slate-500"}>
          최근 {Math.min(visibleFeed.events.length, 12)}건
        </span>
      </div>
      {visibleFeed.integrityPartial ? (
        <p role="status" className="mt-2 rounded-md border border-amber-500/25 bg-amber-950/20 px-2.5 py-2 text-[12.5px] text-amber-100">
          이벤트 이력이 일부 누락되었거나 보관 기간이 지나 전체 기록이 아닐 수 있습니다.
        </p>
      ) : null}
      {visibleFeed.olderAvailable ? (
        <p className={isWorkspace ? "mt-1 text-[12.5px] text-[#a0a9b8]" : "mt-1 text-[10px] text-slate-500"}>
          이전 이벤트는 최근 목록 범위에 포함되지 않았습니다.
        </p>
      ) : null}
      {visibleFeed.error ? (
        <p role="status" className="mt-2 text-[12.5px] text-amber-100">
          저장된 작업 이벤트를 불러오지 못했습니다. 잠시 후 다시 확인합니다.
        </p>
      ) : null}
      {visibleFeed.events.length === 0 && !visibleFeed.error ? (
        <p className={isWorkspace ? "mt-2 text-[13px] text-[#a0a9b8]" : "mt-2 text-[11px] text-slate-500"}>
          아직 저장된 작업 이벤트가 없습니다.
        </p>
      ) : null}
      {visibleFeed.events.length > 0 ? (
        <ol
          className={isWorkspace ? "rx-timeline-list mt-1 max-h-60 overflow-y-auto" : "mt-2 max-h-48 space-y-1 overflow-y-auto"}
          data-testid="agent-lifecycle-event-list"
        >
          {visibleFeed.events.slice(-12).reverse().map((event) => (
            <li
              key={event.eventId}
              className={isWorkspace
                ? "rx-tl-row"
                : "flex min-w-0 items-start justify-between gap-2 rounded-md bg-slate-950/50 px-2 py-1.5 text-[11px]"}
              data-tone={isWorkspace
                ? event.type.includes("failed") || event.type.includes("risk_halted")
                  ? "error"
                  : event.type.includes("progress") || event.type.includes("started")
                    ? "active"
                    : undefined
                : undefined}
            >
              <span className={isWorkspace ? "min-w-0 break-words text-[#f1f3f7]" : "min-w-0 break-words text-slate-200"}>
                {eventLabel(event)}
              </span>
              <time
                className={isWorkspace ? "shrink-0 tabular-nums text-[12px] text-[#a0a9b8]" : "shrink-0 tabular-nums text-slate-500"}
                dateTime={event.occurredAt}
              >
                {eventTime(event.occurredAt)}
              </time>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
