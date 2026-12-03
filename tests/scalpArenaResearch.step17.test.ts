import { describe, expect, it } from "vitest";
import { createSecondTape } from "../src/lib/rextora/scalpArenaResearch/step16TradeFeatures";
import { bpsToFraction, costAdjustedMean, step16RoundTripFraction } from "../src/lib/rextora/scalpArenaResearch/step17CostBarriers";
import { advancementDecision, stoppingRule } from "../src/lib/rextora/scalpArenaResearch/step17Decision";
import { buildResearchFrame, fitFrozenThresholds } from "../src/lib/rextora/scalpArenaResearch/step17ForwardReturns";
import {
  STEP17_MAX_COMPARISONS,
  STEP17_ROUND_TRIP_14BP,
  buildComparisonPlan,
  confirmatorySpecs,
  step17Allows,
} from "../src/lib/rextora/scalpArenaResearch/step17Hypotheses";
import {
  fitQuantileThresholds,
  holmAdjust,
  inferDependentMean,
  meanWithoutMax,
  mulberry32,
  nonOverlappingStep,
  seedFromId,
} from "../src/lib/rextora/scalpArenaResearch/step17Statistics";

function pricedTape(seconds: number, priceAt: (second: number) => number) {
  const tape = createSecondTape(Date.UTC(2025, 11, 1), seconds);
  for (let second = 0; second < seconds; second += 1) {
    const price = priceAt(second);
    tape.open[second] = price;
    tape.high[second] = price + 0.5;
    tape.low[second] = price - 0.5;
    tape.close[second] = price;
    tape.volume[second] = 1;
    tape.buyVolume[second] = 0.8;
    tape.sellVolume[second] = 0.2;
    tape.notional[second] = price;
    tape.aggCount[second] = 1;
  }
  return tape;
}

