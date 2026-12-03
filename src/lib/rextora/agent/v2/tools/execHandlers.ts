/**
 * Write tool handlers — thin adapters over existing APIs only.
 * Never Live, never exchange, never SAFE mutation.
 */

import {
  cancelStrategySearchJobApi,
  createStrategySearchJobApi,
  findSearchJobByCreationIdempotencyKey,
  hasSearchCreationReservation,
  getStrategySearchJobApi,
  pauseStrategySearchJobApi,
  resumeStrategySearchJobApi,
  startStrategySearchJobApi,
} from "@/src/lib/rextora/strategySearch/jobApiService";
import { createAgentSearchStartCorrelation } from "@/src/lib/rextora/strategySearch/jobExecutionOwnership";
import { resolvePaperResearchBasisForCreate } from "@/src/lib/rextora/strategySearch/paperResearchBasis";
import { resolveBacktestResearchBasisForCreate } from "@/src/lib/rextora/strategySearch/backtestResearchBasis";
import { resolveStrategyResearchBasisForCreate } from "@/src/lib/rextora/strategySearch/strategyResearchBasis";
import type { SearchSettingSourceSnapshot } from "@/src/lib/rextora/strategySearch/searchPlan";
import {
  promoteTopResearchResults,
  buildResearchResultsSummary,
  registerTrialForBacktest,
} from "@/src/lib/rextora/strategySearch/researchResultsSummary";
import { getSearchTrial } from "@/src/lib/rextora/strategySearch/jobStore";
import {
  runHeldOutCandidateSetValidation,
  runHeldOutValidation,
} from "@/src/lib/rextora/strategySearch/heldOutValidationService";
import { runBacktestExecutionJob } from "@/src/lib/rextora/backtest/backtestExecutionJobRunner";
import { createBacktestExecutionJob } from "@/src/lib/rextora/backtest/backtestExecutionJobStore";
import { createAgentBacktestExecutionRef } from "@/src/lib/rextora/backtest/backtestExecutionRef";
import { recoverOrResumeAgentBacktest } from "@/src/lib/rextora/backtest/agentBacktestRecovery";
import { defaultBacktestOpenTimeRange } from "@/src/lib/rextora/backtest/backtestDateRange";
import { computeStrategyHash } from "@/src/lib/rextora/strategy/strategyHash";
import { storedToDefinition } from "@/src/lib/rextora/strategy/definition/bridge";
import type { BacktestConfig } from "@/src/lib/rextora/backtest/backtestTypes";
import { DEFAULT_BACKTEST_BALANCE } from "@/src/lib/rextora/backtest/backtestDefaults";
import {
  DEFAULT_COST_STRESS_MULTIPLIERS,
  normalizeCostAssumptions,
  resolveEffectiveRates,
} from "@/src/lib/rextora/backtest/costAssumptions";
import { validateBacktestCalendarRange } from "@/src/lib/rextora/backtest/backtestDateRange";
import {
  approveAndStartPaperSession,
  pausePaperSessionService,
  preparePaperFromResults,
  resumePaperSessionService,
  stopPaperSessionService,
} from "@/src/lib/rextora/paper/paperSessionService";
import {
  getStrategyById,
  setStrategyLibraryArchived,
  strategyLibraryArchiveOperationFingerprint,
  strategyRenameOperationFingerprint,
  updateStrategyDisplayMeta,
} from "@/src/lib/rextora/strategy/strategyStore";
import {
  deleteStrategyWithSafety,
  previewStrategyDeletion,
} from "@/src/lib/rextora/strategySearch/strategyDeletionSafety";
import type { ToolContext } from "./toolContext";
import { rebuildMemoryIndex, resetVerifiedMemory } from "../memory";
import { buildNewSearchPlan } from "../reasoning/toolPlanBuilder";
import { buildSearchPlanDraft } from "../../searchPlanDraft";
import { assertAgentSearchJobAccess } from "./searchResourceAccess";
import { canExecuteStoredStrategy, canWriteStoredStrategy } from "@/src/lib/rextora/auth/searchResourceAccess";
import { roleHasPermission } from "@/src/lib/rextora/auth/permissions";
import {
  getWalkForwardProtocol,
  saveWalkForwardProtocol,
} from "@/src/lib/rextora/strategySearch/walkForwardProtocolStore";
import { getWalkForwardRunState } from "@/src/lib/rextora/strategySearch/walkForwardRunStore";
import {
  createWalkForwardProtocol,
  isWalkForwardProtocolIntegrityValid,
  type WalkForwardProtocolInput,
} from "@/src/lib/rextora/strategySearch/walkForwardProtocol";
import { getJobExecutionProfile } from "@/src/lib/rextora/strategySearch/jobExecutionProfile";
import { getSearchPlan } from "@/src/lib/rextora/strategySearch/searchPlan";
import { startWalkForwardResearchInBackground } from "@/src/lib/rextora/strategySearch/walkForwardRunner";

const PATTERN_ALIASES: Record<string, string> = {
  fair_value_gap: "fvg",
  fvg: "fvg",
  order_block: "order_block",
  orderblock: "order_block",
  support_resistance: "support_resistance",
  trendline: "trendline",
  liquidity: "liquidity",
  structure: "structure",
  demand: "demand",
  supply: "supply",
};

function isCanonicalSearchCreateBody(
  body: Record<string, unknown>,
): boolean {
  return (
    typeof body.searchVersion === "string" &&
    typeof body.strategyTemplateId === "string" &&
    Array.isArray(body.symbols) &&
    body.symbols.length > 0 &&
    typeof body.dataVersion === "string" &&
    typeof body.seed === "number" &&
    body.passPolicy != null &&
    typeof body.passPolicy === "object" &&
    body.jitterConfig != null &&
    typeof body.jitterConfig === "object" &&
    body.operatorPlan != null &&
    typeof body.operatorPlan === "object"
  );
}

/** Expand provider shorthand createBody into the canonical job API payload. */
export function normalizeSearchCreateBody(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  if (isCanonicalSearchCreateBody(raw)) return raw;
  const symbol =
    typeof raw.symbol === "string" && raw.symbol.trim()
      ? raw.symbol.trim()
      : Array.isArray(raw.symbols) && typeof raw.symbols[0] === "string"
        ? raw.symbols[0]
        : "BTCUSDT";
  const timeframe =
    typeof raw.timeframe === "string" && raw.timeframe.trim()
      ? raw.timeframe.trim()
      : "15m";
  const patterns = Array.isArray(raw.patterns)
    ? raw.patterns
        .filter((p): p is string => typeof p === "string")
        .map((p) => PATTERN_ALIASES[p] ?? PATTERN_ALIASES[p.toLowerCase()] ?? p)
    : undefined;
  const { draft } = buildNewSearchPlan({
    symbol,
    timeframe,
    patternSpaceIds: patterns && patterns.length > 0 ? patterns : undefined,
  });
  const normalized = draft.createBody as Record<string, unknown>;
  // Source lineage is opaque proposal metadata, not a search-plan input. Keep
  // the reference through shorthand expansion so the execution boundary can
  // re-resolve and validate it against persisted owner-authorized state.
  return raw.researchBasis && typeof raw.researchBasis === "object" && !Array.isArray(raw.researchBasis)
    ? { ...normalized, researchBasis: raw.researchBasis }
    : normalized;
}

