import fs from "node:fs";
import path from "node:path";
import { getConfig } from "./config";
import { FUTURES_SYMBOLS, marketCoinsSeed } from "./seedData";
import type { MarketCoin } from "./types";
import { getAllMarketTickers, getAllPremiumIndexes } from "./binance/binanceReadOnlyService";
import { computeCoinMetrics, detectCoinStateFromMetrics } from "./marketMetrics";
import { isPathInsideProductionRextoraStore } from "./storage/testStoreGuard";
import { rextoraDataRoot } from "./storage/runtimePaths";

export type MarketDataSource = "real" | "mock" | "stale";

export interface MarketDataSnapshot {
  coins: MarketCoin[];
  source: MarketDataSource;
  updatedAt: number;
  symbolCount: number;
}

let snapshot: MarketDataSnapshot = {
  coins: marketCoinsSeed,
  source: "mock",
  updatedAt: 0,
  symbolCount: marketCoinsSeed.length
};

let refreshPromise: Promise<MarketDataSnapshot> | null = null;

function isStale(updatedAt: number): boolean {
  return Date.now() - updatedAt > getConfig().market.staleAfterMs;
}

function buildMockCoins(): MarketCoin[] {
  return marketCoinsSeed.map((coin) => ({ ...coin, serviceState: "mock" as const }));
}

function pickSymbols(allSymbols: string[]): string[] {
  const config = getConfig();
  const preferred = FUTURES_SYMBOLS.filter((s) => allSymbols.includes(s));
  return preferred.slice(0, config.market.maxWatchedSymbols);
}

async function doRefresh(): Promise<MarketDataSnapshot> {
  const [tickers, premiums] = await Promise.all([getAllMarketTickers(), getAllPremiumIndexes()]);
  if (!tickers.ok || !tickers.data) {
    snapshot = {
      coins: buildMockCoins(),
      source: "mock",
      updatedAt: Date.now(),
      symbolCount: buildMockCoins().length
    };
    return snapshot;
  }

  const premiumMap = new Map((premiums.data ?? []).map((p) => [p.symbol, p]));
  const usdtSymbols = tickers.data.filter((t) => t.symbol.endsWith("USDT"));
  const watched = pickSymbols(usdtSymbols.map((t) => t.symbol));
  const coins: MarketCoin[] = [];

  for (const symbol of watched) {
    const ticker = usdtSymbols.find((t) => t.symbol === symbol);
    if (!ticker) continue;
    const funding = premiumMap.get(symbol);
    const metrics = computeCoinMetrics(ticker, funding);
    coins.push({
      symbol,
      price: metrics.price,
      change24hPct: metrics.change24hPct,
      volumeChangePct: metrics.volumeChangePct,
      volatility: metrics.volatility,
      spread: metrics.spreadPct,
      fundingFee: metrics.fundingRate,
      quoteVolume: metrics.quoteVolume,
      state: detectCoinStateFromMetrics(metrics),
      aiScore: metrics.aiScore,
      directionHint: metrics.change24hPct >= 0 ? "롱" : "숏",
      serviceState: "read-only"
    });
  }

  const hasSufficientRealUniverse =
    coins.length >= getConfig().market.minWatchedSymbols;
  const publishedCoins = hasSufficientRealUniverse ? coins : buildMockCoins();
  snapshot = {
    coins: publishedCoins,
    source: hasSufficientRealUniverse ? "real" : "mock",
    updatedAt: Date.now(),
    symbolCount: publishedCoins.length
  };
  return snapshot;
}

export async function refreshMarketData(options?: { force?: boolean }): Promise<MarketDataSnapshot> {
  const config = getConfig();
  const cacheFresh = snapshot.updatedAt > 0 && Date.now() - snapshot.updatedAt < config.market.cacheTtlMs;

  if (!options?.force && cacheFresh) {
    return snapshot;
  }

  if (refreshPromise) {
    return refreshPromise;
  }

  refreshPromise = doRefresh().finally(() => {
    refreshPromise = null;
  });
  return refreshPromise;
}

