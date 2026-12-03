import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  createSearchJob,
  createSearchJobDeletionManifest,
  deleteSearchJobFromManifest,
  getSearchJob,
  markSearchJobRunning,
  markSearchJobCancelled,
  requestCancelSearchJob,
  upgradeSearchJobDeletionManifest,
} from "../src/lib/rextora/strategySearch/jobStore";
import { executeResearchJobDeletion, previewResearchJobDeletion } from "../src/lib/rextora/strategySearch/deletionSafety";
import {
  runHeldOutCandidateSetValidation,
  runHeldOutValidation,
  withHeldOutValidationDeletionLock,
} from "../src/lib/rextora/strategySearch/heldOutValidationService";
import {
  getWalkForwardRunState,
  initializeWalkForwardRun,
  withWalkForwardRunDeletionLock,
} from "../src/lib/rextora/strategySearch/walkForwardRunStore";

const config = {
  searchVersion: "1",
  strategyTemplateId: "deletion-owned-sidecars",
  symbols: ["BTCUSDT"],
  timeframe: "15m",
  dataVersion: "isolated-deletion-owned-sidecars-v1",
  seed: 29,
  generatorType: "random" as const,
  maxIterations: 1,
  parameterRanges: [{ key: "ema_fast", min: 10, max: 10, step: 1 }],
  evaluationWindows: [{ id: "w1", label: "isolated", fromOpenTime: 1_700_000_000_000, toOpenTime: 1_700_100_000_000 }],
  passCriteria: { minTradeCount: 0, requireAllWindowsPass: true },
  costStress: { enabled: false, multipliers: [1] },
  jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
};

const roots: string[] = [];

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

test("canonical deletion manifest removes only the target job's persisted validation and provenance evidence", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-delete-owned-sidecars-"));
  roots.push(root);
  const options = { rootDir: root };
  const target = createSearchJob(config, { ...options, ownerUserId: "sidecar-owner" });
  const unrelated = createSearchJob(config, { ...options, ownerUserId: "sidecar-owner" });
  const jobsDir = path.join(root, "jobs");

  const directoryArtifacts = [
    path.join(jobsDir, `${target.id}.data-evidence`),
  ];
  const fileArtifacts = [
    `${target.id}.heldout-validation.json`,
    `${target.id}.heldout-candidate-set.json`,
    `${target.id}.walk-forward.json`,
    `${target.id}.walk-forward-run.json`,
    `${target.id}.checkpoint.json`,
  ].flatMap((name) => {
    const file = path.join(jobsDir, name);
    return [file, `${file}.tmp`, `${file}.bak`];
  });
  for (const directory of directoryArtifacts) {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "attempt.json"), JSON.stringify({ jobId: target.id }));
  }
  for (const file of fileArtifacts) fs.writeFileSync(file, JSON.stringify({ jobId: target.id }));
  const durableTemp = `${fileArtifacts[0]}.tmp.${process.pid}.12345678-1234-1234-1234-123456789abc`;
  fs.writeFileSync(durableTemp, JSON.stringify({ jobId: target.id }));

  const unrelatedDirectory = path.join(jobsDir, `${unrelated.id}.data-evidence`);
  fs.mkdirSync(unrelatedDirectory, { recursive: true });
  fs.writeFileSync(path.join(unrelatedDirectory, "attempt.json"), JSON.stringify({ jobId: unrelated.id }));
  const unrelatedSidecar = path.join(jobsDir, `${unrelated.id}.heldout-validation.json`);
  fs.writeFileSync(unrelatedSidecar, JSON.stringify({ jobId: unrelated.id }));

  const manifest = createSearchJobDeletionManifest(target.id, options);
  expect(manifest.paths).toEqual(expect.arrayContaining(fileArtifacts));
  expect(manifest.paths).toContain(durableTemp);
  expect(manifest).toHaveProperty("directories", expect.arrayContaining(directoryArtifacts));

  // A retry after an interruption may observe that one captured temp is gone.
  fs.unlinkSync(durableTemp);

  deleteSearchJobFromManifest(target.id, manifest, options);

  for (const directory of directoryArtifacts) expect(fs.existsSync(directory)).toBe(false);
  for (const file of fileArtifacts) expect(fs.existsSync(file)).toBe(false);
  expect(getSearchJob(target.id, options)).toBeNull();
  expect(fs.existsSync(unrelatedDirectory)).toBe(true);
  expect(fs.existsSync(path.join(unrelatedDirectory, "attempt.json"))).toBe(true);
  expect(fs.existsSync(unrelatedSidecar)).toBe(true);
  expect(getSearchJob(unrelated.id, options)?.ownerUserId).toBe("sidecar-owner");
});