export async function handleMemoryReset(
  _input: Record<string, unknown>,
  ctx: ToolContext,
) {
  if (!ctx.sessionId) throw new Error("MEMORY_SESSION_REQUIRED");
  const removedFiles = resetVerifiedMemory(ctx.sessionId);
  const index = rebuildMemoryIndex(ctx.sessionId);
  return { reset: true, removedFiles, remainingRecords: index.entries.length };
}

export async function handleSearchCreate(input: Record<string, unknown>, ctx: ToolContext) {
  if (!ctx.userId) throw new Error("AGENT_ACTOR_REQUIRED");
  const rawBody = (input.createBody ?? input) as Record<string, unknown>;
  const createBody = normalizeSearchCreateBody(rawBody);
  const researchObjectiveKo =
    typeof input.researchObjectiveKo === "string"
      ? input.researchObjectiveKo
      : null;
  if (researchObjectiveKo?.trim()) {
    const objectiveDraft = buildSearchPlanDraft({
      requestedSymbol: Array.isArray(createBody.symbols) && typeof createBody.symbols[0] === "string"
        ? createBody.symbols[0]
        : null,
      requestedTimeframe: typeof createBody.timeframe === "string" ? createBody.timeframe : null,
      researchObjectiveKo,
    });
    const unresolvedObjectiveTerms = [
      ...objectiveDraft.unresolvedConstraintTerms,
      ...objectiveDraft.unresolvedBudgetTerms,
      ...objectiveDraft.unresolvedCostTerms,
      ...objectiveDraft.unresolvedPeriodTerms,
    ];
    const unresolvedMarketRequirement = objectiveDraft.validationIssues.some((issue) =>
      /(?:명시된 심볼|명시된 타임프레임|지원하지 않는 심볼|지원하지 않는 타임프레임)/.test(issue),
    );
    if (unresolvedObjectiveTerms.length > 0 || unresolvedMarketRequirement) {
      throw new Error(
        `SEARCH_OBJECTIVE_REQUIREMENTS_UNRESOLVED: ${[...unresolvedObjectiveTerms, ...objectiveDraft.validationIssues.filter((issue) => /(?:명시된 심볼|명시된 타임프레임|지원하지 않는 심볼|지원하지 않는 타임프레임)/.test(issue))].join("; ")}`,
      );
    }
  }
  const idempotencyKey = ctx.approvalId
    ? `${ctx.sessionId ?? "sessionless"}:${ctx.approvalId}:search.create`
    : null;
  try {
    const paperResearchBasis = resolvePaperResearchBasisForCreate(createBody, {
      userId: ctx.userId,
      role: ctx.userRole ?? undefined,
    });
    const backtestResearchBasis = resolveBacktestResearchBasisForCreate(createBody, {
      userId: ctx.userId,
      role: ctx.userRole ?? undefined,
    });
    const strategyResearchBasis = resolveStrategyResearchBasisForCreate(createBody, {
      userId: ctx.userId,
      role: ctx.userRole ?? undefined,
    });
    const job = createStrategySearchJobApi(createBody, {
      ownerUserId: ctx.userId,
      ...(paperResearchBasis ? { paperResearchBasis } : {}),
      ...(backtestResearchBasis ? { backtestResearchBasis } : {}),
      ...(strategyResearchBasis ? { strategyResearchBasis } : {}),
      ...(researchObjectiveKo ? { researchObjectiveKo } : {}),
      ...(Array.isArray(input.researchHypotheses)
        ? { researchHypotheses: input.researchHypotheses }
        : {}),
      ...(Array.isArray(input.settingSourceSnapshot)
        ? { settingSourceSnapshot: input.settingSourceSnapshot as SearchSettingSourceSnapshot[] }
        : {}),
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
    return {
      jobId: job.id,
      status: job.status,
      name: job.searchName,
      symbol: job.symbols?.[0] ?? null,
      symbols: job.symbols,
      timeframe: job.timeframe,
    };
  } catch (err) {
    // Preserve validation details in the tool-error message so audits and
    // operator evidence can identify the exact createBody defect.
    const details =
      err &&
      typeof err === "object" &&
      "details" in err &&
      Array.isArray((err as { details?: unknown }).details)
        ? (err as { details: string[] }).details.filter(
            (d): d is string => typeof d === "string" && d.trim().length > 0,
          )
        : [];
    if (err instanceof Error && details.length > 0) {
      throw new Error(`${err.message}: ${details.join("; ")}`);
    }
    throw err;
  }
}

/** Reconcile or safely replay the exact owner/approval-keyed Search create request. */
export async function recoverSearchCreate(
  _input: Record<string, unknown>,
  ctx: ToolContext,
) {
  if (!ctx.userId || !ctx.approvalId) return null;
  const job = findSearchJobByCreationIdempotencyKey({
    ownerUserId: ctx.userId,
    idempotencyKey: `${ctx.sessionId ?? "sessionless"}:${ctx.approvalId}:search.create`,
  });
  // The API reserves a deterministic job identity from the authenticated owner,
  // approval key, and complete request before writing the job. If the process
  // stopped in that narrow window, replay through the same validated handler;
  // the API/store locks and request hash make concurrent retries converge on
  // that one exact job. This is not a generic recovery fallback for other tools.
  if (!job) {
    const idempotencyKey = `${ctx.sessionId ?? "sessionless"}:${ctx.approvalId}:search.create`;
    if (!hasSearchCreationReservation({ ownerUserId: ctx.userId, idempotencyKey })) return null;
    return handleSearchCreate(_input, ctx);
  }
  const executionProfile = getJobExecutionProfile(job.id);
  const searchPlan = getSearchPlan(job.id);
  if (
    job.status === "queued" && job.checkpoint.completedIterations === 0 &&
    (!executionProfile || !searchPlan)
  ) {
    // A durable job record precedes its execution profile and plan sidecars.
    // On process loss in that window, the approval replay must finish the
    // exact validated create request rather than treating the job JSON alone
    // as a complete create result. The handler revalidates the owner/key
    // reservation hash; do not reconstruct sidecars for jobs that have started.
    return handleSearchCreate(_input, ctx);
  }
  return {
    jobId: job.id,
    status: job.status,
    name: job.searchName,
    symbol: job.symbols?.[0] ?? null,
    symbols: job.symbols,
    timeframe: job.timeframe,
  };
}

export async function handleSearchStart(input: Record<string, unknown>, ctx: ToolContext) {
  const jobId = String(input.jobId ?? "");
  const current = assertAgentSearchJobAccess(jobId, ctx, "write");
  if (!roleHasPermission(ctx.userRole ?? "viewer", "research:run")) {
    throw new Error("SEARCH_PERMISSION_DENIED");
  }
  let started;
  try {
    const agentStartCorrelation =
      ctx.userId && ctx.sessionId && ctx.approvalId && ctx.toolIdempotencyKey
        ? createAgentSearchStartCorrelation({
            jobId,
            ownerUserId: ctx.userId,
            sessionId: ctx.sessionId,
            approvalId: ctx.approvalId,
            toolIdempotencyKey: ctx.toolIdempotencyKey,
          })
        : undefined;
    const executionDeps = agentStartCorrelation ? { agentStartCorrelation } : undefined;
    started =
      current.status === "paused" || current.status === "interrupted"
        ? executionDeps
          ? resumeStrategySearchJobApi(jobId, executionDeps)
          : resumeStrategySearchJobApi(jobId)
        : executionDeps
          ? startStrategySearchJobApi(jobId, executionDeps)
          : startStrategySearchJobApi(jobId);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "";
    const details =
      error && typeof error === "object" && "details" in error &&
      Array.isArray((error as { details?: unknown }).details)
        ? (error as { details: unknown[] }).details
            .filter((detail): detail is string => typeof detail === "string")
            .filter((detail) =>
              detail.startsWith("미적용 요구:") ||
              detail.startsWith("미해결 요구:") ||
              detail === "연구 목표와 저장된 설정의 증거 연결이 없거나 최신이 아닙니다.",
            )
        : [];
    if (
      error instanceof Error &&
      errorMessage === "사용자 연구 목표의 필수 조건이 저장된 탐색 설정에서 확인되지 않아 실행을 차단했습니다." &&
      details.length > 0
    ) {
      throw new Error(`${errorMessage} ${details.join("; ")}`);
    }
    throw error;
  }
  return {
    jobId: started.id,
    status: started.status,
    name: started.searchName,
  };
}

export async function handleSearchPause(input: Record<string, unknown>, ctx: ToolContext) {
  const jobId = String(input.jobId ?? "");
  assertAgentSearchJobAccess(jobId, ctx, "write");
  const paused = pauseStrategySearchJobApi(jobId);
  return {
    jobId: paused.id,
    status: paused.status,
  };
}

export async function handleSearchCancel(input: Record<string, unknown>, ctx: ToolContext) {
  const jobId = String(input.jobId ?? "");
  assertAgentSearchJobAccess(jobId, ctx, "write");
  const cancelled = cancelStrategySearchJobApi(jobId);
  return {
    jobId: cancelled.id,
    status: cancelled.status,
  };
}

/** Recover only a persisted Search control transition; never issue it twice. */
function recoverSearchControlState(
  input: Record<string, unknown>,
  ctx: ToolContext,
  toolId: "search.pause" | "search.cancel",
) {
  const jobId = String(input.jobId ?? "");
  const job = assertAgentSearchJobAccess(jobId, ctx, "write");
  if (job.ownerUserId !== ctx.userId) return null;
  const expectedStatuses = toolId === "search.pause"
    ? ["pause_requested", "paused"]
    : ["cancel_requested", "cancelling", "cancelled"];
  if (!expectedStatuses.includes(job.status)) return null;
  return { jobId: job.id, status: job.status };
}

export async function recoverSearchPause(input: Record<string, unknown>, ctx: ToolContext): Promise<unknown> {
  return recoverSearchControlState(input, ctx, "search.pause");
}

export async function recoverSearchCancel(input: Record<string, unknown>, ctx: ToolContext): Promise<unknown> {
  return recoverSearchControlState(input, ctx, "search.cancel");
}

/** Explicitly run the existing frozen-candidate held-out validation service. */
export async function handleResearchValidateCandidate(
  input: Record<string, unknown>,
  ctx: ToolContext,
) {
  if (!ctx.approved || !ctx.approvalId) throw new Error("RESEARCH_VALIDATION_APPROVAL_REQUIRED");
  const jobId = String(input.jobId ?? "");
  const candidateRank = Number(input.candidateRank);
  if (!Number.isInteger(candidateRank) || candidateRank < 1 || candidateRank > 10) {
    throw new Error("RESEARCH_VALIDATION_CANDIDATE_RANK_INVALID");
  }
  const job = assertAgentSearchJobAccess(jobId, ctx, "write");
  if (job.status !== "completed") throw new Error("SEARCH_JOB_NOT_COMPLETED");
  const candidate = buildResearchResultsSummary(jobId).top10[candidateRank - 1];
  if (!candidate?.finalRecommendable) throw new Error("NO_QUALIFIED_CANDIDATE");
  const expectedIteration = Number(input.expectedIteration);
  const expectedParamsHash = typeof input.expectedParamsHash === "string"
    ? input.expectedParamsHash.trim()
    : "";
  const trial = Number.isSafeInteger(expectedIteration) && expectedIteration >= 0
    ? getSearchTrial(jobId, expectedIteration)
    : null;
  if (
    !Number.isSafeInteger(expectedIteration) || expectedIteration < 0 || !expectedParamsHash
  ) {
    throw new Error("RESEARCH_VALIDATION_CANDIDATE_BINDING_REQUIRED");
  }
  if (
    candidate.iteration !== expectedIteration || candidate.paramsHash !== expectedParamsHash ||
    !trial || trial.jobId !== jobId || trial.iteration !== expectedIteration ||
    trial.paramsHash !== expectedParamsHash || trial.candidateId !== candidate.candidateId
  ) {
    throw new Error("RESEARCH_VALIDATION_CANDIDATE_CHANGED_SINCE_APPROVAL");
  }

  const result = await runHeldOutValidation(jobId, {
    candidateId: candidate.candidateId,
    iteration: candidate.iteration,
  });
  return {
    jobId,
    candidateRank,
    candidateName: candidate.displayAlias,
    symbol: candidate.symbol,
    timeframe: candidate.timeframe,
    status: result.status,
    recommendationEligible: false,
    sampleSufficient: result.sampleSufficient,
    evaluatedWindows: result.evaluation?.windows.map((window) => ({
      windowLabel: window.window?.label ?? "독립 검증 구간",
      symbol: window.symbol,
      timeframe: window.timeframe,
      tradeCount: window.metrics.trades,
      totalReturn: window.metrics.totalReturn,
      mdd: window.metrics.mdd,
      profitFactor: window.metrics.profitFactor,
    })) ?? [],
    nextStepKo: "독립 검증 결과는 추천, Paper 승인, Live 승인 자격을 부여하지 않습니다. 전체 저장 보고서를 다시 확인하세요.",
  };
}

/** Approval-bound validation of a fixed, exact candidate set; no winner selection. */
export async function handleResearchValidateCandidateSet(
  input: Record<string, unknown>,
  ctx: ToolContext,
) {
  if (!ctx.approved || !ctx.approvalId) throw new Error("RESEARCH_VALIDATION_APPROVAL_REQUIRED");
  const jobId = typeof input.jobId === "string" ? input.jobId : "";
  const job = assertAgentSearchJobAccess(jobId, ctx, "write");
  if (job.status !== "completed") throw new Error("SEARCH_JOB_NOT_COMPLETED");
  if (!Array.isArray(input.candidates) || input.candidates.length < 2 || input.candidates.length > 10) {
    throw new Error("RESEARCH_VALIDATION_CANDIDATE_SET_SIZE_INVALID");
  }
  const summary = buildResearchResultsSummary(jobId);
  const selections = input.candidates.map((value) => {
    if (value == null || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("RESEARCH_VALIDATION_CANDIDATE_BINDING_REQUIRED");
    }
    const binding = value as Record<string, unknown>;
    const candidateRank = binding.candidateRank;
    const iteration = binding.iteration;
    const candidateId = typeof binding.candidateId === "string" ? binding.candidateId : "";
    const paramsHash = typeof binding.paramsHash === "string" ? binding.paramsHash : "";
    const candidate = typeof candidateRank === "number" && Number.isSafeInteger(candidateRank) && candidateRank > 0 && candidateRank <= 10
      ? summary.top10[candidateRank - 1]
      : null;
    const trial = typeof iteration === "number" && Number.isSafeInteger(iteration) && iteration >= 0 ? getSearchTrial(jobId, iteration) : null;
    if (
      !candidate?.finalRecommendable || candidate.candidateId !== candidateId ||
      candidate.iteration !== iteration || candidate.paramsHash !== paramsHash ||
      !trial || trial.jobId !== jobId || trial.candidateId !== candidateId ||
      trial.iteration !== iteration || trial.paramsHash !== paramsHash
    ) throw new Error("RESEARCH_VALIDATION_CANDIDATE_CHANGED_SINCE_APPROVAL");
    return { candidateRank: candidateRank as number, candidateId, iteration: iteration as number, paramsHash, displayName: candidate.displayAlias };
  });
  const ranks = selections.map(({ candidateRank }) => candidateRank);
  if (new Set(ranks).size !== ranks.length || ranks.some((rank, index) => index > 0 && rank <= ranks[index - 1]!)) {
    throw new Error("RESEARCH_VALIDATION_CANDIDATE_SET_ORDER_INVALID");
  }
  const result = await runHeldOutCandidateSetValidation(
    jobId,
    selections.map(({ displayName: _displayName, ...selection }) => selection),
  );
  return {
    jobId,
    status: result.status,
    recommendationEligible: false,
    comparisonOnly: true,
    rankingCompatibilityGroup: result.rankingCompatibilityGroup,
    candidates: result.candidates.map((candidate) => ({
      rank: candidate.rank,
      name: selections.find((selection) => selection.candidateRank === candidate.rank)?.displayName ?? `후보 ${candidate.rank}`,
      status: candidate.status,
      sampleSufficient: candidate.sampleSufficient,
      evaluatedWindows: candidate.evaluatedWindows,
    })),
    nextStepKo: "이 결과는 고정 후보 집합의 독립 비교 근거이며 우승 후보·추천·Paper/Live 승인 자격을 만들지 않습니다.",
  };
}

/** Reserve an approved bounded protocol for a newly created, owner-scoped queued job. */
export async function handleResearchReserveWalkForward(
  input: Record<string, unknown>,
  ctx: ToolContext,
) {
  if (!ctx.approved || !ctx.approvalId) throw new Error("WALK_FORWARD_APPROVAL_REQUIRED");
  if (!ctx.userId || !roleHasPermission(ctx.userRole ?? "viewer", "research:run")) {
    throw new Error("WALK_FORWARD_PERMISSION_DENIED");
  }
  const jobId = String(input.jobId ?? "");
  const job = assertAgentSearchJobAccess(jobId, ctx, "write");
  if (job.status !== "queued" || job.startedAt != null || job.checkpoint.completedIterations !== 0) {
    throw new Error("WALK_FORWARD_PROTOCOL_STATE_MISMATCH");
  }
  const profile = getJobExecutionProfile(jobId);
  if (!profile || profile.dataRef.source !== "binance_historical") {
    throw new Error("WALK_FORWARD_EXECUTION_PROFILE_MISSING");
  }
  if (!input.protocolRequest || typeof input.protocolRequest !== "object" || Array.isArray(input.protocolRequest)) {
    throw new Error("WALK_FORWARD_PROTOCOL_REQUEST_INVALID");
  }
  const request = input.protocolRequest as Omit<WalkForwardProtocolInput,
    "ownerUserId" | "sourceJobId" | "symbols" | "timeframe" | "dataAvailable" | "createdAt">;
  const protocol = createWalkForwardProtocol({
    ...request,
    createdAt: job.createdAt,
    ownerUserId: ctx.userId,
    sourceJobId: job.id,
    symbols: [...job.config.symbols],
    timeframe: job.config.timeframe,
    dataAvailable: {
      fromOpenTime: profile.dataRef.availableFrom,
      toOpenTime: profile.dataRef.availableTo,
    },
  });
  const persisted = saveWalkForwardProtocol(protocol);
  return {
    jobId,
    status: "reserved",
    foldCount: persisted.folds.length,
    maxExperimentsPerFold: persisted.executionBudget.maxExperimentsPerFold,
    maxRuntimeMsPerFold: persisted.executionBudget.maxRuntimeMsPerFold,
    maxConcurrency: persisted.executionBudget.maxConcurrency,
    maxRetries: persisted.executionBudget.maxRetries,
    recommendationEligible: false,
  };
}

/** Start only an owner-linked, already-persisted bounded Walk-Forward protocol. */
export async function handleResearchStartWalkForward(
  input: Record<string, unknown>,
  ctx: ToolContext,
) {
  if (!ctx.approved || !ctx.approvalId) throw new Error("WALK_FORWARD_APPROVAL_REQUIRED");
  if (!ctx.userId || !roleHasPermission(ctx.userRole ?? "viewer", "research:run")) {
    throw new Error("WALK_FORWARD_PERMISSION_DENIED");
  }
  const jobId = String(input.jobId ?? "");
  const job = assertAgentSearchJobAccess(jobId, ctx, "write");
  const protocol = getWalkForwardProtocol(jobId, ctx.userId);
  if (
    !protocol ||
    protocol.ownerUserId !== ctx.userId ||
    protocol.sourceJobId !== jobId ||
    !isWalkForwardProtocolIntegrityValid(protocol)
  ) {
    throw new Error("WALK_FORWARD_PROTOCOL_NOT_FOUND");
  }

  const current = getWalkForwardRunState(jobId, ctx.userId);
  if (current && ["completed", "insufficient_evidence", "no_recommendation", "failed"].includes(current.status)) {
    return {
      jobId,
      status: current.status,
      foldCount: current.folds.length,
      completedFoldCount: current.folds.filter((fold) =>
        ["evaluated", "insufficient_evidence", "no_candidate", "failed"].includes(fold.status),
      ).length,
      recommendationEligible: false,
      alreadyTerminal: true,
      nextStepKo: "저장된 구간별 증거와 실패 또는 미충족 사유를 검토하세요. 완료 상태는 추천이나 Paper/Live 승인 자격이 아닙니다.",
    };
  }
  if (!current && (job.status !== "queued" || job.startedAt != null)) {
    throw new Error("WALK_FORWARD_PROTOCOL_STATE_MISMATCH");
  }

  const launch = startWalkForwardResearchInBackground(jobId, ctx.userId);
  return {
    jobId,
    status: launch.state.status,
    foldCount: launch.state.folds.length,
    completedFoldCount: launch.state.folds.filter((fold) =>
      ["evaluated", "insufficient_evidence", "no_candidate", "failed"].includes(fold.status),
    ).length,
    recommendationEligible: false,
    alreadyRunning: launch.alreadyRunning,
    nextStepKo: "진행 상태와 각 폴드의 저장 증거를 확인하세요. 워크포워드 실행 자체는 추천 또는 Paper/Live 승인 자격을 부여하지 않습니다.",
  };
}

export async function handleBacktestRun(input: Record<string, unknown>, ctx: ToolContext) {
  const strategyId = String(input.strategyId ?? "");
  const strategy = getStrategyById(strategyId);
  if (!strategy) {
    throw new Error(`STRATEGY_NOT_FOUND:${strategyId}`);
  }
  if (!ctx.userId || !canExecuteStoredStrategy({ userId: ctx.userId, role: ctx.userRole ?? undefined }, strategy)) {
    throw new Error("STRATEGY_EXECUTION_ACCESS_DENIED");
  }

  const symbol =
    typeof input.symbol === "string"
      ? input.symbol.trim().toUpperCase()
      : "BTCUSDT";
  const timeframe =
    typeof input.timeframe === "string"
      ? input.timeframe
      : strategy.timeframe ?? "15m";

  const hasOpenTimeBounds =
    Object.prototype.hasOwnProperty.call(input, "fromOpenTime") ||
    Object.prototype.hasOwnProperty.call(input, "toOpenTime");
  const hasCalendarBounds =
    Object.prototype.hasOwnProperty.call(input, "startDate") ||
    Object.prototype.hasOwnProperty.call(input, "endDate");
  if (hasOpenTimeBounds && hasCalendarBounds) {
    throw new Error("BACKTEST_DATE_RANGE_AMBIGUOUS");
  }
  let fromOpenTime: number | undefined;
  let toOpenTime: number | undefined;
  if (hasOpenTimeBounds) {
    if (
      typeof input.fromOpenTime !== "number" ||
      !Number.isFinite(input.fromOpenTime) ||
      typeof input.toOpenTime !== "number" ||
      !Number.isFinite(input.toOpenTime) ||
      input.fromOpenTime >= input.toOpenTime
    ) {
      throw new Error("BACKTEST_DATE_RANGE_INVALID");
    }
    fromOpenTime = input.fromOpenTime;
    toOpenTime = input.toOpenTime;
  } else if (hasCalendarBounds) {
    if (typeof input.startDate !== "string" || typeof input.endDate !== "string") {
      throw new Error("BACKTEST_DATE_RANGE_INVALID");
    }
    const range = validateBacktestCalendarRange(input.startDate, input.endDate);
    if (!range.ok) throw new Error(`BACKTEST_DATE_RANGE_INVALID:${range.code}`);
    fromOpenTime = range.fromOpenTime;
    toOpenTime = range.toOpenTime;
  }

  const resolvedRange = fromOpenTime == null || toOpenTime == null
    ? defaultBacktestOpenTimeRange(timeframe)
    : null;
  const optionalRate = (key: string): number | undefined => {
    const value = input[key];
    if (value == null) return undefined;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`BACKTEST_COST_ARGUMENT_INVALID:${key}`);
    }
    return value;
  };
  const optionalBoolean = (key: string): boolean | undefined => {
    const value = input[key];
    if (value == null) return undefined;
    if (typeof value !== "boolean") {
      throw new Error(`BACKTEST_COST_ARGUMENT_INVALID:${key}`);
    }
    return value;
  };
  const costAssumptions = normalizeCostAssumptions({
    feeRate: optionalRate("feeRate"),
    slippageRate: optionalRate("slippageRate"),
    fundingRate: optionalRate("fundingRate"),
    applyFunding: optionalBoolean("applyFunding"),
    applySpread: optionalBoolean("applySpread"),
    spreadRate: optionalRate("spreadRate"),
    costGuardK: optionalRate("costGuardK"),
  });
  const effectiveCostRates = resolveEffectiveRates(costAssumptions);
  const rawCostStressMultipliers = input.costStressMultipliers;
  if (rawCostStressMultipliers != null && !Array.isArray(rawCostStressMultipliers)) {
    throw new Error("BACKTEST_COST_ARGUMENT_INVALID:costStressMultipliers");
  }
  if (
    Array.isArray(rawCostStressMultipliers) &&
    (rawCostStressMultipliers.length > 8 || rawCostStressMultipliers.some((multiplier) =>
      typeof multiplier !== "number" || !Number.isFinite(multiplier) || multiplier <= 0,
    ))
  ) {
    throw new Error("BACKTEST_COST_ARGUMENT_INVALID:costStressMultipliers");
  }
  const costStressMultipliers = Array.isArray(rawCostStressMultipliers) && rawCostStressMultipliers.length > 0
    ? [...rawCostStressMultipliers] as number[]
    : [...DEFAULT_COST_STRESS_MULTIPLIERS];
  const config: BacktestConfig = {
    strategyId,
    symbols: [symbol],
    timeframe,
    fromOpenTime: fromOpenTime ?? resolvedRange!.fromOpenTime,
    toOpenTime: toOpenTime ?? resolvedRange!.toOpenTime,
    balance: typeof input.balance === "number" ? input.balance : DEFAULT_BACKTEST_BALANCE,
    feeRate: effectiveCostRates.feeRate,
    slippageRate: effectiveCostRates.slippageRate,
    fundingRate: effectiveCostRates.fundingRate,
    applyFunding: effectiveCostRates.applyFunding,
    applySpread: effectiveCostRates.applySpread,
    spreadRate: effectiveCostRates.spreadRate,
    costStressMultipliers,
    costGuardK: effectiveCostRates.costGuardK,
    costAssumptions,
    dataMode: "binance",
  };

  const agentExecutionRef = createAgentBacktestExecutionRef(input, ctx);
  if (!agentExecutionRef) throw new Error("BACKTEST_IDEMPOTENCY_CONTEXT_REQUIRED");
  const strategyHash =
    typeof strategy.strategyHash === "string" && /^[a-f0-9]{64}$/.test(strategy.strategyHash)
      ? strategy.strategyHash
      : computeStrategyHash(storedToDefinition(strategy));
  const created = createBacktestExecutionJob({
    ownerUserId: ctx.userId,
    idempotencyKey: agentExecutionRef,
    agentExecutionRef,
    strategyHash,
    config,
  });
  const result = await runBacktestExecutionJob(created.job.id, ctx.userId);
  return {
    runId: result.run.id,
    strategyId,
    symbol,
    timeframe,
    status: result.run.status ?? "completed",
    exchangeCalled: false,
  };
}

