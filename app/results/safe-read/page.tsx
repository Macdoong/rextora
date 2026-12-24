import { Suspense } from "react";
import { ResultsWorkbench } from "@/components/rextora/results/ResultsWorkbench";
import { ClientHydrated } from "@/components/rextora/ClientHydrated";

export default function SafeReadResultsPage() {
  return (
    <div className="rextora-page v3 v3-results" data-testid="results-safe-read-page">
      <ClientHydrated
        fallback={<div className="v3-res-hydrate" aria-label="읽기 전용 결과 화면 준비 중" />}
      >
        <Suspense fallback={<p className="text-sm text-slate-400">읽기 전용 확인 화면을 준비합니다…</p>}>
          <ResultsWorkbench readOnlyVerification />
        </Suspense>
      </ClientHydrated>
    </div>
  );
}
