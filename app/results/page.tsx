import { Suspense } from "react";
import { ResultsWorkbench } from "@/components/rextora/results/ResultsWorkbench";
import { PageHeader } from "@/components/ui/primitives";
import { ClientHydrated } from "@/components/rextora/ClientHydrated";

export default function ResultsPage() {
  return (
    <div className="rextora-page v3 v3-results" data-testid="results-page">
      <div className="v3-res-pagehead">
        <PageHeader
          compact
          title="탐색 결과"
          description="선택한 탐색을 기준으로 후보를 비교하고, 등록 전략과 이력을 관리합니다."
        />
      </div>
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
          <ResultsWorkbench />
        </Suspense>
      </ClientHydrated>
    </div>
  );
}