/** Reconcile a completed result only; never reruns an unknown Backtest. */
export async function recoverBacktestRun(input: Record<string, unknown>, ctx: ToolContext) {
  return (await recoverOrResumeAgentBacktest(input, ctx))?.data ?? null;
}

export async function handlePaperPrepare(
  input: Record<string, unknown>,
  ctx: ToolContext,
) {
  if (!ctx.userId) throw new Error("AGENT_ACTOR_REQUIRED");
  const strategyId = String(input.strategyId ?? "");
  const strategyHash = typeof input.strategyHash === "string"
    ? input.strategyHash.trim()
    : "";
  if (!strategyHash) throw new Error("PAPER_STRATEGY_HASH_REQUIRED");
  const prepared = preparePaperFromResults({
    strategyId,
    idempotencyKey: ctx.toolIdempotencyKey ?? undefined,
    expectedStrategyHash: strategyHash,
    backtestRunId:
      typeof input.backtestRunId === "string" ? input.backtestRunId : null,
    backtestResultId:
      typeof input.backtestResultId === "string"
        ? input.backtestResultId
        : null,
    symbol: typeof input.symbol === "string" ? input.symbol : null,
    timeframe:
      typeof input.timeframe === "string" ? input.timeframe : null,
    sourceResearchJobId:
      typeof input.sourceResearchJobId === "string"
        ? input.sourceResearchJobId
        : null,
    sourceTrialIteration:
      typeof input.sourceTrialIteration === "number"
        ? input.sourceTrialIteration
        : null,
    requireEmptySlot: true,
  }, {
    actor: { userId: ctx.userId, role: ctx.userRole ?? undefined },
  });

  return {
    strategyId: prepared.strategy.id,
    sessionId: prepared.session.id ?? prepared.session.sessionId,
    status: prepared.session.status,
    exchangeCalled: prepared.session.exchangeCalled ?? false,
    paperApprovalDeepLink: prepared.paperApprovalDeepLink,
    executorStarted: false,
  };
}

