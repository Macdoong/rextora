/**
 * Strategy library deletion safety — reference-aware classifications.
 * Never sends exchange orders.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { withCrossProcessWriteLock } from "../storage/crossProcessWriteLock";
import { strategySearchRoot } from "../storage/runtimePaths";
import { canWriteStoredStrategy, type ResourceActor } from "../auth/searchResourceAccess";
import {
  computeStrategyRevision,
  deleteStrategy,
  ensureStrategyStore,
  getStrategyById,
  listStrategies,
  saveStrategy,
} from "../strategy/strategyStore";
import type { StoredStrategyV1 } from "../strategy/definition/bridge";
import { listSavedBacktests } from "../backtest/backtestStore";
import { listPaperSessions } from "../paper/paperSessionStore";
import {
  RESEARCH_PROVENANCE_DETACH_MARKER as DETACH_MARKER,
  RESEARCH_PROVENANCE_SNAPSHOT_PREFIX as SNAPSHOT_PREFIX,
  isProvenanceDetached,
} from "./researchProvenance";
import {
  parseSourceResearchJobId,
  parseSourceTrialIteration,
} from "./researchResultsSummary";
import { writeDeletionAudit } from "./deletionSafety";

export type StrategyDeletionClass =
  | "deletable"
  | "detach_then_delete"
  | "archive_only"
  | "absolute_protect";

export interface StrategyDeletionImpact {
  strategyId: string;
  classification: StrategyDeletionClass;
  reasonsKo: string[];
  nextActionKo: string;
  backtestRefs: string[];
  paperRefs: string[];
  liveRefs: string[];
  sourceResearchJobId: string | null;
  provenanceDetached: boolean;
  protectedItems: string[];
}

export class StrategyDeletionAuditOutcomeError extends Error {
  constructor() {
    super("전략 삭제는 완료됐지만 삭제 이력 저장이 확인되지 않았습니다. 전략 목록을 새로고침해 상태를 확인하세요.");
    this.name = "StrategyDeletionAuditOutcomeError";
  }
}

export class StrategyProvenanceDetachAuditOutcomeError extends Error {
  constructor(cause?: unknown) {
    super(
      "연구 출처 연결은 해제됐지만 감사 이력 저장을 확인하지 못했습니다. 같은 작업을 다시 시도해 이력을 복구하세요.",
      { cause },
    );
    this.name = "StrategyProvenanceDetachAuditOutcomeError";
  }
}

export class StrategyDeletionRequestConflictError extends Error {
  constructor() {
    super("같은 삭제 요청 키가 다른 전략 또는 삭제 조건에 이미 사용되었습니다.");
    this.name = "StrategyDeletionRequestConflictError";
  }
}

export class StrategyDeletionNotFoundError extends Error {
  constructor() {
    super("전략을 찾을 수 없습니다.");
    this.name = "StrategyDeletionNotFoundError";
  }
}

type StrategyDeleteReceipt = {
  version: 1;
  ownerUserId: string;
  strategyId: string;
  idempotencyKeyHash: string;
  requestHash: string;
  deletionId: string;
  state: "intent" | "deleted" | "completed";
  strategyRevision: string;
  strategyHash: string | null;
  paramsHash: string;
  name: string;
  displayAlias: string | null;
  displayName: string | null;
  description: string | null;
  timeframe: string;
  symbols: string[];
  sourceResearchJobId: string | null;
  sourceTrialIteration: number | null;
  impact: Pick<StrategyDeletionImpact,
    "classification" | "backtestRefs" | "paperRefs" | "liveRefs">;
};

function deletionDigest(value: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function deletionReceiptDirectory(): string {
  return path.join(path.resolve(strategySearchRoot()), ".strategy-delete-receipts");
}

function deletionReceiptPath(strategyId: string): string {
  return path.join(deletionReceiptDirectory(), `${deletionDigest(strategyId)}.json`);
}

function readStrategyDeleteReceipt(file: string): StrategyDeleteReceipt | null {
  if (!fs.existsSync(file)) return null;
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8")) as StrategyDeleteReceipt;
    if (
      value?.version !== 1 || typeof value.ownerUserId !== "string" || !value.ownerUserId ||
      typeof value.strategyId !== "string" || !/^[a-f0-9]{64}$/.test(value.idempotencyKeyHash) ||
      !/^[a-f0-9]{64}$/.test(value.requestHash) || typeof value.deletionId !== "string" ||
      !["intent", "deleted", "completed"].includes(value.state) ||
      typeof value.strategyRevision !== "string" || typeof value.paramsHash !== "string" ||
      !value.impact || !Array.isArray(value.impact.backtestRefs) ||
      !Array.isArray(value.impact.paperRefs) || !Array.isArray(value.impact.liveRefs)
    ) throw new Error("invalid strategy deletion receipt");
    return value;
  } catch {
    throw new StrategyDeletionAuditOutcomeError();
  }
}

function writeStrategyDeleteReceipt(file: string, receipt: StrategyDeleteReceipt): void {
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true });
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(8).toString("hex")}.tmp`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(temporary, "wx", 0o600);
    fs.writeFileSync(fd, JSON.stringify(receipt), "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(temporary, file);
    try {
      const directoryFd = fs.openSync(directory, "r");
      try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
    } catch {
      // Some supported filesystems do not implement directory fsync.
    }
  } catch (error) {
    if (fd !== null) fs.closeSync(fd);
    try { fs.unlinkSync(temporary); } catch (cleanupError) {
      if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT") throw cleanupError;
    }
    throw error;
  }
}

function sameDeleteImpact(
  current: StrategyDeletionImpact,
  recorded: StrategyDeleteReceipt["impact"],
): boolean {
  return current.classification === recorded.classification &&
    JSON.stringify(current.backtestRefs) === JSON.stringify(recorded.backtestRefs) &&
    JSON.stringify(current.paperRefs) === JSON.stringify(recorded.paperRefs) &&
    JSON.stringify(current.liveRefs) === JSON.stringify(recorded.liveRefs);
}

function matchesDeleteTarget(
  strategy: StoredStrategyV1,
  receipt: StrategyDeleteReceipt,
): boolean {
  if (
    strategy.id !== receipt.strategyId || strategy.ownerUserId !== receipt.ownerUserId ||
    strategy.locked || strategy.strategyHash !== receipt.strategyHash ||
    strategy.paramsHash !== receipt.paramsHash || strategy.name !== receipt.name ||
    (strategy.displayAlias ?? null) !== receipt.displayAlias ||
    (strategy.displayName ?? null) !== receipt.displayName ||
    strategy.timeframe !== receipt.timeframe ||
    JSON.stringify(strategy.symbols ?? []) !== JSON.stringify(receipt.symbols)
  ) return false;
  if (computeStrategyRevision(strategy) === receipt.strategyRevision) return true;
  if (!isProvenanceDetached(strategy.description)) return false;
  const snapshot = readDetachedProvenanceSnapshot(strategy.description);
  if (
    !snapshot || snapshot.sourceResearchJobId !== receipt.sourceResearchJobId ||
    snapshot.sourceTrialIteration !== receipt.sourceTrialIteration ||
    snapshot.paramsHash !== receipt.paramsHash ||
    snapshot.symbol !== (receipt.symbols[0] ?? "BTCUSDT") ||
    snapshot.timeframe !== receipt.timeframe
  ) return false;
  const expectedDescription = `${(receipt.description ?? "").replace(/sourceResearchJobId=[^\s·]+/g, "")} · ${DETACH_MARKER} · ${SNAPSHOT_PREFIX}${JSON.stringify(snapshot)}`
    .replace(/\s·\s·/g, " · ")
    .trim();
  return strategy.description === expectedDescription;
}

function ensureStrategyDeleteAudit(receipt: StrategyDeleteReceipt): void {
  const auditRoot = path.resolve(strategySearchRoot());
  const auditFile = path.join(auditRoot, "deletion-audit.jsonl");
  withCrossProcessWriteLock({
    root: auditRoot,
    id: "strategy-delete-audit-events",
    errorPrefix: "STRATEGY_DELETE_AUDIT",
    work: () => {
      if (fs.existsSync(auditFile)) {
        for (const line of fs.readFileSync(auditFile, "utf8").split("\n")) {
          if (!line.trim()) continue;
          try {
            const event = JSON.parse(line) as Record<string, unknown>;
            if (event.deletionId !== receipt.deletionId) continue;
            if (event.action !== "delete_strategy" || event.strategyId !== receipt.strategyId ||
                event.ownerUserId !== receipt.ownerUserId || event.requestHash !== receipt.requestHash) {
              throw new StrategyDeletionAuditOutcomeError();
            }
            return;
          } catch (error) {
            if (error instanceof StrategyDeletionAuditOutcomeError) throw error;
            // Ignore unrelated or torn JSONL lines; they do not prove this event exists.
          }
        }
      }
      writeDeletionAudit({
        action: "delete_strategy",
        deletionId: receipt.deletionId,
        ownerUserId: receipt.ownerUserId,
        requestHash: receipt.requestHash,
        strategyId: receipt.strategyId,
        classification: receipt.impact.classification,
        backtestRefs: receipt.impact.backtestRefs,
        paperRefs: receipt.impact.paperRefs,
        liveRefs: receipt.impact.liveRefs,
      });
    },
  });
}

export function classificationLabelKo(c: StrategyDeletionClass): string {
  switch (c) {
    case "deletable":
      return "바로 삭제 가능";
    case "detach_then_delete":
      return "연결 해제 후 삭제 가능";
    case "archive_only":
      return "보관만 가능";
    case "absolute_protect":
      return "절대 보호";
  }
}

export { isProvenanceDetached };

function readDetachedProvenanceSnapshot(description: string | null | undefined): Record<string, unknown> | null {
  const marker = description ?? "";
  const prefixIndex = marker.indexOf(SNAPSHOT_PREFIX);
  if (prefixIndex < 0) return null;
  const jsonStart = prefixIndex + SNAPSHOT_PREFIX.length;
  if (marker[jsonStart] !== "{") return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = jsonStart; index < marker.length; index += 1) {
    const character = marker[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === "{") depth += 1;
    else if (character === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(marker.slice(jsonStart, index + 1)) as unknown;
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
          const snapshot = parsed as Record<string, unknown>;
          return typeof snapshot.sourceResearchJobId === "string" &&
            snapshot.sourceResearchJobId.length > 0 &&
            typeof snapshot.paramsHash === "string" &&
            typeof snapshot.symbol === "string" &&
            typeof snapshot.timeframe === "string" &&
            typeof snapshot.detachedAt === "string"
            ? snapshot
            : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function ensureProvenanceDetachAudit(
  strategyId: string,
  sourceResearchJobId: string,
  snapshot: Record<string, unknown>,
): void {
  const auditRoot = path.resolve(strategySearchRoot());
  const auditFile = path.join(auditRoot, "deletion-audit.jsonl");
  try {
    withCrossProcessWriteLock({
      root: auditRoot,
      id: "strategy-provenance-detach-audit",
      errorPrefix: "STRATEGY_PROVENANCE_DETACH_AUDIT",
      work: () => {
        if (fs.existsSync(auditFile)) {
          const existing = fs.readFileSync(auditFile, "utf8");
          for (const line of existing.split("\n")) {
            if (!line.trim()) continue;
            try {
              const event = JSON.parse(line) as Record<string, unknown>;
              if (event.action === "detach_research_provenance" &&
                  event.strategyId === strategyId &&
                  event.sourceResearchJobId === sourceResearchJobId) return;
            } catch {
              // A torn trailing JSONL line is not evidence that the event exists.
            }
          }
        }
        writeDeletionAudit({
          action: "detach_research_provenance",
          strategyId,
          sourceResearchJobId,
          snapshot,
        });
      },
    });
  } catch (error) {
    throw new StrategyProvenanceDetachAuditOutcomeError(error);
  }
}

function liveRefsForStrategy(strategyId: string): string[] {
  try {
    const liveSession = path.join(
      /* turbopackIgnore: true */ process.cwd(),
      "data",
      "rextora",
      "live-dry-run",
      "session.json",
    );
    if (!fs.existsSync(liveSession)) return [];
    const raw = JSON.parse(fs.readFileSync(liveSession, "utf8")) as {
      strategyId?: string;
    };
    return raw.strategyId === strategyId ? [strategyId] : [];
  } catch {
    return [];
  }
}

