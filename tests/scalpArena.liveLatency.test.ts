import { afterAll, expect, test } from "vitest";
import { ARENA_DEFAULT_SYMBOLS } from "../src/lib/rextora/scalpArena/constants";
import {
  __resetArenaMarketHubForTests,
  arenaMarketHubDebug,
  ensureArenaMarketSockets,
  readArenaLiveMarkets,
  snapshotArenaMarkets,
} from "../src/lib/rextora/scalpArena/marketHub";
import type { SymbolMarket } from "../src/lib/rextora/scalpArena/types";

const measure = process.env.ARENA_MEASURE_LIVE === "1";
const eightSymbols = [...ARENA_DEFAULT_SYMBOLS, "LINKUSDT", "DOGEUSDT", "ADAUSDT"];

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

async function waitForBooks(symbols: string[], timeoutMs: number): Promise<{
  elapsedMs: number;
  markets: SymbolMarket[];
  error: string | null;
}> {
  const started = Date.now();
  let error: string | null = null;
  while (Date.now() - started < timeoutMs) {
    const live = await readArenaLiveMarkets(symbols);
    error = live.error;
    const markets = snapshotArenaMarkets(symbols, Date.now());
    if (markets.length === symbols.length && markets.every((market) => market.bid > 0 && market.ask > market.bid)) {
      return { elapsedMs: Date.now() - started, markets, error };
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return { elapsedMs: Date.now() - started, markets: snapshotArenaMarkets(symbols, Date.now()), error };
}

async function sampleAges(symbols: string[], durationMs: number): Promise<number[]> {
  const ages: number[] = [];
  const until = Date.now() + durationMs;
  while (Date.now() < until) {
    for (const market of snapshotArenaMarkets(symbols, Date.now())) {
      if (market.eventAgeMs != null) ages.push(market.eventAgeMs);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return ages;
}

afterAll(() => {
  __resetArenaMarketHubForTests();
});

test.skipIf(!measure)("public websocket latency for five and eight symbols", async () => {
  __resetArenaMarketHubForTests();
  const five = [...ARENA_DEFAULT_SYMBOLS];
  const first = await waitForBooks(five, 20_000);
  const fiveAges = await sampleAges(five, 3_000);
  const beforeReconnect = arenaMarketHubDebug();
  ensureArenaMarketSockets([]);
  const reconnected = await waitForBooks(five, 20_000);
  const afterReconnect = arenaMarketHubDebug();
  __resetArenaMarketHubForTests();
  const eight = await waitForBooks(eightSymbols, 25_000);
  const eightAges = await sampleAges(eightSymbols, 3_000);
  const eightDebug = arenaMarketHubDebug();
  const report = {
    five: {
      symbols: first.markets.map((market) => ({
        symbol: market.symbol,
        bid: market.bid,
        ask: market.ask,
        eventAgeMs: market.eventAgeMs,
        source: market.source,
      })),
      timeToAllBooksMs: first.elapsedMs,
      error: first.error,
      ageMedianMs: median(fiveAges),
      ageMaxMs: fiveAges.length ? Math.max(...fiveAges) : null,
      samples: fiveAges.length,
    },
    reconnect: {
      openedPublicBefore: beforeReconnect.openedPublic,
      openedPublicAfter: afterReconnect.openedPublic,
      booksAfter: reconnected.markets.length,
      error: reconnected.error,
    },
    eight: {
      requested: eightSymbols,
      received: eight.markets.map((market) => market.symbol),
      timeToAllBooksMs: eight.elapsedMs,
      error: eight.error,
      ageMedianMs: median(eightAges),
      ageMaxMs: eightAges.length ? Math.max(...eightAges) : null,
      samples: eightAges.length,
    },
    events: eightDebug,
  };
  console.log(`ARENA_LIVE_LATENCY ${JSON.stringify(report)}`);
  expect(first.markets.length).toBe(5);
  expect(first.markets.every((market) => market.source === "binance-public")).toBe(true);
  expect(afterReconnect.openedPublic).toBeGreaterThan(beforeReconnect.openedPublic);
  expect(reconnected.markets.length).toBe(5);
  expect(eight.markets.length).toBe(8);
}, 90_000);