function paperControlInput(input: Record<string, unknown>) {
  return {
    sessionId: String(input.sessionId ?? ""),
    strategyId: typeof input.strategyId === "string" ? input.strategyId : undefined,
    idempotencyKey: String(input.idempotencyKey ?? ""),
  };
}

function paperResult(session: Awaited<ReturnType<typeof approveAndStartPaperSession>>) {
  return {
    sessionId: session.id,
    strategyId: session.strategyId,
    status: session.status,
    exchangeCalled: session.exchangeCalled ?? false,
  };
}

export async function handlePaperApproveStart(input: Record<string, unknown>, ctx: ToolContext) {
  if (!ctx.userId) throw new Error("AGENT_ACTOR_REQUIRED");
  const session = await approveAndStartPaperSession(paperControlInput(input), {
    manageExecutor: process.env.NODE_ENV !== "test",
    actor: { userId: ctx.userId, role: ctx.userRole ?? undefined },
  });
  return paperResult(session);
}

export async function handlePaperPause(input: Record<string, unknown>, ctx: ToolContext) {
  if (!ctx.userId) throw new Error("AGENT_ACTOR_REQUIRED");
  const session = await pausePaperSessionService(paperControlInput(input), {
    manageExecutor: process.env.NODE_ENV !== "test",
    actor: { userId: ctx.userId, role: ctx.userRole ?? undefined },
  });
  return paperResult(session);
}

