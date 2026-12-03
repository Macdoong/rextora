import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../../components/rextora/strategySearch/formDefaults";
import { createUser } from "../../src/lib/rextora/auth/userStore";
import { getJobExecutionProfile } from "../../src/lib/rextora/strategySearch/jobExecutionProfile";
import { getSearchJob } from "../../src/lib/rextora/strategySearch/jobStore";
import { getSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

async function findFreePort(): Promise<number> {
  const listener = net.createServer();
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate an E2E port");
  const port = address.port;
  await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return port;
}

const dateAtUtc = (date: Date) => Date.UTC(
  date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 0, 0,
);
const shiftUtcDate = (date: Date, days: number) => {
  const shifted = new Date(date);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted;
};

test("a bounded Walk-Forward resumes its persisted fold after an actual process restart", async ({ page }) => {
  test.setTimeout(600_000);
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-walk-forward-process-recovery-"));
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  const searchRoot = path.join(dataRoot, "strategy-search");
  const port = await findFreePort();
  const origin = `http://127.0.0.1:${port}`;
  const envKeys = [
    "REXTORA_DATA_DIR",
    "REXTORA_STRATEGIES_DIR",
    "REXTORA_STRATEGY_SEARCH_DIR",
    "REXTORA_ORPHAN_AUTO_RESUME_LIMIT",
  ] as const;
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let server: ChildProcess | null = null;

  const stopServer = async () => {
    const current = server;
    if (!current || current.exitCode !== null || current.signalCode !== null) return;
    current.kill("SIGKILL");
    await new Promise<void>((resolve) => {
      if (current.exitCode !== null || current.signalCode !== null) return resolve();
      current.once("exit", () => resolve());
    });
    server = null;
  };

  const startServer = async () => {
    const nextBin = path.join(process.cwd(), "node_modules/next/dist/bin/next");
    server = spawn(process.execPath, [nextBin, "start", "-p", String(port)], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "production",
        REXTORA_DATA_DIR: dataRoot,
        REXTORA_STRATEGIES_DIR: path.join(dataRoot, "strategies"),
        REXTORA_STRATEGY_SEARCH_DIR: searchRoot,
        REXTORA_ORPHAN_AUTO_RESUME_LIMIT: "0",
        OPENAI_API_KEY: "",
        GEMINI_API_KEY: "",
        GOOGLE_API_KEY: "",
      },
      stdio: "ignore",
    });
    await expect.poll(async () => {
      if (!server || server.exitCode !== null || server.signalCode !== null) return false;
      try {
        return (await fetch(`${origin}/healthz`)).ok;
      } catch {
        return false;
      }
    }, { timeout: 30_000, intervals: [200, 500, 1_000] }).toBe(true);
  };

  try {
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
    process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
    process.env.REXTORA_ORPHAN_AUTO_RESUME_LIMIT = "0";
    await fs.promises.mkdir(path.join(dataRoot, "strategies"), { recursive: true });
    const user = await createUser({
      username: E2E_CEO_USERNAME,
      displayName: "격리 Walk-Forward 복구 시험 사용자",
      role: "ceo",
      password: E2E_CEO_PASSWORD,
    });
    await startServer();

    const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
      data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
      headers: { Origin: origin },
    });
    expect(login.ok(), await login.text()).toBe(true);

    const foldTwoEndDate = shiftUtcDate(new Date(), -14);
    const foldTwoStartDate = shiftUtcDate(foldTwoEndDate, -13);
    const foldOneEndDate = shiftUtcDate(foldTwoStartDate, -1);
    const foldOneStartDate = shiftUtcDate(foldOneEndDate, -13);
    const trainingEndDate = shiftUtcDate(foldOneStartDate, -1);
    const trainingStartDate = shiftUtcDate(trainingEndDate, -59);
    const trainingStart = dateAtUtc(trainingStartDate);
    const trainingEnd = dateAtUtc(trainingEndDate) + 23 * 60 * 60_000 + 45 * 60_000;
    const foldOneStart = dateAtUtc(foldOneStartDate);
    const foldOneEnd = dateAtUtc(foldOneEndDate) + 23 * 60 * 60_000 + 45 * 60_000;
    const foldTwoStart = dateAtUtc(foldTwoStartDate);
    const foldTwoEnd = dateAtUtc(foldTwoEndDate) + 23 * 60 * 60_000 + 45 * 60_000;

    const form = createDefaultOperatorFormState();
    form.searchName = "[격리 복구] 사전 예약 2단계 Walk-Forward";
    form.symbol = "BTCUSDT";
    form.timeframe = "15m";
    form.periodPreset = "custom";
    form.availableFromDate = trainingStartDate.toISOString().slice(0, 10);
    form.availableToDate = trainingEndDate.toISOString().slice(0, 10);
    form.depthProfile = "fast";
    form.qualificationProfile = "balanced";
    form.candidateBudgetOverride = "20";
    form.maxExperimentsOverride = "20";
    form.maxRuntimeMinutesOverride = "5";
    form.stressEnabled = true;
    form.jitterEnabled = true;
    form.jitterSamples = 2;
    const createBody = operatorFormToCreateBody(form);
    createBody.maxIterations = 20;
    createBody.evaluationWindows = [{
      id: "wf-fold-1-training",
      label: "워크포워드 첫 학습 구간",
      fromOpenTime: trainingStart,
      toOpenTime: trainingEnd,
      requiredForPass: true,
    }];
    createBody.heldOutValidationWindow = {
      fromOpenTime: foldOneStart,
      toOpenTime: foldOneEnd,
    };
    createBody.dataRef = {
      source: "binance_historical",
      availableFrom: trainingStart,
      availableTo: foldTwoEnd,
    };
    createBody.passPolicy.thresholds = {
      ...createBody.passPolicy.thresholds,
      minTradeCount: 10,
    };
    createBody.operatorPlan = {
      ...createBody.operatorPlan,
      candidateBudget: 20,
      maxExperiments: 20,
      // The protocol reservation requires the source Search's maxIterations
      // to cover the entire per-fold budget; retain the fast profile's batch.
      maxRuntimeMs: 300_000,
    };
    const create = await page.request.post(`${origin}/api/rextora/strategy-search`, {
      data: createBody,
      headers: { "Idempotency-Key": `e2e-walk-forward-recovery-${randomUUID()}` },
    });
    expect(create.status(), await create.text()).toBe(201);
    const created = await create.json() as { data?: { id?: string; ownerUserId?: string; status?: string } };
    const jobId = created.data?.id;
    expect(created.data).toMatchObject({ ownerUserId: user.userId, status: "queued" });
    expect(jobId).toBeTruthy();
    const profile = getJobExecutionProfile(jobId!, { rootDir: searchRoot });
    const sourceJob = getSearchJob(jobId!, { rootDir: searchRoot });
    const plan = getSearchPlan(jobId!, { rootDir: searchRoot });
    expect(sourceJob).toMatchObject({
      status: "queued",
      startedAt: null,
      checkpoint: { completedIterations: 0 },
      config: {
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        maxIterations: 20,
        evaluationWindows: [{ fromOpenTime: trainingStart, toOpenTime: trainingEnd }],
      },
    });
    expect(profile?.dataRef).toMatchObject({
      source: "binance_historical",
      availableFrom: trainingStart,
      availableTo: foldTwoEnd,
    });
    expect(profile?.passPolicy.thresholds.minTradeCount).toBe(10);
    expect(profile?.heldOutValidationReservation?.window).toMatchObject({
      fromOpenTime: foldOneStart,
      toOpenTime: foldOneEnd,
    });
    expect(plan).toMatchObject({ candidateBudget: 20, maxExperiments: 20, maxRuntimeMs: 300_000 });

    const protocol = {
      createdAt: new Date().toISOString(),
      rankingCompatibilityGroup: "safe_execution_price_v1",
      folds: [
        {
          id: "wf-fold-1",
          training: { fromOpenTime: trainingStart, toOpenTime: trainingEnd },
          test: { fromOpenTime: foldOneStart, toOpenTime: foldOneEnd },
        },
        {
          id: "wf-fold-2",
          training: { fromOpenTime: trainingStart, toOpenTime: foldOneEnd },
          test: { fromOpenTime: foldTwoStart, toOpenTime: foldTwoEnd },
        },
      ],
      acceptance: { minimumTradesPerSymbolPerFold: 10, maximumDrawdown: -0.25 },
      executionBudget: { maxExperimentsPerFold: 20, maxRuntimeMsPerFold: 300_000 },
      maxTotalCandles: 40_000,
    };
    const walkForwardUrl = `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/walk-forward`;
    const reserve = await page.request.put(walkForwardUrl, { data: protocol });
    expect(reserve.status(), await reserve.text()).toBe(201);
    const reserved = await reserve.json() as { data?: { protocolId?: string; recommendationEligible?: boolean } };
    expect(reserved.data).toMatchObject({ recommendationEligible: false });
    const protocolId = reserved.data?.protocolId;
    expect(protocolId).toBeTruthy();

    const start = await page.request.post(walkForwardUrl, { data: { protocolId } });
    expect(start.status(), await start.text()).toBe(202);

    const readWalkForward = async () => {
      const response = await page.request.get(walkForwardUrl);
      if (!response.ok()) return null;
      return (await response.json() as {
        data?: { state?: { runId?: string; currentFoldIndex?: number; folds?: Array<{ status?: string; searchJobId?: string | null; failureCode?: string | null }> } | null };
      }).data?.state ?? null;
    };
    let observedSearchJobId: string | null = null;
    let interruptedIterations = 0;
    await expect.poll(async () => {
      const state = await readWalkForward();
      const fold = state?.folds?.[0];
      observedSearchJobId = fold?.searchJobId ?? null;
      if (!observedSearchJobId) return "fold-not-started";
      const searchResponse = await page.request.get(
        `${origin}/api/rextora/strategy-search/${encodeURIComponent(observedSearchJobId)}`,
      );
      if (!searchResponse.ok()) return `search-http-${searchResponse.status()}`;
      const search = await searchResponse.json() as {
        data?: { status?: string; checkpoint?: { hasRunnerPayload?: boolean; completedIterations?: number } };
      };
      interruptedIterations = search.data?.checkpoint?.completedIterations ?? 0;
      if (fold?.status === "searching" && search.data?.status === "running" &&
          search.data.checkpoint?.hasRunnerPayload === true && interruptedIterations > 0 && interruptedIterations < 20) {
        return "ready-to-interrupt";
      }
      return `${fold?.status ?? "no-fold"}:${search.data?.status ?? "no-search"}:${interruptedIterations}`;
    }, { timeout: 120_000, intervals: [100, 250, 500] }).toBe("ready-to-interrupt");

    const stateBeforeRestart = await readWalkForward();
    expect(stateBeforeRestart).toMatchObject({
      currentFoldIndex: 0,
      folds: [
        { status: "searching", searchJobId: observedSearchJobId },
        { status: "pending", searchJobId: null },
      ],
    });
    const runIdBeforeRestart = stateBeforeRestart?.runId;

    // Kill only this test's isolated Next child while a persisted Search fold is active.
    await stopServer();
    await startServer();
    await expect.poll(() => {
      try {
        const ownerPath = path.join(searchRoot, "owners", `${observedSearchJobId}.owner.json`);
        const owner = JSON.parse(fs.readFileSync(ownerPath, "utf8")) as { heartbeatAt?: string };
        return typeof owner.heartbeatAt === "string" &&
          Date.now() - Date.parse(owner.heartbeatAt) > 91_000;
      } catch {
        return false;
      }
    }, { timeout: 120_000, intervals: [500, 1_000, 2_000] }).toBe(true);
    const recovery = await page.request.post(
      `${origin}/api/rextora/strategy-search/recover`,
      { data: {} },
    );
    expect(recovery.ok(), await recovery.text()).toBe(true);
    const recoveryBody = await recovery.json() as {
      data?: { interrupted?: string[]; errors?: unknown[] };
    };
    expect(recoveryBody.data?.errors).toEqual([]);
    expect(recoveryBody.data?.interrupted, JSON.stringify(recoveryBody.data))
      .toContain(observedSearchJobId);
    await expect.poll(async () => {
      const response = await page.request.get(
        `${origin}/api/rextora/strategy-search/${encodeURIComponent(observedSearchJobId!)}`,
      );
      if (!response.ok()) return `http-${response.status()}`;
      const search = await response.json() as { data?: { status?: string } };
      return search.data?.status ?? "missing";
    }, { timeout: 90_000, intervals: [250, 500, 1_000] }).toBe("interrupted");
    expect(await readWalkForward()).toMatchObject({
      runId: runIdBeforeRestart,
      currentFoldIndex: 0,
      folds: [
        { status: "searching", searchJobId: observedSearchJobId },
        { status: "pending", searchJobId: null },
      ],
    });
    const searchBeforeResume = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(observedSearchJobId!)}`,
    );
    const interruptedSearch = await searchBeforeResume.json() as {
      data?: { status?: string; checkpoint?: { completedIterations?: number }; candidateBudget?: number; maxExperiments?: number; maxRuntimeMs?: number | null };
    };
    expect(interruptedSearch.data).toMatchObject({
      status: "interrupted",
      candidateBudget: 20,
      maxExperiments: 20,
      maxRuntimeMs: 300_000,
    });
    const checkpointAtInterruption = interruptedSearch.data?.checkpoint?.completedIterations ?? 0;
    expect(checkpointAtInterruption).toBeGreaterThanOrEqual(interruptedIterations);

    // Recovery is explicit: a second authorized POST restarts the persisted runner.
    const resume = await page.request.post(walkForwardUrl, { data: { protocolId } });
    expect(resume.status(), await resume.text()).toBe(202);
    await expect.poll(async () => {
      return (await readWalkForward())?.status ?? "missing";
    }, { timeout: 480_000, intervals: [500, 1_000, 2_000] })
      .toMatch(/^(completed|insufficient_evidence|no_recommendation|failed)$/);

    const finalState = await readWalkForward();
    if (finalState?.status === "failed") {
      const failedFold = finalState.folds[finalState.currentFoldIndex];
      expect(finalState.status, `Walk-Forward failed with ${failedFold?.failureCode ?? "unknown"}`)
        .not.toBe("failed");
    }
    expect(finalState?.status).toMatch(/^(completed|insufficient_evidence|no_recommendation)$/);
    expect(finalState?.runId).toBe(runIdBeforeRestart);
    expect(finalState?.currentFoldIndex).toBe(1);
    expect(finalState?.folds).toHaveLength(2);
    expect(finalState?.folds?.[0]?.searchJobId).toBe(observedSearchJobId);
    expect(finalState?.folds?.[1]?.searchJobId).toBeTruthy();
    expect(finalState?.folds?.[1]?.searchJobId).not.toBe(observedSearchJobId);

    const searchJobIds = finalState!.folds!.map((fold) => fold.searchJobId!);
    for (const searchJobId of searchJobIds) {
      const trialsResponse = await page.request.get(
        `${origin}/api/rextora/strategy-search/${encodeURIComponent(searchJobId)}/trials`,
      );
      expect(trialsResponse.ok(), await trialsResponse.text()).toBe(true);
      const trials = await trialsResponse.json() as {
        data?: { total?: number; trials?: Array<{ iteration?: number; paramsHash?: string }> };
      };
      expect(trials.data?.total ?? 0).toBeLessThanOrEqual(20);
      const iterations = (trials.data?.trials ?? []).map((trial) => trial.iteration);
      expect(new Set(iterations).size).toBe(iterations.length);
      const hashes = (trials.data?.trials ?? []).map((trial) => trial.paramsHash).filter(Boolean);
      expect(new Set(hashes).size).toBe(hashes.length);
    }
    expect(finalState?.folds?.every((fold) => fold.status !== "pending" && fold.status !== "searching")).toBe(true);
    expect(finalState?.folds?.every((fold) => fold.holdoutEvidenceRef == null || fold.holdoutEvidenceRef.length > 0)).toBe(true);
    expect(fs.existsSync(path.join(searchRoot, "jobs", `${jobId}.walk-forward-run.json`))).toBe(true);
  } finally {
    await stopServer();
    for (const key of envKeys) {
      const value = previousEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});
