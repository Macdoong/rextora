/**
 * Deletion safety service for Strategy Search artifacts.
 * Builds a reference graph and classifies deletable / archive-only / protected.
 * Never uses substring-only matching.
 */

import fs from "node:fs";
import path from "node:path";
import crypto, { randomUUID } from "node:crypto";
import {
  createSearchJobDeletionManifest,
  deleteSearchJobFromManifest,
  upgradeSearchJobDeletionManifest,
  getSearchJob,
  listSearchTrials,
  type StrategySearchStoreOptions,
  type SearchJobDeletionManifest,
  writeDurableJsonPayload,
} from "./jobStore";
import { getSearchPlan } from "./searchPlan";
import { getResearchTop10 } from "./researchTop10";
import {
  getManualDeleteBlockReason,
  manualDeleteBlockMessageKo,
} from "./historyRetention";
import { listStrategies } from "../strategy/strategyStore";
import { listSavedBacktests } from "../backtest/backtestStore";
import { listPaperSessions } from "../paper/paperSessionStore";
import { strategyReferencesResearchJob } from "./researchProvenance";
import { strategySearchRoot } from "../storage/runtimePaths";
import { assertTestStoreIsNotProduction } from "../storage/testStoreGuard";
import { withCrossProcessWriteLock } from "../storage/crossProcessWriteLock";
import { withResearchReferenceGraphLock } from "./researchReferenceLock";
import {
  HeldOutValidationServiceError,
  withHeldOutValidationDeletionLock,
} from "./heldOutValidationService";
import {
  WalkForwardRunStoreError,
  withWalkForwardRunDeletionLock,
} from "./walkForwardRunStore";

export type DeletionClass = "deletable" | "archive_only" | "protected";

export interface DeletionImpactPreview {
  targetType: "research_job" | "saved_config" | "raw_trials";
  targetId: string;
  classification: DeletionClass;
  reasonsKo: string[];
  researchJobCount: number;
  trialCount: number;
  top10Count: number;
  registeredStrategyRefs: string[];
  backtestRefs: string[];
  paperRefs: string[];
  liveRefs: string[];
  bytesToRemove: number;
  protectedItems: string[];
  deletablePaths: string[];
}

function defaultRoot(): string {
  return strategySearchRoot();
}

function resolveRoot(options?: StrategySearchStoreOptions): string {
  return path.resolve(options?.rootDir ?? defaultRoot());
}

function dirBytes(dir: string): number {
  try {
    const stat = fs.lstatSync(dir);
    if (stat.isSymbolicLink()) return stat.size;
    if (stat.isFile()) return stat.size;
    if (!stat.isDirectory()) return 0;
    return fs.readdirSync(dir).reduce((total, name) => total + dirBytes(path.join(dir, name)), 0);
  } catch {
    return 0;
  }
}

function appendAudit(
  root: string,
  event: Record<string, unknown>,
  operationId?: string,
): void {
  const fp = path.join(root, "deletion-audit.jsonl");
  assertTestStoreIsNotProduction(fp);
  withCrossProcessWriteLock({
    root,
    id: "research-deletion-audit",
    errorPrefix: "RESEARCH_DELETION_AUDIT_LOCK",
    work: () => {
      fs.mkdirSync(root, { recursive: true });
        let prefix = "";
        if (fs.existsSync(fp)) {
          const fd = fs.openSync(fp, "r+");
          try {
            let content = fs.readFileSync(fp, "utf8");
            if (content && !content.endsWith("\n")) {
              const lastLineStart = content.lastIndexOf("\n") + 1;
              const tail = content.slice(lastLineStart);
              try {
                JSON.parse(tail);
                content += "\n";
                prefix = "\n";
              } catch {
                // A process may have stopped partway through its last JSONL row.
                // Preserve every complete row and discard only that invalid tail.
                content = content.slice(0, lastLineStart);
                fs.ftruncateSync(fd, Buffer.byteLength(content, "utf8"));
              }
          }

            if (operationId) {
              const alreadyRecorded = content
                .split("\n")
                .filter(Boolean)
                .some((line) => {
                  try {
                    const parsed = JSON.parse(line) as { operationId?: unknown };
                    return parsed.operationId === operationId;
                  } catch {
                    return false;
                  }
                });
              if (alreadyRecorded) return;
            }
          } finally {
            fs.closeSync(fd);
        }
      }
      const payload = `${prefix}${JSON.stringify({ ...event, ...(operationId ? { operationId } : {}), at: new Date().toISOString() })}\n`;
      fs.appendFileSync(fp, payload, "utf8");
    },
  });
}

