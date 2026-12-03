import type { Position } from "../types";
import {
  readPaperMarkPrices,
  type PaperMarkPriceProvenance,
} from "../marketDataStore";
import { projectPaperPositionMark } from "./paperPositionMark";

export interface PaperPositionsSnapshot {
  available: boolean;
  positions: Position[];
}

export interface PaperPositionMonitoring {
  unrealizedPnlAvailable: boolean;
  unrealizedPnlUsdt: number | null;
  unrealizedPnlStatus:
    | "available"
    | "position_data_unavailable"
    | "market_data_unavailable"
    | "invalid_position_mark";
  openPositionCount: number | null;
}

/** Project only open positions linked to this exact persisted Paper session. */
export function projectPaperPositionMonitoring(input: {
  sessionId: string;
  strategyId: string;
  /** Positive marks from the current real, fresh market snapshot. */
  freshMarketPrices: ReadonlyMap<string, number>;
  snapshot: PaperPositionsSnapshot;
}): PaperPositionMonitoring {
  const ownedOpenPositions = input.snapshot.positions.filter(
    (position) =>
      position !== null &&
      typeof position === "object" &&
      position.mode === "PAPER" &&
      position.paperSessionId === input.sessionId &&
      position.paperStrategyId === input.strategyId &&
      position.side !== "Flat" &&
      Number.isFinite(position.quantity) &&
      position.quantity > 0,
  );
  const allOwnedSymbolsHaveFreshMarks = ownedOpenPositions.every((position) => {
    const price = input.freshMarketPrices.get(position.symbol);
    return typeof price === "number" && Number.isFinite(price) && price > 0;
  });
  const marks = allOwnedSymbolsHaveFreshMarks
    ? ownedOpenPositions.map((position) => projectPaperPositionMark({
        side: position.side === "Short" ? "Short" : "Long",
        entryPrice: position.entryPrice,
        storedCurrentPrice: position.currentPrice,
        storedUnrealizedPnl: position.unrealizedPnl,
        quantity: position.quantity,
        freshPrice: input.freshMarketPrices.get(position.symbol) ?? null,
      }))
    : [];
  const allOwnedMarksValid = ownedOpenPositions.every((position, index) =>
    position.side !== "Flat" &&
    Number.isFinite(position.entryPrice) &&
    position.entryPrice > 0 &&
    marks[index]?.markFresh === true &&
    Number.isFinite(marks[index]?.unrealizedPnl),
  );
  const unrealizedPnlStatus = !input.snapshot.available
    ? "position_data_unavailable" as const
    : ownedOpenPositions.length === 0
      ? "available" as const
      : !allOwnedSymbolsHaveFreshMarks
        ? "market_data_unavailable" as const
        : !allOwnedMarksValid
          ? "invalid_position_mark" as const
          : "available" as const;
  const unrealizedPnlAvailable = unrealizedPnlStatus === "available";

  return {
    unrealizedPnlAvailable,
    unrealizedPnlUsdt: unrealizedPnlAvailable
      ? Number(
          marks
            .reduce((total, mark) => total + mark.unrealizedPnl, 0)
            .toFixed(8),
        )
      : null,
    unrealizedPnlStatus,
    openPositionCount: input.snapshot.available ? ownedOpenPositions.length : null,
  };
}

export interface SessionPaperPositionMonitoring extends PaperPositionMonitoring {
  markPriceProvenance: PaperMarkPriceProvenance;
  isolatedFixtureMarkNote: string | null;
}

function applyIsolatedFixtureMarkPolicy(
  monitoring: PaperPositionMonitoring,
  provenance: PaperMarkPriceProvenance,
): PaperPositionMonitoring {
  if (provenance === "isolated_price_fixture" && monitoring.unrealizedPnlStatus === "available") {
    return {
      ...monitoring,
      unrealizedPnlAvailable: false,
      unrealizedPnlUsdt: null,
      unrealizedPnlStatus: "market_data_unavailable",
    };
  }
  return monitoring;
}

function isolatedFixtureMarkNote(input: {
  provenance: PaperMarkPriceProvenance;
  prices: ReadonlyMap<string, number>;
  sessionId: string;
  strategyId: string;
  positions: readonly Position[];
}): string | null {
  if (input.provenance !== "isolated_price_fixture") return null;
  const listed = input.positions.flatMap((position) => {
    if (
      position.mode !== "PAPER" ||
      position.paperSessionId !== input.sessionId ||
      position.paperStrategyId !== input.strategyId ||
      position.side === "Flat" ||
      !(position.quantity > 0)
    ) return [];
    const price = input.prices.get(position.symbol);
    return typeof price === "number" ? [`${position.symbol} ${price}`] : [];
  });
  if (listed.length === 0) return null;
  return `격리된 시세 고정값(${listed.join(", ")})으로 포지션 가격을 검사했습니다. 실시간 거래소 체결가는 아닙니다.`;
}

/** Same mark rules for follow-up, status, and research basis. Fixture prices never become execution prices. */
export function monitorSessionPaperPositions(input: {
  sessionId: string;
  strategyId: string;
  snapshot: PaperPositionsSnapshot;
}): SessionPaperPositionMonitoring {
  const marks = readPaperMarkPrices();
  const monitoring = applyIsolatedFixtureMarkPolicy(
    projectPaperPositionMonitoring({
      sessionId: input.sessionId,
      strategyId: input.strategyId,
      freshMarketPrices: marks.prices,
      snapshot: input.snapshot,
    }),
    marks.provenance,
  );
  return {
    ...monitoring,
    markPriceProvenance: marks.provenance,
    isolatedFixtureMarkNote: isolatedFixtureMarkNote({
      provenance: marks.provenance,
      prices: marks.prices,
      sessionId: input.sessionId,
      strategyId: input.strategyId,
      positions: input.snapshot.positions,
    }),
  };
}