export function previewStrategyDeletion(
  strategyId: string,
): StrategyDeletionImpact {
  const strategy = getStrategyById(strategyId);
  if (!strategy) {
    return {
      strategyId,
      classification: "absolute_protect",
      reasonsKo: ["전략을 찾을 수 없습니다."],
      nextActionKo: "전략 ID를 확인하세요.",
      backtestRefs: [],
      paperRefs: [],
      liveRefs: [],
      sourceResearchJobId: null,
      provenanceDetached: false,
      protectedItems: ["missing"],
    };
  }

  let backtestRefs: string[] = [];
  try {
    backtestRefs = listSavedBacktests(500)
      .filter((b) => b.strategyId === strategyId)
      .map((b) => b.id);
  } catch {
    backtestRefs = [];
  }

  let paperRefs: string[] = [];
  try {
    paperRefs = listPaperSessions()
      .filter((s) => s.strategyId === strategyId)
      .map((s) => s.id);
  } catch {
    paperRefs = [];
  }

  const liveRefs = liveRefsForStrategy(strategyId);
  const sourceResearchJobId = parseSourceResearchJobId(strategy.description);
  const provenanceDetached = isProvenanceDetached(strategy.description);

  if (strategy.liveActive) {
    return {
      strategyId,
      classification: "absolute_protect",
      reasonsKo: ["실전 활성 전략은 먼저 비활성화해야 합니다."],
      nextActionKo: "실전 연결을 해제한 뒤 다시 시도하세요.",
      backtestRefs,
      paperRefs,
      liveRefs,
      sourceResearchJobId,
      provenanceDetached,
      protectedItems: ["live_active"],
    };
  }

  if (strategy.paperActive) {
    return {
      strategyId,
      classification: "detach_then_delete",
      reasonsKo: ["모의매매에 연결되어 있습니다."],
      nextActionKo: "모의매매 연결 해제 후 삭제하거나, 관련 기록 포함 삭제를 선택하세요.",
      backtestRefs,
      paperRefs,
      liveRefs,
      sourceResearchJobId,
      provenanceDetached,
      protectedItems: paperRefs.map((id) => `paper:${id}`),
    };
  }

  if (backtestRefs.length > 0 || liveRefs.length > 0) {
    return {
      strategyId,
      classification: "detach_then_delete",
      reasonsKo: [
        "Backtest 또는 Live dry-run 참조가 있습니다. 기록은 자체 완결이므로 연결 해제 후 전략만 삭제할 수 있습니다.",
      ],
      nextActionKo:
        "연결 영향 확인 → 연결 해제 후 삭제(이력 유지) 또는 관련 기록 포함 삭제.",
      backtestRefs,
      paperRefs,
      liveRefs,
      sourceResearchJobId,
      provenanceDetached,
      protectedItems: [
        ...backtestRefs.map((id) => `backtest:${id}`),
        ...liveRefs.map((id) => `live:${id}`),
      ],
    };
  }

  return {
    strategyId,
    classification: "deletable",
    reasonsKo: ["참조가 없어 바로 삭제할 수 있습니다."],
    nextActionKo: "삭제 확인 후 실행하세요.",
    backtestRefs,
    paperRefs,
    liveRefs,
    sourceResearchJobId,
    provenanceDetached,
    protectedItems: [],
  };
}

