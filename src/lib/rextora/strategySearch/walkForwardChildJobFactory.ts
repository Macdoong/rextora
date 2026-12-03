import crypto from "node:crypto";
import {
  ensureSearchJob,
  getSearchJob,
  type StrategySearchStoreOptions,
} from "./jobStore";
import {
  getJobExecutionProfile,
  saveJobExecutionProfile,
  type StrategySearchExecutionProfile,
} from "./jobExecutionProfile";
import {
  createEmptySearchPlan,
  getSearchPlan,
  saveSearchPlan,
} from "./searchPlan";
import { buildSearchObjectiveSettingProvenance } from "./searchObjectiveProvenance";
import { getWalkForwardProtocol } from "./walkForwardProtocolStore";
import {
  getWalkForwardRunState,
  withWalkForwardRunLock,
} from "./walkForwardRunStore";
import type { WalkForwardProtocol } from "./walkForwardProtocol";
import type { StrategySearchJob } from "./types";

export class WalkForwardChildJobFactoryError extends Error {
  constructor(
    readonly code:
      | "PROTOCOL_NOT_FOUND"
      | "RUN_NOT_FOUND"
      | "FOLD_NOT_READY"
      | "SOURCE_JOB_NOT_READY"
      | "SOURCE_PROFILE_MISSING"
      | "SOURCE_PLAN_MISSING"
      | "DATA_RANGE_NOT_COVERED"
      | "OBJECTIVE_PROVENANCE_UNAVAILABLE"
      | "CHILD_ARTIFACT_CONFLICT",
  ) {
    super(code);
    this.name = "WalkForwardChildJobFactoryError";
  }
}

function stableJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
  }
  throw new WalkForwardChildJobFactoryError("CHILD_ARTIFACT_CONFLICT");
}

