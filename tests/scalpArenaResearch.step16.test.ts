import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ARENA_STARTING_BALANCE } from "../src/lib/rextora/scalpArena/constants";
import { buildStrategyRegistry, qualificationReasons } from "../src/lib/rextora/scalpArenaResearch/step16Candidates";
import {
  PREVIOUSLY_TOUCHED_DATES,
  PRODUCTION_JUDGMENT_SHA256,
  STEP16_COST,
  STEP16_SAMPLE_DAYS,
  step16CanEvaluate,
  step16Segment,
  untouchedClaim,
} from "../src/lib/rextora/scalpArenaResearch/step16Dataset";
import { adjustFill, NOTIONAL, REFERENCE_TRAIL_GAP_PCT, simulateTape } from "../src/lib/rextora/scalpArenaResearch/step16Execution";
import { fundingForHold } from "../src/lib/rextora/scalpArenaResearch/step15Funding";
import {
  aggressiveTakerSide,
  createIngestor,
  createSecondTape,
  observeForwardReturns,
  parseAggPrint,
  prepareTape,
  type AggPrint,
  type SecondTape,
} from "../src/lib/rextora/scalpArenaResearch/step16TradeFeatures";

function flatTape(seconds: number, price = 100, startMs = Date.UTC(2025, 11, 1)): SecondTape {
  const tape = createSecondTape(startMs, seconds);
  const ingest = createIngestor(tape);
  for (let i = 0; i < seconds; i += 1) {
    ingest.add({
      id: i + 1,
      exchangeMs: startMs + i * 1000 + 10,
      price,
      qty: 1,
      buyerIsMaker: false,
      firstTradeId: i + 1,
      lastTradeId: i + 1,
      individualCount: 1,
    });
  }
  return tape;
}

function carriedFrom(tape: SecondTape): Float64Array {
  const carried = new Float64Array(tape.seconds);
  let last = 0;
  for (let i = 0; i < tape.seconds; i += 1) {
    if ((tape.close[i] ?? 0) > 0) last = tape.close[i] ?? 0;
    carried[i] = last;
  }
  return carried;
}

function zeros(seconds: number): { signal: Int8Array; trend: Uint8Array; volatility: Uint8Array; intensity: Uint8Array } {
  return {
    signal: new Int8Array(seconds),
    trend: new Uint8Array(seconds),
    volatility: new Uint8Array(seconds),
    intensity: new Uint8Array(seconds),
  };
}

