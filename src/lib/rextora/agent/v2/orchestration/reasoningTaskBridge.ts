import crypto from "node:crypto";
import type { ReasoningArtifact, ToolPlanItem } from "../reasoning/reasoningTypes";
import {
  approvePlanV2,
  createPlanV2,
  findPlanV2,
  meaningfulPlanHash,
  savePlanV2,
  supersedePlanV2,
} from "../planner";
import { getToolById } from "../tools/registry";
import type { ToolResult } from "../tools/toolResult";
import { createTaskFromPlan, isPaperFollowUpSearchPlan } from "./taskOrchestrator";
import { mutateTaskLedger, readTaskLedger } from "../tasks/taskStore";
import { TERMINAL_TASK_STATES, type EmployeeTaskState } from "../tasks/taskTypes";
import { diffPlans } from "../planner";
import { rememberApprovedPlan } from "../memory";
import {
  readApprovalExecutionReceipt,
  type ApprovalExecutionReceipt,
} from "../approval/approvalExecutionStore";
import { withAgentSessionWriteLock } from "../session/sessionPersistence";
import {
  recordApprovalExecutionStep,
  writeApprovalExecutionReceipt,
} from "../approval/approvalExecutionStore";
import { okResult } from "../tools/toolResult";
import { recoverOrResumeAgentBacktest } from "../../../backtest/agentBacktestRecovery";
import {
  approvalStepIdempotencyKey,
  executeApprovedToolPlan,
} from "../reasoning/reasoningExecution";
import { completeRecoveredBacktestTask } from "./taskOrchestrator";
import type { RextoraRole } from "@/src/lib/rextora/auth/authTypes";
import {
  findSearchJobByCreationIdempotencyKey,
  hasSearchCreationReservation,
  getStrategySearchJobApi,
} from "@/src/lib/rextora/strategySearch/jobApiService";
import { getJobExecutionProfile } from "@/src/lib/rextora/strategySearch/jobExecutionProfile";
import { getSearchPlan } from "@/src/lib/rextora/strategySearch/searchPlan";
import { isSearchJobExecutionWorkerActive } from "@/src/lib/rextora/strategySearch/jobExecutionRegistry";
import { handleSearchStart } from "../tools/execHandlers";
import { createToolContext } from "../tools/toolContext";
import { claimToolIdempotency, writeToolIdempotency } from "../tools/toolIdempotency";
import type { PlanV2 } from "../planner/planTypes";
import { applyAgentEvent, createAgentEvent } from "../lifecycle";
import { getPaperSession } from "@/src/lib/rextora/paper/paperSessionStore";
import {
  createAgentSearchStartCorrelation,
  getLatestJobExecutionOwnershipAuditRecord,
  sameAgentSearchStartCorrelation,
} from "@/src/lib/rextora/strategySearch/jobExecutionOwnership";

export function recordApprovalLifecycleEvent(input: {
  sessionId: string;
  planId: string;
  approvalId: string;
  type: "approval.created" | "approval.approved" | "approval.cancelled";
}): void {
  const status = input.type === "approval.created" ? "pending_approval"
    : input.type === "approval.approved" ? "approved" : "cancelled";
  try {
    applyAgentEvent(createAgentEvent({
      eventId: `approval_${crypto.createHash("sha256").update(`${input.sessionId}:${input.approvalId}:${input.type}`).digest("hex").slice(0, 24)}`,
      type: input.type,
      sessionId: input.sessionId,
      entityId: input.planId,
      taskId: null,
      source: "approval",
      payload: { status },
    }));
  } catch {
    // Lifecycle observation must not alter the existing approval contract.
  }
}

/**
 * Resume only the exact candidate-registration + bounded canonical Backtest
 * plan. Tool-level approval idempotency receipts make completed steps replay
 * as reads; uncertain Backtest steps use their existing durable recovery path.
 */
async function recoverApprovedCandidateBacktests(input: {
  sessionId: string;
  receipt: ApprovalExecutionReceipt;
  plan: PlanV2;
  ownerUserId: string;
  ownerRole: RextoraRole;
}): Promise<boolean> {
  const [register, ...runs] = input.plan.steps;
  if (
    input.plan.steps.length < 2 || input.plan.steps.length > 4 ||
    register?.stepId !== "register_selected_candidate" ||
    register.toolId !== "results.promote" || !register.requiresApproval ||
    runs.length < 1 || runs.some((step, index) =>
      step.toolId !== "backtest.run" || !step.requiresApproval ||
      step.stepId !== `backtest_selected_candidate_window_${index + 1}` ||
      !step.dependsOn.includes(register.stepId) ||
      step.arguments.strategyId !== "$register_selected_candidate.strategyId" ||
      typeof step.arguments.fromOpenTime !== "number" ||
      !Number.isSafeInteger(step.arguments.fromOpenTime) ||
      typeof step.arguments.toOpenTime !== "number" ||
      !Number.isSafeInteger(step.arguments.toOpenTime) ||
      Number(step.arguments.fromOpenTime) >= Number(step.arguments.toOpenTime),
    )
  ) return false;

  const execution = await executeApprovedToolPlan({
    plan: input.plan.steps.map((step, index) => ({
      ...step,
      purpose: step.toolId === "results.promote"
        ? "복구된 승인 후보 등록"
        : "복구된 승인 구간 백테스트",
      expectedResult: "승인된 기존 도구의 저장 결과",
      executionOrder: index + 1,
      onFailure: "abort" as const,
      status: "pending" as const,
    })),
    sessionId: input.sessionId,
    approvalId: input.receipt.approvalId,
    userId: input.ownerUserId,
    userRole: input.ownerRole,
    onStepCompleted: ({ stepId, toolId, result }) => {
      recordApprovalExecutionStep({
        approvalId: input.receipt.approvalId,
        sessionId: input.sessionId,
        planId: input.plan.planId,
        stepId,
        toolId,
        result,
      });
    },
  });
  persistApprovedExecution({
    sessionId: input.sessionId,
    planId: input.plan.planId,
    approvalId: input.receipt.approvalId,
    ok: execution.ok,
    jobId: execution.jobId,
    runId: execution.runId,
    paperSessionId: execution.sessionId,
    executedSteps: execution.steps,
  });
  writeApprovalExecutionReceipt({
    approvalId: input.receipt.approvalId,
    sessionId: input.sessionId,
    planId: input.plan.planId,
    ok: execution.ok,
    jobId: execution.jobId ?? input.receipt.jobId,
    runId: execution.runId ?? input.receipt.runId,
    paperSessionId: execution.sessionId ?? input.receipt.paperSessionId,
    summaryKo: execution.summaryKo,
    executedAt: new Date().toISOString(),
    stepToolIds: execution.steps.map((step) => step.toolId),
    inFlight: false,
  });
  return true;
}