export async function handlePaperResume(input: Record<string, unknown>, ctx: ToolContext) {
  if (!ctx.userId) throw new Error("AGENT_ACTOR_REQUIRED");
  const session = await resumePaperSessionService(paperControlInput(input), {
    manageExecutor: process.env.NODE_ENV !== "test",
    actor: { userId: ctx.userId, role: ctx.userRole ?? undefined },
  });
  return paperResult(session);
}

export async function handlePaperStop(input: Record<string, unknown>, ctx: ToolContext) {
  if (!ctx.userId) throw new Error("AGENT_ACTOR_REQUIRED");
  const session = await stopPaperSessionService({
    ...paperControlInput(input),
    stopReason: typeof input.stopReason === "string" ? input.stopReason : "agent_operator_stop",
  }, {
    manageExecutor: process.env.NODE_ENV !== "test",
    actor: { userId: ctx.userId, role: ctx.userRole ?? undefined },
  });
  return paperResult(session);
}

function editableStrategy(strategyId: string, ctx: ToolContext) {
  const strategy = getStrategyById(strategyId);
  if (!strategy) throw new Error(`STRATEGY_NOT_FOUND:${strategyId}`);
  if (!ctx.userId || !canWriteStoredStrategy({ userId: ctx.userId, role: ctx.userRole ?? undefined }, strategy)) {
    throw new Error("STRATEGY_ACCESS_DENIED");
  }
  return strategy;
}

