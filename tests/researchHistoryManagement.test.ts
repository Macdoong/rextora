import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classificationLabelKo,
  filterBulkArchiveCandidates,
  filterBulkDeleteCandidates,
  selectFailedJobIds,
  selectUserStoppedJobIds,
} from "@/components/rextora/results/researchHistoryBulk";
import {
  archiveResearchJob,
  isJobArchived,
  listVisibleResearchJobs,
  restoreArchivedResearchJob,
} from "@/src/lib/rextora/strategySearch/jobArchive";
import {
  executeResearchJobDeletion,
  previewResearchJobDeletion,
  ResearchJobDeletionError,
  writeDeletionAudit,
} from "@/src/lib/rextora/strategySearch/deletionSafety";
import * as deletionSafety from "@/src/lib/rextora/strategySearch/deletionSafety";
import {
  createSearchJob,
  getSearchJob,
  listSearchJobs,
  markSearchJobCancelled,
  markSearchJobCompleted,
  markSearchJobFailed,
  markSearchJobRunning,
  requestCancelSearchJob,
  type StrategySearchConfig,
  type StrategySearchStoreOptions,
} from "@/src/lib/rextora/strategySearch/jobStore";
import {
  deleteStrategySearchJobApi,
  listStrategySearchJobsApi,
  restoreStrategySearchJobApi,
} from "@/src/lib/rextora/strategySearch/jobApiService";
import { buildAndPersistResearchTop10 } from "@/src/lib/rextora/strategySearch/researchTop10";
import { createStrategy, listStrategies } from "@/src/lib/rextora/strategy/strategyStore";
import {
  installIsolatedStrategyStore,
} from "./helpers/isolatedStrategyStore";

const SAFE_PATH = path.join(
  process.cwd(),
  "data",
  "strategies",
  "SAFE_v44_i4060.json",
);

const tempRoots: string[] = [];
const strategyCleanups: Array<() => void> = [];

function tempStore(): StrategySearchStoreOptions {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-hist-mgmt-"));
  tempRoots.push(root);
  return { rootDir: root };
}

function sampleConfig(
  overrides: Partial<StrategySearchConfig> = {},
): StrategySearchConfig {
  return {
    searchVersion: "1",
    strategyTemplateId: "template_search_base",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "binance-v1",
    seed: 42,
    generatorType: "random",
    maxIterations: 5,
    parameterRanges: [{ key: "ema_fast", min: 10, max: 20, step: 1 }],
    evaluationWindows: [
      {
        id: "w1",
        label: "recent",
        fromOpenTime: Date.UTC(2024, 0, 1),
        toOpenTime: Date.UTC(2024, 0, 10),
      },
    ],
    passCriteria: { minTradeCount: 1, requireAllWindowsPass: true },
    costStress: { enabled: false, multipliers: [1] },
    jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
    ...overrides,
  };
}

function seedTerminalJob(
  store: StrategySearchStoreOptions,
  status: "completed" | "cancelled" | "failed" = "cancelled",
) {
  const job = createSearchJob(sampleConfig(), store);
  markSearchJobRunning(job.id, store);
  if (status === "completed") markSearchJobCompleted(job.id, store);
  else if (status === "failed") markSearchJobFailed(job.id, "test failure", store);
  else {
    requestCancelSearchJob(job.id, store);
    markSearchJobCancelled(job.id, store);
  }
  return job.id;
}

function deletionRequest(jobId: string, ownerUserId = "test-owner", idempotencyKey = `test-delete:${jobId}`) {
  return { ownerUserId, idempotencyKey };
}

