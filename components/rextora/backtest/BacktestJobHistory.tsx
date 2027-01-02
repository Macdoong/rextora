"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";

const statuses = {
  queued: "대기", running: "실행 중", cancel_requested: "취소 요청", finalizing: "저장 중",
  interrupted: "중단", completed: "완료", failed: "실패", cancelled: "취소",
} as const;
type JobStatus = keyof typeof statuses;
type Job = {
  id: string; status: JobStatus | null; strategyId: string | null; createdAt: string | null;
  updatedAt: string | null; savedRunId: string | null; resultPresence: string; legacyMetadataIncomplete: boolean;
};
type Page = { items: Job[]; nextCursor: string | null; completeness: string; observedAt: string };
const presence: Record<string, string> = {
  PRESENT_UNVERIFIED: "결과 파일 존재 · 내용 미확인", MISSING: "결과 파일 없음",
  MISSING_LINK: "완료 결과 연결 없음", NOT_LINKED: "아직 결과 연결 없음", UNKNOWN: "결과 상태 미확인",
};

/** Bounded STEP27A inspection only. Opening or paging never submits or resumes a job. */
export function BacktestJobHistory() {
  const [page, setPage] = useState<Page | null>(null);
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [opened, setOpened] = useState(false);
  const openRef = useRef(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function load(status: string, cursor?: string) {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setLoading(true);
    setError("");
    if (!cursor) setPage(null);
    const params = new URLSearchParams({ limit: "25" });
    if (status) params.set("status", status);
    if (cursor) params.set("cursor", cursor);
    try {
      const response = await fetch(`/api/rextora/backtest/jobs?${params}`, { signal: current.signal, cache: "no-store" });
      const json = await response.json() as { ok?: boolean; data?: Page; code?: string };
      if (!response.ok || !json.ok || !Array.isArray(json.data?.items)) throw new Error(json.code === "STALE_OR_INVALID_CURSOR"
        ? "목록이 변경되었습니다. 처음부터 다시 조회해 주세요." : "작업 이력을 확인하지 못했습니다.");
      if (!current.signal.aborted) setPage(json.data);
    } catch (cause) {
      if (!current.signal.aborted) setError(cause instanceof Error ? cause.message : "작업 이력을 확인하지 못했습니다.");
    } finally {
      if (!current.signal.aborted) setLoading(false);
    }
  }

  return <details className="rounded-xl border border-slate-700 p-3" onToggle={(event) => {
    const open = event.currentTarget.open;
    if (open === openRef.current) return;
    openRef.current = open;
    setOpened(open);
    if (open) void load(filter);
    else { controller.current?.abort(); setLoading(false); }
  }}>
    <summary className="cursor-pointer font-medium">백테스트 작업 이력 · 읽기 전용</summary>
    {opened && <div className="mt-3 space-y-2">
      <p className="text-sm text-slate-400">본인 작업의 제한된 조회입니다. 조회만으로 작업을 재개하지 않습니다.</p>
      <div className="flex flex-wrap items-center gap-3">
        <label>상태 <select className="rextora-input" value={filter} onChange={(event) => {
          setFilter(event.target.value); void load(event.target.value);
        }}><option value="">전체</option>{Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        <button type="button" disabled={loading} onClick={() => void load(filter)}>새로고침</button>
      </div>
      {loading && <p role="status">작업 이력을 불러오는 중입니다.</p>}
      {error && <p role="alert">{error}</p>}
      {page && <>
        {page.completeness !== "COMPLETE_WITHIN_SCOPE" && <p role="note" className="text-amber-200">조회가 부분적이거나 목록이 변경될 수 있습니다. 전체 작업 부재를 의미하지 않습니다.</p>}
        {page.items.length === 0 && <p>이 조회 범위에 표시할 작업이 없습니다.</p>}
        <ul className="space-y-2">{page.items.map((job) => <li key={job.id} className="rounded-lg border border-slate-700 p-2 text-sm">
          <strong>{job.status ? statuses[job.status] ?? "알 수 없음" : "알 수 없음"}</strong> · {job.strategyId ?? "전략 미확인"}
          <div className="break-all text-slate-400">{job.id} · {job.createdAt ?? "생성 시각 미확인"}</div>
          <div>{presence[job.resultPresence] ?? "결과 상태 미확인"}{job.legacyMetadataIncomplete ? " · 이전 기록 정보 불완전" : ""}</div>
          {job.savedRunId && job.resultPresence === "PRESENT_UNVERIFIED" && <Link className="text-emerald-300 underline" href={`/backtest?runId=${encodeURIComponent(job.savedRunId)}`}>저장 결과 조회</Link>}
        </li>)}</ul>
        {page.nextCursor && <button type="button" disabled={loading} onClick={() => void load(filter, page.nextCursor!)}>다음 페이지</button>}
      </>}
    </div>}
  </details>;
}
