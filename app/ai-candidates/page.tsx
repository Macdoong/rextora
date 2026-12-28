"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { EmptyState } from "@/components/rextora/EmptyState";
import { ErrorState } from "@/components/rextora/ErrorState";
import { LoadingState } from "@/components/rextora/LoadingState";
import { PageHeader } from "@/components/rextora/StatusCards";
import { Button } from "@/components/ui/primitives";
import { displayJobSearchTitle } from "@/components/rextora/strategySearch/jobDisplayName";
import type { ResearchResultCardView, StrategySearchJobStatus } from "@/components/rextora/strategySearch/types";
import { formatStoredPercentage } from "@/src/lib/rextora/percentageDisplay";

type SavedResearchJob = {
  id: string;
  status: StrategySearchJobStatus | string;
  searchName?: string | null;
  symbols: string[];
  timeframe: string;
};

type ResearchResultsProjection = {
  jobId?: string;
  top10?: ResearchResultCardView[];
  representatives?: ResearchResultCardView[];
  resultsProjection?: { status?: string };
};

type ResearchCandidateRow = {
  job: SavedResearchJob;
  candidate: ResearchResultCardView;
  projectionStatus: string | null;
};

type CandidateLoadResult = {
  candidates: ResearchCandidateRow[];
  incomplete: boolean;
};

function verificationStatus(candidate: ResearchResultCardView, projectionStatus: string | null): string {
  if (projectionStatus === "stale") return "결과 검증 필요";
  if (projectionStatus === "unavailable") return "검증 상태 미확인";
  if (projectionStatus === "partial") return "결과 일부만 확인";
  if (projectionStatus !== "complete") return "검증 상태 미확인";
  if (candidate.finalRecommendable) return "최종 추천 가능";
  if (candidate.recommendable) return "추천 검토 가능";
  return candidate.eligibilityStatus?.trim() || "검증 미충족";
}

async function readJson<T>(response: Response): Promise<T | null> {
  return await response.json().catch(() => null) as T | null;
}

async function loadResearchCandidates(signal: AbortSignal): Promise<CandidateLoadResult> {
  const jobsResponse = await fetch("/api/rextora/strategy-search?readOnlyPage=1&limit=40", {
    cache: "no-store",
    credentials: "same-origin",
    signal,
  });
  const jobsPayload = await readJson<{
    ok?: boolean;
    data?: { jobs?: SavedResearchJob[]; nextCursor?: string | null };
  }>(jobsResponse);
  if (!jobsResponse.ok || !jobsPayload?.ok || !Array.isArray(jobsPayload.data?.jobs)) {
    throw new Error("저장된 연구 기록을 읽지 못했습니다.");
  }

  const jobs = jobsPayload.data.jobs;
  const summaries = await Promise.all(jobs.map(async (job) => {
    try {
    const response = await fetch(
      `/api/rextora/strategy-search/${encodeURIComponent(job.id)}/results-summary`,
      { cache: "no-store", credentials: "same-origin", signal },
    );
    const payload = await readJson<{ ok?: boolean; data?: ResearchResultsProjection | null }>(response);
    if (!response.ok || !payload?.ok || !payload.data || payload.data.jobId !== job.id) {
      return { job, projection: null, failed: true };
    }
    return { job, projection: payload.data, failed: false };
    } catch (error) {
      if (signal.aborted) throw error;
      return { job, projection: null, failed: true };
    }
  }));

  const candidates: ResearchCandidateRow[] = [];
  let incomplete = jobsPayload.data.nextCursor != null;
  for (const result of summaries) {
    if (result.failed || !result.projection) {
      incomplete = true;
      continue;
    }
    const projection = result.projection;
    const projectionStatus = projection.resultsProjection?.status ?? null;
    const rows = Array.isArray(projection.top10)
      ? projection.top10
      : Array.isArray(projection.representatives)
        ? projection.representatives
        : null;
    if (rows == null || projectionStatus === "unavailable" || projectionStatus === "stale") {
      incomplete = true;
      if (rows) {
        candidates.push(...rows.map((candidate) => ({ job: result.job, candidate, projectionStatus })));
      }
      continue;
    }
    if (projectionStatus !== "complete") incomplete = true;
    candidates.push(...rows.map((candidate) => ({ job: result.job, candidate, projectionStatus })));
  }

  const unique = new Map<string, ResearchCandidateRow>();
  for (const row of candidates) {
    if (!row.candidate.candidateId || row.candidate.sourceResearchJobId !== row.job.id) {
      incomplete = true;
      continue;
    }
    unique.set(`${row.job.id}:${row.candidate.candidateId}`, row);
  }
  return { candidates: [...unique.values()], incomplete };
}

