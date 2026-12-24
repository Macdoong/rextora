import "./cost-analysis.css";
import { CostAnalysisPanel } from "@/components/rextora/CostAnalysisPanel";
import { PageHeader } from "@/components/rextora/StatusCards";
import { calculateCostBreakdown } from "@/src/lib/rextora/costEngine";
import { formatPercent } from "@/src/lib/rextora/displayFormat";
import { costBreakdownSeed } from "@/src/lib/rextora/seedData";
import { getTopCandidates } from "@/src/lib/rextora/aiRanker";
import { Card } from "@/components/ui/primitives";

export default function CostAnalysisPage() {
  const candidates = getTopCandidates(5);
  const top = candidates[0];
  const primary = top
    ? calculateCostBreakdown({
        symbol: top.symbol,
        expectedProfitPct: top.expectedProfitPct
      })
    : costBreakdownSeed;

  return (
    <div className="rextora-page rx-cost-page" data-testid="cost-analysis-page">
      <PageHeader title="비용 분석" description="수수료, 슬리피지, 펀딩비, 안전마진을 반영한 모델 추정치입니다. 실체결 비용이나 검증된 수익이 아닙니다." />
      <div className="v5-inspection">
      <div>{!top && <p role="note">후보 없음 · 아래 비용은 설명용 예시입니다.</p>}
      <CostAnalysisPanel breakdown={primary} /></div>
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
