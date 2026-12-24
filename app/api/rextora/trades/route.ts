import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { requireAuthenticatedUser } from "@/src/lib/rextora/auth/requireUser";
import { loadUnifiedTradeResults } from "@/src/lib/rextora/metrics/tradeResultStore";
import { listPaperSessionsService } from "@/src/lib/rextora/paper/paperSessionService";

export const dynamic = "force-dynamic";

/**
 * GET /api/rextora/trades
 * Authoritative owner-scoped read-only ledger backed by `unified-trade-results.json`.
 * Never fabricates trades from session aggregates and enforces cross-user isolation.
 */
export async function GET(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const start = Date.now();
  try {
    const ownedSessions = listPaperSessionsService({ actor: auth.user });
    const ownedSessionIds = new Set(ownedSessions.map((s) => s.id));
    const ownedStrategyIds = new Set(ownedSessions.map((s) => s.strategyId).filter(Boolean));
    const allTrades = loadUnifiedTradeResults();

    // Filter strictly to trades bound to sessions owned by the authenticated actor
    const scopedTrades = allTrades.filter((trade) => {
      const rec = trade as unknown as {
        paperSessionId?: string | null;
        sessionId?: string | null;
        ownerUserId?: string | null;
        strategyId?: string | null;
        mode?: string | null;
      };
      if (rec.ownerUserId && rec.ownerUserId === auth.user.userId) return true;
      if (rec.paperSessionId && ownedSessionIds.has(rec.paperSessionId)) return true;
      if (rec.sessionId && ownedSessionIds.has(rec.sessionId)) return true;
      // Legacy records without explicit sessionId/ownerUserId fall back ONLY when strategyId matches an owned session and no conflicting ownerUserId is set
      if (!rec.ownerUserId && !rec.paperSessionId && !rec.sessionId && rec.strategyId && ownedStrategyIds.has(rec.strategyId)) {
        return true;
      }
      return false;
    });

    return apiJsonResponse(
      {
        trades: scopedTrades,
        authoritativeStore: "unified-trade-results.json",
        count: scopedTrades.length,
      },
      { source: "unified-trade-results", cached: false, durationMs: Date.now() - start },
    );
  } catch (error) {
    return apiErrorResponse(
      error instanceof Error ? error.message : "trade ledger fetch failed",
      Date.now() - start,
      500,
    );
  }
}
