import { requireSearchJobAccess } from "@/src/lib/rextora/auth/requireSearchJobAccess";
import { roleHasPermission } from "@/src/lib/rextora/auth/permissions";
import { getJobExecutionProfile } from "@/src/lib/rextora/strategySearch/jobExecutionProfile";
import { getSearchJobForApi, StrategySearchApiError } from "@/src/lib/rextora/strategySearch/jobApiService";
import {
  createWalkForwardProtocol,
  WalkForwardProtocolError,
} from "@/src/lib/rextora/strategySearch/walkForwardProtocol";
import {
  getWalkForwardProtocol,
  saveWalkForwardProtocol,
  WalkForwardProtocolStoreError,
} from "@/src/lib/rextora/strategySearch/walkForwardProtocolStore";
import {
  getWalkForwardRunState,
  WalkForwardRunStoreError,
} from "@/src/lib/rextora/strategySearch/walkForwardRunStore";
import {
  startWalkForwardResearchInBackground,
  WalkForwardRunnerError,
} from "@/src/lib/rextora/strategySearch/walkForwardRunner";
import type { WalkForwardFoldInput, WalkForwardProtocolInput } from "@/src/lib/rextora/strategySearch/walkForwardProtocol";
import { strategySearchError, strategySearchJson } from "@/src/lib/rextora/strategySearch/jobApiHttp";

type Ctx = { params: Promise<{ jobId: string }> };

function errorForResponse(error: unknown): unknown {
  if (error instanceof WalkForwardProtocolError) {
    return new StrategySearchApiError("INVALID_REQUEST", "워크포워드 검증 설정을 확인해 주세요.", 400);
  }
  if (error instanceof WalkForwardProtocolStoreError) {
    const status = error.code === "NOT_FOUND" || error.code === "OWNER_MISMATCH" ? 404
      : error.code === "INVALID_STATE" || error.code === "PROTOCOL_CONFLICT" ? 409
      : 500;
    return new StrategySearchApiError("INVALID_STATE", "워크포워드 설정을 저장하지 못했습니다.", status);
  }
  if (error instanceof WalkForwardRunStoreError) {
    return new StrategySearchApiError("INVALID_STATE", "워크포워드 진행 상태를 확인하지 못했습니다.", 409);
  }
  if (error instanceof WalkForwardRunnerError) {
    return new StrategySearchApiError("INVALID_STATE", "워크포워드 실행을 시작하지 못했습니다.", 409);
  }
  return error;
}

/** Read the authenticated owner's immutable protocol and persisted run state. */
export async function GET(request: Request, context: Ctx) {
  const startedAt = Date.now();
  try {
    const { jobId } = await context.params;
    const access = requireSearchJobAccess(request, jobId, "read");
    if (!access.ok) return access.response;
    const protocol = getWalkForwardProtocol(jobId, access.user.userId);
    const state = protocol ? getWalkForwardRunState(jobId, access.user.userId) : null;
    return strategySearchJson({
      protocol,
      state,
      canResume: roleHasPermission(access.user.role, "research:run"),
    }, Date.now() - startedAt);
  } catch (error) {
    return strategySearchError(errorForResponse(error), Date.now() - startedAt);
  }
}

/**
 * Reserve an immutable expanding-window protocol before Search starts.
 * The caller must retain and replay the same createdAt and fold definition.
 */
export async function PUT(request: Request, context: Ctx) {
  const startedAt = Date.now();
  try {
    const { jobId } = await context.params;
    const access = requireSearchJobAccess(request, jobId, "write", "research:run");
    if (!access.ok) return access.response;
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new StrategySearchApiError("INVALID_REQUEST", "워크포워드 설정이 필요합니다.", 400);
    }
    if (body == null || typeof body !== "object" || Array.isArray(body)) {
      throw new StrategySearchApiError("INVALID_REQUEST", "워크포워드 설정이 필요합니다.", 400);
    }
    const input = body as Record<string, unknown>;
    const job = getSearchJobForApi(jobId);
    const profile = getJobExecutionProfile(jobId);
    if (!job || !profile || job.ownerUserId !== access.user.userId) {
      throw new StrategySearchApiError("JOB_NOT_FOUND", "탐색 기록을 찾을 수 없습니다.", 404);
    }
    if (
      typeof input.createdAt !== "string" ||
      typeof input.rankingCompatibilityGroup !== "string" ||
      !Array.isArray(input.folds) ||
      input.acceptance == null || typeof input.acceptance !== "object" || Array.isArray(input.acceptance) ||
      input.executionBudget == null || typeof input.executionBudget !== "object" || Array.isArray(input.executionBudget)
    ) {
      throw new StrategySearchApiError("INVALID_REQUEST", "워크포워드 설정이 필요합니다.", 400);
    }
    const protocolInput: WalkForwardProtocolInput = {
      ownerUserId: access.user.userId,
      sourceJobId: jobId,
      symbols: [...job.config.symbols],
      timeframe: job.config.timeframe,
      dataAvailable: {
        fromOpenTime: profile.dataRef.availableFrom,
        toOpenTime: profile.dataRef.availableTo,
      },
      createdAt: input.createdAt,
      rankingCompatibilityGroup: input.rankingCompatibilityGroup as WalkForwardProtocolInput["rankingCompatibilityGroup"],
      folds: input.folds as WalkForwardFoldInput[],
      acceptance: input.acceptance as WalkForwardProtocolInput["acceptance"],
      executionBudget: input.executionBudget as WalkForwardProtocolInput["executionBudget"],
      ...(input.maxTotalCandles === undefined ? {} : { maxTotalCandles: input.maxTotalCandles as number }),
    };
    const protocol = createWalkForwardProtocol(protocolInput);
    const existing = getWalkForwardProtocol(jobId, access.user.userId);
    saveWalkForwardProtocol(protocol);
    return strategySearchJson(protocol, Date.now() - startedAt, { status: existing ? 200 : 201 });
  } catch (error) {
    return strategySearchError(errorForResponse(error), Date.now() - startedAt);
  }
}

/** Explicitly start or resume a previously reserved owner-scoped protocol. */
export async function POST(request: Request, context: Ctx) {
  const startedAt = Date.now();
  try {
    const { jobId } = await context.params;
    const access = requireSearchJobAccess(request, jobId, "write", "research:run");
    if (!access.ok) return access.response;
    const protocol = getWalkForwardProtocol(jobId, access.user.userId);
    if (!protocol) {
      throw new StrategySearchApiError("INVALID_STATE", "워크포워드 설정을 먼저 저장해 주세요.", 409);
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new StrategySearchApiError("INVALID_REQUEST", "저장된 워크포워드 ID가 필요합니다.", 400);
    }
    if (
      body == null || typeof body !== "object" || Array.isArray(body) ||
      (body as Record<string, unknown>).protocolId !== protocol.protocolId
    ) {
      throw new StrategySearchApiError("INVALID_REQUEST", "저장된 워크포워드 ID가 일치하지 않습니다.", 400);
    }
    const launch = startWalkForwardResearchInBackground(jobId, access.user.userId);
    return strategySearchJson({
      protocolId: protocol.protocolId,
      state: launch.state,
      alreadyRunning: launch.alreadyRunning,
    }, Date.now() - startedAt, { status: 202 });
  } catch (error) {
    return strategySearchError(errorForResponse(error), Date.now() - startedAt);
  }
}
