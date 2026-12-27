"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { V3Card } from "@/components/rextora/v3/V3Card";
import { AiReportAnalytics } from "@/components/rextora/ai-reports/AiReportVisual";
import { Badge, Button } from "@/components/ui/primitives";
import { LoadingState } from "@/components/rextora/LoadingState";
import { EmptyState } from "@/components/rextora/EmptyState";
import { ErrorState } from "@/components/rextora/ErrorState";
import { displayJobSearchTitle } from "@/components/rextora/strategySearch/jobDisplayName";

interface SavedJobSummary {
  id: string;
  status: string;
  searchName?: string | null;
  symbols?: string[];
  timeframe?: string;
  createdAt?: string;
  updatedAt?: string;
  completionReason?: string | null;
  qualifiedCount?: number | null;
}

interface ReportFactItem {
  labelKo: string;
  value: string;
  source?: string;
}

interface SavedReportPayload {
  jobId: string;
  activity?: {
    status?: string;
    updatedAt?: string | null;
  };
  response?: {
    conclusionKo?: string;
    explanationKo?: string;
    facts?: ReportFactItem[];
    respondedAt?: string;
  };
}

function statusLabelKo(status: string, completionReason?: string | null): string {
  if (status === "completed") {
    const r = (completionReason ?? "").toLowerCase();
    if (
      r.includes("early") ||
      r.includes("time") ||
      r.includes("budget") ||
      r.includes("limit") ||
      r.includes("stop") ||
      r.includes("cancel")
    ) {
      return "조기 종료";
    }
    return "정상 완료";
  }
  switch (status) {
    case "running":
      return "실행 중";
    case "queued":
      return "대기 중";
    case "paused":
      return "일시 정지";
    case "failed":
      return "실패";
    case "cancelled":
      return "취소됨";
    case "interrupted":
      return "중단됨";
    default:
      return status || "상태 미확인";
  }
}

function formatDateKo(value?: string | null): string {
  if (!value) return "시각 미확인";
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toLocaleString("ko-KR") : "시각 미확인";
}

function shortId(id: string): string {
  return id.length > 12 ? id.slice(-8) : id;
}