/**
 * Snapshot provenance into description and mark detached so Research Job
 * hard-delete is no longer blocked by this strategy reference.
 * Strategy remains fully executable (params stay on disk).
 */
export function detachResearchProvenance(strategyId: string): StoredStrategyV1 {
  const strategy = getStrategyById(strategyId);
  if (!strategy) throw new Error(`strategy not found: ${strategyId}`);
  if (isProvenanceDetached(strategy.description)) {
    const snapshot = readDetachedProvenanceSnapshot(strategy.description);
    const sourceResearchJobId = snapshot?.sourceResearchJobId;
    if (!snapshot || typeof sourceResearchJobId !== "string") {
      throw new Error("저장된 연구 출처 스냅샷이 손상되어 감사 이력을 안전하게 복구할 수 없습니다.");
    }
    ensureProvenanceDetachAudit(strategyId, sourceResearchJobId, snapshot);
    return strategy;
  }
  const jobId = parseSourceResearchJobId(strategy.description);
  const iteration = parseSourceTrialIteration(strategy.description);
  if (!jobId) {
    throw new Error("연구 출처가 없는 전략입니다.");
  }
  const snapshot = {
    sourceResearchJobId: jobId,
    sourceTrialIteration: iteration,
    paramsHash: strategy.paramsHash,
    symbol: strategy.symbols?.[0] ?? "BTCUSDT",
    timeframe: strategy.timeframe,
    detachedAt: new Date().toISOString(),
  };
  // Strip live deletion-graph binding; keep immutable snapshot for display.
  let desc = strategy.description ?? "";
  desc = desc.replace(/sourceResearchJobId=[^\s·]+/g, "");
  desc = `${desc} · ${DETACH_MARKER} · ${SNAPSHOT_PREFIX}${JSON.stringify(snapshot)}`
    .replace(/\s·\s·/g, " · ")
    .trim();
  const updated = saveStrategy(strategyId, { description: desc }, computeStrategyRevision(strategy));
  ensureProvenanceDetachAudit(strategyId, jobId, snapshot);
  return updated;
}

