import { describe, expect, it } from "vitest";
import { estimatePaperIsolatedLiquidation, type PaperMaintenanceBracket } from "../src/lib/rextora/scalpArena/paperExecution";

const now = 1_700_000_000_000;
const brackets: PaperMaintenanceBracket[] = [
  { bracket: 1, notionalFloor: 0, notionalCap: 1000, maintMarginRatio: 0.01, cum: 0 },
  { bracket: 2, notionalFloor: 1000, notionalCap: 10000, maintMarginRatio: 0.02, cum: 5 },
];

function estimate(overrides: Record<string, unknown> = {}) {
  return estimatePaperIsolatedLiquidation({
    side: "long", quantity: 1, entryPrice: 100, positionMargin: 10, accumulatedCosts: 0,
    markPrice: 95, markPriceAt: now, now, marginMode: "isolated", brackets, bracketObservedAt: now,
    ...overrides,
  } as Parameters<typeof estimatePaperIsolatedLiquidation>[0]);
}

describe("Paper estimated liquidation tier model", () => {
  it("calculates long and short threshold from supplied tier and position values", () => {
    const long = estimate();
    const short = estimate({ side: "short", markPrice: 105 });
    expect(long).toMatchObject({ supported: true, state: "monitoring", bracket: 1, markPrice: 95 });
    expect(short).toMatchObject({ supported: true, state: "monitoring", bracket: 1, markPrice: 105 });
    if (long.supported && short.supported) {
      expect(long.estimatedPrice).toBeCloseTo(100 * 0.9 / 0.99);
      expect(short.estimatedPrice).toBeCloseTo(110 / 1.01);
    }
  });

  it("uses the account-specific cumulative maintenance amount and matching tier", () => {
    const result = estimate({ entryPrice: 2000, positionMargin: 200, markPrice: 1900 });
    expect(result).toMatchObject({ supported: true, bracket: 2, maintenanceRate: 0.02, maintenanceAmount: expect.any(Number) });
    if (result.supported) expect(result.estimatedPrice).toBeCloseTo((2000 - 200 - 5) / 0.98);
  });

  it("includes accumulated position costs and identifies an already crossed mark", () => {
    const result = estimate({ accumulatedCosts: 3, markPrice: 93 });
    expect(result).toMatchObject({ supported: true, state: "threshold_reached" });
    const withoutCosts = estimate();
    if (result.supported && withoutCosts.supported) expect(result.estimatedPrice).toBeGreaterThan(withoutCosts.estimatedPrice);
  });

  it("fails closed for unavailable tiers, stale marks, cross margin, and tier mismatches", () => {
    expect(estimate({ brackets: null })).toMatchObject({ supported: false, reason: expect.stringContaining("티어") });
    expect(estimate({ markPriceAt: now - 6000 })).toMatchObject({ supported: false, reason: expect.stringContaining("Mark Price") });
    expect(estimate({ marginMode: "cross" })).toMatchObject({ supported: false, reason: expect.stringContaining("교차") });
    expect(estimate({ brackets: [{ bracket: 1, notionalFloor: 10_000, notionalCap: 20_000, maintMarginRatio: 0.01, cum: 0 }] })).toMatchObject({ supported: false, reason: expect.stringContaining("티어") });
  });

  it("fails closed when Binance reports a user-adjusted notional coefficient", () => {
    expect(estimate({ notionalCoefficient: 1.5 })).toMatchObject({
      supported: false,
      reason: expect.stringContaining("notionalCoef"),
    });
    expect(estimate({ notionalCoefficient: Number.NaN })).toMatchObject({
      supported: false,
      reason: expect.stringContaining("notionalCoef"),
    });
  });

  it("keeps the estimate explicitly separate from exchange-confirmed liquidation", () => {
    const result = estimate({ markPrice: 90 });
    expect(result).toMatchObject({ supported: true, state: "threshold_reached", source: "binance-account-leverage-bracket-and-public-mark", limitation: "isolated single-position estimate; not exchange liquidation parity" });
  });
});
