import { BacktestValidationPanel, CostStressPanel, JitterTestPanel, MonthlyReturnsTable } from "@/components/rextora/backtest/BacktestPanels";
import { PageHeader } from "@/components/rextora/dashboard/DashboardCards";
import { StrategyDetailPanel } from "@/components/rextora/strategy/StrategyPanels";
import { strategies } from "@/lib/mock-data";
import { NO_SELECTED_STRATEGY } from "@/src/lib/rextora/strategy/retiredSafeBaseline";
import { BACKTEST_SNAPSHOT_WARNING } from "@/src/lib/rextora/seedData";

export default async function StrategyDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const strategy = strategies.find((item) => item.id === id);

  if (!strategy) {
    return (
      <>
        <PageHeader title="전략 상세" description={NO_SELECTED_STRATEGY} />
        <p className="text-sm text-slate-400">{NO_SELECTED_STRATEGY}</p>
      </>
    );
  }

  return (
    <>
      <PageHeader title="전략 상세" description="전략 조건, 검증 결과, LIVE 적격 여부를 확인합니다." />
      <aside
        role="note"
        data-testid="strategy-detail-snapshot-warning"
        className="mb-4 rounded-xl border border-amber-500/40 bg-amber-950/30 px-4 py-3 text-sm text-amber-100"
      >
        <p className="font-semibold">예시 전략 스냅샷</p>
        <p className="mt-1 text-amber-100/80">
          {BACKTEST_SNAPSHOT_WARNING} 아래 수익·검증·적격 표시는 실제 저장된 연구 실행 결과나 현재 시스템의 LIVE 승인 상태가 아닙니다. 실제 연구 증거는 Strategy Search와 Results에서 확인하세요.
        </p>
      </aside>
      <div className="data-grid">
        <div className="col-span-12"><StrategyDetailPanel strategy={strategy} /></div>
        <div className="col-span-12"><BacktestValidationPanel strategy={strategy} /></div>
        <div className="col-span-12 xl:col-span-6"><CostStressPanel strategy={strategy} /></div>
        <div className="col-span-12 xl:col-span-6"><JitterTestPanel strategy={strategy} /></div>
        <div className="col-span-12"><MonthlyReturnsTable strategy={strategy} /></div>
      </div>
    </>
  );
}
