"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CandlePoint } from "@/src/lib/rextora/charts/types";
import type { OhlcvCandle } from "@/src/lib/rextora/data/ohlcvTypes";
import {
  fetchJsonCached,
  invalidateUserJsonCache,
  readJsonCacheSnapshot,
} from "@/src/lib/rextora/client/requestCache";
import {
  applyLiveKlineToCandles,
  applyLiveTradeToCandles,
} from "@/src/lib/rextora/market/liveCandleUpdater";
import type { ExchangeInstrument, Ticker24hSnapshot } from "@/src/lib/rextora/market/instrumentMetadata";

export type QuoteSnapshot = {
  points: CandlePoint[] | null;
  fetchedAt: number;
  stale: boolean;
  error?: string | null;
};
export type QuotesMap = Record<string, QuoteSnapshot>;

export type LiveStreamStatus = "connecting" | "live" | "reconnecting" | "stale" | "error";

type CandleResponse = {
  data?: {
    source?: string;
    symbol?: string;
    interval?: string;
    candles?: OhlcvCandle[];
  };
};

type StreamTick = {
  symbol: string;
  price: number;
  quantity: number;
  eventTime: number;
  receivedAt: number;
  high?: number;
  low?: number;
};

type StreamKline = {
  symbol: string;
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  eventTime: number | null;
  receivedAt: number;
};

function candleUrl(canonicalSymbol: string, interval: string): string {
  return `/api/rextora/charts/candles?symbol=${encodeURIComponent(canonicalSymbol)}&interval=${encodeURIComponent(interval)}&limit=120&strict=1`;
}

function parseCandleResponse(
  payload: CandleResponse,
  canonicalSymbol: string,
  interval: string,
): CandlePoint[] | null {
  const { data } = payload;
  if (
    data?.source !== "binance" ||
    data.symbol !== canonicalSymbol ||
    data.interval !== interval ||
    !data.candles?.length
  ) {
    return null;
  }
  const points = data.candles.map(({ openTime, open, high, low, close, volume }) => {
    if (
      ![openTime, open, high, low, close, volume].every(Number.isFinite) ||
      low <= 0 ||
      close <= 0
    ) {
      return null;
    }
    return { time: openTime, open, high, low, close, volume };
  });
  return points.every((point) => point != null) ? (points as CandlePoint[]) : null;
}

export interface WatchlistPrefState {
  symbols: string[];
  selectedSymbol: string;
  sortByChange: boolean;
  instruments: Record<string, ExchangeInstrument>;
  loaded: boolean;
}

const MAX_MEMORY_CACHE_ENTRIES = 64;
const watchlistPrefCache = new Map<
  string,
  { fetchedAt: number; pref: WatchlistPrefState }
>();
const watchlistInflight = new Map<string, Promise<WatchlistPrefState | null>>();
const tickersMemoryCache = new Map<
  string,
  { fetchedAt: number; tickers: Record<string, Ticker24hSnapshot> }
>();
const tickersInflight = new Map<string, Promise<Record<string, Ticker24hSnapshot> | null>>();

