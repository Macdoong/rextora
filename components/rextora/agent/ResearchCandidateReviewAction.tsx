"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { isCandidateReviewToken } from "@/src/lib/rextora/strategySearch/candidateReviewTokenFormat";

type ReviewDisposition = {
  rank: number;
  reviewToken: string;
  disposition: "excluded_from_review";
  updatedAt: string;
};

type ReviewContextValue = {
  available: boolean;
  dispositionByToken: Record<string, ReviewDisposition>;
  loading: boolean;
  loadError: string | null;
  savingRank: number | null;
  actionErrorByToken: Record<string, string>;
  toggle: (rank: number, reviewToken: string) => Promise<void>;
};

const ReviewContext = createContext<ReviewContextValue | null>(null);

function responseError(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string") {
    return payload.error;
  }
  return fallback;
}

export function ResearchCandidateReviewProvider({
  jobId,
  children,
}: {
  jobId: string;
  children: ReactNode;
}) {
  const [dispositionByToken, setDispositionByToken] = useState<Record<string, ReviewDisposition>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingRank, setSavingRank] = useState<number | null>(null);
  const [actionErrorByToken, setActionErrorByToken] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!jobId) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    void fetch(`/api/rextora/strategy-search/${encodeURIComponent(jobId)}/candidate-review`, {
      signal: controller.signal,
      cache: "no-store",
    }).then(async (response) => {
      const payload = await response.json() as {
        ok?: boolean;
        data?: { dispositions?: ReviewDisposition[] };
      };
      if (!response.ok || !payload.ok || !Array.isArray(payload.data?.dispositions)) {
        throw new Error(responseError(payload, "후보 검토 상태를 불러오지 못했습니다."));
      }
      setDispositionByToken(Object.fromEntries(payload.data.dispositions.map((item) => [item.reviewToken, item])));
    }).catch((cause: unknown) => {
      if (cause instanceof DOMException && cause.name === "AbortError") return;
      setLoadError(cause instanceof Error ? cause.message : "후보 검토 상태를 불러오지 못했습니다.");
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [jobId]);

  const toggle = useCallback(async (rank: number, reviewToken: string) => {
    if (savingRank !== null || loading || loadError || !jobId) return;
    setSavingRank(rank);
    setActionErrorByToken((current) => {
      const next = { ...current };
      delete next[reviewToken];
      return next;
    });
    try {
      const response = await fetch(`/api/rextora/strategy-search/${encodeURIComponent(jobId)}/candidate-review`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          reviewToken,
          disposition: dispositionByToken[reviewToken] ? null : "excluded_from_review",
        }),
      });
      const payload = await response.json() as {
        ok?: boolean;
        data?: { dispositions?: ReviewDisposition[] };
      };
      if (!response.ok || !payload.ok || !Array.isArray(payload.data?.dispositions)) {
        throw new Error(responseError(payload, "후보 검토 상태를 저장하지 못했습니다."));
      }
      setDispositionByToken(Object.fromEntries(payload.data.dispositions.map((item) => [item.reviewToken, item])));
    } catch (cause) {
      setActionErrorByToken((current) => ({
        ...current,
        [reviewToken]: cause instanceof Error ? cause.message : "후보 검토 상태를 저장하지 못했습니다.",
      }));
    } finally {
      setSavingRank(null);
    }
  }, [savingRank, loading, loadError, jobId, dispositionByToken]);

  const value = useMemo<ReviewContextValue>(() => ({
    available: Boolean(jobId),
    dispositionByToken,
    loading,
    loadError,
    savingRank,
    actionErrorByToken,
    toggle,
  }), [jobId, dispositionByToken, loading, loadError, savingRank, actionErrorByToken, toggle]);

  return <ReviewContext.Provider value={value}>{children}</ReviewContext.Provider>;
}

export function ResearchCandidateReviewAction({ rank, reviewToken }: { rank: number; reviewToken: string }) {
  const review = useContext(ReviewContext);
  if (!review) return null;
  if (!review.available || !isCandidateReviewToken(reviewToken)) return null;
  const disposition = review.dispositionByToken[reviewToken] ?? null;
  const error = review.loadError ?? review.actionErrorByToken[reviewToken] ?? null;

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2" data-testid={`research-candidate-review-${rank}`}>
      <button
        type="button"
        onClick={() => void review.toggle(rank, reviewToken)}
        disabled={review.loading || review.savingRank !== null || Boolean(review.loadError)}
        aria-pressed={Boolean(disposition)}
        aria-label={disposition ? `후보 ${rank} 검토 제외 취소` : `후보 ${rank} 내 검토에서 제외`}
        className="min-h-8 rounded-md border border-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-amber-400/60 hover:bg-amber-950/30 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {review.loading ? "검토 상태 확인 중…" : review.savingRank === rank ? "저장 중…" : disposition ? "검토 제외 취소" : "내 검토에서 제외"}
      </button>
      {disposition ? <span className="text-[11px] font-medium text-amber-200">사용자가 검토에서 제외</span> : null}
      {error ? <span role="alert" className="text-[11px] text-rose-300">{error}</span> : null}
      <span className="basis-full text-[10px] text-slate-500">Search 순위·추천 자격·저장 증거는 변경되지 않습니다.</span>
    </div>
  );
}