test("legacy v1 deletion manifests upgrade only when their exact canonical scope matches", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-delete-v1-upgrade-"));
  roots.push(root);
  const options = { rootDir: root };
  const job = createSearchJob(config, { ...options, ownerUserId: "legacy-owner" });
  const jobs = path.join(root, "jobs");
  const files = [
    path.join(jobs, `${job.id}.json`),
    path.join(jobs, `${job.id}.plan.json`),
    path.join(jobs, `${job.id}.execution.json`),
    path.join(jobs, `${job.id}.generations.json`),
    path.join(jobs, `${job.id}.top10.json`),
    path.join(jobs, `${job.id}.top10.history.jsonl`),
    path.join(jobs, `${job.id}.archive.json`),
  ];
  const trialDirectory = path.join(root, "trials", job.id);
  const legacy = {
    version: 1 as const,
    jobId: job.id,
    rootDir: root,
    paths: [trialDirectory, ...files.flatMap((file) => [file, `${file}.tmp`, `${file}.bak`])],
  };

  const upgraded = upgradeSearchJobDeletionManifest(job.id, legacy, options);
  expect(upgraded.version).toBe(2);
  expect(upgraded.directories).toContain(path.join(jobs, `${job.id}.data-evidence`));
  expect(upgraded.paths).toContain(path.join(jobs, `${job.id}.heldout-validation.json`));
  expect(() => upgradeSearchJobDeletionManifest(job.id, {
    ...legacy,
    paths: [...legacy.paths, path.join(jobs, "unrelated.json")],
  }, options)).toThrow();
});

test("deleting a job-owned evidence directory does not follow a symlink target", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-delete-symlink-"));
  roots.push(root);
  const options = { rootDir: root };
  const job = createSearchJob(config, { ...options, ownerUserId: "symlink-owner" });
  const jobs = path.join(root, "jobs");
  const ownedPath = path.join(jobs, `${job.id}.data-evidence`);
  const outsideDirectory = path.join(root, "outside-owned-data");
  const sentinel = path.join(outsideDirectory, "must-remain.json");
  fs.mkdirSync(outsideDirectory, { recursive: true });
  fs.writeFileSync(sentinel, "preserve", "utf8");
  fs.symlinkSync(outsideDirectory, ownedPath, "dir");

  deleteSearchJobFromManifest(job.id, createSearchJobDeletionManifest(job.id, options), options);

  expect(fs.existsSync(ownedPath)).toBe(false);
  expect(fs.readFileSync(sentinel, "utf8")).toBe("preserve");
});

test("deletion preview reports the same sidecar paths and byte impact as the cleanup manifest", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-delete-preview-sidecars-"));
  roots.push(root);
  const options = { rootDir: root };
  const job = createSearchJob(config, { ...options, ownerUserId: "preview-owner" });
  markSearchJobRunning(job.id, options);
  requestCancelSearchJob(job.id, options);
  markSearchJobCancelled(job.id, options);

  const jobs = path.join(root, "jobs");
  const evidenceDir = path.join(jobs, `${job.id}.data-evidence`);
  const evidenceFile = path.join(evidenceDir, "attempt.json");
  const validationFile = path.join(jobs, `${job.id}.heldout-validation.json`);
  fs.mkdirSync(evidenceDir, { recursive: true });
  fs.writeFileSync(evidenceFile, "owned evidence", "utf8");
  fs.writeFileSync(validationFile, "validation", "utf8");

  const preview = previewResearchJobDeletion(job.id, options);
  const manifest = createSearchJobDeletionManifest(job.id, options);
  expect(preview.classification).toBe("deletable");
  expect(preview.deletablePaths).toContain(evidenceDir);
  expect(preview.deletablePaths).toContain(validationFile);
  expect(preview.bytesToRemove).toBeGreaterThanOrEqual(
    Buffer.byteLength("owned evidence") + Buffer.byteLength("validation"),
  );
  expect(preview.deletablePaths).toEqual(expect.arrayContaining(
    [...manifest.paths, ...manifest.directories].filter((target) => fs.existsSync(target)),
  ));
});

