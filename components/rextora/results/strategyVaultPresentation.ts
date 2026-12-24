import { displaySourceStatus, displayTimeframeLabel } from "@/src/lib/rextora/displayLabels";

export type StrategyVaultPresentationInput = {
  name: string;
  type?: string | null;
  strategyType?: string | null;
  symbols?: string[] | null;
  timeframe?: string | null;
  sourceStatus?: string | null;
  testData?: boolean;
  metadata?: { testData?: boolean } | null;
};

export type StrategyVaultPresentation = {
  originalName: string;
  testDataLabel: string | null;
  metadataLabel: string | null;
};

/** Uses stored display metadata only; a VERIFY_ name is not provenance. */
export function strategyVaultPresentation(
  strategy: StrategyVaultPresentationInput,
): StrategyVaultPresentation {
  const details: string[] = [];
  const type = strategy.type?.trim() || strategy.strategyType?.trim();
  if (type) details.push(`유형 ${type}`);
  if (Array.isArray(strategy.symbols)) {
    const symbols = strategy.symbols.filter((symbol) => typeof symbol === "string" && symbol.trim());
    if (symbols.length > 0) details.push(`시장 ${symbols.join(", ")}`);
  }
  if (strategy.timeframe?.trim() && strategy.timeframe !== "unknown") {
    details.push(`시간봉 ${displayTimeframeLabel(strategy.timeframe)}`);
  }
  if (strategy.sourceStatus?.trim()) {
    details.push(`출처 ${displaySourceStatus(strategy.sourceStatus)}`);
  }

  return {
    originalName: strategy.name,
    testDataLabel: strategy.testData === true || strategy.metadata?.testData === true
      ? "테스트 데이터"
      : null,
    metadataLabel: details.length > 0 ? details.join(" · ") : null,
  };
}
