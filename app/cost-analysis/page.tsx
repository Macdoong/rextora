import "./cost-analysis.css";
import { CostAnalysisPanel } from "@/components/rextora/CostAnalysisPanel";
import { PageHeader } from "@/components/rextora/StatusCards";
import { calculateCostBreakdown } from "@/src/lib/rextora/costEngine";
import { formatPercent } from "@/src/lib/rextora/displayFormat";
import { getCandidateSnapshotMeta, getTopCandidates } from "@/src/lib/rextora/aiRanker";
import { getMarketDataSource, isMarketDataStale } from "@/src/lib/rextora/marketDataStore";
import { Card } from "@/components/ui/primitives";

export default function CostAnalysisPage() {
  // The ranker can return demonstration seeds when market data is unavailable.
  // Those must not be presented as current candidate cost evidence.
  const ranked = getMarketDataSource() === "real" && !isMarketDataStale() ? getTopCandidates(5) : [];
  const candidates = getCandidateSnapshotMeta().source === "market-ranked" ? ranked : [];
  const top = candidates[0];
  const primary = top
    ? calculateCostBreakdown({
        symbol: top.symbol,
        expectedProfitPct: top.expectedProfitPct
      })
    : null;

  return (
    <div className="rextora-page rx-cost-page" data-testid="cost-analysis-page">
      <PageHeader title="비용 분석" description="수수료, 슬리피지, 펀딩비, 안전마진을 반영한 모델 추정치입니다. 실체결 비용이나 검증된 수익이 아닙니다." />
      <div className="v5-inspection">
      <div>{primary
        ? <CostAnalysisPanel breakdown={primary} />
        : <Card title="비용 분석"><p role="status">현재 시세 기반 후보를 확인할 수 없어 비용 분석을 표시하지 않습니다.</p></Card>}</div>
      <Card title="후보별 예상 비용 검토">
        <div className="space-y-2 rextora-body text-slate-300">
          {!candidates.length && <p>검토할 후보가 없습니다.</p>}
          {candidates.map((c) => {
            const b = calculateCostBreakdown({ symbol: c.symbol, expectedProfitPct: c.expectedProfitPct });
            return (
              <div key={c.symbol} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 px-3 py-2">
                <span>
                  {c.symbol} · {c.direction}
                </span>
                <span className={b.passed ? "text-green-300" : "text-red-300"}>
                  {b.decision} (기대값 {formatPercent(b.finalExpectedValuePct)})
                </span>
              </div>
            );
          })}
        </div>
      </Card>
      </div>
    </div>
  );
}
