import { Suspense } from "react";
import { ResultsWorkbench } from "@/components/rextora/results/ResultsWorkbench";
import { ClientHydrated } from "@/components/rextora/ClientHydrated";
import { isolatedDetailedAccessEnabled } from "@/src/lib/rextora/strategySearch/isolatedDetailedAccess";

export default function ResultsPage() {
  return (
    <div className="rextora-page v3 v3-results" data-testid="results-page">
      <ClientHydrated
        fallback={
          <div className="v3-res-hydrate" aria-label="탐색 결과 화면 준비 중" />
        }
      >
        <Suspense
          fallback={
            <p className="text-sm text-slate-400">탐색 결과 화면을 준비합니다…</p>
          }
        >
          <ResultsWorkbench
            isolatedDetailed={isolatedDetailedAccessEnabled()}
            safeReadData
          />
        </Suspense>
      </ClientHydrated>
    </div>
  );
}