function taskSteps(plan: ToolPlanItem[]) {
  return plan.map((step) => ({
    stepId: step.stepId,
    toolId: step.toolId,
    arguments: step.arguments,
    dependsOn: step.dependsOn,
    requiresApproval: step.requiresApproval,
  }));
}

/**
 * Recover only the canonical two-step new-Search plan. A missing Search record
 * may be reconstructed only by replaying the exact approved create step through
 * its owner/approval-bound deterministic API key. The Search worker's
 * cross-process execution lease prevents a duplicate worker when the exact
 * approved job is resumed after a process loss.
 */
async function recoverApprovedSearchCreateAndStart(input: {
  sessionId: string;
  receipt: ApprovalExecutionReceipt;
  plan: PlanV2;
  ownerUserId: string;
  ownerRole: RextoraRole;
}): Promise<boolean> {
  const [createStep, startStep] = input.plan.steps;
  if (
    input.plan.steps.length !== 2 ||
    createStep?.stepId !== "create_search" || createStep.toolId !== "search.create" ||
    startStep?.stepId !== "start_search" || startStep.toolId !== "search.start" ||
    startStep.arguments.jobId !== "$create_search.jobId" ||
    !startStep.dependsOn.includes(createStep.stepId)
  ) return false;

  let job = findSearchJobByCreationIdempotencyKey({
    ownerUserId: input.ownerUserId,
    idempotencyKey: `${input.sessionId}:${input.receipt.approvalId}:search.create`,
  });

  const createCheckpoint = input.receipt.stepCheckpoints?.find((item) =>
    item.stepId === createStep.stepId && item.toolId === createStep.toolId,
  );
  let createCheckpointRecorded = Boolean(createCheckpoint);
  if (createCheckpoint?.ok === false) return false;
  if (!job && createCheckpoint) return false;
  const createBody = createStep.arguments.createBody;
  const hasOperatorPlan = createBody != null && typeof createBody === "object" &&
    !Array.isArray(createBody) &&
    (createBody as Record<string, unknown>).operatorPlan != null &&
    typeof (createBody as Record<string, unknown>).operatorPlan === "object";
  const creationIdempotencyKey = `${input.sessionId}:${input.receipt.approvalId}:search.create`;
  const hasReservation = hasSearchCreationReservation({
    ownerUserId: input.ownerUserId,
    idempotencyKey: creationIdempotencyKey,
  });
  const missingCreationSidecar = Boolean(job) && (
    !getJobExecutionProfile(job!.id) ||
    (hasOperatorPlan && !getSearchPlan(job!.id))
  );
  const replayCreateForIncompleteJob = Boolean(job) && !createCheckpointRecorded &&
    hasReservation && missingCreationSidecar;
  // The job JSON is the first durable Search artifact; its execution profile
  // and plan are written afterward. If the process died between those writes,
  // a reservation-bound job may exist without the create-step checkpoint or
  // required sidecars. Replay the exact approved create request so the API's
  // idempotent existing-job path can finish those writes before start.
  if (!job || replayCreateForIncompleteJob) {
    if (!hasReservation) return false;
    const createStepIdempotencyKey = approvalStepIdempotencyKey({
      sessionId: input.sessionId,
      approvalId: input.receipt.approvalId,
    }, createStep);
    if (!createStepIdempotencyKey) return false;
    const createExecution = await executeApprovedToolPlan({
      plan: [{
        ...createStep,
        purpose: "복구된 승인 Search 생성",
        expectedResult: "동일한 승인 요청에 묶인 Search 작업",
        executionOrder: 1,
        onFailure: "abort",
        status: "pending",
      }],
      sessionId: input.sessionId,
      approvalId: input.receipt.approvalId,
      userId: input.ownerUserId,
      userRole: input.ownerRole,
      onStepCompleted: ({ stepId, toolId, result }) => {
        recordApprovalExecutionStep({
          approvalId: input.receipt.approvalId,
          sessionId: input.sessionId,
          planId: input.receipt.planId,
          stepId,
          toolId,
          result,
        });
        createCheckpointRecorded = true;
      },
    });
    if (
      !createExecution.ok || createExecution.steps.length !== 1 ||
      !createExecution.steps[0]?.result.ok
    ) return false;
    job = findSearchJobByCreationIdempotencyKey({
      ownerUserId: input.ownerUserId,
      idempotencyKey: creationIdempotencyKey,
    });
    if (!job || (createExecution.jobId && createExecution.jobId !== job.id)) return false;
  }
  if (
    createCheckpoint && typeof createCheckpoint.data.jobId === "string" &&
    createCheckpoint.data.jobId !== job.id
  ) return false;

  const startCheckpoint = input.receipt.stepCheckpoints?.find((item) =>
    item.stepId === startStep.stepId && item.toolId === startStep.toolId,
  );
  if (startCheckpoint?.ok === false) return false;

  const stepIdempotencyKey = approvalStepIdempotencyKey({
    sessionId: input.sessionId,
    approvalId: input.receipt.approvalId,
  }, startStep);
  if (!stepIdempotencyKey) return false;

  const startArgs = { jobId: job.id };
  const startClaim = startCheckpoint
    ? null
    : claimToolIdempotency({
        toolId: startStep.toolId,
        sessionId: input.sessionId,
        idempotencyKey: stepIdempotencyKey,
        arguments: startArgs,
      });

  // A step checkpoint or completed tool-idempotency receipt is historical
  // evidence only. The durable Search job may have transitioned to
  // `interrupted` after that receipt was written, so always reconcile against
  // the current persisted job before finalizing approval recovery.
  const current = getStrategySearchJobApi(job.id);
  if (!current) return false;

  let startedData: Record<string, unknown> | null = null;
  // A completed persisted run or a live cross-process worker is direct
  // evidence that this approval's exact newly-created job has started.
  if (current.status === "completed") {
    startedData = { jobId: current.id, status: current.status, name: current.searchName };
  } else if (
    current.status === "running" && isSearchJobExecutionWorkerActive(current.id)
  ) {
    startedData = { jobId: current.id, status: current.status, name: current.searchName };
  } else if (["queued", "running", "interrupted"].includes(current.status)) {
    const context = createToolContext({
      sessionId: input.sessionId,
      userId: input.ownerUserId,
      userRole: input.ownerRole,
      approved: true,
      approvalId: input.receipt.approvalId,
      toolIdempotencyKey: stepIdempotencyKey,
    });
    try {
      startedData = await handleSearchStart(startArgs, context);
    } catch {
      const latest = getStrategySearchJobApi(job.id);
      if (
        latest?.status === "running" &&
        isSearchJobExecutionWorkerActive(latest.id)
      ) {
        startedData = { jobId: latest.id, status: latest.status, name: latest.searchName };
      }
    }
  }

  if (startedData && startClaim?.kind !== "completed" && !startCheckpoint) {
    writeToolIdempotency({
      toolId: startStep.toolId,
      sessionId: input.sessionId,
      idempotencyKey: stepIdempotencyKey,
      arguments: startArgs,
      data: startedData,
    });
  }

  if (
    !startedData || startedData.jobId !== job.id ||
    !["running", "completed"].includes(String(startedData.status))
  ) return false;

  if (!createCheckpointRecorded) {
    recordApprovalExecutionStep({
      approvalId: input.receipt.approvalId,
      sessionId: input.sessionId,
      planId: input.receipt.planId,
      stepId: createStep.stepId,
      toolId: createStep.toolId,
      result: okResult(createStep.toolId, {
        jobId: job.id,
        status: job.status,
        name: job.searchName,
        symbols: job.symbols,
        timeframe: job.timeframe,
      }, {
        durationMs: 0,
        approved: true,
        requiresApproval: true,
        category: "search",
        executionMode: "write",
        sessionId: input.sessionId,
      }),
    });
  }
  if (!startCheckpoint) {
    recordApprovalExecutionStep({
      approvalId: input.receipt.approvalId,
      sessionId: input.sessionId,
      planId: input.receipt.planId,
      stepId: startStep.stepId,
      toolId: startStep.toolId,
      result: okResult(startStep.toolId, startedData, {
        durationMs: 0,
        approved: true,
        requiresApproval: true,
        category: "search",
        executionMode: "write",
        sessionId: input.sessionId,
      }),
    });
  }

  // Persist task projection before the terminal receipt. If the process exits
  // after this write, the in-flight receipt remains retryable and this update
  // is idempotent. A terminal receipt must never strand an unfinished task.
  mutateTaskLedger(input.sessionId, (ledger) => {
    let changed = false;
    const state = startedData!.status === "completed" ? "analyzing" as const : "monitoring" as const;
    const steps = ledger.tasks.flatMap((task) => {
      if (
        task.planId !== input.plan.planId || task.planHash !== input.plan.meaningfulHash ||
        !task.writeTask || TERMINAL_TASK_STATES.has(task.state)
      ) return [task];
      const updatedSteps = task.steps.map((step) => [createStep.stepId, startStep.stepId].includes(step.stepId)
        ? { ...step, status: "completed" as const, resultRef: job.id }
        : step);
      if (
        task.state === state && task.engineRefs.searchJobId === job.id &&
        JSON.stringify(task.steps) === JSON.stringify(updatedSteps)
      ) return [task];
      changed = true;
      return [{
        ...task,
        state,
        revision: task.revision + 1,
        engineRefs: { ...task.engineRefs, searchJobId: job.id },
        steps: updatedSteps,
        updatedAt: new Date().toISOString(),
      }];
    });
    return changed ? { ...ledger, tasks: steps } : ledger;
  });

  // recordApprovalExecutionStep persists each recovered checkpoint. The
  // in-flight receipt passed into this recovery function is an older snapshot;
  // reread it before finalization so the last checkpoint is not overwritten.
  const latestReceipt = readApprovalExecutionReceipt({
    sessionId: input.sessionId,
    approvalId: input.receipt.approvalId,
  });
  writeApprovalExecutionReceipt({
    ...(latestReceipt ?? input.receipt),
    ok: true,
    jobId: job.id,
    summaryKo: startedData.status === "completed"
      ? "승인된 Search 작업의 완료 상태를 확인했습니다. 새 작업은 만들지 않았습니다."
      : "승인된 Search 작업을 같은 작업 ID로 복구했습니다. 중복 작업은 만들지 않았습니다.",
    executedAt: new Date().toISOString(),
    stepToolIds: [createStep.toolId, startStep.toolId],
    inFlight: false,
  });
  return true;
}

