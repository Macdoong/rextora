/**
 * Execute approved reasoning tool plans via Tool Registry only.
 */

import crypto from "node:crypto";

import { executeTool } from "../tools/toolExecutor";
import { createToolContext } from "../tools/toolContext";
import type { ToolPlanItem } from "./reasoningTypes";
import type { RextoraRole } from "../../../auth/authTypes";
import { failResult, type ToolResult } from "../tools/toolResult";
import { buildExecutionSummaryFromPlan } from "./conversationalProse";
import { mapInternalErrorToOperatorKo } from "./userVisibleSanitizer";
import { recordToolResultLifecycle } from "../lifecycle";

export interface ToolPlanExecutionResult {
  ok: boolean;
  steps: Array<{
    stepId: string;
    toolId: string;
    result: ToolResult;
  }>;
  summaryKo: string;
  jobId: string | null;
  runId: string | null;
  sessionId: string | null;
}

function resolveArgRefs(
  args: Record<string, unknown>,
  outputs: Map<string, ToolResult>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === "string" && value.startsWith("$")) {
      const m = value.match(/^\$([^.]+)\.(.+)$/);
      if (m) {
        const [, stepId, field] = m;
        const prev = outputs.get(stepId);
        const data = prev?.data as Record<string, unknown> | undefined;
        if (data && field in data) {
          out[key] = data[field];
          continue;
        }
      }
    }
    out[key] = value;
  }
  return out;
}

export function approvalStepIdempotencyKey(
  input: { sessionId: string | null; approvalId: string | null },
  step: Pick<ToolPlanItem, "stepId" | "toolId" | "requiresApproval">,
): string | null {
  if (
    !step.requiresApproval ||
    !input.approvalId
  ) {
    return null;
  }
  const scope = [
    input.sessionId ?? "sessionless",
    input.approvalId,
    step.stepId,
    step.toolId,
  ].join("\u0000");
  return crypto.createHash("sha256").update(scope).digest("hex");
}

function bindApprovalStepIdempotencyKey(
  args: Record<string, unknown>,
  key: string | null,
): Record<string, unknown> {
  if (!key || !Object.prototype.hasOwnProperty.call(args, "idempotencyKey")) return args;
  return { ...args, idempotencyKey: key };
}