/**
 * Impact preview for deleting a Research Job (or archiving).
 */
export function previewResearchJobDeletion(
  jobId: string,
  options?: StrategySearchStoreOptions,
): DeletionImpactPreview {
  const root = resolveRoot(options);
  const job = getSearchJob(jobId, options);
  const trials = listSearchTrials(jobId, options);
  const top10 = getResearchTop10(jobId, options);
  const plan = getSearchPlan(jobId, options);
  const manifest = createSearchJobDeletionManifest(jobId, options);

  const strategies = listStrategies();
  const registeredStrategyRefs = strategies
    .filter((s) => {
      // Keep preview references inside the Search owner's access boundary.
      return job != null && strategyReferencesResearchJob(s, job);
    })
    .map((s) => s.id);

  let backtestRefs: string[] = [];
  try {
    const bts = listSavedBacktests(500);
    const registeredSet = new Set(registeredStrategyRefs);
    backtestRefs = bts
      .filter(
        (b) =>
          job != null &&
          (b.ownerUserId?.trim() || null) === (job.ownerUserId?.trim() || null) &&
          typeof b.strategyId === "string" &&
          registeredSet.has(b.strategyId),
      )
      .map((b) => b.id);
  } catch {
    backtestRefs = [];
  }

  let paperRefs: string[] = [];
  try {
    const sessions = listPaperSessions();
    const registeredSet = new Set(registeredStrategyRefs);
    paperRefs = sessions
      .filter((s) =>
        job != null &&
        (s.ownerUserId?.trim() || null) === (job.ownerUserId?.trim() || null) &&
        registeredSet.has(s.strategyId),
      )
      .map((s) => s.id);
  } catch {
    paperRefs = [];
  }

  // Live dry-run: best-effort scan of session if present
  const liveRefs: string[] = [];
  try {
    const liveSession = path.join(
      /* turbopackIgnore: true */ process.cwd(),
      "data",
      "rextora",
      "live-dry-run",
      "session.json",
    );
    if (fs.existsSync(liveSession)) {
      const raw = JSON.parse(fs.readFileSync(liveSession, "utf8")) as {
        strategyId?: string;
      };
      if (raw.strategyId && registeredStrategyRefs.includes(raw.strategyId)) {
        liveRefs.push(raw.strategyId);
      }
    }
  } catch {
    /* optional */
  }

  const manifestTargets = [...manifest.paths, ...manifest.directories];
  const bytes = manifestTargets.reduce((total, target) => total + dirBytes(target), 0);

  const protectedItems: string[] = [];
  const reasonsKo: string[] = [];
  let classification: DeletionClass = "deletable";

  if (!job) {
    return {
      targetType: "research_job",
      targetId: jobId,
      classification: "protected",
      reasonsKo: ["탐색 작업을 찾을 수 없습니다."],
      researchJobCount: 0,
      trialCount: trials.length,
      top10Count: top10?.entries.length ?? 0,
      registeredStrategyRefs,
      backtestRefs,
      paperRefs,
      liveRefs,
      bytesToRemove: bytes,
      protectedItems: ["missing_job"],
      deletablePaths: [],
    };
  }

  const block = getManualDeleteBlockReason(jobId, options);
  if (block === "active_status" || block === "execution_active") {
    classification = "protected";
    reasonsKo.push("실행 중이거나 일시정지·대기 상태의 작업은 삭제할 수 없습니다.");
    protectedItems.push(`status:${job.status}`);
  } else if (
    registeredStrategyRefs.length > 0 ||
    backtestRefs.length > 0 ||
    paperRefs.length > 0 ||
    liveRefs.length > 0
  ) {
    classification = "archive_only";
    reasonsKo.push(
      "등록 전략 또는 Backtest/Paper/Live 참조가 있어 삭제가 아닌 보관만 가능합니다.",
    );
    protectedItems.push(...registeredStrategyRefs.map((id) => `strategy:${id}`));
  } else if (block) {
    classification = "archive_only";
    reasonsKo.push(manualDeleteBlockMessageKo(block));
    protectedItems.push(block);
  } else {
    reasonsKo.push("참조가 없어 안전하게 삭제할 수 있습니다.");
  }

  const deletablePaths =
    classification === "deletable"
      ? manifestTargets.filter((target) => {
          try { fs.lstatSync(target); return true; } catch { return false; }
        })
      : [];

  void plan;
  return {
    targetType: "research_job",
    targetId: jobId,
    classification,
    reasonsKo,
    researchJobCount: 1,
    trialCount: trials.length,
    top10Count: top10?.entries.length ?? 0,
    registeredStrategyRefs,
    backtestRefs,
    paperRefs,
    liveRefs,
    bytesToRemove: bytes,
    protectedItems,
    deletablePaths,
  };
}

