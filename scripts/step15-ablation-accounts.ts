import { ARENA_ASSUMED_TAKER_FEE } from "../src/lib/rextora/scalpArena/constants";
import { buildObservations, loadAggTrades, loadCandles, readBooks, readZipText } from "../src/lib/rextora/scalpArenaResearch/step15Day";
import { scoreFromParts, type AblationFeature } from "../src/lib/rextora/scalpArenaResearch/step15Features";
import { previousUtcDay } from "../src/lib/rextora/scalpArenaResearch/step15Dataset";
import { parseFundingCsv } from "../src/lib/rextora/scalpArenaResearch/step15Funding";
import { simulateEntries, type EntrySignal } from "../src/lib/rextora/scalpArenaResearch/step15Simulate";
import type { Observation } from "../src/lib/rextora/scalpArenaResearch/step15Day";

const days = [
  ["BTCUSDT", "2025-12-01"],
  ["ETHUSDT", "2025-12-01"],
  ["SOLUSDT", "2025-12-01"],
  ["BNBUSDT", "2025-12-01"],
  ["BTCUSDT", "2026-01-01"],
  ["ETHUSDT", "2026-01-01"],
  ["SOLUSDT", "2026-01-01"],
  ["BNBUSDT", "2026-01-01"],
] as const;
const omits: Array<AblationFeature | "none"> = ["none", "book", "taker", "ret1", "ret5", "vwap"];

function signals(rows: Observation[], omit: AblationFeature | "none"): EntrySignal[] {
  const out: EntrySignal[] = [];
  for (const row of rows) {
    if (row.blocked) continue;
    const scored = omit === "none"
      ? { eligible: row.eligible, direction: row.direction }
      : scoreFromParts({
        pressure: row.pressure,
        taker: row.taker,
        ret1: row.ret1,
        ret5: row.ret5,
        vwapGap: row.vwapGap,
        spreadBps: row.spreadBps,
        flowNow: row.flowNow,
        flowPrev: row.flowPrev,
        volatility: row.volatility,
        topImbalance: null,
        micropriceGap: null,
        depthNotional: row.depthNotional,
      }, omit);
    if (!scored.eligible || scored.direction === "wait") continue;
    out.push({ t: row.t, side: scored.direction, bid: row.bid, ask: row.ask, bidQty: row.bidQty, askQty: row.askQty, condition: row.condition });
  }
  return out;
}

const totals: Record<string, { account: number; closed: number; trades: number; combined: number }> = {};
for (const omit of omits) totals[omit] = { account: 0, closed: 0, trades: 0, combined: 0 };

for (const [symbol, day] of days) {
  const [year, month, date] = day.split("-").map(Number);
  const start = Date.UTC(year ?? 0, (month ?? 1) - 1, date ?? 1);
  const end = start + 86_400_000;
  const root = `data/rextora/scalp-arena-research/step15/raw/${symbol}/${day}`;
  const trades = await loadAggTrades(`${root}/${symbol}-aggTrades-${day}.zip`);
  const warmup = (await loadCandles(`${root}/${symbol}-1m-${previousUtcDay(day)}.zip`, start)).slice(-20);
  const built = await buildObservations({
    books: readBooks(`${root}/${symbol}.csv.gz`, symbol),
    trades: trades.trades,
    warmup,
    start,
    end,
    symbol,
    fundingRate: null,
  });
  const fundingPath = `data/rextora/scalp-arena-research/step15/funding/${symbol}/${symbol}-fundingRate-${day.slice(0, 7)}.zip`;
  const funding = parseFundingCsv(await readZipText(fundingPath));
  for (const omit of omits) {
    const entries = signals(built.rows, omit);
    const account = simulateEntries({ tape: built.native, signals: entries, segmentEnd: end, exit: "protection", fundingEvents: funding, requireDepth: false });
    const combined = simulateEntries({
      tape: built.native,
      signals: entries,
      segmentEnd: end,
      exit: "protection",
      fundingEvents: funding,
      requireDepth: false,
      delayMs: 500,
      feeRate: ARENA_ASSUMED_TAKER_FEE * 2,
      extraSlippageBps: 2,
    });
    const row = totals[omit];
    if (!row) continue;
    row.account += account.endingEquity - account.startingEquity;
    row.closed += account.closedNet;
    row.trades += account.trades.length;
    row.combined += combined.endingEquity - combined.startingEquity;
  }
  console.error(`ablation ${symbol} ${day}`);
}
console.log(JSON.stringify(totals, null, 2));
