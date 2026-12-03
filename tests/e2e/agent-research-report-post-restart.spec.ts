import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { resolveOwnedAgentSessionId } from "../../src/lib/rextora/agent/v2/session/sessionPersistence";
import { createTaskFromPlan } from "../../src/lib/rextora/agent/v2/orchestration";
import { applyAgentEvent, createAgentEvent } from "../../src/lib/rextora/agent/v2/lifecycle";
import { approvePlanV2, createPlanV2 } from "../../src/lib/rextora/agent/v2/planner";
import { computeParamsHash } from "../../src/lib/rextora/strategy/strategyHash";

test("authenticated bounded Search start, canonical report, and customer view survive a fresh Next process reload", async ({ page }) => {
  test.setTimeout(300_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const appOrigin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${appOrigin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: appOrigin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const identity = await page.request.get(`${appOrigin}/api/rextora/auth/me`);
  expect(identity.ok(), await identity.text()).toBe(true);
  const identityBody = await identity.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = identityBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const suffix = `${Date.now()}${Math.random().toString(36).slice(2, 7)}`;
  const clientSessionId = `agent_reportrestart_${suffix}`;
  const ensureSession = await page.request.get(
    `${appOrigin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`,
  );
  expect(ensureSession.ok(), await ensureSession.text()).toBe(true);
  const ownerSessionId = resolveOwnedAgentSessionId(clientSessionId, ownerUserId!);

  // This test owns one bounded historical Search in the disposable browser
  // store. Its result is used only to prove execution/report persistence.
  const from = Date.UTC(2024, 0, 1);
  const to = Date.UTC(2024, 0, 10);
  const create = await page.request.post(`${appOrigin}/api/rextora/strategy-search`, {
    headers: { "Idempotency-Key": `e2e-report-restart-${randomUUID()}` },
    data: {
      searchVersion: "phase6",
      strategyTemplateId: "template_search_base",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      dataVersion: "isolated-report-route-fixture",
      seed: 17,
      generatorType: "random",
      maxIterations: 1,
      parameterRanges: [{ key: "ema_fast", min: 10, max: 10, step: 1, valueType: "integer" }],
      evaluationWindows: [{ id: "full", label: "full", fromOpenTime: from, toOpenTime: to, requiredForPass: true }],
      balance: 10_000,
      baseCostConfig: { feeRate: 0.0004, slippageRate: 0.0002, fundingRate: 0, applyFunding: false, applySpread: false, spreadRate: 0 },
      passPolicy: { thresholds: { minTradeCount: 0 } },
      scoreWeights: { returnWeight: 1, mddWeight: 0.5, profitFactorWeight: 0.25, winRateWeight: 0.25, tradeAdequacyWeight: 0.25, negativeMonthWeight: 0.1, consistencyWeight: 0.1 },
      costStressScenarios: [{ id: "base", label: "base", requiredForPass: true, feeMultiplier: 1, slippageMultiplier: 1, fundingMultiplier: 1, spreadMultiplier: 1, costGuardKMultiplier: 1 }],
      jitterConfig: { enabled: false, sampleCount: 1, mutationScale: 0.2, seed: 1, minimumPassRate: 0, maximumScoreDropRatio: 1, parameterRanges: [{ key: "ema_fast", min: 10, max: 10, step: 1, valueType: "integer" }] },
      dataRef: { source: "binance_historical", availableFrom: from, availableTo: to },
      researchObjectiveKo: "격리된 저장 보고서 라우트의 재로드만 확인합니다. 시장 성과 주장이 아닙니다.",
      operatorPlan: {
        depthProfile: "standard",
        qualificationProfile: "balanced",
        qualifiedTarget: 1,
        candidateBudget: 1,
        maxExperiments: 1,
        stageBatchSize: 1,
        maxRuntimeMs: 300_000,
        minScore: null,
        searchName: "isolated report persistence route",
        errorWarningRate: 0.35,
        errorAutoPauseRate: 0.55,
        repeatedSignatureThreshold: 25,
      },
    },
  });
  expect(create.status(), await create.text()).toBe(201);
  const createBody = await create.json() as { data?: { id?: string } };
  const jobId = createBody.data?.id;
  expect(jobId).toBeTruthy();

  const plan = approvePlanV2(createPlanV2({
    sessionId: ownerSessionId,
    goal: "격리된 저장 Search 보고서 재로드 확인",
    steps: [
      { stepId: "create-search", toolId: "search.create", arguments: {}, dependsOn: [], requiresApproval: true },
      { stepId: "start-search", toolId: "search.start", arguments: { jobId: "$create-search.jobId" }, dependsOn: ["create-search"], requiresApproval: true },
    ],
  }), "approval_report_route_fixture");
  const task = createTaskFromPlan(plan, `report-route-${jobId}`).task;
  const linked = applyAgentEvent(createAgentEvent({
    type: "search.started",
    sessionId: ownerSessionId,
    entityId: jobId!,
    taskId: task.taskId,
    source: "engine_store",
    payload: { status: "running", fixtureOnly: true },
  }));
  expect(linked.applied).toBe(true);

  const strategySearchRoot = path.join(dataRoot, "strategy-search");
  const start = await page.request.post(
    `${appOrigin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/start`,
    { headers: { Origin: appOrigin } },
  );
  expect(start.ok(), await start.text()).toBe(true);
  const startBody = await start.json() as { data?: { id?: string; ownerUserId?: string; status?: string } };
  expect(startBody.data).toMatchObject({ id: jobId, ownerUserId, status: "running" });

  await expect.poll(async () => {
    const response = await page.request.get(`${appOrigin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { status?: string } };
    return body.data?.status ?? "missing";
  }, { timeout: 210_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const evidenceDir = path.join(strategySearchRoot, "jobs", `${jobId}.data-evidence`);
  const evidenceFiles = fs.readdirSync(evidenceDir).filter((name) => /^[a-f0-9-]{36}\.json$/i.test(name));
  expect(evidenceFiles).toHaveLength(1);
  const dataEvidence = JSON.parse(fs.readFileSync(path.join(evidenceDir, evidenceFiles[0]!), "utf8")) as {
    jobId?: string;
    source?: string;
    status?: string;
    windows?: Array<{ symbol?: string; timeframe?: string; windowId?: string; candleCount?: number; candleSha256?: string }>;
  };
  expect(dataEvidence).toMatchObject({ jobId, source: "binance_historical", status: "captured" });
  expect(dataEvidence.windows).toEqual([
    expect.objectContaining({
      symbol: "BTCUSDT",
      timeframe: "15m",
      windowId: "full",
      candleCount: expect.any(Number),
      candleSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    }),
  ]);
  expect(dataEvidence.windows?.[0]?.candleCount).toBeGreaterThan(0);

  const trialDir = path.join(strategySearchRoot, "trials", jobId!);
  const trialFiles = fs.readdirSync(trialDir).filter((name) => /^\d{8}\.json$/.test(name));
  expect(trialFiles).toHaveLength(1);
  const trial = JSON.parse(fs.readFileSync(path.join(trialDir, trialFiles[0]!), "utf8")) as {
    jobId?: string;
    iteration?: number;
    params?: Record<string, unknown>;
    paramsHash?: string;
    windowResults?: Array<{ symbol?: string; windowId?: string; totalReturn?: number; mdd?: number; trades?: number }>;
    costStressResults?: Array<{
      scenarioId?: string;
      scenarioLabelKo?: string;
      requiredForPass?: boolean;
      feeMultiplier?: number;
      slippageMultiplier?: number;
      fundingMultiplier?: number;
      spreadMultiplier?: number;
      costGuardKMultiplier?: number;
      passed?: boolean;
    }>;
  };
  expect(trial).toMatchObject({
    jobId,
    iteration: 0,
    paramsHash: expect.any(String),
  });
  expect(trial.paramsHash).toBe(computeParamsHash(trial.params ?? {}));
  expect(trial.windowResults).toEqual([
    expect.objectContaining({
      symbol: "BTCUSDT",
      windowId: "full",
      totalReturn: expect.any(Number),
      mdd: expect.any(Number),
      trades: expect.any(Number),
    }),
  ]);
  const authoritativeTrialWindow = trial.windowResults?.[0];
  expect(authoritativeTrialWindow).toBeTruthy();
  if (!authoritativeTrialWindow) throw new Error("persisted trial window evidence is missing");
  const authoritativeStress = trial.costStressResults?.[0];
  expect(trial.costStressResults).toHaveLength(1);
  expect(authoritativeStress).toMatchObject({
    scenarioId: "base",
    scenarioLabelKo: "base",
    requiredForPass: true,
    feeMultiplier: 1,
    slippageMultiplier: 1,
    fundingMultiplier: 1,
    spreadMultiplier: 1,
    costGuardKMultiplier: 1,
    passed: expect.any(Boolean),
  });
  if (!authoritativeStress || typeof authoritativeStress.passed !== "boolean") {
    throw new Error("persisted candidate cost-stress evidence is missing");
  }

  const resultsSummaryResponse = await page.request.get(
    `${appOrigin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/results-summary`,
  );
  expect(resultsSummaryResponse.ok(), await resultsSummaryResponse.text()).toBe(true);
  const resultsSummaryBody = await resultsSummaryResponse.json() as {
    data?: {
      representatives?: Array<{
        iteration?: number;
        paramsHash?: string;
        reviewToken?: string;
        maxDrawdown?: number | null;
        tradeCount?: number | null;
        marketResults?: Array<{
          symbol?: string;
          mdd?: number | null;
          trades?: number | null;
          totalReturn?: number | null;
        }>;
      }>;
    };
  };
  const resultCard = resultsSummaryBody.data?.representatives?.find((candidate) =>
    candidate.iteration === trial.iteration && candidate.paramsHash === trial.paramsHash,
  );
  expect(resultCard).toBeTruthy();
  expect(resultCard).toMatchObject({
    maxDrawdown: authoritativeTrialWindow.mdd,
    tradeCount: authoritativeTrialWindow.trades,
    marketResults: [expect.objectContaining({
      symbol: "BTCUSDT",
      mdd: authoritativeTrialWindow.mdd,
      trades: authoritativeTrialWindow.trades,
      totalReturn: authoritativeTrialWindow.totalReturn,
    })],
  });
  const resultReviewToken = resultCard?.reviewToken;
  expect(resultReviewToken).toBeTruthy();

  const completedJob = await page.request.get(`${appOrigin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
  expect(completedJob.ok(), await completedJob.text()).toBe(true);
  const completedBody = await completedJob.json() as { data?: { id?: string; ownerUserId?: string; status?: string; finishedAt?: string | null } };
  expect(completedBody.data).toMatchObject({ id: jobId, ownerUserId, status: "completed" });
  expect(completedBody.data?.finishedAt).toBeTruthy();

  const persist = await page.request.post(
    `${appOrigin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/research-report`,
    { data: { sessionId: clientSessionId }, headers: { Origin: appOrigin } },
  );
  expect(persist.ok(), await persist.text()).toBe(true);
  await expect(persist.json()).resolves.toMatchObject({ data: { jobId, persisted: true, appended: true } });

  // Model a client that cannot rely on the first acknowledgement: replay the
  // exact same report request and require the persisted evidence turn to be
  // recognized rather than appended again.
  const sameProcessReplay = await page.request.post(
    `${appOrigin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/research-report`,
    { data: { sessionId: clientSessionId }, headers: { Origin: appOrigin } },
  );
  expect(sameProcessReplay.ok(), await sameProcessReplay.text()).toBe(true);
  await expect(sameProcessReplay.json()).resolves.toMatchObject({
    data: { jobId, persisted: true, appended: false },
  });

  const sessionUrl = (origin: string) =>
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`;
  const firstRead = await page.request.get(sessionUrl(appOrigin));
  expect(firstRead.ok(), await firstRead.text()).toBe(true);
  const firstBody = await firstRead.json() as {
    session?: { conversationTurns?: Array<{ id: string; response?: { scope?: { jobId?: string }; researchReport?: Record<string, unknown> } }> };
  };
  const firstTurn = firstBody.session?.conversationTurns?.find((turn) => turn.response?.scope?.jobId === jobId);
  expect(firstTurn?.response?.researchReport).toBeTruthy();
  expect(firstTurn?.id).toMatch(/^research-report-snapshot-/);
  expect(firstTurn?.response?.researchReport).toMatchObject({
    objectiveKo: "격리된 저장 보고서 라우트의 재로드만 확인합니다. 시장 성과 주장이 아닙니다.",
    recommendationDecision: { kind: "NO_RECOMMENDATION" },
    experiments: { persistedTrialCount: 1, evaluatedCount: 1 },
    dataEvidence: { status: "captured" },
  });
  const customerReport = firstTurn?.response?.researchReport as {
    candidates?: Array<{
      reviewToken?: string;
      metrics?: Record<string, unknown>;
      searchChecks?: { costStress?: string };
      costStressEvidence?: { scenarioCount?: number; passedScenarioCount?: number };
    }>;
  } | undefined;
  const customerCandidates = customerReport?.candidates ?? [];
  const customerCandidate = customerCandidates.find((candidate) =>
    candidate.reviewToken === resultReviewToken,
  );
  expect(customerCandidate).toBeTruthy();
  expect(customerCandidate?.metrics).toMatchObject({
    mdd: authoritativeTrialWindow.mdd,
    totalReturn: authoritativeTrialWindow.totalReturn,
    tradeCount: authoritativeTrialWindow.trades,
  });
  expect(customerCandidate?.searchChecks?.costStress).toBe(
    authoritativeStress.passed ? "passed" : "failed",
  );
  expect(customerCandidate?.costStressEvidence).toMatchObject({
    scenarioCount: 1,
    passedScenarioCount: authoritativeStress.passed ? 1 : 0,
  });

  const portServer = net.createServer();
  await new Promise<void>((resolve, reject) => {
    portServer.once("error", reject);
    portServer.listen(0, "127.0.0.1", resolve);
  });
  const address = portServer.address();
  if (!address || typeof address === "string") throw new Error("Could not reserve a local Next test port.");
  const port = address.port;
  await new Promise<void>((resolve, reject) => portServer.close((error) => error ? reject(error) : resolve()));

  const nextBin = path.join(process.cwd(), "node_modules", "next", "dist", "bin", "next");
  const secondNext: ChildProcess = spawn(
    process.execPath,
    [nextBin, "start", "--hostname", "127.0.0.1", "--port", String(port)],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        AGENT_V2_REASONING_ENABLED: "1",
        OPENAI_API_KEY: "",
        GEMINI_API_KEY: "",
        GOOGLE_API_KEY: "",
        REXTORA_DATA_DIR: dataRoot,
        REXTORA_STRATEGIES_DIR: path.join(dataRoot, "strategies"),
        REXTORA_STRATEGY_SEARCH_DIR: strategySearchRoot,
        REXTORA_ORPHAN_AUTO_RESUME_LIMIT: "0",
      },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
  let childError = "";
  secondNext.stderr?.on("data", (chunk: Buffer) => { childError += chunk.toString(); });
  try {
    const secondOrigin = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (secondNext.exitCode !== null) throw new Error(`Fresh Next process exited early: ${childError}`);
      try {
        const response = await page.request.get(`${secondOrigin}/healthz`, { timeout: 2_000 });
        if (response.ok()) { ready = true; break; }
      } catch { /* Wait for the child server to finish starting. */ }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    expect(ready, `Fresh Next process did not start: ${childError}`).toBe(true);

    const postRestartReplay = await page.request.post(
      `${secondOrigin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/research-report`,
      { data: { sessionId: clientSessionId }, headers: { Origin: secondOrigin } },
    );
    expect(postRestartReplay.ok(), await postRestartReplay.text()).toBe(true);
    await expect(postRestartReplay.json()).resolves.toMatchObject({
      data: { jobId, persisted: true, appended: false },
    });

    const restartedRead = await page.request.get(sessionUrl(secondOrigin));
    expect(restartedRead.ok(), await restartedRead.text()).toBe(true);
    const restartedBody = await restartedRead.json() as typeof firstBody;
    expect(restartedBody.session?.conversationTurns?.filter(
      (turn) => turn.response?.scope?.jobId === jobId,
    )).toHaveLength(1);
    const restartedTurn = restartedBody.session?.conversationTurns?.find((turn) => turn.id === firstTurn?.id);
    expect(restartedTurn).toBeTruthy();
    expect(restartedTurn?.response?.scope?.jobId).toBe(jobId);
    expect(restartedTurn?.response?.researchReport).toEqual(firstTurn?.response?.researchReport);

    await page.addInitScript((sessionId) => {
      localStorage.setItem("rextora.agent.v2.sessionId", sessionId);
    }, clientSessionId);
    await page.goto(`${secondOrigin}/ai-desk`);
    const workspace = page.getByTestId("dashboard-agent-workspace");
    await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
    const persistedReport = workspace.getByTestId("agent-research-report-summary").last();
    await expect(persistedReport).toBeVisible();
    await expect(persistedReport).toContainText("저장된 탐색 보고서");
    await expect(persistedReport).toContainText("추천 없음");

    // Removing this disposable Search must not leave its immutable report
    // snapshot visible as current evidence in the customer conversation.
    const searchJobsDir = path.join(strategySearchRoot, "jobs");
    const evidenceDirectory = path.join(searchJobsDir, `${jobId}.data-evidence`);
    const evidenceFile = path.join(evidenceDirectory, "owned-provenance.json");
    const heldOutFile = path.join(searchJobsDir, `${jobId}.heldout-validation.json`);
    const unrelatedEvidenceDirectory = path.join(searchJobsDir, `${jobId}-unrelated.data-evidence`);
    fs.mkdirSync(evidenceDirectory, { recursive: true });
    fs.writeFileSync(evidenceFile, JSON.stringify({ jobId, fixtureOnly: true }), "utf8");
    fs.writeFileSync(heldOutFile, JSON.stringify({ jobId, fixtureOnly: true }), "utf8");
    fs.mkdirSync(unrelatedEvidenceDirectory, { recursive: true });
    const unrelatedEvidenceFile = path.join(unrelatedEvidenceDirectory, "must-remain.json");
    fs.writeFileSync(unrelatedEvidenceFile, JSON.stringify({ unrelatedTo: jobId }), "utf8");

    const deleteSearch = await page.request.delete(
      `${secondOrigin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
      { headers: { Origin: secondOrigin } },
    );
    expect(deleteSearch.ok(), await deleteSearch.text()).toBe(true);
    expect(fs.existsSync(evidenceDirectory)).toBe(false);
    expect(fs.existsSync(evidenceFile)).toBe(false);
    expect(fs.existsSync(heldOutFile)).toBe(false);
    expect(fs.existsSync(unrelatedEvidenceFile)).toBe(true);

    const deletedSessionResponse = await page.request.get(sessionUrl(secondOrigin));
    expect(deletedSessionResponse.ok(), await deletedSessionResponse.text()).toBe(true);
    const deletedSessionBody = await deletedSessionResponse.json() as typeof firstBody;
    const deletedSourceSnapshot = deletedSessionBody.session?.conversationTurns?.find(
      (turn) => turn.id === firstTurn?.id,
    );
    expect(deletedSourceSnapshot?.response?.scope?.jobId).toBeNull();
    expect(deletedSourceSnapshot?.response?.researchReport).toBeNull();

    await page.reload();
    const reloadedWorkspace = page.getByTestId("dashboard-agent-workspace");
    await expect(reloadedWorkspace).toHaveAttribute("data-agent-session-hydrated", "true");
    await expect(reloadedWorkspace.getByTestId("agent-research-report-summary")).toHaveCount(0);
    await expect(reloadedWorkspace.getByTestId("agent-research-report-open-results")).toHaveCount(0);
    await expect(reloadedWorkspace)
      .toContainText("연결된 저장 탐색 작업을 확인할 수 없습니다.");
    await expect(reloadedWorkspace)
      .toContainText("이전 연구 수치와 결론을 표시하지 않습니다.");
  } finally {
    secondNext.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (secondNext.exitCode !== null) return resolve();
      const timeout = setTimeout(resolve, 5_000);
      secondNext.once("close", () => { clearTimeout(timeout); resolve(); });
    });
  }
});