/**
 * Recover only the exact one-step Paper preparation plan. The Paper service
 * uses the same approval-derived key to return its receipt-bound session; the
 * outer approval is finalized only after that persisted session is verified as
 * owner-bound, still awaiting approval, and never exchange-backed.
 */
async function recoverApprovedPaperPrepare(input: {
  sessionId: string;
  receipt: ApprovalExecutionReceipt;
  plan: PlanV2;
  ownerUserId: string;
  ownerRole: RextoraRole;
}): Promise<boolean> {
  const [step] = input.plan.steps;
  if (
    input.plan.steps.length !== 1 ||
    step?.toolId !== "paper.prepare" ||
    !step.requiresApproval ||
    step.dependsOn.length !== 0 ||
    typeof step.arguments.strategyId !== "string" ||
    !step.arguments.strategyId.trim() ||
    typeof step.arguments.strategyHash !== "string" ||
    !step.arguments.strategyHash.trim()
  ) return false;

  const checkpoint = input.receipt.stepCheckpoints?.find((item) =>
    item.stepId === step.stepId && item.toolId === step.toolId,
  );
  if (checkpoint?.ok === false) return false;

  const execution = await executeApprovedToolPlan({
    plan: [{
      ...step,
      purpose: "복구된 승인 Paper 준비",
      expectedResult: "기존 Paper 준비 세션의 저장 상태 확인",
      executionOrder: 1,
      onFailure: "abort",
      status: "pending",
    }],
    sessionId: input.sessionId,
    approvalId: input.receipt.approvalId,
    userId: input.ownerUserId,
    userRole: input.ownerRole,
  });
  if (!execution.ok || execution.steps.length !== 1 || !execution.steps[0]?.result.ok) return false;

  const result = execution.steps[0].result;
  const data = result.data && typeof result.data === "object" && !Array.isArray(result.data)
    ? result.data as Record<string, unknown>
    : null;
  const paperSessionId = typeof data?.sessionId === "string" ? data.sessionId : null;
  if (
    !data || !paperSessionId ||
    data.strategyId !== step.arguments.strategyId ||
    data.status !== "pending_approval" ||
    data.exchangeCalled !== false ||
    data.executorStarted !== false ||
    (checkpoint?.data.sessionId != null && checkpoint.data.sessionId !== paperSessionId)
  ) return false;

  const session = getPaperSession(paperSessionId);
  if (
    !session ||
    session.id !== paperSessionId ||
    session.ownerUserId !== input.ownerUserId ||
    session.strategyId !== step.arguments.strategyId ||
    session.strategyHash !== step.arguments.strategyHash ||
    session.status !== "pending_approval" ||
    session.mode !== "paper" ||
    session.exchangeCalled !== false
  ) return false;

  recordApprovalExecutionStep({
    approvalId: input.receipt.approvalId,
    sessionId: input.sessionId,
    planId: input.plan.planId,
    stepId: step.stepId,
    toolId: step.toolId,
    result,
  });
  persistApprovedExecution({
    sessionId: input.sessionId,
    planId: input.plan.planId,
    approvalId: input.receipt.approvalId,
    ok: true,
    jobId: null,
    runId: null,
    paperSessionId,
    executedSteps: execution.steps,
  });
  writeApprovalExecutionReceipt({
    ...input.receipt,
    ok: true,
    paperSessionId,
    summaryKo: "승인된 Paper 준비 세션을 확인해 상태를 복구했습니다. Paper 실행은 시작하지 않았습니다.",
    executedAt: new Date().toISOString(),
    stepToolIds: [step.toolId],
    inFlight: false,
  });
  return true;
}

