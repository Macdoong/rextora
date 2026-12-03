/**
 * Execute approved typed commands through existing application services.
 * Never Live, never exchange orders, never SAFE mutation.
 */

import {
  findSearchJobByCreationIdempotencyKey,
  getStrategySearchJobApi,
  createStrategySearchJobApi,
  resumeStrategySearchJobApi,
  startStrategySearchJobApi,
} from "@/src/lib/rextora/strategySearch/jobApiService";
import {
  isSearchJobExecutionActive,
  isSearchJobExecutionWorkerActive,
} from "@/src/lib/rextora/strategySearch/jobExecutionRegistry";
import { resolvePaperResearchBasisForCreate } from "@/src/lib/rextora/strategySearch/paperResearchBasis";
import { resolveBacktestResearchBasisForCreate } from "@/src/lib/rextora/strategySearch/backtestResearchBasis";
import { resolveStrategyResearchBasisForCreate } from "@/src/lib/rextora/strategySearch/strategyResearchBasis";
import { createBacktestExecutionJob } from "@/src/lib/rextora/backtest/backtestExecutionJobStore";
import { runBacktestExecutionJob } from "@/src/lib/rextora/backtest/backtestExecutionJobRunner";
import { createAgentBacktestExecutionRef } from "@/src/lib/rextora/backtest/backtestExecutionRef";
import { defaultBacktestOpenTimeRange } from "@/src/lib/rextora/backtest/backtestDateRange";
import type { BacktestConfig } from "@/src/lib/rextora/backtest/backtestTypes";
import { DEFAULT_BACKTEST_BALANCE } from "@/src/lib/rextora/backtest/backtestDefaults";
import {
  DEFAULT_APPLY_FUNDING,
  DEFAULT_APPLY_SPREAD,
  DEFAULT_COST_GUARD_K,
  DEFAULT_COST_STRESS_MULTIPLIERS,
  DEFAULT_FEE_RATE,
  DEFAULT_FUNDING_RATE,
  DEFAULT_SLIPPAGE_RATE,
  DEFAULT_SPREAD_RATE,
} from "@/src/lib/rextora/backtest/costAssumptions";
import { preparePaperFromResults } from "@/src/lib/rextora/paper/paperSessionService";
import { getStrategyById } from "@/src/lib/rextora/strategy/strategyStore";
import { canExecuteStoredStrategy, type ResourceActor } from "@/src/lib/rextora/auth/searchResourceAccess";
import {
  isCommandExpired,
  hashRequest,
  markApproved,
  markExecuted,
  markFailed,
  validateCommandSchema,
  type TypedCommand,
} from "./typedCommand";
import { findByIdempotencyKey, getCommand, saveCommand } from "./commandStore";
import { resolveExecutableStrategyHash } from "./strategyCommandIdentity";
import crypto from "node:crypto";
import { readPendingPlan } from "./v2/session/sessionPersistence";
import {
  claimApprovalExecution,
  writeApprovalExecutionReceipt,
} from "./v2/approval/approvalExecutionStore";

export interface CommandExecutionResult {
  command: TypedCommand;
  alreadyExecuted: boolean;
  summaryKo: string;
}

/**
 * Reconcile a legacy typed Search approval whose authenticated route process
 * exited after the command/job became durable but before the session receipt
 * was finalized. Every edge is checked against the owner-scoped saved plan,
 * command, deterministic creation key, and same-owner Search job before the
 * existing job is resumed; this never creates a second Search job.
 */
