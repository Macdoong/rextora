import {
  getPaperSessionById,
  readPaperBacktestBaseline,
  type PaperSession,
} from "@/src/lib/rextora/paper/paperSessionService";
import { loadPaperPositionsSnapshot } from "@/src/lib/rextora/storage/tradeStore";
import { projectPaperPositionMonitoring } from "@/src/lib/rextora/paper/paperPositionMonitoring";
import { getFreshMarketPrices } from "@/src/lib/rextora/marketDataStore";
import { canReadStoredStrategy, type ResourceActor } from "@/src/lib/rextora/auth/searchResourceAccess";
import { getStrategyById } from "@/src/lib/rextora/strategy/strategyStore";
import { storedToDefinition } from "@/src/lib/rextora/strategy/definition/bridge";
import { computeStrategyHash } from "@/src/lib/rextora/strategy/strategyHash";

export type PaperResearchBasisSnapshot = {
  version: 1;
  source: "paper";
  suggestedResearchBasisId: "paper_supplement";
  paperSessionId: string;
  strategyId: string;
  strategyHash: string;
  strategyName: string;
  symbol: string;
  timeframe: string;
  capturedAt: string;
  sessionUpdatedAt: string;
  /** Safe operational metadata; raw executor error text is intentionally excluded. */
  operationalState?: PaperOperationalState;
  paperMetrics: {
    realizedPnl: number | null;
    unrealizedPnl: number | null;
    tradeCount: number | null;
    /** Coverage starts at evaluationTrackingStartedAt; null counts are never treated as zero. */
    evaluationCoverage?: {
      available: boolean;
      startedAt: string | null;
      signalCount: number | null;
      evaluationCount: number | null;
    };
    realizedMaxDrawdownPct: number | null;
    realizedDrawdownTrackingStartedAt: string | null;
  };
  backtestBaseline:
    | { status: "not_linked" | "unavailable" }
    | {
        status: "verified";
        runId: string;
        symbol: string;
        timeframe: string;
        metrics: {
          totalReturn: number | null;
          mdd: number | null;
          tradeCount: number | null;
          winRate: number | null;
          profitFactor: number | null;
        };
      };
};

export type PaperOperationalState = {
  status: PaperSession["status"];
  heartbeatAt: string | null;
  failureRecorded: boolean;
  stopReasonCategory: "risk_halt" | "failed" | "operator_stop" | "replaced" | "other" | null;
};

export function projectPaperOperationalState(
  session: Pick<PaperSession, "status" | "heartbeatAt" | "lastError" | "stopReason">,
): PaperOperationalState {
  const stopReasonCategory = session.status === "risk_halted"
    ? "risk_halt"
    : session.status === "failed"
      ? "failed"
      : session.stopReason === null || session.stopReason === undefined
        ? null
        : session.stopReason === "user_stop" || session.stopReason === "agent_operator_stop"
          ? "operator_stop"
          : session.stopReason === "replaced_by_new_session"
            ? "replaced"
            : session.stopReason === "risk_halt"
              ? "risk_halt"
              : "other";
  return {
    status: session.status,
    heartbeatAt: session.heartbeatAt,
    failureRecorded: Boolean(session.lastError?.trim()),
    stopReasonCategory,
  };
}

export class PaperResearchBasisError extends Error {
  constructor(
    message: string,
    readonly code: "NOT_FOUND" | "STRATEGY_CHANGED" | "MARKET_CONTEXT_MISSING",
    readonly httpStatus: number,
  ) {
    super(message);
    this.name = "PaperResearchBasisError";
  }
}