export function writeDeletionAudit(
  event: Record<string, unknown>,
  options?: StrategySearchStoreOptions,
): void {
  appendAudit(resolveRoot(options), {
    ...event,
    at: new Date().toISOString(),
  });
}

/** Persist one lifecycle audit event at most once, allowing exact retry recovery. */
export function writeDeletionAuditOnce(
  event: Record<string, unknown>,
  operationId: string,
  options?: StrategySearchStoreOptions,
): void {
  if (!operationId.trim()) throw new Error("deletion audit operationId is required");
  appendAudit(
    resolveRoot(options),
    event,
    operationId,
  );
}

export class ResearchJobDeletionError extends Error {
  readonly code: "protected" | "archive_only" | "not_deletable";
  readonly preview: DeletionImpactPreview;

  constructor(
    code: ResearchJobDeletionError["code"],
    preview: DeletionImpactPreview,
  ) {
    super(preview.reasonsKo[0] ?? "삭제할 수 없습니다.");
    this.name = "ResearchJobDeletionError";
    this.code = code;
    this.preview = preview;
  }
}

export class ResearchJobDeletionRequestError extends Error {
  constructor(readonly code: "not_found" | "conflict" | "corrupt", message: string) {
    super(message);
    this.name = "ResearchJobDeletionRequestError";
  }
}

type ResearchJobDeletionRequest = {
  ownerUserId: string;
  idempotencyKey: string;
};

type ResearchJobDeletionReceipt = {
  version: 1;
  ownerUserId: string;
  keyHash: string;
  requestFingerprint: string;
  jobId: string;
  jobRevision: string;
  deletionId: string;
  manifest: SearchJobDeletionManifest;
  impact: Omit<DeletionImpactPreview, "deletablePaths">;
  state: "intent" | "completed";
  createdAt: string;
  completedAt?: string;
};

function deletionDigest(value: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function deletionReceiptPath(root: string, keyHash: string): string {
  return path.join(root, "job-deletion-receipts", `${keyHash}.json`);
}

function readDeletionReceipt(file: string): ResearchJobDeletionReceipt | null {
  const read = (candidate: string): ResearchJobDeletionReceipt | null => {
    const stat = fs.lstatSync(candidate);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new ResearchJobDeletionRequestError("corrupt", "삭제 복구 기록을 검증할 수 없습니다.");
    }
    const value = JSON.parse(fs.readFileSync(candidate, "utf8")) as ResearchJobDeletionReceipt;
    if (value.version !== 1 || typeof value.ownerUserId !== "string" ||
        !/^[a-f0-9]{64}$/.test(value.keyHash) || !/^[a-f0-9]{64}$/.test(value.requestFingerprint) ||
        typeof value.jobId !== "string" || !/^[a-f0-9]{64}$/.test(value.jobRevision) ||
        typeof value.deletionId !== "string" || !value.manifest ||
        ![1, 2].includes(value.manifest.version) || value.manifest.jobId !== value.jobId ||
        typeof value.manifest.rootDir !== "string" || !Array.isArray(value.manifest.paths) ||
        value.manifest.paths.some((entry) => typeof entry !== "string") ||
        (value.manifest.version === 2 && (!Array.isArray(value.manifest.directories) ||
          value.manifest.directories.some((entry) => typeof entry !== "string"))) ||
        value.impact?.classification !== "deletable" ||
        (value.state !== "intent" && value.state !== "completed")) {
      throw new ResearchJobDeletionRequestError("corrupt", "삭제 복구 기록이 올바르지 않습니다.");
    }
    return value;
  };
  try {
    return read(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      try {
        // writeDurableJsonPayload atomically keeps the prior valid intent here
        // if a process dies between moving the receipt aside and publishing
        // the next state. Only use it when the canonical record is absent.
        return read(`${file}.bak`);
      } catch (backupError) {
        if ((backupError as NodeJS.ErrnoException).code === "ENOENT") return null;
        if (backupError instanceof ResearchJobDeletionRequestError) throw backupError;
        throw new ResearchJobDeletionRequestError("corrupt", "삭제 복구 백업을 읽을 수 없습니다.");
      }
    }
    if (error instanceof ResearchJobDeletionRequestError) throw error;
    throw new ResearchJobDeletionRequestError("corrupt", "삭제 복구 기록을 읽을 수 없습니다.");
  }
}