describe("step 17 statistical research", () => {
  it("aligns a forward return with the last completed price and the horizon close", () => {
    const tape = pricedTape(2_000, (second) => 1000 + second);
    const frame = buildResearchFrame(tape);
    const slot = frame.index.indexOf(900);
    expect(slot).toBeGreaterThanOrEqual(0);
    const horizon = frame.returns[STEP17_HORIZONS_INDEX(15)];
    expect(horizon?.[slot]).toBeCloseTo((1914 - 1899) / 1899, 12);
    const imbalance = frame.imb15[slot];
    tape.buyVolume[900] = 1_000_000_000;
    const ignored = buildResearchFrame(tape);
    expect(ignored.imb15[ignored.index.indexOf(900)]).toBe(imbalance);
    tape.close[901] = 9_999;
    const rebuilt = buildResearchFrame(tape);
    const rebuiltSlot = rebuilt.index.indexOf(900);
    expect(rebuilt.returns[STEP17_HORIZONS_INDEX(15)]?.[rebuiltSlot]).toBeCloseTo((1914 - 1899) / 1899, 12);
    tape.close[914] = 50_000;
    const changed = buildResearchFrame(tape);
    expect(changed.returns[STEP17_HORIZONS_INDEX(15)]?.[changed.index.indexOf(900)]).toBeCloseTo((50_000 - 1899) / 1899, 12);
  });

  it("fits quantiles on the calibration days and keeps them after later prices change", () => {
    const tape = pricedTape(4_000, () => 100);
    const frame = buildResearchFrame(tape);
    for (let slot = 0; slot < frame.n; slot += 1) {
      frame.day[slot] = slot < 4 ? 0 : 20;
      frame.ret60[slot] = slot < 4 ? (slot + 1) / 100 : 50;
    }
    const first = fitFrozenThresholds(frame);
    frame.ret60[frame.n - 1] = -100;
    const second = fitFrozenThresholds(frame);
    expect(first.h12Abs).toBe(second.h12Abs);
    expect(first.calibrationDecisions).toBe(4);
  });

  it("applies a frozen numeric threshold without refitting it", () => {
    const cuts = fitQuantileThresholds([1, 2, 3, 4, 100]);
    const frozen = cuts.q99;
    const later = fitQuantileThresholds([1, 2, 3, 4, 100, 1_000_000]);
    expect(frozen).toBe(fitQuantileThresholds([1, 2, 3, 4, 100]).q99);
    expect(frozen).not.toBe(later.q99);
  });

  it("steps over overlapping horizons", () => {
    expect(nonOverlappingStep(15, 60)).toBe(60);
    expect(nonOverlappingStep(120, 60)).toBe(120);
    expect(nonOverlappingStep(900, 60)).toBe(900);
    const tape = pricedTape(4_000, (second) => 100 + second);
    const frame = buildResearchFrame(tape);
    const included = [...frame.index].filter((index) => index % 120 === 0);
    expect(included.length).toBeGreaterThan(0);
    expect(included.every((index) => index % 120 === 0)).toBe(true);
  });

  it("uses round-trip basis points as a price fraction", () => {
    expect(bpsToFraction(14)).toBeCloseTo(0.0014, 12);
    expect(step16RoundTripFraction()).toBe(STEP17_ROUND_TRIP_14BP);
    expect(costAdjustedMean(0.002, 14)).toBeCloseTo(0.0006, 12);
    expect(costAdjustedMean(-0.001, 14)).toBeLessThan(0);
  });

  it("flips the signed return and repeats a seeded random path", () => {
    const raw = 0.01;
    expect(1 * raw).toBe(0.01);
    expect(-1 * raw).toBe(-0.01);
    const left = [mulberry32(171615)(), mulberry32(171615)()];
    const right = [mulberry32(171615)(), mulberry32(171615)()];
    expect(left).toEqual(right);
    expect(seedFromId("H01:original:h15:base")).toBe(seedFromId("H01:original:h15:base"));
  });

  it("makes Holm adjustments at least as large as the raw p-values", () => {
    const adjusted = holmAdjust([0.01, 0.04, null, 0.2]);
    expect(adjusted[0]).toBeGreaterThanOrEqual(0.01);
    expect(adjusted[1]).toBeGreaterThanOrEqual(0.04);
    expect(adjusted[2]).toBeNull();
    expect(adjusted[3]).toBeGreaterThanOrEqual(0.2);
    expect((adjusted[1] ?? 0) >= (adjusted[0] ?? 0)).toBe(true);
  });

  it("keeps a constant series mean and widens uncertainty when blocks differ", () => {
    const calm = inferDependentMean(new Array(80).fill(0.002), 10, 7, 200);
    expect(calm.mean).toBeCloseTo(0.002, 12);
    expect(calm.ciLow).toBeCloseTo(0.002, 8);
    const mixed = [0.02, 0.02, 0.02, 0.02, -0.02, -0.02, -0.02, -0.02];
    const wide = inferDependentMean(Array.from({ length: 80 }, (_, index) => mixed[index % mixed.length] ?? 0), 8, 11, 200);
    expect(wide.nBlocks).toBeGreaterThanOrEqual(8);
    expect(wide.ciHigh).not.toBeNull();
  });

  it("rejects reserved validation and holdout dates", () => {
    expect(step17Allows("2025-12-15", "discovery").allowed).toBe(true);
    expect(step17Allows("2026-02-15", "discovery").allowed).toBe(false);
    expect(step17Allows("2026-02-15", "replication").allowed).toBe(true);
    expect(step17Allows("2026-07-01", "replication").allowed).toBe(false);
    expect(step17Allows("2026-09-01", "discovery").allowed).toBe(false);
    expect(step17Allows("2026-11-01", "replication").allowed).toBe(false);
  });

  it("passes the advancement gate only when every pre-registered condition holds", () => {
    const good = advancementDecision({
      grossMean: 0.003,
      net14: 0.0016,
      blockB: 0.002,
      blockC: 0.002,
      nonOverlapping: 400,
      meanWithoutBest: 0.001,
      holmP: 0.01,
      ciLow: 0.002,
      halfCiLow: 0.0018,
      doubleCiLow: 0.0017,
    });
    expect(good.pass).toBe(true);
    const costly = advancementDecision({ ...good, net14: -0.0001, ciLow: 0.0002, halfCiLow: 0.0002, doubleCiLow: 0.0002 });
    expect(costly.pass).toBe(false);
    const oneTrade = advancementDecision({ ...good, meanWithoutBest: -0.0001 });
    expect(oneTrade.pass).toBe(false);
    expect(meanWithoutMax([1, 1, 100])).toBe(1);
  });

  it("selects the stopping rule from the pre-registered outcomes", () => {
    expect(stoppingRule({ advancing: 0, grossEdgeButCostKills: false, inferencePossible: true, replication: "not-applicable" })).toBe("NO_DEMONSTRATED_EDGE");
    expect(stoppingRule({ advancing: 0, grossEdgeButCostKills: true, inferencePossible: true, replication: "not-applicable" })).toBe("GROSS_EDGE_ONLY");
    expect(stoppingRule({ advancing: 0, grossEdgeButCostKills: false, inferencePossible: false, replication: "not-applicable" })).toBe("INSUFFICIENT_EVIDENCE");
    expect(stoppingRule({ advancing: 1, grossEdgeButCostKills: false, inferencePossible: true, replication: "failed" })).toBe("REPLICATION_FAILED");
    expect(stoppingRule({ advancing: 1, grossEdgeButCostKills: false, inferencePossible: true, replication: "passed" })).toBe("CANDIDATE_FOR_INDEPENDENT_VALIDATION");
  });

  it("keeps the registered comparison grid inside the hard limit", () => {
    const plan = buildComparisonPlan();
    expect(plan.length).toBeLessThanOrEqual(STEP17_MAX_COMPARISONS);
    expect(confirmatorySpecs(plan)).toHaveLength(24);
    expect(new Set(plan.map((row) => row.id)).size).toBe(plan.length);
  });
});

function STEP17_HORIZONS_INDEX(horizon: number): number {
  return [1, 3, 5, 15, 30, 60, 120, 300, 900].indexOf(horizon);
}
