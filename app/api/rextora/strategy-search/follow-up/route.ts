import {
  strategySearchError,
  strategySearchJson,
} from "@/src/lib/rextora/strategySearch/jobApiHttp";
import {
  buildFollowUpResearch,
  FollowUpResearchError,
  type FollowUpSource,
} from "@/src/lib/rextora/strategySearch/followUpResearch";
import { StrategySearchApiError } from "@/src/lib/rextora/strategySearch/jobApiService";
import { requirePermission } from "@/src/lib/rextora/auth/requireUser";
import {
  loadStrategyResearchBasis,
  StrategyResearchBasisError,
} from "@/src/lib/rextora/strategySearch/strategyResearchBasis";
import {
  loadPaperResearchBasis,
  PaperResearchBasisError,
} from "@/src/lib/rextora/strategySearch/paperResearchBasis";
import {
  BacktestResearchBasisError,
  loadBacktestResearchBasis,
} from "@/src/lib/rextora/strategySearch/backtestResearchBasis";
import { NextResponse } from "next/server";

/**
 * POST /api/rextora/strategy-search/follow-up
 * Returns a suggested create-job body + researchBasis metadata.
 * Does NOT create/start a job and does NOT touch SAFE.
 */
export async function POST(request: Request) {
  const auth = requirePermission(request, "research:run");
  if (!auth.ok) return auth.response;
  const start = Date.now();
  try {
    const body = (await request.json().catch(() => null)) as {
      source?: FollowUpSource;
      strategyId?: string;
      paperSessionId?: string;
      backtestRunId?: string;
      notes?: string;
      strategyName?: string;
    } | null;

    if (!body || typeof body !== "object") {
      throw new FollowUpResearchError("JSON body required", "INVALID_REQUEST");
    }

    if (body.source === "live") {
      throw new FollowUpResearchError(
        "Live 후속 탐색은 소유자 확인된 Live 증거 연결이 없어 지원되지 않습니다.",
        "INVALID_REQUEST",
      );
    }

    if (body.source === "strategy") {
      const requestedStrategyId =
        typeof body.strategyId === "string" ? body.strategyId.trim() : "";
      if (!requestedStrategyId) {
        throw new FollowUpResearchError(
          "strategyId is required for strategy follow-up",
          "INVALID_REQUEST",
        );
      }
      body.strategyId = requestedStrategyId;
    }

    let strategyId = body.strategyId;
    let strategyName = body.strategyName;
    let strategyHash: string | undefined;
    let strategyParamsHash: string | undefined;
    let paperSessionId: string | null = null;
    let paperRealizedPnl: number | null = null;
    let paperUnrealizedPnl: number | null = null;
    let paperTradeCount: number | null = null;
    let paperSignalCount: number | null = null;
    let paperEvaluationCount: number | null = null;
    let paperExpectedTrades: number | null = null;
    let paperExpectedMdd: number | null = null;
    let paperMdd: number | null = null;
    let backtestResultId: string | null = null;
    let paperSymbol: string | undefined;
    let paperTimeframe: string | undefined;
    let backtestSymbol: string | undefined;
    let backtestTimeframe: string | undefined;
    let strategyTimeframe: string | undefined;
    let strategySymbols: string[] | undefined;
    let verifiedBacktestRunId: string | null = null;

    if (body.source === "paper") {
      const requestedSessionId = body.paperSessionId?.trim();
      if (!requestedSessionId) {
        throw new FollowUpResearchError(
          "paperSessionId is required for Paper evidence",
          "INVALID_REQUEST",
        );
      }
      let resolved;
      try {
        resolved = loadPaperResearchBasis(requestedSessionId, auth.user);
      } catch (error) {
        if (error instanceof PaperResearchBasisError) {
          throw new FollowUpResearchError(error.message, error.code, error.httpStatus);
        }
        throw error;
      }
      const { session, snapshot } = resolved;
      if (body.strategyId && body.strategyId !== session.strategyId) {
        return NextResponse.json(
          { ok: false, error: "Paper 세션을 찾을 수 없습니다." },
          { status: 404 },
        );
      }
      strategyId = session.strategyId;
      strategyName = session.strategyName;
      strategyHash = session.strategyHash;
      paperSymbol = snapshot.symbol;
      paperTimeframe = snapshot.timeframe;
      paperSessionId = session.id;
      paperRealizedPnl = session.realizedPnl;
      paperTradeCount = session.tradeCount;
      paperSignalCount = session.evaluationTrackingStartedAt ? session.signalCount : null;
      paperEvaluationCount = session.evaluationTrackingStartedAt
        ? session.evaluationCount ?? null
        : null;
      paperUnrealizedPnl = resolved.unrealizedPnl;
      paperExpectedTrades = resolved.expectedTrades;
      paperExpectedMdd = resolved.expectedMdd;
      paperMdd = resolved.realizedMdd;
      backtestResultId = session.backtestRunId ?? session.backtestResultId;
    } else if (body.source === "backtest") {
      const requestedRunId = body.backtestRunId?.trim();
      if (!requestedRunId) {
        throw new FollowUpResearchError(
          "backtestRunId is required for Backtest evidence",
          "INVALID_REQUEST",
        );
      }
      let resolved;
      try {
        resolved = loadBacktestResearchBasis(requestedRunId, auth.user);
      } catch (error) {
        if (error instanceof BacktestResearchBasisError) {
          throw new FollowUpResearchError(error.message, error.code, error.httpStatus);
        }
        throw error;
      }
      const { snapshot } = resolved;
      if (body.strategyId && body.strategyId !== snapshot.strategyId) {
        return NextResponse.json(
          { ok: false, error: "백테스트 결과를 찾을 수 없습니다." },
          { status: 404 },
        );
      }
      strategyId = snapshot.strategyId;
      strategyName = snapshot.strategyName;
      strategyHash = snapshot.strategyHash;
      backtestResultId = snapshot.backtestRunId;
      verifiedBacktestRunId = snapshot.backtestRunId;
      backtestSymbol = snapshot.symbol;
      backtestTimeframe = snapshot.timeframe;
    } else if (body.strategyId) {
      let strategyBasis;
      try {
        strategyBasis = loadStrategyResearchBasis(body.strategyId, auth.user);
      } catch (error) {
        if (error instanceof StrategyResearchBasisError) {
          throw new FollowUpResearchError(error.message, error.code, error.httpStatus);
        }
        throw error;
      }
      strategyId = strategyBasis.strategyId;
      strategyName = strategyBasis.strategyName;
      strategyHash = strategyBasis.strategyHash;
      strategyParamsHash = strategyBasis.paramsHash;
      strategyTimeframe = strategyBasis.timeframe;
      strategySymbols = strategyBasis.symbols;
    }

    const result = buildFollowUpResearch({
      source: body.source as FollowUpSource,
      strategyId,
      notes: body.notes,
      paperSessionId,
      paperRealizedPnl,
      paperUnrealizedPnl,
      paperTradeCount,
      paperSignalCount,
      paperEvaluationCount,
      paperExpectedTrades,
      paperExpectedMdd,
      paperMdd,
      strategyName,
      strategyHash,
      strategyParamsHash,
      symbol: body.source === "paper" ? paperSymbol : body.source === "backtest" ? backtestSymbol : undefined,
      symbols: body.source === "strategy" ? strategySymbols : undefined,
      timeframe: body.source === "paper"
        ? paperTimeframe
        : body.source === "backtest"
          ? backtestTimeframe
          : body.source === "strategy"
            ? strategyTimeframe
            : undefined,
      backtestResultId,
      backtestRunId: verifiedBacktestRunId,
    });

    return strategySearchJson(result, Date.now() - start);
  } catch (err) {
    if (err instanceof FollowUpResearchError) {
      const code =
        err.code === "SAFE_MUTATION_BLOCKED"
          ? "PROTECTED_STRATEGY_VIOLATION"
          : "INVALID_REQUEST";
      return strategySearchError(
        new StrategySearchApiError(code, err.message, err.httpStatus),
        Date.now() - start,
      );
    }
    return strategySearchError(err, Date.now() - start);
  }
}