export async function handleStrategyRename(input: Record<string, unknown>, ctx: ToolContext) {
  const strategyId = String(input.strategyId ?? "");
  const name = String(input.name ?? "").trim();
  if (!name) throw new Error("STRATEGY_NAME_REQUIRED");
  const current = editableStrategy(strategyId, ctx);
  const idempotencyKey = String(input.idempotencyKey ?? ctx.toolIdempotencyKey ?? "");
  const operationFingerprint = ctx.userId && ctx.sessionId && idempotencyKey
    ? strategyRenameOperationFingerprint({
        ownerUserId: ctx.userId,
        sessionId: ctx.sessionId,
        strategyId,
        idempotencyKey,
        name,
      })
    : undefined;
  const strategy = updateStrategyDisplayMeta(strategyId, { name }, undefined, operationFingerprint);
  if (strategy.ownerUserId !== current.ownerUserId) throw new Error("STRATEGY_ACCESS_DENIED");
  return { strategyId, name: strategy.name, paramsHash: strategy.paramsHash, status: "renamed" };
}

/** Recover only from a persisted audit receipt for this exact approved rename. */
export async function recoverStrategyRename(input: Record<string, unknown>, ctx: ToolContext) {
  if (!ctx.userId || !ctx.sessionId) return null;
  const strategyId = String(input.strategyId ?? "");
  const name = String(input.name ?? "").trim();
  const idempotencyKey = String(input.idempotencyKey ?? ctx.toolIdempotencyKey ?? "");
  if (!strategyId || !name || !idempotencyKey) return null;
  let strategy;
  try {
    strategy = editableStrategy(strategyId, ctx);
  } catch {
    return null;
  }
  const operationFingerprint = strategyRenameOperationFingerprint({
    ownerUserId: ctx.userId,
    sessionId: ctx.sessionId,
    strategyId,
    idempotencyKey,
    name,
  });
  const receipt = strategy.renameAudit?.find((entry) =>
    entry.field === "name" &&
    entry.to === name &&
    entry.operationFingerprint === operationFingerprint,
  );
  if (!receipt) return null;
  return { strategyId, name: receipt.to, paramsHash: strategy.paramsHash, status: "renamed" };
}

