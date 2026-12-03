/** Bounded offline diagnostics — no exchange I/O, saved account data, or research datasets. */
import { ARENA_DEFAULT_SYMBOLS } from "../src/lib/rextora/scalpArena/constants";
import { judgeSymbol } from "../src/lib/rextora/scalpArena/judgment";
import { ARENA_SCENARIO_LABELS, newPracticeContext } from "../src/lib/rextora/scalpArena/practice";
import { assessArenaEntry, createArenaSession } from "../src/lib/rextora/scalpArena/sessionEngine";
import type { ArenaGameplayMode, ArenaSyntheticScenario } from "../src/lib/rextora/scalpArena/types";
import { arenaSyntheticRegime, buildScenarioMarkets, buildVirtualMarkets } from "../src/lib/rextora/scalpArena/virtualMarket";

const now = Date.UTC(2026, 10, 30, 11, 19);
const symbols = [...ARENA_DEFAULT_SYMBOLS];
const seeds = [1, 23];
const steps = 600;
const modes = ["free_manual", "condition_based"] as const;
const scenarios = Object.keys(ARENA_SCENARIO_LABELS) as ArenaSyntheticScenario[];
const avg = (xs: number[]) => xs.reduce((sum, x) => sum + x, 0) / xs.length;
const stdev = (xs: number[]) => {
  const mean = avg(xs);
  return Math.sqrt(avg(xs.map((x) => (x - mean) ** 2)));
};
const distribution = (xs: number[]) => {
  const sorted = [...xs].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.floor((sorted.length - 1) * q)];
  return { min: at(0), median: at(.5), p95: at(.95), max: at(1), mean: avg(sorted) };
};