export default function AiCandidatesPage() {
  const [rows, setRows] = useState<ResearchCandidateRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [incomplete, setIncomplete] = useState(false);
  const [error, setError] = useState(false);
  const requestId = useRef(0);
  const requestController = useRef<AbortController | null>(null);

  const refresh = useCallback(async (background = false) => {
    requestController.current?.abort();
    const controller = new AbortController();
    requestController.current = controller;
    const currentRequest = ++requestId.current;
    if (background) setRefreshing(true);
    else setLoading(true);
    setError(false);
    try {
      const result = await loadResearchCandidates(controller.signal);
      if (requestId.current !== currentRequest) return;
      setRows(result.candidates);
      setIncomplete(result.incomplete);
    } catch {
      if (requestId.current === currentRequest) setError(true);
    } finally {
      if (requestId.current === currentRequest) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (active) void refresh();
    });
    return () => {
      active = false;
      requestController.current?.abort();
      requestId.current += 1;
    };
  }, [refresh]);

  const handleRefresh = () => void refresh(true);

  return (
    <>
      <PageHeader
        title="저장된 AI 연구 후보"
        description="소유자 인증을 통과한 저장 연구 결과와 canonical 후보 기록만 표시합니다."
      />
      <div className="mb-3 flex items-center gap-2">
        <Button tone="muted" data-testid="candidates-refresh" onClick={handleRefresh} disabled={refreshing}>
          {refreshing ? "갱신 중…" : "새로고침"}
        </Button>
      </div>
      {loading ? (
        <LoadingState lines={8} />
      ) : error ? (
        <ErrorState message="저장된 연구 후보를 불러오지 못했습니다." onRetry={handleRefresh} />
      ) : rows.length === 0 ? (
        incomplete ? (
          <EmptyState
            message="저장된 후보를 확인할 수 없습니다."
            hint="일부 연구 결과 projection이 없거나 오래되어 정확한 빈 상태를 확인하지 못했습니다."
          />
        ) : (
          <EmptyState
            message="저장된 연구 후보가 없습니다."
            hint="소유자 인증된 연구 기록에서 표시 가능한 canonical 후보를 찾지 못했습니다."
          />
        )
      ) : (
        <section className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/50" data-testid="ai-research-candidates">
          {incomplete ? (
            <p role="status" className="border-b border-amber-500/20 px-4 py-3 text-sm text-amber-200">
              일부 저장 결과를 확인하지 못했거나 조회 범위(최근 40개 작업)를 초과하여 목록이 완전하지 않을 수 있습니다.
            </p>
          ) : null}
          <table className="w-full min-w-[1040px] text-left text-sm">
            <thead className="text-xs text-slate-400">
              <tr className="border-b border-slate-800">
                <th className="px-3 py-3">Candidate ID</th>
                <th className="px-3 py-3">Strategy</th>
                <th className="px-3 py-3">Symbol · timeframe</th>
                <th className="px-3 py-3">Return</th>
                <th className="px-3 py-3">MDD</th>
                <th className="px-3 py-3">Profit factor</th>
                <th className="px-3 py-3">Trades</th>
                <th className="px-3 py-3">Research job</th>
                <th className="px-3 py-3">Verification</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ job, candidate, projectionStatus }) => (
                <tr key={`${job.id}:${candidate.candidateId}`} className="border-b border-slate-900 align-top text-slate-200">
                  <td className="px-3 py-3 font-mono text-xs">{candidate.candidateId}</td>
                  <td className="px-3 py-3">{candidate.displayAlias || candidate.readableName || candidate.strategyFamily}</td>
                  <td className="px-3 py-3">{(candidate.symbols?.length ? candidate.symbols : [candidate.symbol]).join(", ")} · {candidate.timeframe}</td>
                  <td className="px-3 py-3 tabular-nums">{formatStoredPercentage(candidate.netReturn, "ratio") ?? "—"}</td>
                  <td className="px-3 py-3 tabular-nums">{formatStoredPercentage(candidate.maxDrawdown, "ratio") ?? "—"}</td>
                  <td className="px-3 py-3 tabular-nums">{candidate.profitFactor == null ? "—" : candidate.profitFactor.toFixed(2)}</td>
                  <td className="px-3 py-3 tabular-nums">{candidate.tradeCount ?? "—"}</td>
                  <td className="px-3 py-3">
                    <Link className="text-sky-300 underline underline-offset-2" href={`/results?jobId=${encodeURIComponent(job.id)}`}>
                      {displayJobSearchTitle(job)}
                      <small className="block font-mono text-[10px] text-slate-500">{job.id}</small>
                    </Link>
                  </td>
                  <td className="px-3 py-3">{verificationStatus(candidate, projectionStatus)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
