import { publicGet } from "../binance/binanceHttpClient";
import type { BinanceExchangeSymbol, BinanceTicker24hr } from "../binance/binanceTypes";
import {
  buildFallbackInstrumentMeta,
  KNOWN_ASSET_NAMES,
  normalizeCanonicalSymbol,
  resolveMarketType,
  type ExchangeInstrument,
  type ExchangeMarketType,
  type Ticker24hSnapshot,
} from "./instrumentMetadata";

export {
  buildFallbackInstrumentMeta,
  normalizeCanonicalSymbol,
  type ExchangeInstrument,
  type ExchangeMarketType,
  type Ticker24hSnapshot,
};

type RawExchangeSymbol = BinanceExchangeSymbol & {
  baseAsset?: string;
};

type RawTicker24hr = BinanceTicker24hr & {
  priceChange?: string;
};

const CATALOG_TTL_MS = 5 * 60_000;
const TICKER_TTL_MS = 8_000;

let catalogCache: { fetchedAt: number; list: ExchangeInstrument[]; bySymbol: Map<string, ExchangeInstrument> } | null = null;
let catalogInflight: Promise<{ list: ExchangeInstrument[]; bySymbol: Map<string, ExchangeInstrument> }> | null = null;

let tickersCache: { fetchedAt: number; bySymbol: Map<string, Ticker24hSnapshot> } | null = null;
let tickersInflight: Promise<Map<string, Ticker24hSnapshot>> | null = null;

function resolveBaseAsset(raw: RawExchangeSymbol): string {
  const explicit = raw.baseAsset?.trim().toUpperCase();
  if (explicit) return explicit;
  const sym = raw.symbol.toUpperCase();
  const quote = raw.quoteAsset.toUpperCase();
  if (quote && sym.endsWith(quote) && sym.length > quote.length) {
    return sym.slice(0, sym.length - quote.length);
  }
  return sym;
}

