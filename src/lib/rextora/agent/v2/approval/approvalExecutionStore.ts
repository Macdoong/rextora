/**
 * Terminal approval execution receipts.
 * Once an approvalId has executed, repeats must replay the receipt without
 * tools, providers, commands, or lifecycle mutation.
 */
import fs from "node:fs";
import crypto from "node:crypto";

import path from "node:path";
import { rextoraDataRoot } from "@/src/lib/rextora/storage/runtimePaths";
import { withAgentSessionWriteLock } from "../session/sessionPersistence";
import type { ToolResult } from "../tools/toolResult";

export interface ApprovalExecutionStepCheckpoint {
  stepId: string;
  toolId: string;
  ok: boolean;
  resultStatus: ToolResult["status"];
  errorCode: string | null;
  /** Allowlisted identifiers/status only; raw tool outputs are not persisted. */
  data: Record<string, unknown>;
  checkpointedAt: string;
}

export interface ApprovalExecutionReceipt {
  approvalId: string;
  sessionId: string | null;
  planId: string | null;
  ok: boolean;
  jobId: string | null;
  runId: string | null;
  paperSessionId: string | null;
  summaryKo: string;
  executedAt: string;
  stepToolIds: string[];
  stepCheckpoints?: ApprovalExecutionStepCheckpoint[];
  /** True while the first requester owns execution; false after finalize. */
  inFlight?: boolean;
}

function root(): string {
  const override = process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR?.trim();
  return override
    ? path.resolve(override)
    : path.join(rextoraDataRoot(), "agent-approval-receipts");
}

function receiptPath(sessionId: string | null, approvalId: string): string {
  const scope = `${sessionId ?? "global"}__${approvalId}`.replace(
    /[^a-zA-Z0-9._-]/g,
    "_",
  );
  return path.join(root(), `${scope}.json`);
}

function withApprovalReceiptLock<T>(
  sessionId: string | null,
  approvalId: string,
  work: () => T,
): T {
  const receiptKey = path.basename(receiptPath(sessionId, approvalId), ".json");
  const lockId = `agent_${crypto.createHash("sha256").update(receiptKey).digest("hex").slice(0, 48)}`;
  return withAgentSessionWriteLock(lockId, work, root());
}

function writeReceiptAtomically(
  file: string,
  receipt: ApprovalExecutionReceipt,
): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(temporary, "wx", 0o600);
    fs.writeFileSync(fd, JSON.stringify(receipt, null, 2), "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(temporary, file);
  } catch (error) {
    if (fd !== null) fs.closeSync(fd);
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    throw error;
  }
}

function checkpointData(result: ToolResult): Record<string, unknown> {
  if (!result.data || typeof result.data !== "object" || Array.isArray(result.data)) {
    return {};
  }
  const source = result.data as Record<string, unknown>;
  const allowed = [
    "jobId",
    "runId",
    "sessionId",
    "status",
    "name",
    "symbol",
    "symbols",
    "timeframe",
  ] as const;
  const data: Record<string, unknown> = {};
  for (const key of allowed) {
    const value = source[key];
    if (
      typeof value === "string" ||
      (Array.isArray(value) && value.every((item) => typeof item === "string"))
    ) {
      data[key] = value;
    }
  }
  return data;
}

export function readApprovalExecutionReceipt(input: {
  sessionId: string | null;
  approvalId: string;
}): ApprovalExecutionReceipt | null {
  const file = receiptPath(input.sessionId, input.approvalId);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      (parsed as Record<string, unknown>).sessionId !== input.sessionId ||
      (parsed as Record<string, unknown>).approvalId !== input.approvalId
    ) {
      return null;
    }
    return parsed as ApprovalExecutionReceipt;
  } catch {
    return null;
  }
}

/**
 * Atomically claim first execution for an approvalId.
 * Concurrent duplicates receive the existing receipt instead of a claim.
 */