export async function handleStrategyArchive(input: Record<string, unknown>, ctx: ToolContext) {
  const strategyId = String(input.strategyId ?? "");
  editableStrategy(strategyId, ctx);
  const idempotencyKey = String(input.idempotencyKey ?? ctx.toolIdempotencyKey ?? "");
  const operationFingerprint = ctx.userId && ctx.sessionId && idempotencyKey
    ? strategyLibraryArchiveOperationFingerprint({
        ownerUserId: ctx.userId, sessionId: ctx.sessionId, strategyId, idempotencyKey, archived: true,
      })
    : undefined;
  const strategy = setStrategyLibraryArchived(strategyId, true, operationFingerprint);
  return { strategyId, archived: true, paramsHash: strategy.paramsHash, status: "archived" };
}

/** Recover only from persisted proof of this exact approved archive/restore request. */
export async function recoverStrategyLibraryArchive(
  input: Record<string, unknown>,
  ctx: ToolContext,
  archived: boolean,
) {
  if (!ctx.userId || !ctx.sessionId) return null;
  const strategyId = String(input.strategyId ?? "");
  const idempotencyKey = String(input.idempotencyKey ?? ctx.toolIdempotencyKey ?? "");
  if (!strategyId || !idempotencyKey) return null;
  let strategy;
  try {
    strategy = editableStrategy(strategyId, ctx);
  } catch {
    return null;
  }
  const operationFingerprint = strategyLibraryArchiveOperationFingerprint({
    ownerUserId: ctx.userId,
    sessionId: ctx.sessionId,
    strategyId,
    idempotencyKey,
    archived,
  });
  const receipt = strategy.libraryArchiveAudit?.find((entry) =>
    entry.archived === archived && entry.operationFingerprint === operationFingerprint,
  );
  if (!receipt) return null;
  return {
    strategyId,
    archived: receipt.archived,
    paramsHash: strategy.paramsHash,
    status: receipt.archived ? "archived" : "restored",
  };
}

export async function handleStrategyRestore(input: Record<string, unknown>, ctx: ToolContext) {
  const strategyId = String(input.strategyId ?? "");
  editableStrategy(strategyId, ctx);
  const idempotencyKey = String(input.idempotencyKey ?? ctx.toolIdempotencyKey ?? "");
  const operationFingerprint = ctx.userId && ctx.sessionId && idempotencyKey
    ? strategyLibraryArchiveOperationFingerprint({
        ownerUserId: ctx.userId, sessionId: ctx.sessionId, strategyId, idempotencyKey, archived: false,
      })
    : undefined;
  const strategy = setStrategyLibraryArchived(strategyId, false, operationFingerprint);
  return { strategyId, archived: false, paramsHash: strategy.paramsHash, status: "restored" };
}

export async function handleStrategyDelete(input: Record<string, unknown>, ctx: ToolContext) {
  const strategyId = String(input.strategyId ?? "");
  if (!ctx.userId) throw new Error("AGENT_ACTOR_REQUIRED");
  const detachRefsFirst = input.detachRefsFirst === true;
  const idempotencyKey = ctx.toolIdempotencyKey || String(input.idempotencyKey ?? "");
  const deleted = deleteStrategyWithSafety(strategyId, {
    detachRefsFirst,
    actor: { userId: ctx.userId, role: ctx.userRole ?? undefined },
    idempotencyKey,
  });
  if (!deleted) throw new Error("IDEMPOTENCY_OUTCOME_UNKNOWN");
  return { ...deleted, status: "deleted" };
}

/** Recover only a persisted deletion; this callback never resumes deletion. */
export async function recoverStrategyDelete(input: Record<string, unknown>, ctx: ToolContext) {
  if (!ctx.userId) return null;
  return deleteStrategyWithSafety(String(input.strategyId ?? ""), {
    detachRefsFirst: input.detachRefsFirst === true,
    actor: { userId: ctx.userId, role: ctx.userRole ?? undefined },
    idempotencyKey: ctx.toolIdempotencyKey || String(input.idempotencyKey ?? ""),
    recoveryOnly: true,
  });
}