export function useWorkspaceLiveMarket({
  scope,
  selectedCanonical,
  interval,
}: {
  scope: string;
  selectedCanonical: string;
  interval: string;
}) {
  const [watchlistState, setWatchlistState] = useState<WatchlistPrefState>(() => {
    const defaults: WatchlistPrefState = {
      symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"],
      selectedSymbol: "BTCUSDT",
      sortByChange: false,
      instruments: {},
      loaded: false,
    };
    if (!scope || typeof window === "undefined") return defaults;
    const cached = watchlistPrefCache.get(scope);
    if (cached && Date.now() - cached.fetchedAt < 60_000) {
      return cached.pref;
    }
    return defaults;
  });

  const [quoteState, setQuoteState] = useState<{ scope: string; rows: QuotesMap }>(() => {
    if (!scope || typeof window === "undefined") return { scope: "", rows: {} };
    const seededRows: QuotesMap = {};
    const initialSymbols = [
      ...new Set([selectedCanonical, "BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"]),
    ].filter(Boolean);
    for (const ticker of initialSymbols) {
      const url = candleUrl(ticker, interval);
      const snap = readJsonCacheSnapshot<CandleResponse>(url, scope, 120_000);
      if (!snap) continue;
      const pts = parseCandleResponse(snap.value, ticker, interval);
      if (pts) {
        seededRows[`${ticker}|${interval}`] = {
          points: pts,
          fetchedAt: snap.fetchedAt,
          stale: !snap.fresh,
        };
      }
    }
    return Object.keys(seededRows).length
      ? { scope, rows: seededRows }
      : { scope: "", rows: {} };
  });
  const [tickers24h, setTickers24h] = useState<Record<string, Ticker24hSnapshot>>(() => {
    if (!scope || typeof window === "undefined") return {};
    const initialSymbols = [
      ...new Set([selectedCanonical, "BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"]),
    ]
      .filter(Boolean)
      .sort();
    const key = `${scope}\u0000${initialSymbols.join(",")}`;
    const mem = tickersMemoryCache.get(key);
    return mem && Date.now() - mem.fetchedAt < 60_000 ? mem.tickers : {};
  });
  const [livePrices, setLivePrices] = useState<
    Record<string, { price: number; eventTime: number; receivedAt: number }>
  >({});
  const [streamStatus, setStreamStatus] = useState<LiveStreamStatus>("connecting");
  const [liveEventCount, setLiveEventCount] = useState(0);
  const [lastLiveAt, setLastLiveAt] = useState<number | null>(null);
  const [updating, setUpdating] = useState(false);
  const [revision, setRevision] = useState(0);

  const historySeqRef = useRef(0);
  const intervalRef = useRef(interval);
  const selectedCanonicalRef = useRef(selectedCanonical);
  const lastLiveAtRef = useRef<number | null>(null);
  const sawSocketCloseRef = useRef(false);
  const gapRefreshAtRef = useRef<Record<string, number>>({});

  useEffect(() => {
    intervalRef.current = interval;
  }, [interval]);

  useEffect(() => {
    selectedCanonicalRef.current = selectedCanonical;
  }, [selectedCanonical]);

  // 1. Load account-scoped watchlist preferences on auth scope ready (deduped, invalidated on PUT)
  useEffect(() => {
    if (!scope) return;
    let active = true;
    const cached = watchlistPrefCache.get(scope);
    if (cached && Date.now() - cached.fetchedAt < 15_000) {
      queueMicrotask(() => {
        if (active) setWatchlistState(cached.pref);
      });
      return () => {
        active = false;
      };
    }

    let req = watchlistInflight.get(scope);
    if (!req) {
      req = fetch("/api/rextora/market/watchlist", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((json) => {
          const prefs = json?.data?.preferences as
            | {
                symbols?: string[];
                selectedSymbol?: string;
                sortByChange?: boolean;
              }
            | undefined;
          if (!prefs) return null;
          const nextPref: WatchlistPrefState = {
            symbols:
              Array.isArray(prefs.symbols) && prefs.symbols.length
                ? prefs.symbols
                : ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"],
            selectedSymbol: prefs.selectedSymbol || "BTCUSDT",
            sortByChange: Boolean(prefs.sortByChange),
            instruments: (json?.data?.instruments ?? {}) as Record<string, ExchangeInstrument>,
            loaded: true,
          };
          if (watchlistPrefCache.size >= MAX_MEMORY_CACHE_ENTRIES) {
            watchlistPrefCache.clear();
          }
          watchlistPrefCache.set(scope, { fetchedAt: Date.now(), pref: nextPref });
          return nextPref;
        })
        .catch(() => null)
        .finally(() => {
          watchlistInflight.delete(scope);
        });
      watchlistInflight.set(scope, req);
    }

    req.then((pref) => {
      if (!active) return;
      if (pref) setWatchlistState(pref);
      else setWatchlistState((prev) => ({ ...prev, loaded: true }));
    });

    return () => {
      active = false;
    };
  }, [scope]);

  const persistWatchlist = useCallback(
    async (patch: {
      symbols?: string[];
      selectedSymbol?: string;
      sortByChange?: boolean;
    }) => {
      if (!scope) return false;
      try {
        const res = await fetch("/api/rextora/market/watchlist", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
        if (!res.ok) return false;
        const json = await res.json();
        watchlistPrefCache.delete(scope);
        if (json?.data?.preferences) {
          const prefs = json.data.preferences as {
            symbols: string[];
            selectedSymbol: string;
            sortByChange: boolean;
          };
          const instruments = (json.data.instruments ?? {}) as Record<string, ExchangeInstrument>;
          setWatchlistState((prev) => {
            const nextPref: WatchlistPrefState = {
              ...prev,
              symbols: prefs.symbols,
              selectedSymbol: prefs.selectedSymbol,
              sortByChange: prefs.sortByChange,
              instruments: { ...prev.instruments, ...instruments },
              loaded: true,
            };
            watchlistPrefCache.set(scope, { fetchedAt: Date.now(), pref: nextPref });
            return nextPref;
          });
        }
        return true;
      } catch {
        return false;
      }
    },
    [scope],
  );

  // Deduplicated sorted symbol list for network subscriptions so reordering never churns SSE
  const subscribedSymbols = useMemo(() => {
    const all = [selectedCanonical, ...watchlistState.symbols].filter(Boolean);
    return [...new Set(all)].sort();
  }, [selectedCanonical, watchlistState.symbols]);

  const subscribedKey = subscribedSymbols.join(",");

  // 2. Fetch historical candles for chart + watchlist sparklines (stale-response & abort-safe)
  useEffect(() => {
    if (!scope || subscribedSymbols.length === 0) return;
    const seq = ++historySeqRef.current;
    let cancelled = false;

    const seeded: QuotesMap = {};
    for (const ticker of subscribedSymbols) {
      const url = candleUrl(ticker, interval);
      const snapshot = readJsonCacheSnapshot<CandleResponse>(url, scope, 120_000);
      if (!snapshot) continue;
      const points = parseCandleResponse(snapshot.value, ticker, interval);
      if (points) {
        seeded[`${ticker}|${interval}`] = {
          points,
          fetchedAt: snapshot.fetchedAt,
          stale: !snapshot.fresh,
        };
      }
    }

    if (Object.keys(seeded).length) {
      queueMicrotask(() => {
        if (!cancelled && historySeqRef.current === seq) {
          setQuoteState((current) => ({
            scope,
            rows: current.scope === scope ? { ...seeded, ...current.rows } : seeded,
          }));
        }
      });
    }

    queueMicrotask(() => {
      if (!cancelled && historySeqRef.current === seq) setUpdating(true);
    });

    const fetchOneTicker = async (ticker: string, force = false) => {
      const url = candleUrl(ticker, interval);
      try {
        // Do not pass a per-effect AbortSignal into shared fetchJsonCached promises:
        // aborting seq N when watchlist loads or selection changes must never poison seq N+1.
        const payload = await fetchJsonCached<CandleResponse>(url, {
          ttlMs: 5_000,
          force,
          scope,
        });
        const snapshot = readJsonCacheSnapshot<CandleResponse>(url, scope, 120_000);
        return [
          ticker,
          parseCandleResponse(payload, ticker, interval),
          snapshot?.fetchedAt ?? Date.now(),
          snapshot?.fresh ?? false,
        ] as const;
      } catch {
        return [ticker, null, Date.now(), false] as const;
      }
    };

    const applyBatch = (
      entries: readonly (readonly [string, CandlePoint[] | null, number, boolean])[],
    ) => {
      if (cancelled || historySeqRef.current !== seq) return;
      setQuoteState((current) => {
        const rows = current.scope === scope ? { ...current.rows } : {};
        for (const [ticker, points, fetchedAt, fresh] of entries) {
          const key = `${ticker}|${interval}`;
          const previous = rows[key];
          rows[key] = points
            ? { points, fetchedAt, stale: !fresh, error: null }
            : {
                points: previous?.points ?? null,
                fetchedAt: previous?.fetchedAt ?? fetchedAt,
                stale: previous?.points != null,
                error: previous?.points == null ? "거래소 시세 확인 불가" : null,
              };
        }
        return { scope, rows };
      });
    };

    void (async () => {
      const activeTarget = selectedCanonicalRef.current;
      const primaryFirst = subscribedSymbols.includes(activeTarget) ? activeTarget : subscribedSymbols[0];
      const rest = subscribedSymbols.filter((t) => t !== primaryFirst);

      // Prioritize active chart symbol + top peers immediately, then stream remaining watchlist sparklines in bounded chunks of 3
      const initialChunk = primaryFirst ? [primaryFirst, ...rest.slice(0, 4)] : rest.slice(0, 4);
      const laterSymbols = rest.slice(4);

      const firstEntries = await Promise.all(initialChunk.map((t) => fetchOneTicker(t)));
      applyBatch(firstEntries);

      // Single resilient retry if active symbol came back null on initial burst
      if (
        primaryFirst &&
        !cancelled &&
        historySeqRef.current === seq &&
        firstEntries.find(([sym]) => sym === primaryFirst)?.[1] == null
      ) {
        await new Promise((r) => setTimeout(r, 350));
        if (!cancelled && historySeqRef.current === seq) {
          const retryEntry = await fetchOneTicker(primaryFirst, true);
          applyBatch([retryEntry]);
        }
      }

      for (let i = 0; i < laterSymbols.length; i += 3) {
        if (cancelled || historySeqRef.current !== seq) break;
        const batch = laterSymbols.slice(i, i + 3);
        const batchEntries = await Promise.all(batch.map((t) => fetchOneTicker(t)));
        applyBatch(batchEntries);
      }

      if (!cancelled && historySeqRef.current === seq) {
        setUpdating(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, subscribedKey, interval, revision]);

  // 3. Fetch genuine 24h Futures ticker summary (distinct from chart timeframe)
  useEffect(() => {
    if (!scope || !subscribedKey) return;
    let active = true;
    const cacheKey = `${scope}\u0000${subscribedKey}`;
    const tickerUrl = `/api/rextora/market/tickers?symbols=${encodeURIComponent(subscribedKey)}`;

    const load24h = (force = false) => {
      const mem = tickersMemoryCache.get(cacheKey);
      if (!force && mem && Date.now() - mem.fetchedAt < 15_000) {
        setTickers24h((prev) => ({ ...prev, ...mem.tickers }));
        return;
      }
      let req = tickersInflight.get(cacheKey);
      if (!req || force) {
        req = fetch(tickerUrl, { cache: "no-store" })
          .then((res) => (res.ok ? res.json() : null))
          .then((json) => {
            const tickers = json?.data?.tickers as Record<string, Ticker24hSnapshot> | undefined;
            if (!tickers) return null;
            if (tickersMemoryCache.size >= MAX_MEMORY_CACHE_ENTRIES) {
              tickersMemoryCache.clear();
            }
            tickersMemoryCache.set(cacheKey, { fetchedAt: Date.now(), tickers });
            return tickers;
          })
          .catch(() => null)
          .finally(() => {
            tickersInflight.delete(cacheKey);
          });
        tickersInflight.set(cacheKey, req);
      }
      req.then((tickers) => {
        if (!active || !tickers) return;
        setTickers24h((prev) => ({ ...prev, ...tickers }));
      });
    };

    load24h(revision > 0);
    const timer = window.setInterval(() => {
      if (!document.hidden) load24h(true);
    }, 30_000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [scope, subscribedKey, revision]);

  // Helper to recover missed candles on reconnect or sequence/bucket gap
  const backfillSymbol = useCallback(
    (canonicalSymbol: string) => {
      if (!scope) return;
      const now = Date.now();
      const key = `${canonicalSymbol}|${intervalRef.current}`;
      if (now - (gapRefreshAtRef.current[key] ?? 0) < 5_000) return;
      gapRefreshAtRef.current[key] = now;
      const targetInterval = intervalRef.current;
      invalidateUserJsonCache(scope, candleUrl(canonicalSymbol, targetInterval));
      fetch(candleUrl(canonicalSymbol, targetInterval), { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((payload: CandleResponse | null) => {
          if (!payload) return;
          const pts = parseCandleResponse(payload, canonicalSymbol, targetInterval);
          if (!pts) return;
          setQuoteState((current) => {
            if (current.scope !== scope) return current;
            return {
              scope,
              rows: {
                ...current.rows,
                [`${canonicalSymbol}|${targetInterval}`]: {
                  points: pts,
                  fetchedAt: Date.now(),
                  stale: false,
                  error: null,
                },
              },
            };
          });
        })
        .catch(() => undefined);
    },
    [scope],
  );

    // 4. Shared real-time SSE stream backed by Arena marketHub (single persistent connection per symbol set)
  useEffect(() => {
    if (!scope || !subscribedKey) return;
    let disposed = false;
    let source: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    const connect = () => {
      if (disposed) return;
      setStreamStatus(attempt === 0 ? "connecting" : "reconnecting");
      source = new EventSource(
        `/api/rextora/market/stream?symbols=${encodeURIComponent(subscribedKey)}`,
      );

      source.addEventListener("ready", () => {
        if (disposed) return;
        const wasReconnect = attempt > 0;
        attempt = 0;
        setStreamStatus("live");
        if (wasReconnect) {
          backfillSymbol(selectedCanonicalRef.current);
        }
      });

      source.addEventListener("status", (ev) => {
        if (disposed) return;
        try {
          const parsed = JSON.parse((ev as MessageEvent).data) as { kind?: "open" | "close" };
          if (parsed.kind === "close") {
            sawSocketCloseRef.current = true;
            setStreamStatus("reconnecting");
          } else if (parsed.kind === "open") {
            setStreamStatus("live");
            if (sawSocketCloseRef.current) {
              sawSocketCloseRef.current = false;
              backfillSymbol(selectedCanonicalRef.current);
            }
          }
        } catch {
          // ignore malformed status payload
        }
      });

      source.addEventListener("tick", (ev) => {
        if (disposed) return;
        let payload: { ticks?: StreamTick[] };
        try {
          payload = JSON.parse((ev as MessageEvent).data) as { ticks?: StreamTick[] };
        } catch {
          return;
        }
        const ticks = payload.ticks ?? [];
        if (ticks.length === 0) return;

        const now = Date.now();
        lastLiveAtRef.current = now;
        setLastLiveAt(now);
        setLiveEventCount((c) => c + ticks.length);
        setStreamStatus("live");

        setLivePrices((prev) => {
          const next = { ...prev };
          for (const t of ticks) {
            next[t.symbol] = {
              price: t.price,
              eventTime: t.eventTime,
              receivedAt: t.receivedAt,
            };
          }
          return next;
        });

        const activeInterval = intervalRef.current;
        setQuoteState((current) => {
          if (current.scope !== scope) return current;
          let changed = false;
          const nextRows = { ...current.rows };

          for (const tick of ticks) {
            const key = `${tick.symbol}|${activeInterval}`;
            const existing = nextRows[key];
            if (!existing?.points?.length) continue;

            // If coalesced batch touched intrabar high/low, fold envelope first then final price.
            let updatedCandles = existing.points;
            let didUpdate = false;
            let gap = false;
            if (tick.high && tick.high !== tick.price) {
              const r = applyLiveTradeToCandles(updatedCandles, activeInterval, {
                price: tick.high,
                qty: 0,
                eventTime: tick.eventTime,
              });
              updatedCandles = r.candles;
              didUpdate = didUpdate || r.updated;
              gap = gap || r.gapDetected;
            }
            if (tick.low && tick.low !== tick.price) {
              const r = applyLiveTradeToCandles(updatedCandles, activeInterval, {
                price: tick.low,
                qty: 0,
                eventTime: tick.eventTime,
              });
              updatedCandles = r.candles;
              didUpdate = didUpdate || r.updated;
              gap = gap || r.gapDetected;
            }
            const res = applyLiveTradeToCandles(updatedCandles, activeInterval, {
              price: tick.price,
              qty: tick.quantity,
              eventTime: tick.eventTime,
            });
            updatedCandles = res.candles;
            didUpdate = didUpdate || res.updated;
            gap = gap || res.gapDetected;

            if (didUpdate) {
              changed = true;
              nextRows[key] = {
                points: updatedCandles,
                fetchedAt: tick.receivedAt || now,
                stale: false,
                error: null,
              };
            }
            if (gap && tick.symbol === selectedCanonicalRef.current) {
              backfillSymbol(tick.symbol);
            }
          }

          return changed ? { scope, rows: nextRows } : current;
        });
      });

      source.addEventListener("kline", (ev) => {
        if (disposed) return;
        let payload: { klines?: StreamKline[] };
        try {
          payload = JSON.parse((ev as MessageEvent).data) as { klines?: StreamKline[] };
        } catch {
          return;
        }
        const klines = payload.klines ?? [];
        if (klines.length === 0) return;

        const now = Date.now();
        lastLiveAtRef.current = now;
        setLastLiveAt(now);
        setStreamStatus("live");

        if (intervalRef.current !== "1m") return;
        setQuoteState((current) => {
          if (current.scope !== scope) return current;
          let changed = false;
          const nextRows = { ...current.rows };
          for (const k of klines) {
            const key = `${k.symbol}|1m`;
            const existing = nextRows[key];
            if (!existing?.points?.length) continue;
            const res = applyLiveKlineToCandles(existing.points, "1m", k);
            if (res.updated) {
              changed = true;
              nextRows[key] = {
                points: res.candles,
                fetchedAt: k.receivedAt || now,
                stale: false,
                error: null,
              };
            }
            if (res.gapDetected && k.symbol === selectedCanonicalRef.current) {
              backfillSymbol(k.symbol);
            }
          }
          return changed ? { scope, rows: nextRows } : current;
        });
      });

      source.onerror = () => {
        if (disposed) return;
        source?.close();
        source = null;
        attempt += 1;
        setStreamStatus(attempt >= 4 ? "error" : "reconnecting");
        const delay = Math.min(15_000, 1_000 * 2 ** Math.min(4, attempt - 1));
        reconnectTimer = window.setTimeout(connect, delay);
      };
    };

    const startupTimer = window.setTimeout(connect, 45);

    // Stale detection if no market events arrive for > 20s while connected
    const staleTimer = window.setInterval(() => {
      if (disposed || document.hidden) return;
      const lastAt = lastLiveAtRef.current;
      if (lastAt && Date.now() - lastAt > 20_000) {
        setStreamStatus((prev) => (prev === "live" ? "stale" : prev));
      }
    }, 5_000);

    return () => {
      disposed = true;
      window.clearTimeout(startupTimer);
      if (reconnectTimer != null) window.clearTimeout(reconnectTimer);
      window.clearInterval(staleTimer);
      source?.close();
    };
  }, [scope, subscribedKey, backfillSymbol]);

  const quotes = quoteState.scope === scope ? quoteState.rows : {};

  const refreshAll = useCallback(() => {
    if (!scope || updating) return;
    setUpdating(true);
    for (const ticker of subscribedSymbols) {
      invalidateUserJsonCache(scope, candleUrl(ticker, interval));
    }
    setRevision((v) => v + 1);
  }, [interval, scope, subscribedSymbols, updating]);

  return {
    watchlistState,
    setWatchlistState,
    persistWatchlist,
    quotes,
    tickers24h,
    livePrices,
    streamStatus,
    liveEventCount,
    lastLiveAt,
    updating,
    refreshAll,
  };
}
