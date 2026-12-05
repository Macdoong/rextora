import { apiErrorResponse } from "@/src/lib/rextora/apiResponse";
import { requireAuthenticatedUser } from "@/src/lib/rextora/auth/requireUser";
import { snapshotArenaPublicCandles, subscribeArenaTradeEvents } from "@/src/lib/rextora/scalpArena/marketHub";
import { readArenaSession } from "@/src/lib/rextora/scalpArena/store";
import { arenaRequestOwner } from "@/src/lib/rextora/scalpArena/requestScope";
import { arenaIntervalFromValue } from "@/src/lib/rextora/scalpArena/arenaCandleAggregation";
import { startArenaSupervisor, subscribeArenaVirtualTradeEvents } from "@/src/lib/rextora/scalpArena/supervisor";
import type { ArenaTradeEvent } from "@/src/lib/rextora/scalpArena/arenaCandleAggregation";
import type { ArenaMode } from "@/src/lib/rextora/scalpArena/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

startArenaSupervisor();

function eventFrame(event: string, value: unknown): Uint8Array {
  return new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`);
}

export async function GET(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const rawMode = url.searchParams.get("mode");
  const mode: ArenaMode | null = rawMode === "virtual" ? "virtual" : rawMode === "live_paper" ? "live_paper" : null;
  const symbol = (url.searchParams.get("symbol") ?? "").toUpperCase();
  const sessionId = url.searchParams.get("sessionId") ?? "";
  const interval = arenaIntervalFromValue(url.searchParams.get("interval"));
  if (!mode || !/^[A-Z0-9]{6,20}$/.test(symbol) || !/^[a-zA-Z0-9_-]{1,120}$/.test(sessionId)) {
    return apiErrorResponse("시세 연결 정보가 올바르지 않습니다.", 0, 400);
  }
  const owner = arenaRequestOwner(auth.user.userId, url.searchParams.get("isolation"));
  const session = readArenaSession(owner, mode);
  if (!session || session.id !== sessionId || session.status !== "running" || !session.symbols.includes(symbol)) {
    return apiErrorResponse("현재 세션의 차트 시세를 사용할 수 없습니다.", 0, 409);
  }

  let cleanup: () => void = () => undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const close = () => {
        cleanup();
        cleanup = () => undefined;
        try { controller.close(); } catch { /* Already closed by client cancellation. */ }
      };
      const pendingPublicEvents: ArenaTradeEvent[] = [];
      let historySent = false;
      const receivePublicEvent = (event: ArenaTradeEvent) => {
        if (event.symbol !== symbol) return;
        if (!historySent) pendingPublicEvents.push(event);
        else controller.enqueue(eventFrame("trade", event));
      };
      if (mode === "live_paper") cleanup = subscribeArenaTradeEvents(receivePublicEvent);
      const candles = mode === "live_paper" ? snapshotArenaPublicCandles(symbol, interval) : [];
      controller.enqueue(eventFrame("ready", {
        sessionId: session.id,
        symbol,
        source: mode === "virtual" ? "virtual" : "binance-public",
        intervalMs: mode === "virtual" && session.syntheticMarketVersion === 2 && Boolean(session.practice?.syntheticScenario) ? 200 : null,
        historyAvailable: candles.length > 0,
      }));
      controller.enqueue(eventFrame("history", { intervalMs: interval, candles }));
      historySent = true;
      for (const event of pendingPublicEvents) controller.enqueue(eventFrame("trade", event));
      const receive = (event: ArenaTradeEvent | { type: "session-ended" }) => {
        if ("type" in event && event.type === "session-ended") {
          controller.enqueue(eventFrame("session", event));
          close();
          return;
        }
        if ("symbol" in event && event.symbol === symbol) controller.enqueue(eventFrame("trade", event));
      };
      if (mode === "virtual") {
        cleanup = subscribeArenaVirtualTradeEvents(session, symbol, receive);
      }
      request.signal.addEventListener("abort", close, { once: true });
    },
    cancel() { cleanup(); cleanup = () => undefined; },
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