export async function reconcileUnknownTypedSearchApproval(input: {
  sessionId: string | null;
  receipt: Parameters<typeof writeApprovalExecutionReceipt>[0];
  actor: ResourceActor;
}): Promise<void> {
  const { sessionId, receipt, actor } = input;
  if (
    !sessionId?.trim() || receipt.sessionId !== sessionId ||
    receipt.inFlight !== true || receipt.planId !== null ||
    receipt.jobId !== null || receipt.runId !== null ||
    receipt.paperSessionId !== null || receipt.stepToolIds.length > 0 ||
    (receipt.stepCheckpoints?.length ?? 0) > 0 || !actor.userId?.trim()
  ) return;

  const savedPlan = readPendingPlan(sessionId);
  const plannedCommand = savedPlan?.typedCommand;
  if (
    !savedPlan || savedPlan.proposedAction.actionId !== receipt.approvalId ||
    !plannedCommand || plannedCommand.commandType !== "create_strategy_search_job"
  ) return;

  let command = getCommand(plannedCommand.commandId, actor.userId);
  if (
    !command || command.commandId !== plannedCommand.commandId ||
    command.commandType !== plannedCommand.commandType ||
    command.requestHash !== plannedCommand.requestHash ||
    command.idempotencyKey !== plannedCommand.idempotencyKey ||
    command.strategyId !== plannedCommand.strategyId ||
    command.strategyHash !== plannedCommand.strategyHash ||
    hashRequest(command.parameters, command.commandType) !== command.requestHash ||
    command.approvalStatus !== "approved" ||
    (command.executionStatus !== "running" &&
      command.executionStatus !== "succeeded" &&
      command.executionStatus !== "skipped_idempotent")
  ) return;

  if (command.executionStatus === "running" && !command.jobId) {
    if (command.resultReference != null) return;
    try {
      // Reuse the existing owner/request-idempotent command executor for the
      // crash window before the deterministic Search job ID reached the
      // command file. Never reconstruct client input or widen approval scope.
      await executeApprovedCommand(command, actor);
      command = getCommand(plannedCommand.commandId, actor.userId);
    } catch {
      return;
    }
  }
  if (
    !command || command.commandId !== plannedCommand.commandId ||
    command.commandType !== plannedCommand.commandType ||
    command.requestHash !== plannedCommand.requestHash ||
    command.idempotencyKey !== plannedCommand.idempotencyKey ||
    command.approvalStatus !== "approved" ||
    (command.executionStatus !== "running" &&
      command.executionStatus !== "succeeded" &&
      command.executionStatus !== "skipped_idempotent") ||
    !command.jobId || command.resultReference !== `job:${command.jobId}`
  ) return;

  const indexedJob = findSearchJobByCreationIdempotencyKey({
    ownerUserId: actor.userId,
    idempotencyKey: searchCommandCreationIdempotencyKey(command, actor.userId),
  });
  if (
    !indexedJob || indexedJob.id !== command.jobId ||
    indexedJob.ownerUserId?.trim() !== actor.userId.trim()
  ) return;

  let current: ReturnType<typeof getStrategySearchJobApi>;
  try {
    current = getStrategySearchJobApi(indexedJob.id);
  } catch {
    return;
  }
  if (current.ownerUserId?.trim() !== actor.userId.trim()) return;

  try {
    if (current.status === "interrupted") {
      current = resumeStrategySearchJobApi(current.id);
    } else if (
      current.status === "queued" ||
      (current.status === "running" &&
        !isSearchJobExecutionActive(current.id) &&
        !isSearchJobExecutionWorkerActive(current.id))
    ) {
      current = startStrategySearchJobApi(current.id);
    }
  } catch {
    // Keep the receipt in-flight unless the authoritative job and its worker
    // now prove that recovery reached a safe, observable state.
  }

  try {
    current = getStrategySearchJobApi(indexedJob.id);
  } catch {
    return;
  }
  if (current.ownerUserId?.trim() !== actor.userId.trim()) return;
  // A fresh on-disk lease may belong to a different live process. It is not
  // proof that this route process recovered execution, so keep the approval
  // receipt in-flight until the same job is locally running or terminal.
  const active = current.status === "running" && isSearchJobExecutionActive(current.id);
  if (current.status !== "completed" && !active) return;

  try {
    writeApprovalExecutionReceipt({
      ...receipt,
      ok: true,
      jobId: current.id,
      runId: null,
      paperSessionId: null,
      summaryKo: current.status === "completed"
        ? "승인된 Search 작업의 완료 상태를 복구했습니다. 새 작업은 만들지 않았습니다."
        : "승인된 Search 작업을 같은 작업 ID로 복구했습니다. 중복 작업은 만들지 않았습니다.",
      executedAt: new Date().toISOString(),
      stepToolIds: [command.commandType],
      inFlight: false,
    });
  } catch {
    // A receipt write failure remains an unknown outcome and is safe to retry.
  }
}