afterEach(() => {
  while (strategyCleanups.length) strategyCleanups.pop()?.();
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("research history archive/delete management", () => {
  it("classifies archive_only when registered strategy references job", () => {
    const store = tempStore();
    const iso = installIsolatedStrategyStore();
    strategyCleanups.push(iso.cleanup);
    const jobId = seedTerminalJob(store);
    const strategy = createStrategy({
      name: "linked",
      description: `promoted · sourceResearchJobId=${jobId}`,
    });
    const preview = previewResearchJobDeletion(jobId, store);
    expect(preview.classification).toBe("archive_only");
    expect(preview.registeredStrategyRefs).toContain(strategy.id);
    expect(preview.protectedItems).toContain(`strategy:${strategy.id}`);
    expect(preview.reasonsKo[0]).toMatch(/보관만/);
  });

  it("does not expose or treat another owner's editable description as a Research reference", () => {
    const store = tempStore();
    const iso = installIsolatedStrategyStore();
    strategyCleanups.push(iso.cleanup);
    const job = createSearchJob(sampleConfig(), {
      ...store,
      ownerUserId: "owner-a",
    });
    markSearchJobRunning(job.id, store);
    requestCancelSearchJob(job.id, store);
    markSearchJobCancelled(job.id, store);
    const foreignStrategy = createStrategy({
      ownerUserId: "owner-b",
      name: "foreign-owned strategy",
      description: `sourceResearchJobId=${job.id}`,
    });

    const preview = previewResearchJobDeletion(job.id, store);
    expect(preview.registeredStrategyRefs).not.toContain(foreignStrategy.id);
    expect(preview.classification).toBe("deletable");
    expect(executeResearchJobDeletion(job.id, store, deletionRequest(job.id, "owner-a"))).toEqual({
      deleted: true,
      jobId: job.id,
    });
    expect(listStrategies().some((strategy) => strategy.id === foreignStrategy.id)).toBe(true);
  });

  it("preserves same-owner legacy job-token protection", () => {
    const store = tempStore();
    const iso = installIsolatedStrategyStore();
    strategyCleanups.push(iso.cleanup);
    const jobId = seedTerminalJob(store);
    const strategy = createStrategy({
      name: "legacy linked strategy",
      description: `legacy promotion · job=${jobId}`,
    });

    const preview = previewResearchJobDeletion(jobId, store);
    expect(preview.classification).toBe("archive_only");
    expect(preview.registeredStrategyRefs).toContain(strategy.id);
  });

  it("archives and restores; archived jobs hidden from default list API", () => {
    const store = tempStore();
    const jobId = seedTerminalJob(store);
    archiveResearchJob(jobId, "test", store);
    expect(isJobArchived(jobId, store)).toBe(true);
    expect(listVisibleResearchJobs(store).some((j) => j.id === jobId)).toBe(
      false,
    );
    const visible = listStrategySearchJobsApi({ ...store, limit: 50 });
    expect(visible.some((j) => j.id === jobId)).toBe(false);
    const archived = listStrategySearchJobsApi({
      ...store,
      limit: 50,
      archivedOnly: true,
    });
    expect(archived.some((j) => j.id === jobId)).toBe(true);
    expect(archived.find((j) => j.id === jobId)?.isArchived).toBe(true);
    restoreStrategySearchJobApi(jobId, store);
    expect(isJobArchived(jobId, store)).toBe(false);
    expect(
      listStrategySearchJobsApi({ ...store, limit: 50 }).some(
        (j) => j.id === jobId,
      ),
    ).toBe(true);
  });

  it("recovers an archive whose audit write failed without replacing its identity or reason", () => {
    const store = tempStore();
    const jobId = seedTerminalJob(store);
    const auditPath = path.join(store.rootDir!, "deletion-audit.jsonl");
    const auditSpy = vi
      .spyOn(deletionSafety, "writeDeletionAuditOnce")
      .mockImplementationOnce(() => {
        throw new Error("injected audit persistence failure");
      });

    expect(() => archiveResearchJob(jobId, "original reason", store)).toThrow(
      "injected audit persistence failure",
    );
    const first = JSON.parse(
      fs.readFileSync(path.join(store.rootDir!, "jobs", `${jobId}.archive.json`), "utf8"),
    ) as { archivedAt: string; reason: string };
    expect(first.reason).toBe("original reason");
    expect(fs.existsSync(auditPath)).toBe(false);

    const recovered = archiveResearchJob(jobId, "retry reason must not replace original", store);
    auditSpy.mockRestore();
    expect(recovered).toMatchObject(first);
    expect(recovered.reason).toBe("original reason");
    const events = fs.readFileSync(auditPath, "utf8").trim().split("\n");
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0]!) as Record<string, unknown>).toMatchObject({
      action: "archive",
      jobId,
      reason: "original reason",
    });
    archiveResearchJob(jobId, "later duplicate must remain a no-op", store);
    expect(fs.readFileSync(auditPath, "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("recovers a restore whose audit write failed without changing the restore timestamp", () => {
    const store = tempStore();
    const jobId = seedTerminalJob(store);
    archiveResearchJob(jobId, "restore recovery fixture", store);
    const auditPath = path.join(store.rootDir!, "deletion-audit.jsonl");
    const beforeRestoreEvents = fs.readFileSync(auditPath, "utf8").trim().split("\n").length;
    const auditSpy = vi
      .spyOn(deletionSafety, "writeDeletionAuditOnce")
      .mockImplementationOnce(() => {
        throw new Error("injected restore audit persistence failure");
      });

    expect(() => restoreStrategySearchJobApi(jobId, store)).toThrow(
      "injected restore audit persistence failure",
    );
    const first = JSON.parse(
      fs.readFileSync(path.join(store.rootDir!, "jobs", `${jobId}.archive.json`), "utf8"),
    ) as { restoredAt: string | null };
    expect(first.restoredAt).toEqual(expect.any(String));

    const recovered = restoreStrategySearchJobApi(jobId, store);
    auditSpy.mockRestore();
    expect(recovered).toEqual({ restored: true, jobId });
    const persistedAfterRetry = JSON.parse(
      fs.readFileSync(path.join(store.rootDir!, "jobs", `${jobId}.archive.json`), "utf8"),
    ) as { restoredAt: string | null };
    expect(persistedAfterRetry.restoredAt).toBe(first.restoredAt);
    const events = fs.readFileSync(auditPath, "utf8").trim().split("\n");
    expect(events).toHaveLength(beforeRestoreEvents + 1);
    expect(events.map((line) => JSON.parse(line) as { action: string }).filter((event) => event.action === "restore_archive")).toHaveLength(1);
  });

  it("repairs only a torn trailing audit row before recording a lifecycle retry", () => {
    const store = tempStore();
    const auditPath = path.join(store.rootDir!, "deletion-audit.jsonl");
    const prior = JSON.stringify({ action: "prior_event", jobId: "search_prior", at: "2026-01-01T00:00:00.000Z" });
    fs.writeFileSync(auditPath, `${prior}\n{"action":"interrupted`, "utf8");

    deletionSafety.writeDeletionAuditOnce(
      { action: "archive", jobId: "search_recovered", reason: "retry" },
      "search-job-archive:search_recovered:2026-01-01T00:00:00.000Z",
      store,
    );
    deletionSafety.writeDeletionAuditOnce(
      { action: "archive", jobId: "search_recovered", reason: "duplicate" },
      "search-job-archive:search_recovered:2026-01-01T00:00:00.000Z",
      store,
    );

    const lines = fs.readFileSync(auditPath, "utf8").trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!)).toEqual(JSON.parse(prior));
    expect(JSON.parse(lines[1]!)).toMatchObject({
      action: "archive",
      jobId: "search_recovered",
      reason: "retry",
      operationId: "search-job-archive:search_recovered:2026-01-01T00:00:00.000Z",
    });
  });

  it("deletes deletable job atomically with audit; preserves registered strategy", () => {
    const store = tempStore();
    const iso = installIsolatedStrategyStore();
    strategyCleanups.push(iso.cleanup);
    const deletableId = seedTerminalJob(store);
    const protectedId = seedTerminalJob(store);
    const strategy = createStrategy({
      name: "keep",
      description: `promoted · sourceResearchJobId=${protectedId}`,
    });
    const preview = previewResearchJobDeletion(deletableId, store);
    expect(preview.classification).toBe("deletable");
    expect(preview.trialCount).toBeGreaterThanOrEqual(0);
    const result = executeResearchJobDeletion(deletableId, store, deletionRequest(deletableId));
    expect(result).toEqual({ deleted: true, jobId: deletableId });
    expect(getSearchJob(deletableId, store)).toBeNull();
    expect(getSearchJob(protectedId, store)).not.toBeNull();
    const strategiesAfter = listStrategies();
    expect(strategiesAfter.some((s) => s.id === strategy.id)).toBe(true);
    const auditPath = path.join(store.rootDir!, "deletion-audit.jsonl");
    expect(fs.existsSync(auditPath)).toBe(true);
    const lines = fs.readFileSync(auditPath, "utf8").trim().split("\n");
    const last = JSON.parse(lines[lines.length - 1]!) as { action: string; jobId: string };
    expect(last.action).toBe("delete");
    expect(last.jobId).toBe(deletableId);
  });

  it("does not delete a job when the deletion audit destination is unavailable", () => {
    const store = tempStore();
    const jobId = seedTerminalJob(store);
    // An existing directory at the audit-file path deterministically makes
    // appendAudit fail without changing any production data.
    fs.mkdirSync(path.join(store.rootDir!, "deletion-audit.jsonl"));

    expect(() => executeResearchJobDeletion(jobId, store, deletionRequest(jobId))).toThrow();
    expect(getSearchJob(jobId, store)).not.toBeNull();
  });

  it("reports pending audit completion when the post-delete audit append fails", () => {
    const store = tempStore();
    const jobId = seedTerminalJob(store);
    const request = deletionRequest(jobId);
    const auditPath = path.join(store.rootDir!, "deletion-audit.jsonl");
    const originalAppend = fs.appendFileSync.bind(fs);
    let auditAppends = 0;
    const appendSpy = vi.spyOn(fs, "appendFileSync").mockImplementation((...args) => {
      const [file, data, options] = args;
      if (String(file) === auditPath && ++auditAppends === 2) {
        throw new Error("injected completion-audit failure");
      }
      return originalAppend(file, data, options);
    });

    try {
      const result = executeResearchJobDeletion(jobId, store, request);
      expect(result).toMatchObject({
        deleted: true,
        jobId,
        auditStatus: "completion_pending",
        auditWarningKo: expect.any(String),
      });
      expect(getSearchJob(jobId, store)).toBeNull();
      const records = fs.readFileSync(auditPath, "utf8").trim().split("\n").map((line) => JSON.parse(line));
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({ action: "delete_started", deletionId: expect.any(String), jobId });
    } finally {
      appendSpy.mockRestore();
    }

    // The same owner/key must finish only the pending audit side effect after
    // process/append recovery; it must not recreate or re-delete the job.
    expect(executeResearchJobDeletion(jobId, store, request)).toEqual({
      deleted: true,
      jobId,
    });
    expect(getSearchJob(jobId, store)).toBeNull();
    const completedEvents = fs.readFileSync(auditPath, "utf8").trim().split("\n")
      .map((line) => JSON.parse(line) as { action: string; jobId: string; deletionId?: string });
    expect(completedEvents).toHaveLength(2);
    expect(completedEvents.filter((event) => event.action === "delete_started" && event.jobId === jobId)).toHaveLength(1);
    expect(completedEvents.filter((event) => event.action === "delete" && event.jobId === jobId)).toHaveLength(1);
    expect(completedEvents[0]?.deletionId).toBe(completedEvents[1]?.deletionId);

    // Completed duplicate replay is stable and does not append another event.
    expect(executeResearchJobDeletion(jobId, store, request)).toEqual({
      deleted: true,
      jobId,
    });
    expect(fs.readFileSync(auditPath, "utf8").trim().split("\n")).toHaveLength(2);
    const receiptDirectory = path.join(store.rootDir!, "job-deletion-receipts");
    const receipts = fs.readdirSync(receiptDirectory).filter((name) => name.endsWith(".json"));
    expect(receipts).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(receiptDirectory, receipts[0]!), "utf8"))).toMatchObject({
      ownerUserId: request.ownerUserId,
      jobId,
      state: "completed",
    });
  });

  it("surfaces a manifest cleanup error and resumes the same receipt without duplicate audit", () => {
    const store = tempStore();
    const jobId = seedTerminalJob(store);
    const request = deletionRequest(jobId);
    const planPath = path.join(store.rootDir!, "jobs", `${jobId}.plan.json`);
    fs.writeFileSync(planPath, JSON.stringify({ isolatedRecoveryProbe: true }));
    const originalUnlink = fs.unlinkSync.bind(fs);
    const injected = Object.assign(new Error("injected plan unlink failure"), { code: "EACCES" });
    const unlinkSpy = vi.spyOn(fs, "unlinkSync").mockImplementation((target) => {
      if (String(target) === planPath) throw injected;
      return originalUnlink(target as never);
    });

    try {
      expect(() => executeResearchJobDeletion(jobId, store, request)).toThrow("injected plan unlink failure");
    } finally {
      unlinkSpy.mockRestore();
    }

    expect(getSearchJob(jobId, store)).toBeNull();
    expect(fs.existsSync(planPath)).toBe(true);
    expect(executeResearchJobDeletion(jobId, store, request)).toEqual({ deleted: true, jobId });
    expect(fs.existsSync(planPath)).toBe(false);
    const auditPath = path.join(store.rootDir!, "deletion-audit.jsonl");
    const events = fs.readFileSync(auditPath, "utf8").trim().split("\n")
      .map((line) => JSON.parse(line) as { action: string; jobId: string });
    expect(events.filter((event) => event.action === "delete_started" && event.jobId === jobId)).toHaveLength(1);
    expect(events.filter((event) => event.action === "delete" && event.jobId === jobId)).toHaveLength(1);
  });

  it("blocks delete for archive_only and protected classifications", () => {
    const store = tempStore();
    const iso = installIsolatedStrategyStore();
    strategyCleanups.push(iso.cleanup);
    const jobId = seedTerminalJob(store);
    createStrategy({
      name: "block",
      description: `sourceResearchJobId=${jobId}`,
    });
    expect(() => executeResearchJobDeletion(jobId, store, deletionRequest(jobId))).toThrow(
      ResearchJobDeletionError,
    );
    expect(() => deleteStrategySearchJobApi(jobId, store, deletionRequest(jobId))).toThrow(/참조|출처/);
    expect(getSearchJob(jobId, store)).not.toBeNull();
  });

  it("impact preview reports trials, top10, refs, and bytes", () => {
    const store = tempStore();
    const jobId = seedTerminalJob(store, "completed");
    buildAndPersistResearchTop10({
      jobId,
      scopeKey: "BTCUSDT|15m|balanced|standard|fresh|stress|jitter",
      representatives: [
        {
          iteration: 1,
          candidateId: "c1",
          paramsHash: "abc",
          readableName: "t",
          displayAlias: "t",
          strategyFamily: "ema_trend",
          symbol: "BTCUSDT",
          timeframe: "15m",
          sourceResearchJobId: jobId,
          netReturn: 0.1,
          maxDrawdown: -0.05,
          tradeCount: 20,
          profitFactor: 1.2,
          totalCost: 1,
          costStatus: "ok",
          sampleConfidence: "ok",
          sampleConfidenceDetail: "ok",
          score: 1,
          stressPassed: true,
          jitterPassed: true,
          robustnessStatus: "ok",
          overfittingRisk: "low",
          eligibilityStatus: "ok",
          recommendable: true,
          finalRecommendable: true,
          roles: [],
          registrationState: "미등록",
          registeredStrategyId: null,
          clusterId: "cl1",
          isRepresentative: true,
          memberCount: 1,
          strongestPoint: "",
          primaryWeakness: "",
          recommendationReason: "t",
          leverageLabel: "—",
          whyNotRank1: "",
          vsPreviousRankNote: "",
        },
      ],
      options: store,
    });
    const preview = previewResearchJobDeletion(jobId, store);
    expect(preview.researchJobCount).toBe(1);
    expect(preview.top10Count).toBe(1);
    expect(preview.bytesToRemove).toBeGreaterThan(0);
    expect(preview.backtestRefs).toEqual([]);
    expect(preview.paperRefs).toEqual([]);
    expect(preview.liveRefs).toEqual([]);
  });

  it("bulk delete filters out active and protected jobs", () => {
    const store = tempStore();
    const iso = installIsolatedStrategyStore();
    strategyCleanups.push(iso.cleanup);
    const deletable = seedTerminalJob(store);
    const referenced = seedTerminalJob(store);
    createStrategy({
      name: "ref",
      description: `sourceResearchJobId=${referenced}`,
    });
    const active = createSearchJob(sampleConfig(), store);
    markSearchJobRunning(active.id, store);
    const jobs = listSearchJobs(store).map((j) => ({
      id: j.id,
      status: j.status,
      completionReason: j.completionReason ?? null,
    }));
    const impacts = Object.fromEntries(
      jobs.map((j) => [
        j.id,
        previewResearchJobDeletion(j.id, store),
      ]),
    );
    const selected = jobs.map((j) => j.id);
    const deletableOnly = filterBulkDeleteCandidates(
      selected,
      new Map(jobs.map((j) => [j.id, j])),
      impacts,
    );
    expect(deletableOnly).toContain(deletable);
    expect(deletableOnly).not.toContain(referenced);
    expect(deletableOnly).not.toContain(active.id);
    const archivable = filterBulkArchiveCandidates(
      selected,
      new Map(jobs.map((j) => [j.id, j])),
      impacts,
    );
    expect(archivable).toContain(referenced);
    expect(archivable).not.toContain(active.id);
  });

  it("preset selectors pick failed and user-stopped jobs only", () => {
    const jobs = [
      { id: "a", status: "failed", completionReason: null },
      { id: "b", status: "cancelled", completionReason: "USER_CANCELLED" },
      { id: "c", status: "completed", completionReason: "DEADLINE_REACHED" },
    ];
    expect(selectFailedJobIds(jobs)).toEqual(["a"]);
    expect(selectUserStoppedJobIds(jobs)).toEqual(["b"]);
  });

  it("does not resurrect retired SAFE during deletion operations", () => {
    const store = tempStore();
    expect(fs.existsSync(SAFE_PATH)).toBe(false);
    const jobId = seedTerminalJob(store);
    executeResearchJobDeletion(jobId, store, deletionRequest(jobId));
    expect(fs.existsSync(SAFE_PATH)).toBe(false);
    writeDeletionAudit({ action: "test_safe_check", jobId }, store);
    expect(fs.existsSync(SAFE_PATH)).toBe(false);
  });

  it("restore archive writes audit event", () => {
    const store = tempStore();
    const jobId = seedTerminalJob(store);
    archiveResearchJob(jobId, "test", store);
    restoreArchivedResearchJob(jobId, store);
    const auditPath = path.join(store.rootDir!, "deletion-audit.jsonl");
    const events = fs
      .readFileSync(auditPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { action: string; jobId: string });
    expect(events.some((e) => e.action === "archive" && e.jobId === jobId)).toBe(
      true,
    );
    expect(
      events.some((e) => e.action === "restore_archive" && e.jobId === jobId),
    ).toBe(true);
  });

  it("exports required Korean classification labels", () => {
    expect(classificationLabelKo("deletable")).toBe("삭제 가능");
    expect(classificationLabelKo("archive_only")).toBe("보관만 가능");
    expect(classificationLabelKo("protected")).toBe("보호됨");
  });
});