function audit(scenario: ArenaSyntheticScenario | "original") {
  const counts = () => ({ available: { long: 0, short: 0, both: 0, neither: 0 }, denies: { technical: 0, account: 0, position: 0, session: 0, observation: 0 }, reasons: {} as Record<string, number> });
  const output: Record<ArenaGameplayMode, ReturnType<typeof counts>> = { free_manual: counts(), condition_based: counts() };
  const observed = { long: 0, short: 0, wait: 0 };
  const hardGateDiagnostics = { scoreBelowThreshold: 0, moveNotAbove115PercentOfCost: 0, spreadAtLeast12Bps: 0 };
  const validity = { bookFailures: 0, badCandleSnapshots: 0, invalidNumericSnapshots: 0, unavailableEconomicFields: 0 };
  const scores: number[] = [], spreads: number[] = [], flow: number[] = [], depth: number[] = [], volumes: number[] = [];
  const prices = new Map<string, number[]>();
  const distinct = new Set<string>();
  const regimes: Record<string, number> = {};
  const jumps: number[] = [];
  const invalid = (n: number | null | undefined) => typeof n !== "number" || !Number.isFinite(n);
  for (const seed of seeds) {
    for (let i = 0; i < steps; i++) {
      const t = now + i * 1000;
      const markets = scenario === "original" ? buildVirtualMarkets(symbols, t, seed)
        : buildScenarioMarkets(symbols, t, seed, scenario, now);
      const regime = scenario === "original" ? "original" : arenaSyntheticRegime(scenario, i);
      regimes[regime] = (regimes[regime] ?? 0) + markets.length;
      for (const market of markets) {
        const series = `${seed}:${market.symbol}`;
        const points = prices.get(series) ?? [];
        if (scenario !== "original" && i > 0 && arenaSyntheticRegime(scenario, i - 1) !== regime) {
          jumps.push(Math.abs(market.last / points.at(-1)! - 1) * 10_000);
        }
        points.push(market.last);
        prices.set(series, points);
        const spread = (market.ask - market.bid) / ((market.bid + market.ask) / 2) * 10_000;
        spreads.push(spread);
        flow.push(market.tradeBuyQty! / (market.tradeBuyQty! + market.tradeSellQty!));
        depth.push((market.depthBidQty! - market.depthAskQty!) / (market.depthBidQty! + market.depthAskQty!));
        volumes.push(market.candles.at(-1)!.volume);
        if (!market.bookValid || !(market.ask > market.bid && market.bid > 0)) validity.bookFailures++;
        if (market.candles.some((c, n, bars) =>
          ![c.time, c.open, c.high, c.low, c.close, c.volume, c.takerBuy].every(Number.isFinite)
          || c.time > t || (n > 0 && c.time - bars[n - 1]!.time !== 60_000)
          || c.low <= 0 || c.low > Math.min(c.open, c.close) || c.high < Math.max(c.open, c.close)
          || c.takerBuy < 0 || c.takerBuy > c.volume)) validity.badCandleSnapshots++;
        if ([market.last, market.bidQty, market.askQty, market.depthBidQty, market.depthAskQty, market.tradeBuyQty, market.tradeSellQty].some(invalid)) validity.invalidNumericSnapshots++;
        if (market.fundingRate == null || market.openInterest == null || market.indexPrice == null) validity.unavailableEconomicFields++;
        const session = createArenaSession({ ownerUserId: "step24-audit", mode: "virtual", now: t, symbols: [market.symbol] });
        session.markets[market.symbol] = market;
        const judge = judgeSymbol(market, t, session.fee.rate);
        observed[judge.direction]++;
        if (judge.score !== null) {
          scores.push(judge.score);
          if (Math.abs(judge.score) < .45) hardGateDiagnostics.scoreBelowThreshold++;
        }
        if (judge.expectedMoveBps !== null && judge.costBps !== null && judge.expectedMoveBps <= 1.15 * judge.costBps) hardGateDiagnostics.moveNotAbove115PercentOfCost++;
        if (spread >= 12) hardGateDiagnostics.spreadAtLeast12Bps++;
        for (const mode of modes) {
          session.practice = newPracticeContext("virtual", mode, scenario === "original" ? undefined : scenario);
          const result = output[mode];
          let available = 0;
          for (const side of ["long", "short"] as const) {
            const decision = assessArenaEntry(session, { side, now: t });
            if (decision.ok) {
              result.available[side]++;
              available++;
              if (mode === "condition_based") distinct.add(`${series}:${side}:${market.candles.at(-1)?.time}`);
            } else {
              result.denies[decision.category]++;
              result.reasons[decision.message] = (result.reasons[decision.message] ?? 0) + 1;
            }
          }
          if (available === 2) result.available.both++;
          if (available === 0) result.available.neither++;
        }
      }
    }
  }
  const samples = symbols.length * seeds.length * steps;
  const seriesStats = [...prices.values()].map((points) => {
    const returns = points.slice(1).map((price, i) => (price / points[i]! - 1) * 10_000);
    return { totalReturnBps: (points.at(-1)! / points[0]! - 1) * 10_000, realizedVolatilityBpsPerSecond: stdev(returns),
      maxTickMoveBps: Math.max(...returns.map(Math.abs)) };
  });
  return {
    samples, observation: { ...observed, minScore: Math.min(...scores), maxScore: Math.max(...scores), meanAbsoluteScore: avg(scores.map(Math.abs)), distinctConditionOpportunities: distinct.size },
    gameplay: output, hardGateDiagnostics, validity, regimes,
    market: {
      returnBps: distribution(seriesStats.map((item) => item.totalReturnBps)),
      realizedVolatilityBpsPerSecond: distribution(seriesStats.map((item) => item.realizedVolatilityBpsPerSecond)),
      maxTickMoveBps: Math.max(...seriesStats.map((item) => item.maxTickMoveBps)),
      regimeBoundarySamples: jumps.length, maxRegimeBoundaryMoveBps: jumps.length ? Math.max(...jumps) : null,
      spreadBps: distribution(spreads), aggressiveBuyFraction: distribution(flow),
      depthImbalance: distribution(depth), incompleteOrFinishedMinuteVolume: distribution(volumes),
    },
  };
}

const old = audit("original");
const next = Object.fromEntries(scenarios.map((name) => [name, audit(name)]));
console.log(JSON.stringify({ startUtc: new Date(now).toISOString(), symbols, seeds, steps, old, next }, null, 2));
