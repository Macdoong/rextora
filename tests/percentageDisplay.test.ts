import { describe, expect, it } from "vitest";
import { formatStoredPercentage, toPercentagePoints } from "../src/lib/rextora/percentageDisplay";

describe("explicit stored percentage units", () => {
  it("converts ratio units to percentage points, including ratios above one", () => {
    expect(toPercentagePoints(0.012, "ratio")).toBeCloseTo(1.2, 12);
    expect(formatStoredPercentage(1.201314, "ratio")).toBe("120.13%");
    expect(formatStoredPercentage(0.0001, "ratio")).toBe("0.01%");
  });

  it("leaves values already stored as percentage points unchanged", () => {
    expect(formatStoredPercentage(120.1314, "percent")).toBe("120.13%");
    expect(formatStoredPercentage(-8.3963, "percent")).toBe("-8.40%");
  });

  it("uses the same ratio conversion for fee, slippage, spread, and funding rates", () => {
    const storedCostRates = {
      fee: 0.001,
      slippage: 0.0005,
      spread: 0.0002,
      funding: -0.0001,
    };
    expect(formatStoredPercentage(storedCostRates.fee, "ratio")).toBe("0.10%");
    expect(formatStoredPercentage(storedCostRates.slippage, "ratio")).toBe("0.05%");
    expect(formatStoredPercentage(storedCostRates.spread, "ratio")).toBe("0.02%");
    expect(formatStoredPercentage(storedCostRates.funding, "ratio")).toBe("-0.01%");
  });

  it("keeps signs and formats zero and null without guessing units", () => {
    expect(formatStoredPercentage(-0.083963, "ratio")).toBe("-8.40%");
    expect(formatStoredPercentage(0, "ratio")).toBe("0.00%");
    expect(formatStoredPercentage(null, "ratio")).toBeNull();
    expect(formatStoredPercentage(undefined, "percent")).toBeNull();
    expect(formatStoredPercentage(Number.NaN, "ratio")).toBeNull();
    expect(formatStoredPercentage(Number.POSITIVE_INFINITY, "percent")).toBeNull();
    expect(formatStoredPercentage(Number.NEGATIVE_INFINITY, "ratio")).toBeNull();
  });

  it("formats the canonical N49 research values without changing their stored ratios", () => {
    const canonical = {
      netReturn: 1.201314,
      maxDrawdown: -0.083963,
      winRate: 0.62,
      profitFactor: 2.9835,
      closedTrades: 73,
    };

    expect(formatStoredPercentage(canonical.netReturn, "ratio")).toBe("120.13%");
    expect(formatStoredPercentage(canonical.maxDrawdown, "ratio")).toBe("-8.40%");
    expect(formatStoredPercentage(canonical.winRate, "ratio", 1)).toBe("62.0%");
    expect(canonical).toEqual({
      netReturn: 1.201314,
      maxDrawdown: -0.083963,
      winRate: 0.62,
      profitFactor: 2.9835,
      closedTrades: 73,
    });
  });
});