/** Recover only a one-step approved start for the exact persisted Search ID. */
async function recoverApprovedSearchStart(input: {
  sessionId: string;
  receipt: ApprovalExecutionReceipt;
  plan: PlanV2;
  ownerUserId: string;
  ownerRole: RextoraRole;
}): Promise<boolean> {
  const [step] = input.plan.steps;
  if (
    input.plan.steps.length !== 1 || step?.toolId !== "search.start" ||
    !step.requiresApproval || step.dependsOn.length !== 0 ||
    typeof step.arguments.jobId !== "string" || !step.arguments.jobId.trim()
  ) return false;
  const previousCheckpoint = input.receipt.stepCheckpoints?.find((item) =>
    item.stepId === step.stepId && item.toolId === step.toolId,
  );
  const stepIdempotencyKey = approvalStepIdempotencyKey({
    sessionId: input.sessionId,
    approvalId: input.receipt.approvalId,
  }, step);
  if (!stepIdempotencyKey) return false;
  const expectedCorrelation = createAgentSearchStartCorrelation({
    jobId: String(step.arguments.jobId),
    ownerUserId: input.ownerUserId,
    sessionId: input.sessionId,
    approvalId: input.receipt.approvalId,
    toolIdempotencyKey: stepIdempotencyKey,
  });
  const latestOwnershipEvent = getLatestJobExecutionOwnershipAuditRecord(
    String(step.arguments.jobId),
  );
  const exactStartBinding = sameAgentSearchStartCorrelation(
    latestOwnershipEvent?.agentStartCorrelation,
    expectedCorrelation,
  );
  // A one-step start may target a pre-existing Search. If the successful step
  // checkpoint was lost, only its exact owner/session/approval/request binding
  // in the durable execution-ownership audit authorizes same-job recovery.
  if (!previousCheckpoint?.ok && !exactStartBinding) return false;
  const data = previousCheckpoint?.data;
  const job = getStrategySearchJobApi(String(step.arguments.jobId));
  if (
    !job || job.id !== step.arguments.jobId || job.ownerUserId !== input.ownerUserId ||
    (!exactStartBinding && (
      data?.jobId !== step.arguments.jobId ||
      (data.status !== "running" && data.status !== "completed") ||
      (job.status !== "running" && job.status !== "completed") ||
      (data.status === "completed" && job.status !== "completed")
    ))
  ) return false;

  let recoveredData = data ?? null;
  if (exactStartBinding && !previousCheckpoint?.ok) {
    if (job.status === "completed") {
      recoveredData = { jobId: job.id, status: job.status, name: job.searchName };
    } else if (job.status === "running" && isSearchJobExecutionWorkerActive(job.id)) {
      recoveredData = { jobId: job.id, status: job.status, name: job.searchName };
    } else if (["queued", "running", "interrupted"].includes(job.status)) {
      try {
        recoveredData = await handleSearchStart({ jobId: job.id }, createToolContext({
          sessionId: input.sessionId,
          userId: input.ownerUserId,
          userRole: input.ownerRole,
          approved: true,
          approvalId: input.receipt.approvalId,
          toolIdempotencyKey: stepIdempotencyKey,
        }));
      } catch {
        const latest = getStrategySearchJobApi(job.id);
        if (latest?.status === "running" && isSearchJobExecutionWorkerActive(latest.id)) {
          recoveredData = { jobId: latest.id, status: latest.status, name: latest.searchName };
        }
      }
    }
  }
  if (
    !recoveredData || recoveredData.jobId !== job.id ||
    !["running", "completed"].includes(String(recoveredData.status))
  ) return false;

  const result = okResult(step.toolId, recoveredData, {
    durationMs: 0,
    approved: true,
    requiresApproval: true,
    category: "search",
    executionMode: "write",
    sessionId: input.sessionId,
  });
  persistApprovedExecution({
    sessionId: input.sessionId,
    planId: input.plan.planId,
    approvalId: input.receipt.approvalId,
    ok: true,
    jobId: String(recoveredData.jobId),
    runId: null,
    paperSessionId: null,
    executedSteps: [{ stepId: step.stepId, result }],
  });
  if (recoveredData.status === "completed") {
    mutateTaskLedger(input.sessionId, (ledger) => {
      let changed = false;
      const tasks = ledger.tasks.map((task) => {
        if (
          task.planId !== input.plan.planId || task.planHash !== input.plan.meaningfulHash ||
          task.state !== "monitoring"
        ) return task;
        changed = true;
        return { ...task, state: "analyzing" as const, revision: task.revision + 1, updatedAt: new Date().toISOString() };
      });
      return changed ? { ...ledger, tasks } : ledger;
    });
  }
  const latestReceipt = readApprovalExecutionReceipt({
    sessionId: input.sessionId,
    approvalId: input.receipt.approvalId,
  });
  writeApprovalExecutionReceipt({
    ...(latestReceipt ?? input.receipt),
    ok: true,
    jobId: String(recoveredData.jobId),
    summaryKo: "동일한 승인 Search 작업을 기존 시작 서비스로 복구했습니다. 새 Search 작업은 생성하지 않았습니다.",
    executedAt: new Date().toISOString(),
    stepToolIds: [step.toolId],
    inFlight: false,
  });
  return true;
}

