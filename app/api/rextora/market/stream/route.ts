import { apiErrorResponse } from "@/src/lib/rextora/apiResponse";
import { requireAuthenticatedUser } from "@/src/lib/rextora/auth/requireUser";
import { normalizeCanonicalSymbol } from "@/src/lib/rextora/market/exchangeCatalog";
import {
  retainResearchMarketFeed,
  subscribeArenaFeedStatus,
  subscribeArenaKlineEvents,
  subscribeArenaTradeEvents,
  type ArenaKlineEvent,
} from "@/src/lib/rextora/scalpArena/marketHub";
import type { ArenaTradeEvent } from "@/src/lib/rextora/scalpArena/arenaCandleAggregation";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const encoder = new TextEncoder();
const MAX_STREAM_SYMBOLS = 30;
const FLUSH_INTERVAL_MS = 160;
const HEARTBEAT_MS = 15_000;

function sseFrame(event: string, data: unknown): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export async function GET(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const rawSymbols = (url.searchParams.get("symbols") ?? "BTCUSDT")
    .split(",")
    .map(normalizeCanonicalSymbol)
    .filter((sym) => /^[A-Z0-9]{5,24}$/.test(sym));
  const symbols = [...new Set(rawSymbols)].slice(0, MAX_STREAM_SYMBOLS);
  if (symbols.length === 0) {
    return apiErrorResponse("유효한 시세 구독 종목이 필요합니다.", 0, 400);
  }

  const symbolSet = new Set(symbols);
  let teardown: (() => void) | null = null;

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const bufferedTrades = new Map<
        string,
        {
          symbol: string;
          price: number;
          quantity: number;
          eventTime: number;
          receivedAt: number;
          high: number;
          low: number;
        }
      >();
      const bufferedKlines = new Map<string, ArenaKlineEvent>();

      const flush = () => {
        if (closed) return;
        try {
          if (bufferedTrades.size > 0) {
            const ticks = [...bufferedTrades.values()];
            bufferedTrades.clear();
            controller.enqueue(sseFrame("tick", { ticks, sentAt: Date.now() }));
          }
          if (bufferedKlines.size > 0) {
            const klines = [...bufferedKlines.values()];
            bufferedKlines.clear();
            controller.enqueue(sseFrame("kline", { klines, sentAt: Date.now() }));
          }
        } catch {
          close();
        }
      };

      const releaseFeed = retainResearchMarketFeed(symbols);
      const unsubTrade = subscribeArenaTradeEvents((event: ArenaTradeEvent) => {
        if (closed || !symbolSet.has(event.symbol)) return;
        const prev = bufferedTrades.get(event.symbol);
        if (!prev) {
          bufferedTrades.set(event.symbol, {
            symbol: event.symbol,
            price: event.price,
            quantity: event.quantity,
            eventTime: event.eventTime,
            receivedAt: event.receivedAt,
            high: event.price,
            low: event.price,
          });
        } else {
          // Coalesce multiple trades within 160ms while preserving min/max & cumulative quantity.
          bufferedTrades.set(event.symbol, {
            symbol: event.symbol,
            price: event.price,
            quantity: prev.quantity + event.quantity,
            eventTime: Math.max(prev.eventTime, event.eventTime),
            receivedAt: Math.max(prev.receivedAt, event.receivedAt),
            high: Math.max(prev.high, event.price),
            low: Math.min(prev.low, event.price),
          });
        }
      });

      const unsubKline = subscribeArenaKlineEvents((event: ArenaKlineEvent) => {
        if (closed || !symbolSet.has(event.symbol)) return;
        bufferedKlines.set(event.symbol, event);
      });

      const unsubStatus = subscribeArenaFeedStatus((status) => {
        if (closed || status.socket !== "market") return;
        try {
          controller.enqueue(sseFrame("status", status));
        } catch {
          close();
        }
      });

      const flushTimer = setInterval(flush, FLUSH_INTERVAL_MS);
      const heartbeatTimer = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(": keepalive\n\n"));
        } catch {
          close();
        }
      }, HEARTBEAT_MS);

      function close() {
        if (closed) return;
        closed = true;
        clearInterval(flushTimer);
        clearInterval(heartbeatTimer);
        unsubTrade();
        unsubKline();
        unsubStatus();
        releaseFeed();
        try {
          controller.close();
        } catch {
          // Stream already closed by client abort.
        }
      }

      teardown = close;
      request.signal.addEventListener("abort", close, { once: true });

      controller.enqueue(
        sseFrame("ready", {
          source: "binance-futures-shared-hub",
          symbols,
          connectedAt: Date.now(),
        }),
      );
    },
    cancel() {
      teardown?.();
      teardown = null;
    },
  });

  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
