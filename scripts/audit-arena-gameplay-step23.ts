/** Offline eligibility audit. No network, persistence, order, tuning or search. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { ARENA_DEFAULT_SYMBOLS, ARENA_STALE_MS } from "../src/lib/rextora/scalpArena/constants";
import { buildFixtureMarkets } from "../src/lib/rextora/scalpArena/fixtures";
import { judgeSymbol } from "../src/lib/rextora/scalpArena/judgment";
import { createArenaSession, enterArena, tickArena } from "../src/lib/rextora/scalpArena/sessionEngine";
import type { ArenaFixture, Side, SymbolMarket } from "../src/lib/rextora/scalpArena/types";
import { buildVirtualMarkets } from "../src/lib/rextora/scalpArena/virtualMarket";
import { hashCanonicalInput, marketFromCanonical, type ResearchDecisionRecord } from "../src/lib/rextora/scalpArenaResearch/parity";

const historyFile = "data/rextora/scalp-arena-research/step12/step12-2026-11-30T11-19-04-923Z/decisions/events-0000.jsonl.gz";
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const engineHash = sha256(readFileSync("src/lib/rextora/scalpArena/judgment.ts"));
const start = Date.UTC(2026, 10, 30, 11, 19, 0);
const historicalBytes = readFileSync(historyFile);
const historical = gunzipSync(historicalBytes).toString("utf8").trim().split("\n")
  .map((line) => JSON.parse(line) as ResearchDecisionRecord);
if (new Set(historical.map((record) => record.decisionId)).size !== historical.length ||
  historical.some((record) => record.judgmentSourceHash !== engineHash ||
    hashCanonicalInput(record.input) !== record.inputHash ||
    record.input.decisionTimestamp !== record.decisionTimestamp)) {
  throw new Error("Saved decision provenance mismatch");
}

type Sample = { market: SymbolMarket; at: number; stream: string; mode: "virtual" | "live_paper"; fee?: number };
function mean(values: number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

function collect(samples: Sample[], cadenceMeaningful: boolean) {
  const entry = { long: 0, short: 0 };
  const observed = { long: 0, short: 0, wait: 0 };
  const gates: Record<string, number> = {};
  const diagnostics: Record<string, number> = {};
  const unavailable: Record<string, number> = {};
  const serverDenials: Record<string, number> = {};
  const byStream: Record<string, { size: number; long: number; short: number }> = {};
  const opportunityIds = new Map<string, { stream: string; direction: Side; firstEligibleAt: number; lastEligibleAt: number; samples: number }>();
  const eligible: Record<Side | "any", Map<string, number[]>> = { long: new Map(), short: new Map(), any: new Map() };
  const scores: number[] = [];
  const increment = (table: Record<string, number>, key: string) => { table[key] = (table[key] ?? 0) + 1; };
  for (const { market, at, stream, mode, fee } of samples) {
    const streamCounts = byStream[stream] ??= { size: 0, long: 0, short: 0 };
    streamCounts.size++;
    const createProbe = () => {
      const session = createArenaSession({ ownerUserId: "step23-offline-probe", mode, now: at, symbols: [market.symbol] });
      if (fee !== undefined) session.fee.rate = fee;
      tickArena(session, at, [market], null);
      return session;
    };
    const probe = createProbe();
    const opportunity = probe.opportunities.find((item) => item.symbol === market.symbol);
    const judgment = judgeSymbol(market, at, probe.fee.rate);
    observed[judgment.direction]++;
    if (judgment.score !== null) scores.push(judgment.score);
    for (const why of new Set(judgment.reasonsMissing)) increment(diagnostics, why);

    const last = market.candles.at(-1);
    const hasTaker = last != null && last.volume > 0;
    const hasRet1 = last != null && (market.candles.at(-2)?.close ?? 0) > 0;
    const hasRet5 = last != null && (market.candles.at(-6)?.close ?? 0) > 0;
    if (!hasTaker) increment(unavailable, "recentCandleTakerVolume");
    if (!hasRet1) increment(unavailable, "oneCandleReturn");
    if (!hasRet5) increment(unavailable, "fiveCandleReturn");
    if (market.depthBidQty == null || market.depthAskQty == null) increment(unavailable, "depth");
    if (market.tradeBuyQty == null || market.tradeSellQty == null || market.tradeBuyQty + market.tradeSellQty <= 0 || market.previousTradeImbalance == null) increment(unavailable, "tradeFlowChange");
    if (!(Number(market.indexPrice) > 0)) increment(unavailable, "index");
    if (market.fundingRate == null) increment(unavailable, "funding");
    if (market.openInterest == null) increment(unavailable, "openInterest");
    if (judgment.blockedReason !== null) {
      if (at - market.receivedAt > ARENA_STALE_MS || judgment.blockedReason.includes("오래")) increment(gates, "stale");
      else if (!market.bookValid) increment(gates, "invalidBook");
      else increment(gates, "invalidPrice");
    } else {
      if (!hasTaker) increment(gates, "missingTaker");
      if (!hasRet1) increment(gates, "missingRet1");
      if (!hasRet5) increment(gates, "missingRet5");
      const spread = (market.ask - market.bid) / ((market.bid + market.ask) / 2) * 10_000;
      if (spread >= 12) increment(gates, "spreadAtLeast12Bps");
      if (judgment.score != null && Math.abs(judgment.score) < 0.45) increment(gates, "absoluteScoreBelow045");
      if (judgment.expectedMoveBps != null && judgment.costBps != null &&
        judgment.expectedMoveBps <= judgment.costBps * 1.15) increment(gates, "moveNotAbove115PercentOfCost");
    }
    for (const side of ["long", "short"] as const) {
      const result = enterArena(side === "long" ? probe : createProbe(), { side, actionId: side, now: at, symbol: market.symbol });
      if (!result.ok) {
        increment(serverDenials, result.message);
        continue;
      }
      entry[side]++;
      streamCounts[side]++;
      if (opportunity?.direction === side) {
        const key = `${stream}|${opportunity.id}`;
        const window = opportunityIds.get(key) ?? { stream, direction: side, firstEligibleAt: at, lastEligibleAt: at, samples: 0 };
        window.firstEligibleAt = Math.min(window.firstEligibleAt, at);
        window.lastEligibleAt = Math.max(window.lastEligibleAt, at);
        window.samples++;
        opportunityIds.set(key, window);
      }
      for (const group of [eligible[side], eligible.any]) {
        const series = group.get(stream) ?? [];
        series.push(at);
        group.set(stream, series);
      }
    }
  }
  const gaps = (group: Map<string, number[]>) => [...group.values()].flatMap((times) => {
    const sorted = [...new Set(times)].sort((a, b) => a - b);
    return sorted.slice(1).map((time, i) => time - sorted[i]!);
  });
  const spacing = (group: Map<string, number[]>) => {
    const pairwise = cadenceMeaningful ? gaps(group) : [];
    return { meanMs: mean(pairwise), intervals: pairwise.length };
  };
  const distinctStarts = new Map<string, number[]>();
  for (const window of opportunityIds.values()) {
    const series = distinctStarts.get(window.stream) ?? [];
    series.push(window.firstEligibleAt);
    distinctStarts.set(window.stream, series);
  }
  return {
    size: samples.length, uniqueStreams: new Set(samples.map((sample) => sample.stream)).size,
    fromUtc: new Date(Math.min(...samples.map((sample) => sample.at))).toISOString(),
    throughUtc: new Date(Math.max(...samples.map((sample) => sample.at))).toISOString(),
    entry, eligibleFrequency: { long: entry.long / samples.length, short: entry.short / samples.length },
    observed, byStream, directionDenialCounts: serverDenials, hardGateCountsNonExclusive: gates,
    diagnosticsNonExclusive: diagnostics, unavailable,
    scores: { numeric: scores.length, min: scores.length ? Math.min(...scores) : null,
      max: scores.length ? Math.max(...scores) : null, meanAbs: mean(scores.map(Math.abs)) },
    intervalWithinSeries: { any: spacing(eligible.any), long: spacing(eligible.long), short: spacing(eligible.short) },
    distinctEngineOpportunities: { count: opportunityIds.size, intervalWithinSeries: spacing(distinctStarts),
      opportunities: Object.fromEntries(opportunityIds) },
  };
}

const practice: Sample[] = [1, 23].flatMap((seed) => Array.from({ length: 600 }, (_, i) => start + i * 1_000)
  .flatMap((at) => buildVirtualMarkets([...ARENA_DEFAULT_SYMBOLS], at, seed)
    .map((market): Sample => ({ at, market, stream: `${seed}:${market.symbol}`, mode: "virtual" }))));
const fixtureNames: ArenaFixture[] = ["long", "short", "take_profit", "stop", "breakeven", "breakeven_exit", "trail", "trail_arm", "trail_exit", "short_arm", "short_be_exit", "short_trail_exit", "overlap"];
const fixtureSamples: Sample[] = fixtureNames.map((name) => ({
  at: start, market: buildFixtureMarkets(name, ["BTCUSDT"], start)[0]!, stream: name, mode: "virtual",
}));
const records: Sample[] = historical.map(({ input, decisionTimestamp: at }) => ({
  at, market: marketFromCanonical(input), stream: input.symbol, mode: "live_paper", fee: input.feeRate,
}));
const outputDifferences = historical.filter(({ input, output, decisionTimestamp }) => {
  const observed = judgeSymbol(marketFromCanonical(input), decisionTimestamp, input.feeRate);
  return output.direction !== observed.direction || output.score !== observed.score || output.blockedReason !== observed.blockedReason;
}).length;
console.log(JSON.stringify({
  engineHash, historyFile, historicalArchiveSha256: sha256(historicalBytes), historicalOutputDifferences: outputDifferences,
  practice: collect(practice, true),
  fixtures: collect(fixtureSamples, false),
  eligibleFixtures: fixtureSamples.flatMap(({ market, at, stream }) => {
    const session = createArenaSession({ ownerUserId: "step23-fixture-probe", mode: "virtual", now: at, symbols: [market.symbol] });
    const { direction } = judgeSymbol(market, at, session.fee.rate);
    return direction === "wait" ? [] : [{ scenario: stream, direction }];
  }),
  history: collect(records, true),
}, null, 2));