function searchCommandCreationIdempotencyKey(
  command: TypedCommand,
  ownerUserId: string,
): string {
  const binding = `${ownerUserId.trim()}\0${command.idempotencyKey}\0${command.requestHash}`;
  return `agent-command-search:${crypto.createHash("sha256").update(binding).digest("hex")}`;
}

function recoverInFlightSearchCommand(input: {
  command: TypedCommand;
  actor: ResourceActor;
  receipt: Parameters<typeof writeApprovalExecutionReceipt>[0];
}): Promise<CommandExecutionResult | null> {
  const { command, actor, receipt } = input;
  if (
    command.commandType !== "create_strategy_search_job" ||
    command.approvalStatus !== "approved" ||
    (command.executionStatus !== "running" && command.executionStatus !== "not_started") ||
    receipt.inFlight !== true ||
    receipt.sessionId !== null ||
    receipt.planId !== null ||
    receipt.jobId !== null ||
    receipt.runId !== null ||
    receipt.paperSessionId !== null ||
    receipt.stepToolIds.length !== 0 ||
    (receipt.stepCheckpoints?.length ?? 0) !== 0
  ) return Promise.resolve(null);

  const expectedApprovalId = `cmdexec_${crypto
    .createHash("sha256")
    .update(`${actor.userId.trim()}\0${command.idempotencyKey}`)
    .digest("hex")}`;
  if (receipt.approvalId !== expectedApprovalId) return Promise.resolve(null);

  const creationIdempotencyKey = searchCommandCreationIdempotencyKey(command, actor.userId);
  const job = findSearchJobByCreationIdempotencyKey({
    ownerUserId: actor.userId,
    idempotencyKey: creationIdempotencyKey,
  });
  if (!job) {
    // Replaying only this persisted, still-approved create command is safe:
    // create uses the owner/request-bound deterministic Search key, and start
    // uses the job's cross-process execution lease. An original delayed worker
    // can therefore converge on the same job rather than creating a duplicate.
    return (async () => {
      const replayed = await executeApprovedCommandOnce(command, actor);
      const replayedJobId = replayed.command.jobId;
      if (!replayedJobId || replayed.command.executionStatus !== "succeeded") return null;

      let current: ReturnType<typeof getStrategySearchJobApi>;
      try {
        current = getStrategySearchJobApi(replayedJobId);
      } catch {
        return null;
      }
      if (!current || current.ownerUserId?.trim() !== actor.userId.trim()) return null;
      const active = current.status === "running" && isSearchJobExecutionWorkerActive(current.id);
      if (current.status !== "completed" && !active) return null;

      const summaryKo = current.status === "completed"
        ? "승인된 Search 작업의 완료 상태를 확인했습니다. 새 작업은 만들지 않았습니다."
        : "승인된 Search 작업을 같은 작업 ID로 복구했습니다. 중복 작업은 만들지 않았습니다.";
      const completedCommand = markExecuted(replayed.command, {
        jobId: current.id,
        resultReference: `job:${current.id}`,
        executionStatus: "succeeded",
      });
      saveCommand(completedCommand, actor.userId);
      writeApprovalExecutionReceipt({
        ...receipt,
        ok: true,
        jobId: current.id,
        runId: null,
        paperSessionId: null,
        summaryKo,
        executedAt: new Date().toISOString(),
        stepToolIds: [command.commandType],
        inFlight: false,
      });
      return { command: completedCommand, alreadyExecuted: true, summaryKo };
    })();
  }
  if (
    !job || job.ownerUserId?.trim() !== actor.userId.trim() ||
    (command.jobId != null && command.jobId !== job.id) ||
    (command.resultReference != null && command.resultReference !== `job:${job.id}`)
  ) return Promise.resolve(null);

  return (async () => {
  let current = job;
  try {
    if (current.status === "interrupted") {
      current = resumeStrategySearchJobApi(current.id);
    } else if (
      current.status === "queued" ||
      (current.status === "running" && !isSearchJobExecutionWorkerActive(current.id))
    ) {
      current = startStrategySearchJobApi(current.id);
    }
  } catch {
    // Finalize only when the authoritative job now proves completion or has
    // a live worker; otherwise preserve the in-flight receipt as unknown.
  }

  try {
    current = getStrategySearchJobApi(job.id);
  } catch {
    return null;
  }
  const active = current.status === "running" && isSearchJobExecutionWorkerActive(current.id);
  if (current.status !== "completed" && !active) return null;

  const summaryKo = current.status === "completed"
    ? "승인된 Search 작업의 완료 상태를 확인했습니다. 새 작업은 만들지 않았습니다."
    : "승인된 Search 작업을 같은 작업 ID로 복구했습니다. 중복 작업은 만들지 않았습니다.";
  const completedCommand = markExecuted(command, {
    jobId: current.id,
    resultReference: `job:${current.id}`,
    executionStatus: "succeeded",
  });
  saveCommand(completedCommand, actor.userId);
  writeApprovalExecutionReceipt({
    ...receipt,
    ok: true,
    jobId: current.id,
    runId: null,
    paperSessionId: null,
    summaryKo,
    executedAt: new Date().toISOString(),
    stepToolIds: [command.commandType],
    inFlight: false,
  });
  return { command: completedCommand, alreadyExecuted: true, summaryKo };
  })();
}