/** Reconcile an exact approved pause/cancel from its durable Search status. */
async function recoverApprovedSearchControl(input: {
  sessionId: string;
  receipt: ApprovalExecutionReceipt;
  plan: PlanV2;
  ownerUserId: string;
  ownerRole: RextoraRole;
}): Promise<boolean> {
  const [step] = input.plan.steps;
  if (
    input.plan.steps.length !== 1 ||
    !step || !["search.pause", "search.cancel"].includes(step.toolId) ||
    !step.requiresApproval || step.dependsOn.length !== 0 ||
    typeof step.arguments.jobId !== "string" || !step.arguments.jobId.trim()
  ) return false;
  const previousCheckpoint = input.receipt.stepCheckpoints?.find((item) =>
    item.stepId === step.stepId && item.toolId === step.toolId,
  );
  if (previousCheckpoint?.ok === false) return false;

  const execution = await executeApprovedToolPlan({
    plan: [{
      ...step,
      purpose: "복구된 승인 Search 제어",
      expectedResult: "저장된 Search 일시정지 또는 취소 상태 확인",
      executionOrder: 1,
      onFailure: "abort",
      status: "pending",
    }],
    sessionId: input.sessionId,
    approvalId: input.receipt.approvalId,
    userId: input.ownerUserId,
    userRole: input.ownerRole,
    onStepCompleted: ({ stepId, toolId, result }) => {
      recordApprovalExecutionStep({
        approvalId: input.receipt.approvalId,
        sessionId: input.sessionId,
        planId: input.plan.planId,
        stepId,
        toolId,
        result,
      });
    },
  });
  const result = execution.steps[0]?.result;
  const data = result?.data && typeof result.data === "object" && !Array.isArray(result.data)
    ? result.data as Record<string, unknown>
    : null;
  const allowedStatuses = step.toolId === "search.pause"
    ? ["pause_requested", "paused"]
    : ["cancel_requested", "cancelling", "cancelled"];
  if (
    !execution.ok || execution.steps.length !== 1 || !result?.ok ||
    data?.jobId !== step.arguments.jobId ||
    typeof data.status !== "string" || !allowedStatuses.includes(data.status)
  ) return false;

  persistApprovedExecution({
    sessionId: input.sessionId,
    planId: input.plan.planId,
    approvalId: input.receipt.approvalId,
    ok: true,
    jobId: String(data.jobId),
    runId: null,
    paperSessionId: null,
    executedSteps: execution.steps,
  });
  mutateTaskLedger(input.sessionId, (ledger) => {
    let changed = false;
    const state = data.status === "paused" ? "paused" as const
      : data.status === "cancelled" ? "cancelled" as const
      : "monitoring" as const;
    const tasks = ledger.tasks.map((task) => {
      if (task.planId !== input.plan.planId || task.planHash !== input.plan.meaningfulHash) return task;
      const steps = task.steps.map((item) => item.stepId === step.stepId
        ? { ...item, status: "completed" as const, resultRef: String(data.jobId) }
        : item);
      if (task.state === state && JSON.stringify(task.steps) === JSON.stringify(steps)) return task;
      changed = true;
      return {
        ...task,
        state,
        revision: task.revision + 1,
        engineRefs: { ...task.engineRefs, searchJobId: String(data.jobId) },
        steps,
        updatedAt: new Date().toISOString(),
      };
    });
    return changed ? { ...ledger, tasks } : ledger;
  });
  const latestReceipt = readApprovalExecutionReceipt({
    sessionId: input.sessionId,
    approvalId: input.receipt.approvalId,
  });
  writeApprovalExecutionReceipt({
    ...(latestReceipt ?? input.receipt),
    ok: true,
    jobId: String(data.jobId),
    summaryKo: "저장된 Search 제어 상태를 확인해 승인 실행을 복구했습니다. 제어 동작은 다시 실행하지 않았습니다.",
    executedAt: new Date().toISOString(),
    stepToolIds: [step.toolId],
    inFlight: false,
  });
  return true;
}