function writeDeletionReceipt(file: string, receipt: ResearchJobDeletionReceipt): void {
  writeDurableJsonPayload(file, JSON.stringify(receipt, null, 2));
}

function findReceiptForJob(root: string, jobId: string): ResearchJobDeletionReceipt | null {
  const directory = path.join(root, "job-deletion-receipts");
  if (!fs.existsSync(directory)) return null;
  for (const name of fs.readdirSync(directory).filter((candidate) => /^[a-f0-9]{64}\.json$/.test(candidate))) {
    const receipt = readDeletionReceipt(path.join(directory, name));
    if (receipt?.jobId === jobId) return receipt;
  }
  return null;
}

function auditHasEvent(root: string, expected: Record<string, unknown>): boolean {
  const file = path.join(root, "deletion-audit.jsonl");
  if (!fs.existsSync(file)) return false;
  const text = fs.readFileSync(file, "utf8");
  for (const line of text.split("\n")) {
    let event: { deletionId?: unknown; action?: unknown; jobId?: unknown; ownerUserId?: unknown; requestKeyHash?: unknown; jobRevision?: unknown };
    try {
      event = JSON.parse(line) as typeof event;
    } catch {
      // Ignore an incomplete final line; retry appends a newline before the next event.
      continue;
    }
    if (event.deletionId === expected.deletionId && event.action === expected.action) {
      for (const field of ["jobId", "ownerUserId", "requestKeyHash", "jobRevision"] as const) {
        if (event[field] !== expected[field]) {
          throw new ResearchJobDeletionRequestError("corrupt", "삭제 감사 기록이 복구 요청과 일치하지 않습니다.");
        }
      }
      return true;
    }
  }
  return false;
}