export async function executeApprovedToolPlan(input: {
  plan: ToolPlanItem[];
  sessionId: string | null;
  approvalId: string | null;
  userId: string;
  userRole: RextoraRole;
  onStepCompleted?: (step: {
    stepId: string;
    toolId: string;
    result: ToolResult;
  }) => void | Promise<void>;
}): Promise<ToolPlanExecutionResult> {
  const sorted = [...input.plan].sort(
    (a, b) => a.executionOrder - b.executionOrder,
  );
  const cancellationMustBeTerminalBeforeReplacement = sorted.some(
    (step) => step.toolId === "search.create" || step.toolId === "search.start",
  );
  const outputs = new Map<string, ToolResult>();
  const steps: ToolPlanExecutionResult["steps"] = [];
  let jobId: string | null = null;
  let runId: string | null = null;
  let sessionId: string | null = null;

  for (const step of sorted) {
    if (step.status === "skipped" || step.status === "blocked") continue;

    const unresolvedDeps = step.dependsOn.filter((d) => {
      const r = outputs.get(d);
      return !r?.ok;
    });
    if (unresolvedDeps.length > 0 && step.dependsOn.length > 0) {
      const fail = failResult(
        step.toolId,
        "validation_error",
        "DEPENDENCY_FAILED",
        `Unsuccessful prerequisite step(s): ${unresolvedDeps.join(", ")}`,
        {
          durationMs: 0,
          approved: true,
          requiresApproval: step.requiresApproval,
          category: "dependency",
          executionMode: step.requiresApproval ? "write" : "read",
          sessionId: input.sessionId,
          audited: false,
        },
      );
      outputs.set(step.stepId, fail);
      steps.push({ stepId: step.stepId, toolId: step.toolId, result: fail });
      await input.onStepCompleted?.({
        stepId: step.stepId,
        toolId: step.toolId,
        result: fail,
      });
      recordToolResultLifecycle({
        sessionId: input.sessionId,
        stepId: step.stepId,
        toolId: step.toolId,
        result: fail,
      });
      if (step.onFailure === "abort") break;
      continue;
    }

    const stepIdempotencyKey = approvalStepIdempotencyKey(input, step);
    const resolvedArgs = bindApprovalStepIdempotencyKey(
      resolveArgRefs(step.arguments, outputs),
      stepIdempotencyKey,
    );
    const executeStep = () => executeTool({
      toolId: step.toolId,
      input: resolvedArgs,
      context: createToolContext({
        sessionId: input.sessionId,
        userId: input.userId,
        userRole: input.userRole,
        approved: true,
        approvalId: input.approvalId,
        toolIdempotencyKey: stepIdempotencyKey,
      }),
    });
    let result = await executeStep();
    // Cancel-and-replace plans must not create/start a replacement merely
    // because the old worker accepted a cooperative cancellation request.
    // Cancellation is a terminal prerequisite only after the API confirms it.
    if (
      result.ok &&
      step.toolId === "search.cancel" &&
      cancellationMustBeTerminalBeforeReplacement
    ) {
      const cancellation = result.data as Record<string, unknown> | null;
      if (cancellation?.status !== "cancelled") {
        result = {
          ...result,
          ok: false,
          status: "validation_error",
          errorCode: "CANCELLATION_PENDING",
          errorMessage:
            "The cancellation request was accepted, but the running search has not reached a terminal cancelled state. The replacement plan was stopped.",
        };
      }
    }
    // A retry is permitted only for a read. Write handlers may have committed
    // a side effect before returning an uncertain failure; their durable
    // idempotency receipt is the recovery boundary, not an automatic re-run.
    if (
      !result.ok &&
      step.onFailure === "retry_once" &&
      result.meta.executionMode === "read"
    ) {
      result = await executeStep();
    }
    outputs.set(step.stepId, result);
    steps.push({ stepId: step.stepId, toolId: step.toolId, result });
    await input.onStepCompleted?.({
      stepId: step.stepId,
      toolId: step.toolId,
      result,
    });
    recordToolResultLifecycle({
      sessionId: input.sessionId,
      stepId: step.stepId,
      toolId: step.toolId,
      result,
    });

    if (result.ok && result.data && typeof result.data === "object") {
      const d = result.data as Record<string, unknown>;
      if (typeof d.jobId === "string") jobId = d.jobId;
      if (typeof d.runId === "string") runId = d.runId;
      if (typeof d.sessionId === "string") sessionId = d.sessionId;
    }

    // retry_once means one read retry, then stop. For writes it means stop
    // after the first failure rather than risking duplicate side effects.
    if (
      !result.ok &&
      (step.onFailure === "abort" || step.onFailure === "retry_once")
    ) {
      break;
    }
  }

  const expectedWriteSteps = input.plan.filter(
    (step) =>
      step.requiresApproval &&
      step.status !== "skipped" &&
      step.status !== "blocked",
  );
  // Empty success is forbidden when the approved plan contained write steps.
  // Providers previously marked paper.prepare as skipped, producing ok=true
  // with zero tool audits.
  if (steps.length === 0 && expectedWriteSteps.length > 0) {
    return {
      ok: false,
      steps: [],
      summaryKo:
        "승인된 계획의 실행 단계가 비어 있어 작업을 완료하지 못했습니다. 같은 조건으로 계획을 다시 준비해 주세요.",
      jobId: null,
      runId: null,
      sessionId: null,
    };
  }
  if (steps.length === 0 && input.plan.length > 0) {
    return {
      ok: false,
      steps: [],
      summaryKo:
        "승인된 계획에서 실행할 단계가 없었습니다. 계획을 다시 확인해 주세요.",
      jobId: null,
      runId: null,
      sessionId: null,
    };
  }

  const allOk = steps.length > 0 && steps.every((s) => s.result.ok);
  const last = steps[steps.length - 1];
  const summaryKo = allOk
    ? buildExecutionSummaryFromPlan(input.plan, {
        ok: allOk,
        steps,
        summaryKo: "",
        jobId,
        runId,
        sessionId,
      })
    : mapInternalErrorToOperatorKo(last?.result.errorMessage).operatorKo;

  return {
    ok: allOk,
    steps,
    summaryKo,
    jobId,
    runId,
    sessionId,
  };
}
