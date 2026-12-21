import { describe, expect, it } from "vitest";
import { presentationDrawdown } from "../src/lib/rextora/strategySearch/presentationDrawdown";

describe("presentation drawdown", () => {
  it("uses running peaks", () => {
    expect(presentationDrawdown([100, 120, 90, 150, 135])).toEqual([0, 0, -0.25, 0, -0.1]);
  });
  it("retains the worst drawdown when sampling", () => {
    const values = Array(1000).fill(100) as number[];
    values[17] = 50;
    expect(Math.min(...presentationDrawdown(values)!)).toBe(-0.5);
  });
  it("does not invent data", () => {
    expect(presentationDrawdown(null)).toBeNull();
    expect(presentationDrawdown([0, 10])).toBeNull();
    expect(presentationDrawdown([100, NaN])).toBeNull();
  });
});