function parseTickSize(raw: RawExchangeSymbol): number | null {
  const filter = raw.filters?.find((f) => f.filterType === "PRICE_FILTER");
  const parsed = Number(filter?.tickSize);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export async function getExchangeCatalog(force = false): Promise<{
  list: ExchangeInstrument[];
  bySymbol: Map<string, ExchangeInstrument>;
  fromCache: boolean;
}> {
  const now = Date.now();
  if (!force && catalogCache && now - catalogCache.fetchedAt < CATALOG_TTL_MS) {
    return { list: catalogCache.list, bySymbol: catalogCache.bySymbol, fromCache: true };
  }

  if (!catalogInflight) {
    catalogInflight = publicGet<{ symbols?: RawExchangeSymbol[] }>("/fapi/v1/exchangeInfo")
      .then((info) => {
        const list: ExchangeInstrument[] = [];
        const bySymbol = new Map<string, ExchangeInstrument>();
        for (const row of info.symbols ?? []) {
          const symbol = (row.symbol ?? "").trim().toUpperCase();
          if (!symbol || row.contractType !== "PERPETUAL") continue;
          const baseAsset = resolveBaseAsset(row);
          const quoteAsset = (row.quoteAsset ?? "USDT").trim().toUpperCase();
          const { marketType, marketLabel } = resolveMarketType(quoteAsset);
          const instrument: ExchangeInstrument = {
            symbol,
            baseAsset,
            quoteAsset,
            marketType,
            marketLabel,
            status: row.status ?? "UNKNOWN",
            available: row.status === "TRADING",
            pricePrecision: Number.isSafeInteger(row.pricePrecision)
              ? Math.max(0, Math.min(8, row.pricePrecision))
              : 2,
            tickSize: parseTickSize(row),
            displayName: KNOWN_ASSET_NAMES[baseAsset] ?? `${baseAsset}/${quoteAsset}`,
          };
          bySymbol.set(symbol, instrument);
          if (instrument.available) list.push(instrument);
        }
        list.sort((a, b) => a.symbol.localeCompare(b.symbol));
        catalogCache = { fetchedAt: Date.now(), list, bySymbol };
        return { list, bySymbol };
      })
      .finally(() => {
        catalogInflight = null;
      });
  }

  try {
    const result = await catalogInflight;
    return { ...result, fromCache: false };
  } catch (error) {
    if (catalogCache) {
      return { list: catalogCache.list, bySymbol: catalogCache.bySymbol, fromCache: true };
    }
    throw error;
  }
}

export async function searchExchangeCatalog(
  query: string,
  limit = 40,
): Promise<{
  instruments: ExchangeInstrument[];
  totalAvailable: number;
  source: "binance-futures" | "unavailable";
  error?: string;
}> {
  const clampedLimit = Math.max(1, Math.min(100, limit));
  try {
    const { list } = await getExchangeCatalog();
    const q = query.trim().toUpperCase();
    const filtered = !q
      ? list
      : list.filter(
          (item) =>
            item.symbol.includes(q) ||
            item.baseAsset.includes(q) ||
            item.quoteAsset.includes(q) ||
            item.displayName.toUpperCase().includes(q),
        );
    // Exact prefix matches first so searching "BTC" lists BTCUSDT, BTCUSDC before others
    const sorted = !q
      ? filtered
      : [...filtered].sort((a, b) => {
          const aExact = a.baseAsset === q || a.symbol === q ? 0 : a.symbol.startsWith(q) ? 1 : 2;
          const bExact = b.baseAsset === q || b.symbol === q ? 0 : b.symbol.startsWith(q) ? 1 : 2;
          if (aExact !== bExact) return aExact - bExact;
          return a.symbol.localeCompare(b.symbol);
        });
    return {
      instruments: sorted.slice(0, clampedLimit),
      totalAvailable: list.length,
      source: "binance-futures",
    };
  } catch (error) {
    return {
      instruments: [],
      totalAvailable: 0,
      source: "unavailable",
      error: error instanceof Error ? error.message : "exchange catalog unavailable",
    };
  }
}

export async function fetch24hTickers(
  symbols?: string[],
): Promise<{
  tickers: Record<string, Ticker24hSnapshot>;
  observedAt: number;
  source: "binance-futures" | "unavailable";
  error?: string;
}> {
  const now = Date.now();
  let map: Map<string, Ticker24hSnapshot> | null = null;

  if (tickersCache && now - tickersCache.fetchedAt < TICKER_TTL_MS) {
    map = tickersCache.bySymbol;
  } else {
    if (!tickersInflight) {
      tickersInflight = publicGet<RawTicker24hr[]>("/fapi/v1/ticker/24hr")
        .then((rows) => {
          const next = new Map<string, Ticker24hSnapshot>();
          const observedAt = Date.now();
          for (const row of rows ?? []) {
            const symbol = (row.symbol ?? "").trim().toUpperCase();
            const lastPrice = Number(row.lastPrice);
            const priceChange = Number(row.priceChange ?? 0);
            const priceChangePercent = Number(row.priceChangePercent);
            const quoteVolume = Number(row.quoteVolume ?? 0);
            if (!symbol || !Number.isFinite(lastPrice) || lastPrice <= 0) continue;
            next.set(symbol, {
              symbol,
              lastPrice,
              priceChange: Number.isFinite(priceChange) ? priceChange : 0,
              priceChangePercent: Number.isFinite(priceChangePercent) ? priceChangePercent : 0,
              quoteVolume: Number.isFinite(quoteVolume) ? quoteVolume : 0,
              observedAt,
            });
          }
          tickersCache = { fetchedAt: observedAt, bySymbol: next };
          return next;
        })
        .finally(() => {
          tickersInflight = null;
        });
    }

    try {
      map = await tickersInflight;
    } catch (error) {
      if (tickersCache) {
        map = tickersCache.bySymbol;
      } else {
        return {
          tickers: {},
          observedAt: now,
          source: "unavailable",
          error: error instanceof Error ? error.message : "24h ticker unavailable",
        };
      }
    }
  }

  const wanted = symbols?.map(normalizeCanonicalSymbol).filter(Boolean) ?? [];
  const tickers: Record<string, Ticker24hSnapshot> = {};
  if (wanted.length > 0) {
    for (const sym of wanted) {
      const snap = map.get(sym);
      if (snap) tickers[sym] = snap;
    }
  } else {
    for (const [sym, snap] of map.entries()) {
      tickers[sym] = snap;
    }
  }

  return {
    tickers,
    observedAt: tickersCache?.fetchedAt ?? now,
    source: "binance-futures",
  };
}

export function __resetExchangeCatalogCacheForTests(): void {
  catalogCache = null;
  catalogInflight = null;
  tickersCache = null;
  tickersInflight = null;
}