function deterministicUuid(seed: string): string {
  const chars = crypto.createHash("sha256").update(seed).digest("hex").slice(0, 32).split("");
  chars[12] = "4";
  chars[16] = "8";
  const hex = chars.join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function walkForwardChildJobId(protocolId: string, foldIndex: number): string {
  if (!protocolId.trim() || !Number.isInteger(foldIndex) || foldIndex < 1) {
    throw new WalkForwardChildJobFactoryError("FOLD_NOT_READY");
  }
  return `search_${deterministicUuid(`${protocolId}:fold:${foldIndex}`)}`;
}

function createFoldPlan(
  sourcePlan: NonNullable<ReturnType<typeof getSearchPlan>>,
  protocol: WalkForwardProtocol,
) {
  const budget = protocol.executionBudget;
  return createEmptySearchPlan({
    ...sourcePlan,
    candidateBudget: budget.maxExperimentsPerFold,
    maxExperiments: budget.maxExperimentsPerFold,
    stageBatchSize: Math.min(sourcePlan.stageBatchSize, budget.maxExperimentsPerFold),
    maxRuntimeMs: budget.maxRuntimeMsPerFold,
    spaces: sourcePlan.spaces.map(({ id, labelKo }) => ({ id, labelKo })),
  });
}

function createFoldProfile(
  sourceProfile: StrategySearchExecutionProfile,
  sourceJob: StrategySearchJob,
  protocol: WalkForwardProtocol,
  foldIndex: number,
  childJobId: string,
  childCreatedAt: string,
): StrategySearchExecutionProfile {
  const fold = protocol.folds[foldIndex]!;
  if (
    sourceProfile.dataRef.availableFrom > fold.training.fromOpenTime ||
    sourceProfile.dataRef.availableTo < fold.test.toOpenTime
  ) {
    throw new WalkForwardChildJobFactoryError("DATA_RANGE_NOT_COVERED");
  }
  const reservation = {
    schemaVersion: 1 as const,
    reservationId: deterministicUuid(`${protocol.protocolId}:reservation:${foldIndex}`),
    sourceJobId: childJobId,
    createdAt: childCreatedAt,
    status: "reserved" as const,
    symbols: [...protocol.symbols],
    timeframe: protocol.timeframe,
    dataVersion: sourceJob.config.dataVersion,
    window: {
      id: `${fold.id}-test`,
      label: `${fold.id} reserved test period`,
      fromOpenTime: fold.test.fromOpenTime,
      toOpenTime: fold.test.toOpenTime,
      requiredForPass: false as const,
    },
    candidateFrozenAt: null,
  };
  return {
    ...sourceProfile,
    dataRef: { ...sourceProfile.dataRef },
    heldOutValidationReservation: reservation,
  };
}

/**
 * Ensure one later walk-forward fold's queued Search job and all execution
 * sidecars exist under a deterministic identity. Safe to replay after process
 * loss; never starts a worker or evaluates the reserved test period.
 */
export function prepareWalkForwardChildSearchJob(input: {
  sourceJobId: string;
  ownerUserId: string;
  foldIndex: number;
  options?: StrategySearchStoreOptions;
}): StrategySearchJob {
  const { sourceJobId, ownerUserId, foldIndex, options } = input;
  const protocol = getWalkForwardProtocol(sourceJobId, ownerUserId, options);
  if (!protocol) throw new WalkForwardChildJobFactoryError("PROTOCOL_NOT_FOUND");
  if (foldIndex < 1 || foldIndex >= protocol.folds.length) {
    throw new WalkForwardChildJobFactoryError("FOLD_NOT_READY");
  }
  const childJobId = walkForwardChildJobId(protocol.protocolId, foldIndex);

  return withWalkForwardRunLock(sourceJobId, ownerUserId, options, () => {
    const run = getWalkForwardRunState(sourceJobId, ownerUserId, options);
    const foldRun = run?.folds[foldIndex];
    if (
      !run ||
      run.currentFoldIndex !== foldIndex ||
      foldRun?.status !== "searching" ||
      foldRun.searchJobId !== childJobId
    ) {
      throw new WalkForwardChildJobFactoryError("FOLD_NOT_READY");
    }

    const sourceJob = getSearchJob(sourceJobId, options);
    if (
      !sourceJob ||
      sourceJob.ownerUserId !== ownerUserId ||
      sourceJob.status !== "completed"
    ) {
      throw new WalkForwardChildJobFactoryError("SOURCE_JOB_NOT_READY");
    }
    const sourceProfile = getJobExecutionProfile(sourceJobId, options);
    if (!sourceProfile) throw new WalkForwardChildJobFactoryError("SOURCE_PROFILE_MISSING");
    const sourcePlan = getSearchPlan(sourceJobId, options);
    if (!sourcePlan) throw new WalkForwardChildJobFactoryError("SOURCE_PLAN_MISSING");
    if (
      sourcePlan.maxExperiments !== protocol.executionBudget.maxExperimentsPerFold ||
      sourcePlan.maxRuntimeMs !== protocol.executionBudget.maxRuntimeMsPerFold
    ) {
      throw new WalkForwardChildJobFactoryError("SOURCE_PLAN_MISSING");
    }

    const fold = protocol.folds[foldIndex]!;
    const config = {
      ...sourceJob.config,
      maxIterations: protocol.executionBudget.maxExperimentsPerFold,
      evaluationWindows: [{
        id: `${fold.id}-training`,
        label: `${fold.id} expanding training period`,
        fromOpenTime: fold.training.fromOpenTime,
        toOpenTime: fold.training.toOpenTime,
        requiredForPass: true,
      }],
    };
    const child = ensureSearchJob(childJobId, config, {
      ...options,
      ownerUserId,
    });
    const desiredProfile = createFoldProfile(
      sourceProfile,
      sourceJob,
      protocol,
      foldIndex,
      childJobId,
      child.createdAt,
    );
    const existingProfile = getJobExecutionProfile(childJobId, options);
    if (existingProfile) {
      if (stableJson(existingProfile) !== stableJson(desiredProfile)) {
        throw new WalkForwardChildJobFactoryError("CHILD_ARTIFACT_CONFLICT");
      }
    } else {
      saveJobExecutionProfile(childJobId, desiredProfile, options);
    }

    const desiredPlanBase = createFoldPlan(sourcePlan, protocol);
    const settingProvenance = buildSearchObjectiveSettingProvenance({
      objective: desiredPlanBase.researchObjectiveKo,
      job: {
        symbols: child.config.symbols,
        timeframe: child.config.timeframe,
        evaluationWindows: child.config.evaluationWindows,
      },
      plan: desiredPlanBase,
      executionProfile: desiredProfile,
    });
    if (desiredPlanBase.researchObjectiveKo && !settingProvenance) {
      throw new WalkForwardChildJobFactoryError("OBJECTIVE_PROVENANCE_UNAVAILABLE");
    }
    const desiredPlan = settingProvenance
      ? { ...desiredPlanBase, settingProvenance }
      : desiredPlanBase;
    const existingPlan = getSearchPlan(childJobId, options);
    if (existingPlan) {
      if (stableJson(existingPlan) !== stableJson(desiredPlan)) {
        throw new WalkForwardChildJobFactoryError("CHILD_ARTIFACT_CONFLICT");
      }
    } else {
      saveSearchPlan(childJobId, desiredPlan, options);
    }
    return child;
  });
}
