import { computeUnrealizedMetrics } from "../metrics/tradeResult";

export function arePaperPositionMarksFresh(
  positions: readonly { symbol: string }[],
  freshMarketPriceSymbols: ReadonlySet<string>,
): boolean {
  return positions.every((position) => freshMarketPriceSymbols.has(position.symbol));
}

export function projectPaperPositionMark(input: {
  side: "Long" | "Short";
  entryPrice: number;
  storedCurrentPrice: number;
  storedUnrealizedPnl: number;
  quantity: number;
  freshPrice: number | null;
}): {
  currentPrice: number;
  unrealizedPnl: number;
  unrealizedPct: number;
  markFresh: boolean;
} {
  const markFresh =
    typeof input.freshPrice === "number" &&
    Number.isFinite(input.freshPrice) &&
    input.freshPrice > 0;
  if (!markFresh) {
    return {
      currentPrice: input.storedCurrentPrice,
      unrealizedPnl: input.storedUnrealizedPnl,
      unrealizedPct: 0,
      markFresh: false,
    };
  }

  const metrics = computeUnrealizedMetrics(
    input.side === "Short" ? "SHORT" : "LONG",
    input.entryPrice,
    input.freshPrice!,
    input.quantity,
  );
  return {
    currentPrice: input.freshPrice!,
    unrealizedPnl: metrics.unrealizedPnl,
    unrealizedPct: metrics.unrealizedPct,
    markFresh: true,
  };
}