export default function AiReportsPage() {
  const [jobs, setJobs] = useState<SavedJobSummary[]>([]);
  const [jobsState, setJobsState] = useState<"loading" | "ready" | "error">("loading");
  const [jobsError, setJobsError] = useState<string | null>(null);
  const [selectedJobId, setSelectedJobId] = useState<string>("");

  const [report, setReport] = useState<SavedReportPayload | null>(null);
  const [reportState, setReportState] = useState<
    "idle" | "loading" | "ready" | "unavailable" | "error"
  >("idle");
  const [reportMessage, setReportMessage] = useState<string | null>(null);

  const loadJobs = useCallback(async () => {
    setJobsState("loading");
    setJobsError(null);
    try {
      const res = await fetch("/api/rextora/strategy-search?limit=20", {
        cache: "no-store",
        credentials: "include",
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: SavedJobSummary[];
        error?: string;
      } | null;
      if (!res.ok || !json?.ok || !Array.isArray(json.data)) {
        throw new Error(json?.error || "저장된 연구 기록 목록을 불러오지 못했습니다.");
      }
      setJobs(json.data);
      setSelectedJobId((prev) => {
        if (prev && json.data!.some((j) => j.id === prev)) return prev;
        return json.data![0]?.id ?? "";
      });
      setJobsState("ready");
    } catch (error) {
      setJobsError(
        error instanceof Error
          ? error.message
          : "저장된 연구 기록 목록을 불러오지 못했습니다.",
      );
      setJobsState("error");
    }
  }, []);

  const loadReport = useCallback(async (jobId: string) => {
    if (!jobId) {
      setReport(null);
      setReportState("idle");
      setReportMessage(null);
      return;
    }
    setReportState("loading");
    setReportMessage(null);
    try {
      const res = await fetch(
        `/api/rextora/strategy-search/${encodeURIComponent(jobId)}/research-report`,
        { cache: "no-store", credentials: "include" },
      );
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        data?: SavedReportPayload;
        code?: string;
        error?: string;
      } | null;
      if (res.status === 404 || json?.code === "RESEARCH_REPORT_UNAVAILABLE") {
        setReport(null);
        setReportState("unavailable");
        setReportMessage(
          json?.error ||
            "이 탐색 기록에는 저장된 상세 AI 브리핑 보고서가 없습니다. 과거 데이터는 임의로 생성하지 않습니다.",
        );
        return;
      }
      if (!res.ok || !json?.ok || !json.data) {
        throw new Error(json?.error || "저장된 보고서를 조회하지 못했습니다.");
      }
      setReport(json.data);
      setReportState("ready");
    } catch (error) {
      setReport(null);
      setReportState("error");
      setReportMessage(
        error instanceof Error ? error.message : "저장된 보고서를 조회하지 못했습니다.",
      );
    }
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => void loadJobs(), 0);
    return () => window.clearTimeout(t);
  }, [loadJobs]);

  useEffect(() => {
    if (jobsState !== "ready" || !selectedJobId) return;
    const t = window.setTimeout(() => void loadReport(selectedJobId), 0);
    return () => window.clearTimeout(t);
  }, [jobsState, selectedJobId, loadReport]);

  const selectedJob = jobs.find((j) => j.id === selectedJobId) ?? null;

  return (
    <div className="rextora-page space-y-4" data-testid="ai-reports-page">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="rextora-page-title">AI 브리핑</h1>
          <p className="mt-1 text-sm text-slate-400">
            저장된 전략 탐색 근거를 바탕으로 생성된 읽기 전용 연구 브리핑을 확인합니다. 외부 AI 호출이나 자동 주문은 수행하지 않습니다.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadJobs()}
            disabled={jobsState === "loading"}
            data-testid="ai-reports-refresh"
          >
            새로고침
          </Button>
          <Link
            href={selectedJobId ? `/results?jobId=${encodeURIComponent(selectedJobId)}` : "/results"}
            className="inline-flex min-h-9 items-center rounded-lg border border-slate-700 px-3 text-sm text-slate-200 hover:border-slate-500 hover:text-white"
          >
            탐색 결과 열기
          </Link>
          <Link
            href={selectedJobId ? `/ai-desk?jobId=${encodeURIComponent(selectedJobId)}` : "/ai-desk"}
            className="inline-flex min-h-9 items-center rounded-lg bg-emerald-400/90 px-3 text-sm font-medium text-slate-950 hover:bg-emerald-300"
          >
            AI Desk 질문하기
          </Link>
        </div>
      </header>

      <div className="grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
        <V3Card title="저장된 연구 기록" meta={jobsState === "ready" ? `${jobs.length}건` : "확인 중"}>
          {jobsState === "loading" ? (
            <LoadingState lines={4} />
          ) : jobsState === "error" ? (
            <ErrorState message={jobsError ?? undefined} onRetry={() => void loadJobs()} />
          ) : jobs.length === 0 ? (
            <EmptyState
              message="저장된 전략 탐색 기록이 없습니다."
              hint="전략 탐색을 완료하면 이곳에서 브리핑 근거를 확인할 수 있습니다."
            />
          ) : (
            <div className="space-y-2" role="list" aria-label="연구 기록 목록">
              {jobs.map((job) => {
                const title = displayJobSearchTitle({
                  id: job.id,
                  searchName: job.searchName,
                  symbols: job.symbols ?? [],
                  timeframe: job.timeframe ?? "",
                });
                const active = job.id === selectedJobId;
                return (
                  <button
                    key={job.id}
                    type="button"
                    onClick={() => setSelectedJobId(job.id)}
                    aria-pressed={active}
                    data-testid={`ai-report-job-${job.id}`}
                    className={`w-full rounded-lg border px-3 py-2.5 text-left transition ${
                      active
                        ? "border-emerald-400/60 bg-emerald-500/10 text-slate-50"
                        : "border-slate-800 bg-slate-950/40 text-slate-300 hover:border-slate-700"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium">{title}</span>
                      <Badge tone={job.status === "completed" ? "success" : "muted"}>
                        {statusLabelKo(job.status, job.completionReason)}
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs text-slate-400">
                      {formatDateKo(job.createdAt ?? job.updatedAt)} · #{shortId(job.id)}
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </V3Card>

        <div className="space-y-4">
          {jobsState === "ready" && jobs.length === 0 ? (
            <V3Card title="브리핑 요약">
              <EmptyState
                message="표시할 브리핑이 아직 없습니다."
                hint="새 연구가 완료되거나 AI Desk에서 저장 근거를 조회하면 요약이 표시됩니다."
              />
            </V3Card>
          ) : reportState === "loading" ? (
            <V3Card title="브리핑 요약" meta="불러오는 중">
              <LoadingState lines={6} />
            </V3Card>
          ) : reportState === "error" ? (
            <V3Card title="브리핑 요약" meta="조회 실패">
              <ErrorState
                message={reportMessage ?? undefined}
                onRetry={() => selectedJobId && void loadReport(selectedJobId)}
              />
            </V3Card>
          ) : reportState === "unavailable" ? (
            <V3Card title="브리핑 요약" meta="상세 보고서 없음">
              <div className="space-y-3" data-testid="ai-report-unavailable">
                <p className="text-sm text-slate-200">{reportMessage}</p>
                {selectedJob ? (
                  <dl className="grid gap-2 rounded-lg border border-slate-800 bg-slate-950/50 p-3 text-xs sm:grid-cols-2">
                    <div>
                      <dt className="text-slate-400">종목</dt>
                      <dd className="mt-0.5 text-slate-100">
                        {(selectedJob.symbols ?? []).join(", ") || "미확인"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">상태</dt>
                      <dd className="mt-0.5 text-slate-100">
                        {statusLabelKo(selectedJob.status, selectedJob.completionReason)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">기록 시각</dt>
                      <dd className="mt-0.5 text-slate-100">
                        {formatDateKo(selectedJob.createdAt ?? selectedJob.updatedAt)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-400">식별자</dt>
                      <dd className="mt-0.5 font-mono text-slate-300">#{shortId(selectedJob.id)}</dd>
                    </div>
                  </dl>
                ) : null}
                <p className="text-xs text-slate-400">
                  AI 제공자 미연결 상태이거나 상세 분석 산출물이 저장되지 않은 기록입니다. 실전 진입을 결정하거나 결과를 임의로 보완하지 않습니다.
                </p>
              </div>
            </V3Card>
          ) : reportState === "ready" && report ? (
            <>
              <AiReportAnalytics
                report={{
                  id: report.jobId,
                  title: selectedJob
                    ? displayJobSearchTitle({
                        id: selectedJob.id,
                        searchName: selectedJob.searchName,
                        symbols: selectedJob.symbols ?? [],
                        timeframe: selectedJob.timeframe ?? "",
                      })
                    : "연구 브리핑",
                  summary: [report.response?.conclusionKo, report.response?.explanationKo]
                    .filter(Boolean)
                    .join("\n\n"),
                  createdAt: report.activity?.updatedAt ?? report.response?.respondedAt,
                  status: report.activity?.status,
                }}
              />
              {report.response?.facts && report.response.facts.length > 0 ? (
                <V3Card
                  title="저장 근거 요약"
                  meta={`기준 ${formatDateKo(report.activity?.updatedAt ?? report.response?.respondedAt)}`}
                >
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="border-b border-slate-800 text-xs text-slate-400">
                        <tr>
                          <th className="w-44 min-w-[150px] whitespace-nowrap py-2 pr-4">항목</th>
                          <th className="py-2">확인값</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {report.response.facts.map((fact, idx) => (
                          <tr key={`${fact.labelKo}-${idx}`}>
                            <td className="min-w-[150px] whitespace-nowrap py-2 pr-4 align-top text-slate-400">{fact.labelKo}</td>
                            <td className="py-2 align-top text-slate-100">{fact.value}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </V3Card>
              ) : null}
            </>
          ) : (
            <V3Card title="브리핑 요약">
              <EmptyState message="왼쪽 목록에서 저장된 연구 기록을 선택하세요." />
            </V3Card>
          )}
        </div>
      </div>
    </div>
  );
}