export function getMarketSnapshot(): MarketDataSnapshot {
  if (snapshot.updatedAt === 0 || isStale(snapshot.updatedAt)) {
    return { ...snapshot, source: snapshot.source === "real" ? "stale" : snapshot.source };
  }
  return snapshot;
}

export function getMarketSnapshotAgeMs(): number {
  if (snapshot.updatedAt === 0) return Number.POSITIVE_INFINITY;
  return Date.now() - snapshot.updatedAt;
}

export function getStoredMarketCoins(): MarketCoin[] {
  return getMarketSnapshot().coins;
}

export function getMarketDataSource(): MarketDataSource {
  return getMarketSnapshot().source;
}

export function isMarketDataStale(): boolean {
  return getMarketDataSource() === "stale" || isStale(snapshot.updatedAt);
}

export function getMarketDataSnapshot(): MarketDataSnapshot & { stale: boolean } {
  const snap = getMarketSnapshot();
  return { ...snap, stale: isMarketDataStale() };
}

export type PaperMarkPriceProvenance =
  | "real_market_snapshot"
  | "isolated_price_fixture"
  | "unavailable";

const ISOLATED_MARKET_PRICE_FIXTURE_KIND = "isolated-market-price-fixture-v1";

function positiveCoinPrices(coins: readonly MarketCoin[]): Map<string, number> {
  return new Map(coins.flatMap((coin) =>
    typeof coin.price === "number" && Number.isFinite(coin.price) && coin.price > 0
      ? [[coin.symbol, coin.price] as const]
      : [],
  ));
}

/** Current marks that are safe to use for Paper PnL: real, fresh, positive per-symbol prices only. */
export function getFreshMarketPrices(): Map<string, number> {
  const market = getMarketDataSnapshot();
  if (market.source !== "real" || market.stale) return new Map();
  return positiveCoinPrices(market.coins);
}

function isolatedMarketPriceFixtureFile(): string | null {
  const root = rextoraDataRoot();
  if (!root || isPathInsideProductionRextoraStore(root)) return null;
  const file = path.resolve(root, "isolated-market-price-fixture.json");
  if (isPathInsideProductionRextoraStore(file)) return null;
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  if (!file.startsWith(prefix)) return null;
  return file;
}

function readIsolatedMarketPriceFixture(): Map<string, number> | null {
  const file = isolatedMarketPriceFixtureFile();
  if (!file || !fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as {
      kind?: unknown;
      symbols?: unknown;
    };
    if (parsed.kind !== ISOLATED_MARKET_PRICE_FIXTURE_KIND || !Array.isArray(parsed.symbols)) return null;
    const prices = new Map<string, number>();
    for (const row of parsed.symbols) {
      if (!row || typeof row !== "object") return null;
      const symbol = (row as { symbol?: unknown }).symbol;
      const price = (row as { price?: unknown }).price;
      if (typeof symbol !== "string" || !/^[A-Z0-9]{5,20}$/.test(symbol)) return null;
      if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) return null;
      if (prices.has(symbol)) return null;
      prices.set(symbol, price);
    }
    return prices.size > 0 ? prices : null;
  } catch {
    return null;
  }
}

/**
 * Paper mark check. A real fresh snapshot wins. An isolated fixture is a
 * labeled software input, never a live exchange print, and never an execution price.
 */
export function readPaperMarkPrices(): {
  provenance: PaperMarkPriceProvenance;
  prices: Map<string, number>;
} {
  const live = getFreshMarketPrices();
  if (live.size > 0) return { provenance: "real_market_snapshot", prices: live };
  const fixture = readIsolatedMarketPriceFixture();
  if (fixture) return { provenance: "isolated_price_fixture", prices: fixture };
  return { provenance: "unavailable", prices: new Map() };
}

export function getMarketStaleBlockReason(): string | null {
  const market = getMarketDataSnapshot();
  if (!market.stale) return null;
  const ageMs = getMarketSnapshotAgeMs();
  const ageLabel = Number.isFinite(ageMs) ? `${Math.round(ageMs / 1000)}초` : "알 수 없음";
  return `시장 데이터가 ${ageLabel} 지연 상태입니다. 시장 감시 새로고침을 실행하세요.`;
}