export function deleteStrategyWithSafety(
  strategyId: string,
  options?: {
    /** When true, allow delete even with backtest/paper refs (records kept). */
    detachRefsFirst?: boolean;
    includeRelatedRecords?: boolean;
    actor?: ResourceActor;
    idempotencyKey?: string;
    /** Agent in-flight recovery only repairs a proven completed deletion. */
    recoveryOnly?: boolean;
  },
): { deleted: true; strategyId: string; dependencyClassification: StrategyDeletionClass } | null {
  const actor = options?.actor;
  if (!actor?.userId?.trim()) {
    if (options?.recoveryOnly) return null;
    throw new StrategyDeletionNotFoundError();
  }
  const ownerUserId = actor.userId.trim();
  const key = options?.idempotencyKey?.trim() || `strategy-delete:${strategyId}`;
  const idempotencyKeyHash = deletionDigest([ownerUserId, key]);
  const requestHash = deletionDigest({
    ownerUserId,
    strategyId,
    detachRefsFirst: options?.detachRefsFirst === true,
    includeRelatedRecords: options?.includeRelatedRecords === true,
  });
  const root = path.resolve(strategySearchRoot());
  const receiptFile = deletionReceiptPath(strategyId);

  try {
    return withCrossProcessWriteLock({
      root,
      id: "strategy-delete-operations",
      errorPrefix: "STRATEGY_DELETE",
      work: () => {
        let receipt = readStrategyDeleteReceipt(receiptFile);
        if (receipt) {
          if (receipt.ownerUserId !== ownerUserId) {
            if (options?.recoveryOnly) return null;
            throw new StrategyDeletionNotFoundError();
          }
          if (
            receipt.strategyId !== strategyId ||
            receipt.idempotencyKeyHash !== idempotencyKeyHash ||
            receipt.requestHash !== requestHash
          ) throw new StrategyDeletionRequestConflictError();
          if (receipt.state === "completed") {
            return {
              deleted: true,
              strategyId,
              dependencyClassification: receipt.impact.classification,
            };
          }
        }

        const sameKeyOtherTarget = fs.existsSync(deletionReceiptDirectory()) &&
          fs.readdirSync(deletionReceiptDirectory()).some((name) => {
            if (!name.endsWith(".json") || path.join(deletionReceiptDirectory(), name) === receiptFile) return false;
            const other = readStrategyDeleteReceipt(path.join(deletionReceiptDirectory(), name));
            return other?.ownerUserId === ownerUserId && other.idempotencyKeyHash === idempotencyKeyHash;
          });
        if (sameKeyOtherTarget) throw new StrategyDeletionRequestConflictError();

        const strategy = getStrategyById(strategyId);
        if (!strategy) {
          if (!receipt) {
            if (options?.recoveryOnly) return null;
            throw new StrategyDeletionNotFoundError();
          }
          ensureStrategyStore();
          receipt = { ...receipt, state: "deleted" };
          writeStrategyDeleteReceipt(receiptFile, receipt);
          ensureStrategyDeleteAudit(receipt);
          writeStrategyDeleteReceipt(receiptFile, { ...receipt, state: "completed" });
          return {
            deleted: true,
            strategyId,
            dependencyClassification: receipt.impact.classification,
          };
        }
        if (!canWriteStoredStrategy(actor, strategy)) {
          if (options?.recoveryOnly) return null;
          throw new StrategyDeletionNotFoundError();
        }
        if (options?.recoveryOnly) return null;

        const preview = previewStrategyDeletion(strategyId);
        if (preview.classification === "absolute_protect") {
          throw new Error(preview.reasonsKo[0] ?? "삭제할 수 없습니다.");
        }
        if (preview.classification === "detach_then_delete") {
          if (options?.includeRelatedRecords) {
            if (preview.paperRefs.length > 0) {
              throw new Error("모의매매 세션이 있습니다. 모의매매를 먼저 종료한 뒤 전략을 삭제하세요.");
            }
          } else if (options?.detachRefsFirst) {
            if (preview.paperRefs.length > 0) throw new Error("모의매매 연결을 먼저 해제하세요.");
          } else {
            throw new Error(`${preview.reasonsKo[0]} 다음: ${preview.nextActionKo}`);
          }
        }

        if (receipt) {
          if (!matchesDeleteTarget(strategy, receipt) || !sameDeleteImpact(preview, receipt.impact)) {
            throw new StrategyDeletionRequestConflictError();
          }
        } else {
          receipt = {
            version: 1,
            ownerUserId,
            strategyId,
            idempotencyKeyHash,
            requestHash,
            deletionId: crypto.randomUUID(),
            state: "intent",
            strategyRevision: computeStrategyRevision(strategy),
            strategyHash: strategy.strategyHash ?? null,
            paramsHash: strategy.paramsHash,
            name: strategy.name,
            displayAlias: strategy.displayAlias ?? null,
            displayName: strategy.displayName ?? null,
            description: strategy.description ?? null,
            timeframe: strategy.timeframe,
            symbols: [...(strategy.symbols ?? [])],
            sourceResearchJobId: preview.sourceResearchJobId,
            sourceTrialIteration: parseSourceTrialIteration(strategy.description),
            impact: {
              classification: preview.classification,
              backtestRefs: [...preview.backtestRefs],
              paperRefs: [...preview.paperRefs],
              liveRefs: [...preview.liveRefs],
            },
          };
          writeStrategyDeleteReceipt(receiptFile, receipt);
        }

        if (preview.sourceResearchJobId && !preview.provenanceDetached) {
          detachResearchProvenance(strategyId);
        }
        deleteStrategy(strategyId);
        receipt = { ...receipt, state: "deleted" };
        writeStrategyDeleteReceipt(receiptFile, receipt);
        ensureStrategyDeleteAudit(receipt);
        writeStrategyDeleteReceipt(receiptFile, { ...receipt, state: "completed" });
        return {
          deleted: true,
          strategyId,
          dependencyClassification: receipt.impact.classification,
        };
      },
    });
  } catch (error) {
    if (error instanceof StrategyDeletionAuditOutcomeError ||
        error instanceof StrategyDeletionRequestConflictError ||
        error instanceof StrategyDeletionNotFoundError) throw error;
    const persisted = readStrategyDeleteReceipt(receiptFile);
    if (persisted?.state === "deleted") throw new StrategyDeletionAuditOutcomeError();
    throw error;
  }
}

/** Strategies that still block Research Job deletion via live sourceResearchJobId. */
export function strategiesBlockingResearchJob(jobId: string): string[] {
  return listStrategies()
    .filter((s) => {
      if (isProvenanceDetached(s.description)) return false;
      return parseSourceResearchJobId(s.description) === jobId;
    })
    .map((s) => s.id);
}
