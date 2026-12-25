"use client";

import { useEffect, useState } from "react";
import { AiCandidateDetailTable } from "@/components/rextora/AiCandidateTopTable";
import { PageHeader } from "@/components/rextora/StatusCards";
import { EmptyState } from "@/components/rextora/EmptyState";
import { ErrorState } from "@/components/rextora/ErrorState";
import { LoadingState } from "@/components/rextora/LoadingState";
import { PanelErrorBoundary, StaleDataBadge } from "@/components/rextora/PanelShell";
import { Button } from "@/components/ui/primitives";
import type { AiCandidate } from "@/lib/types";

type CandidateSnapshotMeta = {
  source: "market-ranked" | "seed-fallback";
  evaluatedAt: string | null;
  cachedAt: string | null;
  ageMs: number;
  isSeedFallback: boolean;
};
type ApiEnvelope<T> = { ok: boolean; data: T; meta: { cached: boolean; durationMs: number; source?: string; updatedAt?: string | null } };

export default function AiCandidatesPage() {
  const [candidates, setCandidates] = useState<AiCandidate[]>([]);
  const [snapshotMeta, setSnapshotMeta] = useState<CandidateSnapshotMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(false);
  const [meta, setMeta] = useState<ApiEnvelope<{ candidates: AiCandidate[]; snapshotMeta?: CandidateSnapshotMeta }>["meta"] | null>(null);

  useEffect(() => {
    let active = true;
    const run = async (force = false) => {
      if (force) setRefreshing(true);
      try {
        const response = await fetch(`/api/rextora/candidates${force ? "?force=true" : ""}`, { cache: "no-store" });
        if (!response.ok) {
          if (active) setError(true);
          return;
        }
        const body = (await response.json()) as ApiEnvelope<{ candidates: AiCandidate[]; snapshotMeta?: CandidateSnapshotMeta }>;
        if (body.ok && active) {
          setCandidates(body.data.candidates);
          setSnapshotMeta(body.data.snapshotMeta ?? null);
          setMeta(body.meta);
          setError(false);
        }
      } catch {
        if (active) setError(true);
      } finally {
        if (active) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    };
    void run();
    return () => {
      active = false;
    };
  }, []);

  const refresh = () => {
    void (async () => {
      setRefreshing(true);
      try {
        const response = await fetch("/api/rextora/candidates?force=true", { cache: "no-store" });
        if (!response.ok) {
          setError(true);
          return;
        }
        const body = (await response.json()) as ApiEnvelope<{ candidates: AiCandidate[]; snapshotMeta?: CandidateSnapshotMeta }>;
        if (body.ok) {
          setCandidates(body.data.candidates);
          setSnapshotMeta(body.data.snapshotMeta ?? null);
          setMeta(body.meta);
          setError(false);
        }
      } catch {
        setError(true);
      } finally {
        setRefreshing(false);
      }
    })();
  };

  return (
    <>
      <PageHeader
        title="AI 후보 랭킹"
        description="AI 후보는 바로 매수/매도하라는 뜻이 아니라, 비용과 리스크를 통과한 검토 대상입니다."
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {snapshotMeta?.isSeedFallback || meta?.source === "seed-fallback" ? (
          <span
            className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-xs font-medium text-amber-200"
            data-testid="candidates-seed-badge"
          >
            예시 시드 후보
          </span>
        ) : (
          <StaleDataBadge cached={meta?.cached} />
        )}
        {snapshotMeta?.isSeedFallback || meta?.source === "seed-fallback" ? (
          <span className="text-xs text-slate-400" data-testid="candidates-updated-at">
            평가 기준 시각 없음 (정적 예시 데이터)
          </span>
        ) : meta?.updatedAt && Number.isFinite(Date.parse(meta.updatedAt)) ? (
          <span className="text-xs text-slate-400" data-testid="candidates-updated-at">
            {meta.cached ? "캐시 평가 시각" : "최근 평가 시각"} {new Date(meta.updatedAt).toLocaleString("ko-KR")}
          </span>
        ) : (
          <span className="text-xs text-slate-400" data-testid="candidates-updated-at">
            기준 시각 미확인
          </span>
        )}
        <Button tone="muted" data-testid="candidates-refresh" onClick={refresh} disabled={refreshing}>
          {refreshing ? "갱신 중…" : "새로고침"}
        </Button>
      </div>
      <PanelErrorBoundary title="AI 후보">
        {loading ? (
          <LoadingState lines={8} />
        ) : error ? (
          <ErrorState onRetry={refresh} />
        ) : candidates.length === 0 ? (
          <EmptyState hint="시장 감시가 완료되면 후보가 표시됩니다." />
        ) : (
          <AiCandidateDetailTable candidates={candidates} />
        )}
      </PanelErrorBoundary>
    </>
  );
}
