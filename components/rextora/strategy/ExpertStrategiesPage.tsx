import { StrategyBuilderPanel } from "@/components/rextora/strategy/builder/StrategyBuilderPanel";

export function ExpertStrategiesPage() {
  return (
    <div className="rextora-page" data-testid="expert-strategies-page">
      <h1 className="rextora-page-title">전략 빌더</h1>
      <StrategyBuilderPanel />
    </div>
  );
}

export default ExpertStrategiesPage;