export async function executeApprovedCommand(
  draft: TypedCommand,
  actor: ResourceActor,
): Promise<CommandExecutionResult> {
  if (!actor?.userId?.trim()) throw new Error("AGENT_ACTOR_REQUIRED");
  const persistedCommand = getCommand(draft.commandId, actor.userId);
  const authoritativeDraft = persistedCommand ?? draft;
  if (authoritativeDraft.approvalStatus === "cancelled") {
    return {
      command: authoritativeDraft,
      alreadyExecuted: true,
      summaryKo: "사용자가 승인을 취소해 명령을 실행하지 않았습니다.",
    };
  }
  const schema = validateCommandSchema(authoritativeDraft);
  if (!schema.ok || isCommandExpired(authoritativeDraft)) {
    return executeApprovedCommandOnce(authoritativeDraft, actor);
  }

  const prior = findByIdempotencyKey(authoritativeDraft.idempotencyKey, actor.userId);
  if (
    prior &&
    (prior.executionStatus === "succeeded" ||
      prior.executionStatus === "skipped_idempotent") &&
    prior.resultReference
  ) {
    return executeApprovedCommandOnce(authoritativeDraft, actor);
  }

  // A client-supplied action/approval ID is not an idempotency boundary: two
  // distinct approvals can still represent the same owner command. Claim on
  // the canonical owner + command idempotency key before any side effect.
  const approvalId = `cmdexec_${crypto
    .createHash("sha256")
    .update(`${actor.userId.trim()}\0${authoritativeDraft.idempotencyKey}`)
    .digest("hex")}`;
  const claim = claimApprovalExecution({
    approvalId,
    sessionId: null,
    planId: null,
  });
  if (!claim.claimed) {
    if (claim.receipt.inFlight && persistedCommand) {
      const recovered = await recoverInFlightSearchCommand({
        command: authoritativeDraft,
        actor,
        receipt: claim.receipt,
      });
      if (recovered) return recovered;
    }
    const existing = findByIdempotencyKey(draft.idempotencyKey, actor.userId);
    const status = claim.receipt.inFlight
      ? "running"
      : claim.receipt.ok
        ? "succeeded"
        : "failed";
    const command = existing ?? {
      ...markApproved(draft),
      executionStatus: status,
      jobId: claim.receipt.jobId,
      runId: claim.receipt.runId,
      resultReference:
        claim.receipt.jobId ? `job:${claim.receipt.jobId}` :
        claim.receipt.runId ? `run:${claim.receipt.runId}` : null,
    };
    return {
      command,
      alreadyExecuted: true,
      summaryKo: claim.receipt.inFlight
        ? "동일한 명령이 이미 실행 중이거나 완료 여부를 확인할 수 없어 중복 실행하지 않았습니다. 실행 상태를 확인해 주세요."
        : claim.receipt.summaryKo,
    };
  }

  const result = await executeApprovedCommandOnce(authoritativeDraft, actor);
  writeApprovalExecutionReceipt({
    approvalId,
    sessionId: null,
    planId: null,
    ok:
      result.command.executionStatus === "succeeded" ||
      result.command.executionStatus === "skipped_idempotent",
    jobId: result.command.jobId,
    runId: result.command.runId,
    paperSessionId: null,
    summaryKo: result.summaryKo,
    executedAt: new Date().toISOString(),
    stepToolIds: [result.command.commandType],
  });
  return result;
}

