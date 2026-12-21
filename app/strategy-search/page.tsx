import { StrategySearchV5Workbench } from "@/components/rextora/strategySearch/v5/StrategySearchV5Workbench";
import { ClientHydrated } from "@/components/rextora/ClientHydrated";

export default function StrategySearchPage() {
  return (
    <div
      className="rextora-page ss-page v3 v3-strategy-search rextora-strategy-search-h02"
      data-testid="strategy-search-page"
    >
      <p className="sr-only">
        새 탐색, 재개 작업, 후보 비교를 한 화면에서 처리합니다.
      </p>
      <ClientHydrated
        fallback={
          <div
            className="v3-ss-hydrate"
            role="status"
            aria-label="전략 탐색 화면 준비 중"
          />
        }
      >
        <div className="v3-ss-main-stack">
          <div id="results" className="scroll-mt-20">
            <StrategySearchV5Workbench />
          </div>
        </div>
      </ClientHydrated>
    </div>
  );
}