function appendDeletionEventOnce(root: string, event: Record<string, unknown>): void {
  const deletionId = String(event.deletionId ?? "");
  const action = String(event.action ?? "");
  if (!deletionId || !action || auditHasEvent(root, event)) return;
  const file = path.join(root, "deletion-audit.jsonl");
  fs.mkdirSync(root, { recursive: true });
  let prefix = "";
  try {
    const current = fs.readFileSync(file, "utf8");
    if (current.length > 0 && !current.endsWith("\n")) prefix = "\n";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  fs.appendFileSync(file, `${prefix}${JSON.stringify({ ...event, at: new Date().toISOString() })}\n`, "utf8");
}

function returnCompletedDeletionReplayIfExact(
  jobId: string,
  root: string,
  ownerUserId: string,
  idempotencyKey: string,
  options?: StrategySearchStoreOptions,
): { deleted: true; jobId: string } | null {
  const keyHash = deletionDigest([ownerUserId, idempotencyKey]);
  const receiptFile = deletionReceiptPath(root, keyHash);
  if (!fs.existsSync(receiptFile)) return null;
  const receipt = readDeletionReceipt(receiptFile);
  if (!receipt || receipt.state !== "completed") return null;
  const requestFingerprint = deletionDigest({
    version: 1,
    ownerUserId,
    keyHash,
    jobId,
    rootDir: root,
    operation: "terminal-unreferenced-search-delete-v1",
    options: {},
  });
  if (receipt.ownerUserId !== ownerUserId) {
    throw new ResearchJobDeletionRequestError("not_found", "삭제 대상을 찾을 수 없습니다.");
  }
  if (receipt.jobId !== jobId || receipt.keyHash !== keyHash ||
      receipt.requestFingerprint !== requestFingerprint) {
    throw new ResearchJobDeletionRequestError("conflict", "같은 삭제 요청 키가 다른 요청에 이미 사용되었습니다.");
  }
  const currentJob = getSearchJob(jobId, options);
  if (currentJob && ((currentJob.ownerUserId?.trim() && currentJob.ownerUserId.trim() !== ownerUserId) ||
      deletionDigest(currentJob) !== receipt.jobRevision)) {
    throw new ResearchJobDeletionRequestError("conflict", "삭제 대상이 요청 이후 변경되어 복구할 수 없습니다.");
  }
  if (!auditHasEvent(root, {
    action: "delete",
    deletionId: receipt.deletionId,
    jobId,
    ownerUserId,
    requestKeyHash: keyHash,
    jobRevision: receipt.jobRevision,
  })) {
    throw new ResearchJobDeletionRequestError("corrupt", "완료된 삭제 기록과 감사 기록이 일치하지 않습니다.");
  }
  return { deleted: true, jobId };
}

/**
 * Atomic delete: re-check impact, delete owned artifacts only, audit.
 * Never removes registered strategies, Backtest/Paper/Live records, or SAFE.
 */
export function executeResearchJobDeletion(
  jobId: string,
  options?: StrategySearchStoreOptions,
  request?: ResearchJobDeletionRequest,
): {
  deleted: true;
  jobId: string;
  auditStatus?: "completion_pending";
  auditWarningKo?: string;
} {
  const root = resolveRoot(options);
  const ownerUserId = request?.ownerUserId.trim() ?? "";
  const idempotencyKey = request?.idempotencyKey.trim() ?? "";
  if (!ownerUserId || !idempotencyKey || idempotencyKey.length > 256) {
    throw new ResearchJobDeletionRequestError("not_found", "삭제 요청을 확인할 수 없습니다.");
  }
  const completedReplay = returnCompletedDeletionReplayIfExact(
    jobId,
    root,
    ownerUserId,
    idempotencyKey,
    options,
  );
  if (completedReplay) return completedReplay;
  try {
    return withResearchReferenceGraphLock(options, () =>
      withHeldOutValidationDeletionLock(jobId, ownerUserId, options, () =>
        withWalkForwardRunDeletionLock(jobId, options, () => {
    const keyHash = deletionDigest([ownerUserId, idempotencyKey]);
    const requestFingerprint = deletionDigest({
      version: 1,
      ownerUserId,
      keyHash,
      jobId,
      rootDir: root,
      operation: "terminal-unreferenced-search-delete-v1",
      options: {},
    });
    const receiptFile = deletionReceiptPath(root, keyHash);
    let receipt = readDeletionReceipt(receiptFile);
    const currentJob = getSearchJob(jobId, options);
    if (receipt && !fs.existsSync(receiptFile)) {
      if (receipt.state !== "intent" || !auditHasEvent(root, {
        action: "delete_started",
        deletionId: receipt.deletionId,
        jobId: receipt.jobId,
        ownerUserId: receipt.ownerUserId,
        requestKeyHash: receipt.keyHash,
        jobRevision: receipt.jobRevision,
      })) {
        throw new ResearchJobDeletionRequestError("corrupt", "삭제 복구 백업과 감사 기록이 일치하지 않습니다.");
      }
    }

    if (receipt) {
      if (receipt.ownerUserId !== ownerUserId) {
        throw new ResearchJobDeletionRequestError("not_found", "삭제 대상을 찾을 수 없습니다.");
      }
      if (receipt.jobId !== jobId || receipt.keyHash !== keyHash ||
          receipt.requestFingerprint !== requestFingerprint) {
        throw new ResearchJobDeletionRequestError("conflict", "같은 삭제 요청 키가 다른 요청에 이미 사용되었습니다.");
      }
      if (currentJob && ((currentJob.ownerUserId?.trim() && currentJob.ownerUserId.trim() !== ownerUserId) ||
          deletionDigest(currentJob) !== receipt.jobRevision)) {
        throw new ResearchJobDeletionRequestError("conflict", "삭제 대상이 요청 이후 변경되어 복구할 수 없습니다.");
      }
      if (receipt.state === "completed") return { deleted: true, jobId };
      if (receipt.manifest.version === 1) {
        try {
          receipt = {
            ...receipt,
            manifest: upgradeSearchJobDeletionManifest(jobId, receipt.manifest, options),
          };
          writeDeletionReceipt(receiptFile, receipt);
        } catch {
          throw new ResearchJobDeletionRequestError("corrupt", "이전 삭제 복구 기록을 안전하게 확장할 수 없습니다.");
        }
      }
    } else {
      if (!currentJob || (currentJob.ownerUserId?.trim() && currentJob.ownerUserId.trim() !== ownerUserId)) {
        throw new ResearchJobDeletionRequestError("not_found", "삭제 대상을 찾을 수 없습니다.");
      }
      const priorForTarget = findReceiptForJob(root, jobId);
      if (priorForTarget) {
        throw new ResearchJobDeletionRequestError("conflict", "이 삭제 대상에는 다른 복구 요청이 이미 연결되어 있습니다.");
      }
      const preview = previewResearchJobDeletion(jobId, options);
      if (preview.classification !== "deletable") {
        throw new ResearchJobDeletionError(
          preview.classification === "protected" ? "protected" : "archive_only",
          preview,
        );
      }
      const manifest = createSearchJobDeletionManifest(jobId, options);
      const { deletablePaths: _deletablePaths, ...impact } = preview;
      receipt = {
        version: 1,
        ownerUserId,
        keyHash,
        requestFingerprint,
        jobId,
        jobRevision: deletionDigest(currentJob),
        deletionId: randomUUID(),
        manifest,
        impact,
        state: "intent",
        createdAt: new Date().toISOString(),
      };
      writeDeletionReceipt(receiptFile, receipt);
    }

    appendDeletionEventOnce(root, {
      action: "delete_started",
      deletionId: receipt.deletionId,
      jobId,
      ownerUserId,
      requestKeyHash: keyHash,
      jobRevision: receipt.jobRevision,
      classification: receipt.impact.classification,
      trialCount: receipt.impact.trialCount,
      top10Count: receipt.impact.top10Count,
      bytesToRemove: receipt.impact.bytesToRemove,
      registeredStrategyRefs: receipt.impact.registeredStrategyRefs,
      backtestRefs: receipt.impact.backtestRefs,
      paperRefs: receipt.impact.paperRefs,
      liveRefs: receipt.impact.liveRefs,
      protectedItems: receipt.impact.protectedItems,
    });

    // The receipt's exact path manifest is the only cleanup authority on both
    // the original attempt and a same-owner retry after the job record is gone.
    deleteSearchJobFromManifest(jobId, receipt.manifest, options);
    try {
      appendDeletionEventOnce(root, {
        action: "delete",
        status: "completed",
        deletionId: receipt.deletionId,
        jobId,
        ownerUserId,
        requestKeyHash: keyHash,
        jobRevision: receipt.jobRevision,
        classification: receipt.impact.classification,
        trialCount: receipt.impact.trialCount,
        top10Count: receipt.impact.top10Count,
        bytesRemoved: receipt.impact.bytesToRemove,
        registeredStrategyRefs: receipt.impact.registeredStrategyRefs,
        backtestRefs: receipt.impact.backtestRefs,
        paperRefs: receipt.impact.paperRefs,
        liveRefs: receipt.impact.liveRefs,
        protectedItems: receipt.impact.protectedItems,
      });
    } catch {
      return {
        deleted: true,
        jobId,
        auditStatus: "completion_pending",
        auditWarningKo: "삭제는 완료됐지만 감사 기록 마무리를 확인해야 합니다.",
      };
    }
    writeDeletionReceipt(receiptFile, { ...receipt, state: "completed", completedAt: new Date().toISOString() });
    return { deleted: true, jobId };
        }),
      ),
    );
  } catch (error) {
    if (error instanceof HeldOutValidationServiceError && error.code === "VALIDATION_ALREADY_RUNNING") {
      throw new ResearchJobDeletionRequestError("conflict", "독립 검증이 진행 중이어서 삭제할 수 없습니다.");
    }
    if (error instanceof WalkForwardRunStoreError &&
        (error.code === "RUN_ACTIVE" || error.code === "STALE_LOCK")) {
      throw new ResearchJobDeletionRequestError("conflict", "강건성 검증이 진행 중이어서 삭제할 수 없습니다.");
    }
    if (error instanceof WalkForwardRunStoreError && error.code === "RUN_CORRUPTED") {
      throw new ResearchJobDeletionRequestError("corrupt", "강건성 검증 상태를 확인할 수 없어 삭제를 보류합니다.");
    }
    throw error;
  }
}