test("deletion refuses to race an active held-out validation lock", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-delete-heldout-lock-"));
  roots.push(root);
  const options = { rootDir: root };
  const job = createSearchJob(config, { ...options, ownerUserId: "active-validation-owner" });
  const lock = path.join(root, "jobs", `${job.id}.heldout-validation.lock`);
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));

  expect(() => executeResearchJobDeletion(job.id, options, {
    ownerUserId: "active-validation-owner",
    idempotencyKey: "delete-during-heldout-validation",
  })).toThrow("독립 검증이 진행 중");
  expect(getSearchJob(job.id, options)).not.toBeNull();
  expect(fs.existsSync(path.join(root, "job-deletion-receipts"))).toBe(false);
});

test("deletion refuses to race an active walk-forward run lock", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-delete-walkforward-lock-"));
  roots.push(root);
  const options = { rootDir: root };
  const job = createSearchJob(config, { ...options, ownerUserId: "active-walkforward-owner" });
  const lock = path.join(root, "jobs", `${job.id}.walk-forward-run.json.lock`);
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, token: "active-worker" }));

  expect(() => executeResearchJobDeletion(job.id, options, {
    ownerUserId: "active-walkforward-owner",
    idempotencyKey: "delete-during-walkforward",
  })).toThrow("강건성 검증이 진행 중");
  expect(getSearchJob(job.id, options)).not.toBeNull();
  expect(fs.existsSync(path.join(root, "job-deletion-receipts"))).toBe(false);
});

test("a held deletion gate rejects new single and candidate-set validation admissions", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-delete-validation-admission-"));
  roots.push(root);
  const options = { rootDir: root };
  const ownerUserId = "validation-admission-owner";
  const job = createSearchJob(config, { ...options, ownerUserId });
  const attempts: Promise<unknown>[] = [];

  withHeldOutValidationDeletionLock(job.id, ownerUserId, options, () => {
    attempts.push(runHeldOutValidation(job.id, { candidateId: "candidate-a", iteration: 0 }, options));
    attempts.push(runHeldOutCandidateSetValidation(job.id, [
      { candidateRank: 1, candidateId: "candidate-a", iteration: 0, paramsHash: "a".repeat(64) },
      { candidateRank: 2, candidateId: "candidate-b", iteration: 1, paramsHash: "b".repeat(64) },
    ], options));
  });

  await expect(attempts[0]).rejects.toMatchObject({ code: "VALIDATION_ALREADY_RUNNING" });
  await expect(attempts[1]).rejects.toMatchObject({ code: "VALIDATION_ALREADY_RUNNING" });
  expect(getSearchJob(job.id, options)).not.toBeNull();
  expect(fs.existsSync(path.join(root, "jobs", `${job.id}.heldout-validation.json`))).toBe(false);
  expect(fs.existsSync(path.join(root, "jobs", `${job.id}.heldout-candidate-set.json`))).toBe(false);
});

test("a held deletion gate rejects new Walk-Forward run initialization", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-delete-walkforward-admission-"));
  roots.push(root);
  const options = { rootDir: root };
  const ownerUserId = "walkforward-admission-owner";
  const job = createSearchJob(config, { ...options, ownerUserId });

  withWalkForwardRunDeletionLock(job.id, options, () => {
    expect(() => initializeWalkForwardRun(job.id, ownerUserId, options))
      .toThrow(expect.objectContaining({ code: "STALE_LOCK" }));
  });

  expect(getSearchJob(job.id, options)).not.toBeNull();
  expect(getWalkForwardRunState(job.id, ownerUserId, options)).toBeNull();
});

test("completed same-key deletion replay remains idempotent during another owner's validation", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-delete-completed-replay-"));
  roots.push(root);
  const options = { rootDir: root };
  const ownerUserId = "completed-delete-replay-owner";
  const deletedJob = createSearchJob(config, { ...options, ownerUserId });
  markSearchJobRunning(deletedJob.id, options);
  requestCancelSearchJob(deletedJob.id, options);
  markSearchJobCancelled(deletedJob.id, options);
  const request = { ownerUserId, idempotencyKey: "completed-delete-replay-key" };
  expect(executeResearchJobDeletion(deletedJob.id, options, request)).toMatchObject({ deleted: true });

  const activeJob = createSearchJob(config, { ...options, ownerUserId });
  expect(withHeldOutValidationDeletionLock(activeJob.id, ownerUserId, options, () =>
    executeResearchJobDeletion(deletedJob.id, options, request),
  )).toMatchObject({ deleted: true, jobId: deletedJob.id });
  expect(getSearchJob(deletedJob.id, options)).toBeNull();
});