describe("step 16 trade research", () => {
  it("reads aggressive direction from the buyer-maker flag and keeps trade ids", () => {
    expect(aggressiveTakerSide(true)).toBe("sell");
    expect(aggressiveTakerSide(false)).toBe("buy");
    expect(aggressiveTakerSide(null)).toBeNull();
    const parsed = parseAggPrint("2987444067,90320.5,0.428,6954502553,6954502556,1764547200047,true");
    expect(parsed.print?.buyerIsMaker).toBe(true);
    expect(aggressiveTakerSide(parsed.print?.buyerIsMaker ?? null)).toBe("sell");
    expect(parsed.print?.individualCount).toBe(4);
    expect(parsed.print?.exchangeMs).toBe(1764547200047);
  });

  it("buckets trades by exchange time and counts order problems", () => {
    const start = 1_700_000_000_000;
    const tape = createSecondTape(start, 2);
    const ingest = createIngestor(tape);
    const late: AggPrint = { id: 2, exchangeMs: start + 500, price: 10, qty: 1, buyerIsMaker: false, firstTradeId: 2, lastTradeId: 2, individualCount: 1 };
    const early: AggPrint = { id: 1, exchangeMs: start + 100, price: 8, qty: 2, buyerIsMaker: true, firstTradeId: 1, lastTradeId: 3, individualCount: 3 };
    ingest.add(late);
    ingest.add(early);
    ingest.add(early);
    expect(ingest.stats.outOfOrder).toBe(1);
    expect(ingest.stats.duplicateIds).toBe(1);
    expect(tape.open[0]).toBe(8);
    expect(tape.close[0]).toBe(10);
    expect(tape.low[0]).toBe(8);
    expect(tape.high[0]).toBe(10);
    expect(tape.buyVolume[0]).toBe(1);
    expect(tape.sellVolume[0]).toBe(2);
    expect(tape.individualCount[0]).toBe(4);
  });

  it("does not let a future second change an earlier signal", () => {
    const tape = flatTape(1200, 100);
    for (let i = 1000; i < 1200; i += 1) {
      tape.close[i] = 130;
      tape.open[i] = 130;
      tape.high[i] = 130;
      tape.low[i] = 130;
      tape.firstPrice[i] = 130;
      tape.lastPrice[i] = 130;
    }
    const changed = flatTape(1200, 100);
    const left = prepareTape(tape).signals["momentum-15"][950];
    const right = prepareTape(changed).signals["momentum-15"][950];
    expect(left).toBe(right);
    const forward = observeForwardReturns(tape, prepareTape(tape).carried);
    expect(forward.find((row) => row.horizonSec === 60)?.samples).toBeGreaterThan(0);
  });

  it("fills only after the decision and drops a stale signal", () => {
    const start = Date.UTC(2025, 11, 2);
    const tape = flatTape(100, 100, start);
    tape.firstMs[10] = 0;
    tape.firstPrice[10] = 0;
    tape.close[10] = 0;
    tape.aggCount[10] = 0;
    tape.firstPrice[11] = 110;
    tape.close[11] = 110;
    tape.lastPrice[11] = 110;
    const blank = zeros(tape.seconds);
    blank.signal[10] = 1;
    const filled = simulateTape({
      tape,
      carried: carriedFrom(tape),
      ...blank,
      entry: "flow-15",
      exit: "fixed-60",
      feeRate: 0,
      adjustmentBps: 0,
      delayMs: 0,
      funding: [],
      segmentEndMs: start + tape.seconds * 1000,
    });
    expect(filled.closed).toBe(1);
    expect(filled.priceReturnSum).toBeLessThan(-0.05);
    tape.firstMs[11] = 0;
    tape.firstPrice[11] = 0;
    tape.close[11] = 0;
    tape.aggCount[11] = 0;
    tape.firstMs[14] = start + 14 * 1000 + 10;
    tape.firstPrice[14] = 110;
    tape.close[14] = 110;
    tape.aggCount[14] = 1;
    const stale = simulateTape({
      tape,
      carried: carriedFrom(tape),
      ...blank,
      entry: "flow-15",
      exit: "fixed-60",
      feeRate: 0,
      adjustmentBps: 0,
      funding: [],
      segmentEndMs: start + tape.seconds * 1000,
    });
    expect(stale.closed).toBe(0);
    expect(stale.missedEntries).toBe(1);
  });

  it("charges each fee once and keeps the execution adjustment separate", () => {
    const start = Date.UTC(2025, 11, 3);
    const tape = flatTape(200, 100, start);
    const blank = zeros(tape.seconds);
    blank.signal[20] = 1;
    const plain = simulateTape({
      tape,
      carried: carriedFrom(tape),
      ...blank,
      entry: "flow-15",
      exit: "fixed-60",
      adjustmentBps: 0,
      funding: [],
      segmentEndMs: start + tape.seconds * 1000,
    });
    expect(plain.closed).toBe(1);
    expect(plain.fees).toBeCloseTo(NOTIONAL * STEP16_COST.verifiedTakerFeeRate * 2, 8);
    expect(plain.closedNet).toBeCloseTo(-plain.fees, 8);
    expect(plain.endingEquity).toBeCloseTo(ARENA_STARTING_BALANCE + plain.closedNet, 8);
    expect(plain.modeledExecutionCost).toBe(0);
    const worse = simulateTape({
      tape,
      carried: carriedFrom(tape),
      ...blank,
      entry: "flow-15",
      exit: "fixed-60",
      adjustmentBps: 2,
      funding: [],
      segmentEndMs: start + tape.seconds * 1000,
    });
    expect(worse.fees).toBeCloseTo(plain.fees, 8);
    expect(worse.modeledExecutionCost).toBeGreaterThan(0);
    expect(worse.closedNet).toBeCloseTo(worse.adjustedGross - worse.fees - worse.funding, 6);
    expect(adjustFill(100, "long", "entry", 2)).toBeGreaterThan(100);
    expect(adjustFill(100, "long", "exit", 2)).toBeLessThan(100);
  });

  it("pays funding only when the hold crosses a timestamp", () => {
    const start = 1_700_000_000_000;
    const tape = flatTape(120, 100, start);
    const blank = zeros(tape.seconds);
    blank.signal[10] = 1;
    const events = [{ timeMs: start + 20_000, rate: 0.0001 }];
    const result = simulateTape({
      tape,
      carried: carriedFrom(tape),
      ...blank,
      entry: "flow-15",
      exit: "fixed-60",
      adjustmentBps: 0,
      funding: events,
      segmentEndMs: start + tape.seconds * 1000,
    });
    const openedAt = start + 10 * 1000 + 10;
    const expected = fundingForHold({ side: "long", notional: NOTIONAL, openedAt, closedAt: openedAt + 60_000, events });
    expect(result.funding).toBeCloseTo(expected.paid, 8);
    expect(result.fundingComplete).toBe(true);
    const missing = simulateTape({
      tape,
      carried: carriedFrom(tape),
      ...blank,
      entry: "flow-15",
      exit: "fixed-60",
      adjustmentBps: 0,
      funding: null,
      segmentEndMs: start + tape.seconds * 1000,
    });
    expect(missing.fundingComplete).toBe(false);
  });

  it("exits a fixed hold on time and leaves a boundary cross incomplete", () => {
    const start = Date.UTC(2025, 11, 4);
    const tape = flatTape(200, 100, start);
    const blank = zeros(tape.seconds);
    blank.signal[30] = 1;
    const done = simulateTape({
      tape,
      carried: carriedFrom(tape),
      ...blank,
      entry: "flow-15",
      exit: "fixed-60",
      adjustmentBps: 0,
      funding: [],
      segmentEndMs: start + tape.seconds * 1000,
    });
    expect(done.exitReasons.max_hold).toBe(1);
    expect(done.averageHoldMs).toBe(60_000);
    expect(done.incomplete).toBe(0);
    const cut = simulateTape({
      tape,
      carried: carriedFrom(tape),
      ...blank,
      entry: "flow-15",
      exit: "fixed-60",
      adjustmentBps: 0,
      funding: [],
      segmentEndMs: start + 40_000,
    });
    expect(cut.closed).toBe(0);
    expect(cut.incomplete).toBe(1);
    expect(cut.reservedMarginEnding).toBe(100);
    expect(cut.expectedNetPerClosedTrade).toBeNull();
  });

  it("records mark drawdown and repeats the same result", () => {
    const start = Date.UTC(2025, 11, 5);
    const tape = flatTape(2000, 100, start);
    for (let i = 920; i <= 940; i += 1) {
      tape.open[i] = 90;
      tape.high[i] = 90;
      tape.low[i] = 90;
      tape.close[i] = 90;
      tape.firstPrice[i] = 90;
      tape.lastPrice[i] = 90;
    }
    const blank = zeros(tape.seconds);
    blank.signal[910] = 1;
    const first = simulateTape({
      tape,
      carried: carriedFrom(tape),
      ...blank,
      entry: "momentum-60",
      exit: "fixed-60",
      adjustmentBps: 0,
      feeRate: 0,
      funding: [],
      segmentEndMs: start + tape.seconds * 1000,
    });
    const second = simulateTape({
      tape,
      carried: carriedFrom(tape),
      ...blank,
      entry: "momentum-60",
      exit: "fixed-60",
      adjustmentBps: 0,
      feeRate: 0,
      funding: [],
      segmentEndMs: start + tape.seconds * 1000,
    });
    expect(first.maxMarkDrawdown).toBeGreaterThan(10);
    expect(first.accountProfit).toBe(second.accountProfit);
    expect(first.closedNet).toBe(second.closedNet);
    expect(first.endingEquity).toBeCloseTo(ARENA_STARTING_BALANCE + first.closedNet, 6);
  });

  it("keeps validation, holdout, and the registry closed", () => {
    expect(step16Segment("2025-12-15")).toBe("development");
    expect(step16Segment("2026-07-15")).toBe("validation");
    expect(step16Segment("2026-10-01")).toBe("holdout");
    expect(step16CanEvaluate("2025-12-15", "candidate").allowed).toBe(true);
    expect(step16CanEvaluate("2026-01-15", "candidate").allowed).toBe(false);
    expect(step16CanEvaluate("2026-07-01", "candidate").allowed).toBe(false);
    expect(step16CanEvaluate("2026-09-01", "candidate").allowed).toBe(false);
    expect(step16CanEvaluate("2026-01-01", "crosscheck").allowed).toBe(true);
    expect(step16CanEvaluate("2026-07-01", "crosscheck").allowed).toBe(false);
    expect(untouchedClaim("2025-12-01").untouched).toBe(false);
    expect(PREVIOUSLY_TOUCHED_DATES).toContain("2026-11-29");
    expect(STEP16_SAMPLE_DAYS).toHaveLength(30);
    const configs = buildStrategyRegistry();
    expect(configs.length).toBeLessThanOrEqual(100);
    expect(configs.length).toBe(91);
    expect(new Set(configs.map((config) => config.id)).size).toBe(configs.length);
    const rejected = qualificationReasons({
      entry: "wait",
      accountProfit: 0,
      closedNet: 0,
      closedTrades: 0,
      expectedNetPerClosedTrade: null,
      maxMarkDrawdown: 0,
      averageHoldMs: null,
      maxHoldMs: null,
      fundingComplete: true,
      accountingOk: true,
      datesWithTrades: [],
      blockClosedNet: { A: 0, B: 0, C: 0 },
      maxWinNet: null,
      positiveClosedSum: 0,
      higherCostAccountProfit: 0,
    });
    expect(rejected).toEqual(["대기는 비교 기준이라 수익 후보가 아닙니다."]);
  });

  it("keeps the production judgment hash and the referenced trail gap", () => {
    const judgment = fs.readFileSync(path.join(process.cwd(), "src/lib/rextora/scalpArena/judgment.ts"));
    expect(crypto.createHash("sha256").update(judgment).digest("hex")).toBe(PRODUCTION_JUDGMENT_SHA256);
    const engine = fs.readFileSync(path.join(process.cwd(), "src/lib/rextora/scalpArena/sessionEngine.ts"), "utf8");
    expect(engine).toContain("trailGapPct: 0.35");
    expect(REFERENCE_TRAIL_GAP_PCT).toBe(0.35);
    expect(STEP16_COST.verifiedTakerFeeRate).toBe(0.0005);
  });
});