/** Resolve a Paper follow-up source from owner-authorized persisted state only. */
export function loadPaperResearchBasis(
  paperSessionId: string,
  actor: ResourceActor,
): {
  snapshot: PaperResearchBasisSnapshot;
  session: NonNullable<ReturnType<typeof getPaperSessionById>>;
  unrealizedPnl: number | null;
  expectedTrades: number | null;
  expectedMdd: number | null;
  realizedMdd: number | null;
} {
  const session = getPaperSessionById(paperSessionId, { actor });
  if (!session) {
    throw new PaperResearchBasisError("Paper 세션을 찾을 수 없습니다.", "NOT_FOUND", 404);
  }
  const strategy = getStrategyById(session.strategyId);
  if (!strategy || !canReadStoredStrategy(actor, strategy)) {
    throw new PaperResearchBasisError("Paper 세션을 찾을 수 없습니다.", "NOT_FOUND", 404);
  }
  const currentStrategyHash = computeStrategyHash(storedToDefinition(strategy));
  if (!session.strategyHash || session.strategyHash !== currentStrategyHash) {
    throw new PaperResearchBasisError(
      "Paper 세션 시작 후 전략 정의가 변경되었습니다. 기존 Paper 근거로 후속 탐색을 제안할 수 없습니다.",
      "STRATEGY_CHANGED",
      409,
    );
  }
  const symbol = session.symbol?.trim().toUpperCase() || "";
  const timeframe = session.timeframe?.trim() || "";
  if (!symbol || !timeframe) {
    throw new PaperResearchBasisError(
      "Paper 세션의 시장 정보가 없어 후속 탐색 근거를 만들 수 없습니다.",
      "MARKET_CONTEXT_MISSING",
      400,
    );
  }

  const baseline = readPaperBacktestBaseline({ session, strategy, actor });
  const freshMarketPrices = getFreshMarketPrices();
  const positionMonitoring = projectPaperPositionMonitoring({
    sessionId: session.id,
    strategyId: session.strategyId,
    freshMarketPrices,
    snapshot: loadPaperPositionsSnapshot(),
  });
  const hasDrawdownCoverage = session.realizedMaxDrawdownPct !== null &&
    session.realizedDrawdownTrackingStartedAt !== null;
  const hasEvaluationCoverage = Boolean(session.evaluationTrackingStartedAt);
  const snapshot: PaperResearchBasisSnapshot = {
    version: 1,
    source: "paper",
    suggestedResearchBasisId: "paper_supplement",
    paperSessionId: session.id,
    strategyId: session.strategyId,
    strategyHash: session.strategyHash,
    strategyName: session.strategyName,
    symbol,
    timeframe,
    capturedAt: new Date().toISOString(),
    sessionUpdatedAt: session.updatedAt,
    operationalState: projectPaperOperationalState(session),
    paperMetrics: {
      realizedPnl: session.realizedPnl,
      unrealizedPnl: positionMonitoring.unrealizedPnlAvailable
        ? positionMonitoring.unrealizedPnlUsdt
        : null,
      tradeCount: session.tradeCount,
      evaluationCoverage: {
        available: hasEvaluationCoverage,
        startedAt: hasEvaluationCoverage ? session.evaluationTrackingStartedAt! : null,
        signalCount: hasEvaluationCoverage ? session.signalCount : null,
        evaluationCount: hasEvaluationCoverage ? session.evaluationCount ?? null : null,
      },
      realizedMaxDrawdownPct: hasDrawdownCoverage
        ? session.realizedMaxDrawdownPct
        : null,
      realizedDrawdownTrackingStartedAt: hasDrawdownCoverage
        ? session.realizedDrawdownTrackingStartedAt
        : null,
    },
    backtestBaseline: baseline.status === "verified"
      ? {
          status: "verified",
          runId: baseline.runId,
          symbol: baseline.symbol,
          timeframe: baseline.timeframe,
          metrics: { ...baseline.metrics },
        }
      : { status: baseline.status },
  };

  return {
    snapshot,
    session,
    unrealizedPnl: snapshot.paperMetrics.unrealizedPnl,
    expectedTrades: baseline.status === "verified"
      ? baseline.metrics.tradeCount
      : null,
    expectedMdd: baseline.status === "verified" && baseline.metrics.mdd !== null
      ? Math.abs(baseline.metrics.mdd)
      : null,
    realizedMdd: snapshot.paperMetrics.realizedMaxDrawdownPct === null
      ? null
      : snapshot.paperMetrics.realizedMaxDrawdownPct / 100,
  };
}

/** Resolve proposal metadata at every Search creation boundary; never trust submitted metrics. */
export function resolvePaperResearchBasisForCreate(
  body: unknown,
  actor: ResourceActor,
): PaperResearchBasisSnapshot | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const rawBasis = record.researchBasis;
  if (!rawBasis || typeof rawBasis !== "object" || Array.isArray(rawBasis) ||
    (rawBasis as Record<string, unknown>).source !== "paper") return null;
  const basis = rawBasis as Record<string, unknown>;
  if (!record.operatorPlan || typeof record.operatorPlan !== "object" || Array.isArray(record.operatorPlan)) {
    throw new PaperResearchBasisError(
      "Paper 후속 탐색 근거를 저장할 작업 계획이 필요합니다.",
      "MARKET_CONTEXT_MISSING",
      400,
    );
  }
  const sessionId = typeof basis.paperSessionId === "string" ? basis.paperSessionId.trim() : "";
  if (!sessionId) {
    throw new PaperResearchBasisError(
      "Paper 후속 탐색에는 저장된 Paper 세션 ID가 필요합니다.",
      "NOT_FOUND",
      404,
    );
  }
  const resolved = loadPaperResearchBasis(sessionId, actor);
  const symbols = Array.isArray(record.symbols)
    ? record.symbols.filter((symbol): symbol is string => typeof symbol === "string")
    : [];
  if (
    symbols.length !== 1 || symbols[0]?.trim().toUpperCase() !== resolved.snapshot.symbol ||
    record.timeframe !== resolved.snapshot.timeframe
  ) {
    throw new PaperResearchBasisError(
      "Paper 후속 탐색의 심볼과 타임프레임은 해당 Paper 세션과 일치해야 합니다.",
      "MARKET_CONTEXT_MISSING",
      400,
    );
  }
  if (basis.strategyId !== undefined && basis.strategyId !== resolved.snapshot.strategyId) {
    throw new PaperResearchBasisError(
      "Paper 세션의 전략과 후속 탐색 기준이 일치하지 않습니다.",
      "NOT_FOUND",
      404,
    );
  }
  return resolved.snapshot;
}
