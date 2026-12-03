"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";

interface WalkForwardFoldState {
  foldId: string;
  status: string;
  sampleSufficient: boolean | null;
  riskCriteriaPassed: boolean | null;
}

interface WalkForwardSnapshot {
  protocol: { protocolId: string; folds: Array<{ id: string }> } | null;
  canResume: boolean;
  state: {
    status: string;
    recommendationEligible: false;
    folds: WalkForwardFoldState[];
  } | null;
}

const STATUS_LABELS: Record<string, string> = {
  queued: "대기 중",
  running: "실행 중",
  completed: "모든 검증 구간 평가됨 · 추천 아님",
  insufficient_evidence: "근거 부족",
  no_recommendation: "추천 없음",
  failed: "실패 · 확인 필요",
};

const FOLD_LABELS: Record<string, string> = {
  pending: "대기",
  searching: "탐색 중",
  evaluating: "검증 중",
  evaluated: "평가 완료",
  insufficient_evidence: "근거 부족",
  no_candidate: "통과 후보 없음",
  failed: "실패",
};

export function WalkForwardResearchStatus({ jobId }: { jobId: string }) {
  const [snapshot, setSnapshot] = useState<WalkForwardSnapshot | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [resuming, setResuming] = useState(false);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(false);

  const refresh = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setRefreshing(true);
    try {
      const response = await fetch(
        `/api/rextora/strategy-search/${encodeURIComponent(jobId)}/walk-forward`,
        { cache: "no-store", credentials: "same-origin" },
      );
      const payload = await response.json() as {
        ok?: boolean;
        data?: WalkForwardSnapshot;
      };
      if (!response.ok || !payload.ok || !payload.data) throw new Error("WALK_FORWARD_STATUS_UNAVAILABLE");
      if (mountedRef.current) {
        setSnapshot(payload.data);
        setCheckedAt(new Date().toISOString());
        setError(false);
      }
    } catch {
      if (mountedRef.current) setError(true);
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setRefreshing(false);
    }
  }, [jobId]);

  useEffect(() => {
    mountedRef.current = true;
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => {
      window.clearTimeout(timer);
      mountedRef.current = false;
    };
  }, [refresh]);

  const isActive = snapshot?.state?.status === "queued" || snapshot?.state?.status === "running";
  useEffect(() => {
    if (!isActive) return;
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, [isActive, refresh]);

  const resume = async () => {
    const protocolId = snapshot?.protocol?.protocolId;
    if (!protocolId || resuming) return;
    setResuming(true);
    try {
      const response = await fetch(
        `/api/rextora/strategy-search/${encodeURIComponent(jobId)}/walk-forward`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ protocolId }),
        },
      );
      const payload = await response.json() as { ok?: boolean };
      if (!response.ok || !payload.ok) throw new Error("WALK_FORWARD_RESUME_UNAVAILABLE");
      await refresh();
    } catch {
      if (mountedRef.current) setError(true);
    } finally {
      if (mountedRef.current) setResuming(false);
    }
  };

  if (!snapshot?.protocol) {
    return error ? (
      <p className="rounded-lg border border-slate-800/80 bg-slate-900/45 p-2.5 text-xs text-slate-400" role="status">
        순차 검증 상태를 확인할 수 없습니다. 소유 권한 또는 연결 상태를 확인하세요.
      </p>
    ) : null;
  }

  const state = snapshot.state;
  const canResume = snapshot.canResume && (state?.status === "queued" || state?.status === "running");
  return (
    <section
      className="rounded-lg border border-violet-500/20 bg-violet-950/10 p-2.5"
      aria-label="순차 검증 상태"
      data-testid="agent-walk-forward-status"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-slate-100">순차 검증 · 실제 저장 상태</p>
          <p className="mt-1 text-[11px] text-slate-400" aria-live="polite">
            {error
              ? "검증 상태를 확인할 수 없습니다. 연결 또는 권한을 확인하세요."
              : state
                ? `${STATUS_LABELS[state.status] ?? "상태 확인 필요"} · 추천 자격 없음${checkedAt ? ` · ${formatCheckedAt(checkedAt)} 확인` : ""}`
                : "프로토콜은 저장됐지만 실행 상태를 아직 찾지 못했습니다."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={refreshing}
          aria-label="순차 검증 상태 새로고침"
          className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-md border border-slate-700 px-2 text-[11px] text-slate-300 transition-colors hover:border-slate-500 hover:text-white disabled:cursor-wait disabled:opacity-50"
        >
          <RefreshCw className={`size-3 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
          새로고침
        </button>
      </div>
      {state ? (
        <ol className="mt-2 grid gap-1.5 sm:grid-cols-2" data-testid="agent-walk-forward-folds">
          {state.folds.map((fold, index) => (
            <li key={fold.foldId} className="flex min-w-0 items-center justify-between gap-3 rounded-md border border-slate-800 bg-slate-950/45 px-2.5 py-2 text-xs">
              <span className="truncate text-slate-300">검증 구간 {index + 1}</span>
              <span className="shrink-0 text-slate-100">{FOLD_LABELS[fold.status] ?? "상태 확인 필요"}</span>
            </li>
          ))}
        </ol>
      ) : null}
      <p className="mt-2 text-[11px] text-slate-400">
        각 구간의 저장된 탐색·검증 근거만 표시합니다. 이 절차만으로 전략 추천이나 모의·실전 실행이 승인되지는 않습니다.
      </p>
      {canResume ? (
        <button
          type="button"
          onClick={() => void resume()}
          disabled={resuming}
          className="mt-2 inline-flex min-h-9 items-center rounded-md border border-violet-400/30 bg-violet-400/10 px-3 text-xs font-medium text-violet-100 transition-colors hover:bg-violet-400/15 disabled:cursor-wait disabled:opacity-50"
          data-testid="agent-walk-forward-resume"
        >
          {resuming ? "확인 중…" : "순차 검증 이어서 실행"}
        </button>
      ) : null}
    </section>
  );
}

function formatCheckedAt(value: string): string {
  if (!Number.isFinite(Date.parse(value))) return "시간 정보 없음";
  return new Intl.DateTimeFormat("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(value));
}