async function executeApprovedCommandOnce(
  draft: TypedCommand,
  actor: ResourceActor,
): Promise<CommandExecutionResult> {
  if (!actor?.userId?.trim()) throw new Error("AGENT_ACTOR_REQUIRED");
  const schema = validateCommandSchema(draft);
  if (!schema.ok) {
    const failed = markFailed(
      draft,
      "SCHEMA_INVALID",
      schema.issues.join("; "),
    );
    saveCommand(failed, actor.userId);
    return {
      command: failed,
      alreadyExecuted: false,
      summaryKo: `명령 검증 실패: ${schema.issues.join(", ")}`,
    };
  }

  if (isCommandExpired(draft)) {
    const expired: TypedCommand = {
      ...draft,
      approvalStatus: "expired",
      executionStatus: "failed",
      errorCode: "EXPIRED",
      errorMessage: "승인 유효 시간이 만료되었습니다. 계획을 다시 준비하세요.",
    };
    saveCommand(expired, actor.userId);
    return {
      command: expired,
      alreadyExecuted: false,
      summaryKo: "승인이 만료되었습니다. 새 계획을 준비해 주세요.",
    };
  }

  // Prefer idempotency match even when the client resends the pending draft.
  const prior = findByIdempotencyKey(draft.idempotencyKey, actor.userId);
  if (
    prior &&
    (prior.executionStatus === "succeeded" ||
      prior.executionStatus === "skipped_idempotent") &&
    prior.resultReference
  ) {
    const skipped: TypedCommand = {
      ...markExecuted(
        {
          ...draft,
          approvalStatus: "approved",
          approvedAt: draft.approvedAt ?? new Date().toISOString(),
          parameters: {
            ...draft.parameters,
            ...prior.parameters,
            exchangeCalled: false,
            executorStarted: false,
          },
        },
        {
          executionStatus: "skipped_idempotent",
          jobId: prior.jobId,
          runId: prior.runId,
          resultReference: prior.resultReference,
        },
      ),
    };
    saveCommand(skipped, actor.userId);
    return {
      command: skipped,
      alreadyExecuted: true,
      summaryKo: `이미 실행된 동일 명령입니다. 결과: ${prior.resultReference}`,
    };
  }

  let approved = markApproved(draft);
  approved = { ...approved, executionStatus: "running" };
  saveCommand(approved, actor.userId);

  try {
    switch (approved.commandType) {
      case "create_strategy_search_job": {
        const body = approved.parameters.createBody ?? approved.parameters;
        const researchObjectiveKo =
          typeof approved.parameters.researchObjectiveKo === "string"
            ? approved.parameters.researchObjectiveKo
            : null;
        const paperResearchBasis = resolvePaperResearchBasisForCreate(body, actor);
        const backtestResearchBasis = resolveBacktestResearchBasisForCreate(body, actor);
        const strategyResearchBasis = resolveStrategyResearchBasisForCreate(body, actor);
        const job = createStrategySearchJobApi(body, {
          ownerUserId: actor.userId,
          idempotencyKey: searchCommandCreationIdempotencyKey(approved, actor.userId),
          ...(Array.isArray(approved.parameters.settingSourceSnapshot)
            ? { settingSourceSnapshot: approved.parameters.settingSourceSnapshot }
            : {}),
          ...(paperResearchBasis ? { paperResearchBasis } : {}),
          ...(backtestResearchBasis ? { backtestResearchBasis } : {}),
          ...(strategyResearchBasis ? { strategyResearchBasis } : {}),
          ...(researchObjectiveKo ? { researchObjectiveKo } : {}),
          ...(approved.parameters.researchHypotheses != null
            ? { researchHypotheses: approved.parameters.researchHypotheses }
            : {}),
        });
        // Persist the exact created job ID before starting its worker. If the
        // process is lost earlier, the owner/request-bound creation key above
        // still permits safe recovery of only this job.
        approved = {
          ...approved,
          jobId: job.id,
          resultReference: `job:${job.id}`,
        };
        saveCommand(approved, actor.userId);
        let started: ReturnType<typeof startStrategySearchJobApi>;
        try {
          started = startStrategySearchJobApi(job.id);
        } catch (error) {
          // A concurrent recovery may have started this exact idempotent job
          // between creation and this call. Treat that as success only when
          // the persisted job and execution registry prove it, never from the
          // error message alone.
          const current = getStrategySearchJobApi(job.id);
          if (
            current.status !== "completed" &&
            !(current.status === "running" && isSearchJobExecutionWorkerActive(current.id))
          ) throw error;
          started = current;
        }
        const done = markExecuted(approved, {
          jobId: started.id ?? job.id,
          resultReference: `job:${started.id ?? job.id}`,
          executionStatus: "succeeded",
        });
        saveCommand(done, actor.userId);
        return {
          command: done,
          alreadyExecuted: false,
          summaryKo: `탐색 작업을 생성하고 시작했습니다. 작업 ID: ${done.jobId}. 상태: ${started.status ?? "queued/running"}.`,
        };
      }
      case "run_backtest": {
        const strategyId = String(
          approved.strategyId ?? approved.parameters.strategyId ?? "",
        );
        if (!strategyId) {
          throw new Error("strategyId가 필요합니다.");
        }
        const strategy = getStrategyById(strategyId);
        if (!strategy) throw new Error("전략을 찾을 수 없습니다.");
        if (!canExecuteStoredStrategy(actor, strategy)) {
          throw new Error("STRATEGY_EXECUTION_ACCESS_DENIED");
        }
        const symbols = Array.isArray(approved.parameters.symbols)
          ? (approved.parameters.symbols as string[])
          : [String(approved.symbol ?? "BTCUSDT")];
        const timeframe = String(
          approved.timeframe ??
            approved.parameters.timeframe ??
            strategy.timeframe ??
            "15m",
        ) as BacktestConfig["timeframe"];
        const defaultRange = defaultBacktestOpenTimeRange(timeframe);
        const config: BacktestConfig = {
          strategyId,
          symbols,
          timeframe,
          fromOpenTime:
            typeof approved.parameters.fromOpenTime === "number"
              ? approved.parameters.fromOpenTime
              : defaultRange.fromOpenTime,
          toOpenTime:
            typeof approved.parameters.toOpenTime === "number"
              ? approved.parameters.toOpenTime
              : defaultRange.toOpenTime,
          balance:
            typeof approved.parameters.balance === "number"
              ? approved.parameters.balance
              : DEFAULT_BACKTEST_BALANCE,
          feeRate:
            typeof approved.parameters.feeRate === "number"
              ? approved.parameters.feeRate
              : DEFAULT_FEE_RATE,
          slippageRate:
            typeof approved.parameters.slippageRate === "number"
              ? approved.parameters.slippageRate
              : DEFAULT_SLIPPAGE_RATE,
          fundingRate:
            typeof approved.parameters.fundingRate === "number"
              ? approved.parameters.fundingRate
              : DEFAULT_FUNDING_RATE,
          applyFunding:
            typeof approved.parameters.applyFunding === "boolean"
              ? approved.parameters.applyFunding
              : DEFAULT_APPLY_FUNDING,
          applySpread:
            typeof approved.parameters.applySpread === "boolean"
              ? approved.parameters.applySpread
              : DEFAULT_APPLY_SPREAD,
          spreadRate:
            typeof approved.parameters.spreadRate === "number"
              ? approved.parameters.spreadRate
              : DEFAULT_SPREAD_RATE,
          costStressMultipliers:
            Array.isArray(approved.parameters.costStressMultipliers) &&
            approved.parameters.costStressMultipliers.every(
              (value): value is number => typeof value === "number" && Number.isFinite(value),
            )
              ? approved.parameters.costStressMultipliers
              : [...DEFAULT_COST_STRESS_MULTIPLIERS],
          costGuardK:
            typeof approved.parameters.costGuardK === "number"
              ? approved.parameters.costGuardK
              : DEFAULT_COST_GUARD_K,
          dataMode: "binance",
        };
        const strategyHash = resolveExecutableStrategyHash(strategyId, actor);
        if (!strategyHash || (approved.strategyHash && approved.strategyHash !== strategyHash)) {
          throw new Error("STRATEGY_CHANGED_AFTER_APPROVAL");
        }
        const agentExecutionRef = createAgentBacktestExecutionRef(
          approved.parameters,
          {
            sessionId: "typed-command",
            userId: actor.userId,
            toolIdempotencyKey: approved.idempotencyKey,
          },
        );
        if (!agentExecutionRef) throw new Error("BACKTEST_IDEMPOTENCY_CONTEXT_REQUIRED");
        const created = createBacktestExecutionJob({
          ownerUserId: actor.userId,
          idempotencyKey: approved.idempotencyKey,
          agentExecutionRef,
          strategyHash,
          config,
        });
        const runningCommand: TypedCommand = {
          ...approved,
          jobId: created.job.id,
          strategyId,
          strategyHash,
        };
        saveCommand(runningCommand, actor.userId);
        const result = await runBacktestExecutionJob(created.job.id, actor.userId);
        const runId = result.run.id;
        const finalCmd: TypedCommand = {
          ...markExecuted(approved, {
            jobId: result.job.id,
            runId,
            resultReference: `run:${runId}`,
            executionStatus: "succeeded",
          }),
          strategyId,
          strategyHash,
          jobId: result.job.id,
        };
        saveCommand(finalCmd, actor.userId);
        return {
          command: finalCmd,
          alreadyExecuted: false,
          summaryKo: runId
            ? `백테스트를 실행하고 저장했습니다. 실행 ID: ${runId}. 작업 ID: ${result.job.id}. 전략: ${strategyId}.`
            : `백테스트 작업을 실행했습니다. 전략: ${strategyId}.`,
        };
      }
      case "prepare_paper_session": {
        const strategyId = String(
          approved.strategyId ?? approved.parameters.strategyId ?? "",
        );
        if (!strategyId) throw new Error("strategyId가 필요합니다.");
        const expectedStrategyHash = approved.strategyHash ??
          (typeof approved.parameters.strategyHash === "string"
            ? approved.parameters.strategyHash
            : null);
        const currentStrategyHash = resolveExecutableStrategyHash(strategyId, actor);
        if (
          !expectedStrategyHash ||
          !currentStrategyHash ||
          expectedStrategyHash !== currentStrategyHash
        ) {
          throw new Error("STRATEGY_CHANGED_AFTER_APPROVAL");
        }
        const prepared = preparePaperFromResults({
          strategyId,
          idempotencyKey: approved.idempotencyKey,
          expectedStrategyHash,
          backtestRunId:
            (approved.parameters.backtestRunId as string | null | undefined) ??
            approved.runId ??
            null,
          backtestResultId:
            (approved.parameters.backtestResultId as string | null | undefined) ??
            null,
          symbol: approved.symbol ?? null,
          timeframe: approved.timeframe ?? null,
          sourceResearchJobId: null,
          sourceTrialIteration: null,
        }, {
          actor,
        });
        const status = prepared.session.status;
        if (status !== "pending_approval" && status !== "ready") {
          throw new Error(`예상치 못한 Paper 상태: ${status}`);
        }
        const sessionId = prepared.session.id;
        const finalCmd: TypedCommand = {
          ...markExecuted(approved, {
            resultReference: `paper:${sessionId}`,
            executionStatus: "succeeded",
          }),
          strategyId,
          parameters: {
            ...approved.parameters,
            paperStatus: status,
            exchangeCalled: false,
            executorStarted: false,
            paperApprovalDeepLink: prepared.paperApprovalDeepLink,
          },
        };
        saveCommand(finalCmd, actor.userId);
        return {
          command: finalCmd,
          alreadyExecuted: false,
          summaryKo: `Paper 세션을 승인 대기로 준비했습니다. 상태: ${status}. 실행기는 시작되지 않았습니다. exchangeCalled=false.`,
        };
      }
      default: {
        const failed = markFailed(
          approved,
          "UNSUPPORTED",
          "지원하지 않는 명령입니다.",
        );
        saveCommand(failed, actor.userId);
        return {
          command: failed,
          alreadyExecuted: false,
          summaryKo: "지원하지 않는 명령입니다.",
        };
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "실행 실패";
    const failed = markFailed(approved, "EXECUTION_FAILED", message);
    saveCommand(failed, actor.userId);
    return {
      command: failed,
      alreadyExecuted: false,
      summaryKo: `실행 실패: ${message}`,
    };
  }
}