export function claimApprovalExecution(input: {
  approvalId: string;
  sessionId: string | null;
  planId: string | null;
}): { claimed: true } | { claimed: false; receipt: ApprovalExecutionReceipt } {
  const dir = root();
  fs.mkdirSync(dir, { recursive: true });
  const file = receiptPath(input.sessionId, input.approvalId);
  const placeholder: ApprovalExecutionReceipt = {
    approvalId: input.approvalId,
    sessionId: input.sessionId,
    planId: input.planId,
    ok: false,
    jobId: null,
    runId: null,
    paperSessionId: null,
    summaryKo: "승인 실행 중",
    executedAt: new Date().toISOString(),
    stepToolIds: [],
    inFlight: true,
  };
  try {
    const fd = fs.openSync(file, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(placeholder, null, 2), "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    return { claimed: true };
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? String((error as { code: unknown }).code)
        : "";
    if (code !== "EEXIST") throw error;
    const existing = readApprovalExecutionReceipt({
      sessionId: input.sessionId,
      approvalId: input.approvalId,
    });
    if (existing) return { claimed: false, receipt: existing };
    // The competing claim may have disappeared between EEXIST and readback.
    // Reclaim only with another exclusive create; never overwrite an unreadable
    // receipt because it could represent an execution whose result is unknown.
    if (!fs.existsSync(file)) {
      let retryFd: number;
      try {
        retryFd = fs.openSync(file, "wx", 0o600);
      } catch (retryError) {
        const retryCode =
          retryError && typeof retryError === "object" && "code" in retryError
            ? String((retryError as { code: unknown }).code)
            : "";
        if (retryCode === "EEXIST") {
          const racedReceipt = readApprovalExecutionReceipt({
            sessionId: input.sessionId,
            approvalId: input.approvalId,
          });
          if (racedReceipt) return { claimed: false, receipt: racedReceipt };
          throw new Error("APPROVAL_RECEIPT_UNREADABLE");
        }
        throw retryError;
      }
      try {
        fs.writeFileSync(retryFd, JSON.stringify(placeholder, null, 2), "utf8");
        fs.fsyncSync(retryFd);
      } finally {
        fs.closeSync(retryFd);
      }
      return { claimed: true };
    }
    throw new Error("APPROVAL_RECEIPT_UNREADABLE");
  }
}

/** Persist one completed tool step before the next approved step can run. */
export function recordApprovalExecutionStep(input: {
  approvalId: string;
  sessionId: string | null;
  planId: string | null;
  stepId: string;
  toolId: string;
  result: ToolResult;
}): ApprovalExecutionReceipt {
  return withApprovalReceiptLock(input.sessionId, input.approvalId, () => {
    const current = readApprovalExecutionReceipt({
      sessionId: input.sessionId,
      approvalId: input.approvalId,
    });
    if (
      !current ||
      current.inFlight !== true ||
      current.planId !== input.planId
    ) {
      throw new Error("APPROVAL_STEP_CHECKPOINT_NOT_IN_FLIGHT");
    }
    const data = checkpointData(input.result);
    const checkpoint: ApprovalExecutionStepCheckpoint = {
      stepId: input.stepId,
      toolId: input.toolId,
      ok: input.result.ok,
      resultStatus: input.result.status,
      errorCode: input.result.errorCode,
      data,
      checkpointedAt: new Date().toISOString(),
    };
    const previous = (current.stepCheckpoints ?? []).find(
      (step) => step.stepId === input.stepId,
    );
    if (previous) {
      const sameResult =
        previous.toolId === checkpoint.toolId &&
        previous.ok === checkpoint.ok &&
        previous.resultStatus === checkpoint.resultStatus &&
        previous.errorCode === checkpoint.errorCode &&
        JSON.stringify(previous.data) === JSON.stringify(checkpoint.data);
      if (!sameResult) throw new Error("APPROVAL_STEP_CHECKPOINT_CONFLICT");
      return current;
    }
    const stepCheckpoints = [
      ...(current.stepCheckpoints ?? []).filter((item) => item.stepId !== input.stepId),
      checkpoint,
    ];
    const next: ApprovalExecutionReceipt = {
      ...current,
      stepToolIds: [...new Set([...current.stepToolIds, input.toolId])],
      stepCheckpoints,
      jobId: typeof data.jobId === "string" ? data.jobId : current.jobId,
      runId: typeof data.runId === "string" ? data.runId : current.runId,
      paperSessionId: input.toolId.startsWith("paper.") && typeof data.sessionId === "string"
        ? data.sessionId
        : current.paperSessionId,
    };
    writeReceiptAtomically(
      receiptPath(input.sessionId, input.approvalId),
      next,
    );
    return next;
  });
}

export function writeApprovalExecutionReceipt(
  receipt: ApprovalExecutionReceipt,
): ApprovalExecutionReceipt {
  return withApprovalReceiptLock(receipt.sessionId, receipt.approvalId, () => {
    const dir = root();
    fs.mkdirSync(dir, { recursive: true });
    const file = receiptPath(receipt.sessionId, receipt.approvalId);
    const previous = readApprovalExecutionReceipt({
      sessionId: receipt.sessionId,
      approvalId: receipt.approvalId,
    });
    if (fs.existsSync(file) && !previous) {
      throw new Error("APPROVAL_RECEIPT_UNREADABLE");
    }
    // Step checkpoints are append-only evidence. A recovery finalizer can hold
    // an older in-flight snapshot while a later step has already been durably
    // checkpointed; merging prevents that stale snapshot from erasing it.
    const checkpointByStep = new Map(
      (previous?.stepCheckpoints ?? []).map((checkpoint) => [checkpoint.stepId, checkpoint]),
    );
    for (const checkpoint of receipt.stepCheckpoints ?? []) {
      const existing = checkpointByStep.get(checkpoint.stepId);
      if (!existing) {
        checkpointByStep.set(checkpoint.stepId, checkpoint);
        continue;
      }
      const sameResult =
        existing.toolId === checkpoint.toolId &&
        existing.ok === checkpoint.ok &&
        existing.resultStatus === checkpoint.resultStatus &&
        existing.errorCode === checkpoint.errorCode &&
        JSON.stringify(existing.data) === JSON.stringify(checkpoint.data);
      if (!sameResult) throw new Error("APPROVAL_RECEIPT_CHECKPOINT_CONFLICT");
    }
    const finalized: ApprovalExecutionReceipt = {
      ...previous,
      ...receipt,
      jobId: receipt.jobId ?? previous?.jobId ?? null,
      runId: receipt.runId ?? previous?.runId ?? null,
      paperSessionId: receipt.paperSessionId ?? previous?.paperSessionId ?? null,
      stepToolIds: [...new Set([...(previous?.stepToolIds ?? []), ...receipt.stepToolIds])],
      stepCheckpoints: [...checkpointByStep.values()],
      inFlight: false,
    };
    writeReceiptAtomically(file, finalized);
    return finalized;
  });
}

export function findLatestSessionApprovalReceipt(
  sessionId: string | null,
): ApprovalExecutionReceipt | null {
  if (!sessionId?.trim()) return null;
  const dir = root();
  if (!fs.existsSync(dir)) return null;
  const scopePrefix = `${sessionId}__`.replace(/[^a-zA-Z0-9._-]/g, "_");
  let latest: ApprovalExecutionReceipt | null = null;
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(scopePrefix) || !name.endsWith(".json")) continue;
    try {
      const receipt = JSON.parse(
        fs.readFileSync(path.join(dir, name), "utf8"),
      ) as ApprovalExecutionReceipt;
      if (receipt.inFlight) continue;
      if (!latest || receipt.executedAt > latest.executedAt) latest = receipt;
    } catch {
      continue;
    }
  }
  return latest;
}

export function isApprovalAlreadyExecuted(input: {
  sessionId: string | null;
  approvalId: string | null | undefined;
}): ApprovalExecutionReceipt | null {
  if (!input.approvalId?.trim()) return null;
  const receipt = readApprovalExecutionReceipt({
    sessionId: input.sessionId,
    approvalId: input.approvalId.trim(),
  });
  if (!receipt) return null;
  // In-flight claims are treated as already owned — waiters get the receipt.
  return receipt;
}