export function persistReasoningProposal(
  sessionId: string,
  artifact: ReasoningArtifact,
  typedCommandId?: string | null,
  researchSpendScopeId?: string | null,
): boolean {
  if (!artifact.requiresApproval || artifact.toolPlan.length === 0) return true;
  const includesSearch = artifact.toolPlan.some((step) => step.toolId === "search.create");
  const effectiveResearchSpendScopeId = includesSearch
    ? (researchSpendScopeId ?? artifact.reasoningId)
    : null;
  if (effectiveResearchSpendScopeId && (
    effectiveResearchSpendScopeId.trim().length === 0 ||
    effectiveResearchSpendScopeId.length > 160 ||
    /[\u0000-\u001f\u007f]/.test(effectiveResearchSpendScopeId)
  )) throw new Error("INVALID_RESEARCH_SPEND_SCOPE_ID");
  const approvalId = `pa_${crypto.randomBytes(16).toString("hex")}`;
  const plan = {
    ...createPlanV2({
    sessionId,
    goal: artifact.goal,
    parameters: {
      requestHash: artifact.requestHash ?? null,
      ...(typedCommandId ? { typedCommandId } : {}),
      ...(effectiveResearchSpendScopeId
        ? { researchSpendScopeId: effectiveResearchSpendScopeId }
        : {}),
    },
    display: { conclusionKo: artifact.conclusionKo ?? artifact.decision },
    steps: taskSteps(artifact.toolPlan),
    }),
    status: "awaiting_approval" as const,
    approvalId,
  };
  const ledger = readTaskLedger(sessionId);
  const activeEngineTask = ledger.tasks.find(
    (task) => task.writeTask && !TERMINAL_TASK_STATES.has(task.state) && task.state !== "awaiting_approval",
  );
  if (activeEngineTask) {
    const exactControl = artifact.toolPlan.find(
      (step) =>
        ((["search.cancel", "search.pause", "search.start"].includes(step.toolId) &&
          step.arguments.jobId === activeEngineTask.engineRefs.searchJobId) ||
         (["paper.approve_start", "paper.pause", "paper.resume", "paper.stop"].includes(step.toolId) &&
          step.arguments.sessionId === activeEngineTask.engineRefs.paperSessionId)),
    );
    if (exactControl) {
      const previousPlan = findPlanV2(sessionId, activeEngineTask.planId);
      if (previousPlan) {
        const superseded = supersedePlanV2(previousPlan, plan);
        savePlanV2(superseded.previous);
        savePlanV2(superseded.replacement);
        artifact.planId = superseded.replacement.planId;
        artifact.requestHash = superseded.replacement.meaningfulHash;
        artifact.approvalId = superseded.replacement.approvalId ?? undefined;
      } else {
        savePlanV2(plan);
        artifact.planId = plan.planId;
        artifact.requestHash = plan.meaningfulHash;
        artifact.approvalId = approvalId;
      }
      mutateTaskLedger(sessionId, (current) => ({
        ...current,
        tasks: current.tasks.map((task) =>
          task.taskId === activeEngineTask.taskId
            ? {
                ...task,
                planId: plan.planId,
                planHash: plan.meaningfulHash,
                idempotencyKey: `plan:${plan.planId}`,
                state: "awaiting_approval" as const,
                revision: task.revision + 1,
                steps: taskSteps(artifact.toolPlan).map((step) => ({
                  ...step,
                  status: "pending" as const,
                  resultRef: null,
                })),
                updatedAt: new Date().toISOString(),
              }
            : task,
        ),
      }));
      recordApprovalLifecycleEvent({
        sessionId,
        planId: plan.planId,
        approvalId,
        type: "approval.created",
      });
      return true;
    }
    if (!isPaperFollowUpSearchPlan(plan, activeEngineTask)) return false;
  }

  artifact.planId = plan.planId;
  artifact.requestHash = plan.meaningfulHash;
  artifact.approvalId = approvalId;
  savePlanV2(plan);

  const activePending = ledger.tasks.filter(
    (task) => task.state === "awaiting_approval",
  );
  if (activePending.length > 0) {
    mutateTaskLedger(sessionId, (current) => ({
      ...current,
      tasks: current.tasks.map((task) =>
        task.state === "awaiting_approval"
          ? { ...task, state: "cancelled" as const, revision: task.revision + 1, updatedAt: new Date().toISOString() }
          : task,
      ),
    }));
  }
  createTaskFromPlan(plan, `plan:${plan.planId}`);
  recordApprovalLifecycleEvent({
    sessionId,
    planId: plan.planId,
    approvalId,
    type: "approval.created",
  });
  return true;
}

/** Cancel the V2 task linked to an owner-scoped typed command, if one exists. */
export function cancelReasoningProposalForTypedCommand(
  sessionId: string,
  typedCommandId: string,
): boolean {
  const linkedTasks = readTaskLedger(sessionId).tasks.filter((task) => {
    if (task.state !== "awaiting_approval") return false;
    const plan = findPlanV2(sessionId, task.planId);
    return plan?.parameters.typedCommandId === typedCommandId;
  });
  if (linkedTasks.length === 0) return true;
  if (linkedTasks.length !== 1) return false;
  const task = linkedTasks[0]!;
  const plan = findPlanV2(sessionId, task.planId);
  if (!plan?.approvalId) return false;
  return cancelReasoningProposal({
    sessionId,
    planId: plan.planId,
    approvalId: plan.approvalId,
  });
}