export async function handleResultsPromote(input: Record<string, unknown>, ctx: ToolContext) {
  const jobId = String(input.jobId ?? "");
  assertAgentSearchJobAccess(jobId, ctx, "write");
  const ownerUserId = ctx.userId!;
  const mode = input.mode === "top" ? "top" : "single";

  if (mode === "top") {
    if (input.candidateRank !== undefined) throw new Error("PROMOTION_CANDIDATE_SELECTOR_AMBIGUOUS");
    const limit = typeof input.limit === "number" ? input.limit : 10;
    const promoted = promoteTopResearchResults(jobId, { limit, ownerUserId });
    return {
      mode,
      jobId,
      promotedCount: promoted.promoted.length,
      promoted: promoted.promoted.map((p) => ({
        strategyId: p.strategyId,
        strategyName: p.strategyName,
        paramsHash: p.paramsHash,
        strategyHash: p.strategyHash,
        alreadyExists: p.alreadyExists,
      })),
    };
  }

  const iteration =
    typeof input.iteration === "number" ? input.iteration : undefined;
  const candidateRank = input.candidateRank === undefined
    ? undefined
    : Number(input.candidateRank);
  if (iteration !== undefined && candidateRank !== undefined) {
    throw new Error("PROMOTION_CANDIDATE_SELECTOR_AMBIGUOUS");
  }
  let selectedIteration = iteration;
  if (candidateRank !== undefined) {
    const expectedIteration = Number(input.expectedIteration);
    const expectedParamsHash = typeof input.expectedParamsHash === "string"
      ? input.expectedParamsHash.trim()
      : "";
    if (!Number.isInteger(candidateRank) || candidateRank < 1 || candidateRank > 10) {
      throw new Error("PROMOTION_CANDIDATE_RANK_INVALID");
    }
    const summary = buildResearchResultsSummary(jobId);
    const selected = summary.top10[candidateRank - 1];
    if (
      !selected || selected.sourceResearchJobId !== jobId ||
      !Number.isInteger(selected.iteration) || !selected.paramsHash
    ) {
      throw new Error("PROMOTION_CANDIDATE_RANK_NOT_FOUND");
    }
    if (!Number.isSafeInteger(expectedIteration) || expectedIteration < 0 || !expectedParamsHash) {
      throw new Error("PROMOTION_CANDIDATE_BINDING_REQUIRED");
    }
    const selectedTrial = getSearchTrial(jobId, expectedIteration);
    if (
      selected.iteration !== expectedIteration ||
      selected.paramsHash !== expectedParamsHash ||
      !selectedTrial || selectedTrial.jobId !== jobId ||
      selectedTrial.paramsHash !== expectedParamsHash
    ) {
      throw new Error("PROMOTION_CANDIDATE_CHANGED_SINCE_APPROVAL");
    }
    // This tool-plan flag means the candidate must still pass the persisted
    // Search gate. Final recommendation eligibility is intentionally stricter
    // and is assessed only after independent validation/report evidence.
    if (input.requireQualified === true && selectedTrial.passed !== true) {
      throw new Error("PROMOTION_CANDIDATE_NOT_QUALIFIED");
    }
    selectedIteration = expectedIteration;
  }
  if (selectedIteration === undefined) {
    throw new Error("ITERATION_REQUIRED");
  }
  if (candidateRank === undefined &&
      (input.expectedIteration !== undefined || input.expectedParamsHash !== undefined)) {
    const expectedIteration = Number(input.expectedIteration);
    const expectedParamsHash = typeof input.expectedParamsHash === "string"
      ? input.expectedParamsHash.trim()
      : "";
    const selectedTrial = getSearchTrial(jobId, selectedIteration);
    if (!Number.isSafeInteger(expectedIteration) || expectedIteration !== selectedIteration || !expectedParamsHash) {
      throw new Error("PROMOTION_CANDIDATE_BINDING_REQUIRED");
    }
    if (!selectedTrial || selectedTrial.jobId !== jobId || selectedTrial.iteration !== selectedIteration ||
        selectedTrial.paramsHash !== expectedParamsHash) {
      throw new Error("PROMOTION_CANDIDATE_CHANGED_SINCE_APPROVAL");
    }
    if (input.requireQualified === true && selectedTrial.passed !== true) {
      throw new Error("PROMOTION_CANDIDATE_NOT_QUALIFIED");
    }
  }
  const registered = registerTrialForBacktest(jobId, selectedIteration, undefined, ownerUserId);
  return {
    mode,
    jobId,
    iteration: selectedIteration,
    ...(candidateRank !== undefined ? { candidateRank } : {}),
    strategyId: registered.result.strategyId,
    strategyName: registered.result.strategyName,
    paramsHash: registered.result.paramsHash,
    strategyHash: registered.result.strategyHash,
    backtestHref: registered.backtestHref,
    alreadyExists: registered.result.alreadyExists,
  };
}

/**
 * Reconstruct only a completed, persisted, single-candidate promotion. This
 * callback never calls the promotion service: the Search plan receipt and
 * owner-bound strategy must already prove the exact candidate was registered.
 */
export async function recoverResultsPromote(input: Record<string, unknown>, ctx: ToolContext) {
  if (!ctx.approved || !ctx.userId || !ctx.sessionId || input.mode !== "single") return null;
  const jobId = String(input.jobId ?? "");
  const candidateRank = input.candidateRank === undefined ? null : Number(input.candidateRank);
  const iteration = Number(input.expectedIteration);
  const expectedParamsHash = typeof input.expectedParamsHash === "string"
    ? input.expectedParamsHash.trim()
    : "";
  if (
    !jobId ||
    (candidateRank !== null && (!Number.isInteger(candidateRank) || candidateRank < 1 || candidateRank > 10)) ||
    !Number.isSafeInteger(iteration) || iteration < 0 || !expectedParamsHash
  ) return null;
  if (candidateRank === null && Number(input.iteration) !== iteration) return null;

  let job;
  try {
    job = assertAgentSearchJobAccess(jobId, ctx, "write");
  } catch {
    return null;
  }
  if (job.status !== "completed") return null;

  const summary = buildResearchResultsSummary(jobId);
  const selected = candidateRank === null ? null : summary.top10[candidateRank - 1];
  const trial = getSearchTrial(jobId, iteration);
  if (
    (candidateRank !== null && (!selected || selected.sourceResearchJobId !== jobId || selected.iteration !== iteration ||
      selected.paramsHash !== expectedParamsHash)) ||
    !trial || trial.jobId !== jobId ||
    trial.iteration !== iteration || trial.paramsHash !== expectedParamsHash || trial.passed !== true ||
    (input.requireQualified === true && trial.passed !== true)
  ) return null;

  const plan = getSearchPlan(jobId);
  const promotion = plan?.promotions.find((record) =>
    record.iteration === iteration &&
    (record.status === "promoted" || record.status === "duplicate") &&
    typeof record.strategyId === "string" && record.strategyId.length > 0,
  );
  if (!promotion?.strategyId) return null;
  const strategy = getStrategyById(promotion.strategyId);
  if (
    !strategy || strategy.ownerUserId?.trim() !== ctx.userId || strategy.locked ||
    promotion.paramsHash !== strategy.paramsHash ||
    strategy.sourceParamsHash !== expectedParamsHash ||
    strategy.executionProvenance?.sourceResearchJobId !== jobId ||
    strategy.executionProvenance?.sourceIteration !== iteration ||
    strategy.executionProvenance?.candidateParamsHash !== expectedParamsHash
  ) return null;

  const representative =
    summary.representatives.find((candidate) => candidate.iteration === iteration) ??
    summary.backtestRecommendations.find((candidate) => candidate.iteration === iteration) ??
    null;
  const query = new URLSearchParams({
    strategyId: strategy.id,
    strategyHash: strategy.strategyHash ?? strategy.paramsHash,
    sourceParamsHash: strategy.sourceParamsHash,
    symbol: summary.symbol,
    timeframe: summary.timeframe,
    sourceResearchJobId: jobId,
    sourceTrialIteration: String(iteration),
  });
  if (representative?.clusterId) query.set("sourceClusterId", representative.clusterId);
  return {
    mode: "single",
    jobId,
    iteration,
    ...(candidateRank !== null ? { candidateRank } : {}),
    strategyId: strategy.id,
    strategyName: strategy.name,
    paramsHash: strategy.paramsHash,
    strategyHash: strategy.strategyHash ?? strategy.paramsHash,
    backtestHref: `/backtest?${query.toString()}`,
    alreadyExists: promotion.status === "duplicate",
  };
}