/** Resolve the exact server-persisted plan that the customer is approving. */
export function resolveApprovedReasoningToolPlan(input: {
  sessionId: string;
  planId: string | null;
  approvalId: string | null;
  requestHash: string | null;
  requestedPlan: ToolPlanItem[] | null;
}): ToolPlanItem[] | null {
  if (!input.planId || !input.approvalId || !input.requestHash || !input.requestedPlan?.length) {
    return null;
  }
  const plan = findPlanV2(input.sessionId, input.planId);
  if (
    !plan || plan.sessionId !== input.sessionId || plan.planId !== input.planId ||
    plan.status !== "awaiting_approval" || plan.approvalId !== input.approvalId ||
    plan.meaningfulHash !== input.requestHash ||
    meaningfulPlanHash(plan) !== plan.meaningfulHash
  ) return null;

  const task = readTaskLedger(input.sessionId).tasks.find((item) =>
    item.planId === plan.planId && item.planHash === plan.meaningfulHash &&
    item.state === "awaiting_approval",
  );
  if (!task) return null;

  const requestedSteps = input.requestedPlan.map((step) => ({
    stepId: step.stepId,
    toolId: step.toolId,
    arguments: step.arguments,
    dependsOn: step.dependsOn,
    requiresApproval: step.requiresApproval,
  }));
  if (meaningfulPlanHash({
    goal: plan.goal,
    parameters: plan.parameters,
    steps: requestedSteps,
  }) !== plan.meaningfulHash) return null;

  const resolved = plan.steps.map((step, index): ToolPlanItem | null => {
    const definition = getToolById(step.toolId);
    if (!definition || definition.requiresApproval !== step.requiresApproval) return null;
    return {
      stepId: step.stepId,
      toolId: step.toolId,
      arguments: step.arguments,
      dependsOn: [...step.dependsOn],
      purpose: definition.name,
      expectedResult: definition.description,
      requiresApproval: definition.requiresApproval,
      executionOrder: index + 1,
      onFailure: "abort",
      status: "pending",
    };
  });
  return resolved.every((step): step is ToolPlanItem => step !== null) ? resolved : null;
}

/**
 * A durable in-flight receipt proves the user approved this exact server plan.
 * Reconcile completed Backtest evidence, or resume its exact persisted job only
 * when the job store can claim it. Other tools remain fail-closed.
 */
export async function reconcileUnknownReasoningApproval(
  sessionId: string | null,
  receipt: ApprovalExecutionReceipt,
  ownerUserId?: string | null,
  ownerRole?: RextoraRole | null,
): Promise<void> {
  if (
    !sessionId || receipt.inFlight !== true || !receipt.planId ||
    receipt.sessionId !== sessionId
  ) return;
  const plan = findPlanV2(sessionId, receipt.planId);
  if (
    !plan || plan.sessionId !== sessionId ||
    plan.approvalId !== receipt.approvalId ||
    !["awaiting_approval", "approved"].includes(plan.status)
  ) return;

  if (plan.status === "awaiting_approval") {
    savePlanV2(approvePlanV2(plan, receipt.approvalId));
    recordApprovalLifecycleEvent({
      sessionId,
      planId: plan.planId,
      approvalId: receipt.approvalId,
      type: "approval.approved",
    });
  }

  if (ownerUserId && plan.steps.length === 1) {
    const step = plan.steps[0];
    const idempotencyKey = step && approvalStepIdempotencyKey({
      sessionId,
      approvalId: receipt.approvalId,
    }, step);
    if (step?.toolId === "backtest.run" && idempotencyKey) {
      const recovered = await recoverOrResumeAgentBacktest(step.arguments, {
        sessionId,
        userId: ownerUserId,
        toolIdempotencyKey: idempotencyKey,
        approvalId: receipt.approvalId,
      });
      if (recovered && completeRecoveredBacktestTask({
        sessionId,
        planId: plan.planId,
        planHash: plan.meaningfulHash,
        stepId: step.stepId,
        backtestRunId: recovered.saved.id,
      })) {
        const result = okResult("backtest.run", recovered.data, {
          durationMs: 0,
          approved: true,
          requiresApproval: true,
          category: "backtest",
          executionMode: "write",
          sessionId,
        });
        recordApprovalExecutionStep({
          approvalId: receipt.approvalId,
          sessionId,
          planId: receipt.planId,
          stepId: step.stepId,
          toolId: step.toolId,
          result,
        });
        writeApprovalExecutionReceipt({
          ...receipt,
          ok: true,
          runId: recovered.saved.id,
          summaryKo: "저장된 승인 백테스트 실행과 차트 증거를 확인해 결과를 복구했습니다. 새 실행은 만들지 않았습니다.",
          executedAt: new Date().toISOString(),
          stepToolIds: [step.toolId],
          inFlight: false,
        });
        return;
      }
    }
  }

  if (
    ownerUserId && ownerRole &&
    await recoverApprovedCandidateBacktests({
      sessionId,
      receipt,
      plan,
      ownerUserId,
      ownerRole,
    })
  ) return;

  if (
    ownerUserId && ownerRole &&
    await recoverApprovedSearchStart({
      sessionId,
      receipt,
      plan,
      ownerUserId,
      ownerRole,
    })
  ) return;

  if (
    ownerUserId && ownerRole &&
    await recoverApprovedSearchCreateAndStart({
      sessionId,
      receipt,
      plan,
      ownerUserId,
      ownerRole,
    })
  ) return;

  if (
    ownerUserId && ownerRole &&
    await recoverApprovedPaperPrepare({
      sessionId,
      receipt,
      plan,
      ownerUserId,
      ownerRole,
    })
  ) return;

  if (
    ownerUserId && ownerRole &&
    await recoverApprovedSearchControl({
      sessionId,
      receipt,
      plan,
      ownerUserId,
      ownerRole,
    })
  ) return;

  mutateTaskLedger(sessionId, (ledger) => {
    let changed = false;
    const tasks = ledger.tasks.map((task) => {
      if (
        task.planId !== plan.planId || task.planHash !== plan.meaningfulHash ||
        TERMINAL_TASK_STATES.has(task.state)
      ) return task;
      const steps = task.steps.map((step) => {
        const checkpoint = receipt.stepCheckpoints?.find((item) =>
          item.stepId === step.stepId && item.toolId === step.toolId,
        );
        if (!checkpoint) return step;
        const resultRef = [checkpoint.data.jobId, checkpoint.data.runId, checkpoint.data.sessionId]
          .find((value) => typeof value === "string") as string | undefined;
        return {
          ...step,
          status: checkpoint.ok ? "completed" as const : "failed" as const,
          resultRef: resultRef ?? null,
        };
      });
      const engineRefs = {
        searchJobId: receipt.jobId ?? task.engineRefs.searchJobId,
        backtestRunId: receipt.runId ?? task.engineRefs.backtestRunId,
        paperSessionId: receipt.paperSessionId ?? task.engineRefs.paperSessionId,
      };
      const alreadyReconciled = task.state === "outcome_unknown" &&
        JSON.stringify(task.steps) === JSON.stringify(steps) &&
        JSON.stringify(task.engineRefs) === JSON.stringify(engineRefs);
      if (alreadyReconciled) return task;
      changed = true;
      return {
        ...task,
        state: "outcome_unknown" as EmployeeTaskState,
        revision: task.revision + 1,
        engineRefs,
        steps,
        updatedAt: new Date().toISOString(),
      };
    });
    return changed ? { ...ledger, tasks } : ledger;
  });
}

/** Cancel a still-pending owner-scoped reasoning proposal without executing it. */
export function cancelReasoningProposal(input: {
  sessionId: string;
  planId: string | null;
  approvalId: string | null;
}): boolean {
  if (!input.planId || !input.approvalId) return false;
  const cancelled = withAgentSessionWriteLock(input.sessionId, () => {
    // Approval resolution and claim use this session lock too, closing the
    // short resolve→receipt-claim race with cancellation.
    if (readApprovalExecutionReceipt({
      sessionId: input.sessionId,
      approvalId: input.approvalId!,
    })) return false;

    const plan = findPlanV2(input.sessionId, input.planId!);
    if (
      !plan || plan.sessionId !== input.sessionId ||
      plan.approvalId !== input.approvalId ||
      !["awaiting_approval", "cancelled"].includes(plan.status)
    ) return false;

    const matchingTask = readTaskLedger(input.sessionId).tasks.find((task) =>
      task.planId === plan.planId && task.planHash === plan.meaningfulHash,
    );
    if (matchingTask && !["awaiting_approval", "cancelled"].includes(matchingTask.state)) {
      return false;
    }

    if (plan.status !== "cancelled") {
      // Keep the approvalId as immutable audit correlation; cancelled plans are
      // never eligible for resolveApprovedReasoningToolPlan.
      savePlanV2({ ...plan, status: "cancelled", updatedAt: new Date().toISOString() });
    }
    mutateTaskLedger(input.sessionId, (ledger) => {
      let changed = false;
      const tasks = ledger.tasks.map((task) => {
        if (
          task.planId !== plan.planId || task.planHash !== plan.meaningfulHash ||
          task.state === "cancelled"
        ) return task;
        if (task.state !== "awaiting_approval") return task;
        changed = true;
        return {
          ...task,
          state: "cancelled" as const,
          revision: task.revision + 1,
          steps: task.steps.map((step) => step.status === "pending"
            ? { ...step, status: "cancelled" as const }
            : step),
          updatedAt: new Date().toISOString(),
        };
      });
      return changed ? { ...ledger, tasks } : ledger;
    });
    return true;
  });
  if (cancelled) {
    recordApprovalLifecycleEvent({
      sessionId: input.sessionId,
      planId: input.planId,
      approvalId: input.approvalId,
      type: "approval.cancelled",
    });
  }
  return cancelled;
}

export function persistApprovedExecution(input: {
  sessionId: string;
  planId: string | null;
  approvalId: string | null;
  ok: boolean;
  jobId: string | null;
  runId: string | null;
  paperSessionId: string | null;
  executedSteps?: Array<{ stepId: string; result: ToolResult }>;
}): void {
  if (!input.planId) return;
  const plan = findPlanV2(input.sessionId, input.planId);
  if (plan && input.approvalId) {
    const approved = approvePlanV2(plan, input.approvalId);
    savePlanV2(approved);
    const previous = approved.supersedesPlanId
      ? findPlanV2(input.sessionId, approved.supersedesPlanId)
      : null;
    try {
      if (process.env.NODE_ENV !== "test" || process.env.REXTORA_AGENT_MEMORY_DIR) {
        rememberApprovedPlan(approved, previous ? diffPlans(previous, approved) : null);
      }
    } catch {
      // Memory observation must not invalidate a correctly approved execution.
    }
  }
  mutateTaskLedger(input.sessionId, (ledger) => ({
    ...ledger,
    tasks: ledger.tasks.map((task) => {
      if (task.planId !== input.planId || TERMINAL_TASK_STATES.has(task.state)) return task;
      const hasMonitorRef = Boolean(input.jobId || input.paperSessionId);
      const completedPaperStop = input.ok && Boolean(plan?.steps.some((step) => {
        if (step.toolId !== "paper.stop" || step.arguments.sessionId !== input.paperSessionId) return false;
        return input.executedSteps?.some((executed) => {
          if (executed.stepId !== step.stepId || !executed.result.ok) return false;
          const data = executed.result.data as Record<string, unknown> | null;
          return data?.sessionId === input.paperSessionId && data.status === "stopped";
        });
      }));
      const pausedPaper = input.ok && Boolean(plan?.steps.some((step) => {
        if (step.toolId !== "paper.pause" || step.arguments.sessionId !== input.paperSessionId) return false;
        return input.executedSteps?.some((executed) => {
          if (executed.stepId !== step.stepId || !executed.result.ok) return false;
          const data = executed.result.data as Record<string, unknown> | null;
          return data?.sessionId === input.paperSessionId && data.status === "paused";
        });
      }));
      let state: EmployeeTaskState;
      if (!input.ok) state = "failed";
      else if (completedPaperStop) state = "completed";
      else if (pausedPaper) state = "paused";
      else if (input.runId) state = "analyzing";
      else if (hasMonitorRef) state = "monitoring";
      else state = "completed";
      return {
        ...task,
        state,
        revision: task.revision + 1,
        engineRefs: {
          searchJobId: input.jobId,
          backtestRunId: input.runId,
          paperSessionId: input.paperSessionId,
        },
        steps: task.steps.map((step) => {
          const executed = input.executedSteps?.find((item) => item.stepId === step.stepId);
          if (!executed) return step;
          const data = executed.result.data as Record<string, unknown> | null;
          const resultRef = data && typeof data === "object"
            ? [data.jobId, data.runId, data.sessionId].find((value) => typeof value === "string") as string | undefined
            : undefined;
          return {
            ...step,
            status: executed.result.ok ? "completed" as const : "failed" as const,
            resultRef: resultRef ?? null,
          };
        }),
        updatedAt: new Date().toISOString(),
      };
    }),
  }));
}
