import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { resolvePatternFamilyFromParams } from "../../src/lib/rextora/strategySearch/patternSearchSpaces";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("a bounded real Search allocates trials across selected families and persists attributable evidence", async ({ page }) => {
  test.setTimeout(120_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  expect(loginBody.data?.user?.userId).toBeTruthy();

  const families = ["order_block", "fvg"] as const;
  const form = createDefaultOperatorFormState();
  const end = new Date();
  end.setUTCDate(end.getUTCDate() - 14);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 7);
  form.periodPreset = "custom";
  form.availableFromDate = start.toISOString().slice(0, 10);
  form.availableToDate = end.toISOString().slice(0, 10);
  form.depthProfile = "fast";
  form.qualificationProfile = "balanced";
  form.searchName = "[격리 검증] 두 전략군 각 1회 제한 탐색";
  form.patternConfigLevel = "basic";
  form.autoStrategyCombo = false;
  form.selectedSpaceIds = [...families];
  form.candidateBudgetOverride = "2";
  form.maxExperimentsOverride = "2";
  form.maxRuntimeMinutesOverride = "1";
  form.stressEnabled = false;
  form.jitterEnabled = false;

  const create = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: operatorFormToCreateBody(form),
    headers: { "Idempotency-Key": `e2e-multifamily-budget-${randomUUID()}` },
  });
  expect(create.status(), await create.text()).toBe(201);
  const createBody = await create.json() as {
    data?: { id?: string; status?: string; ownerUserId?: string; config?: { maxIterations?: number } };
  };
  const jobId = createBody.data?.id;
  expect(jobId).toBeTruthy();
  expect(createBody.data).toMatchObject({
    status: "queued",
    ownerUserId: loginBody.data!.user!.userId,
    config: { maxIterations: 2 },
  });

  const planPath = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.plan.json`);
  const plan = JSON.parse(fs.readFileSync(planPath, "utf8")) as {
    candidateBudget?: number;
    maxExperiments?: number;
    spaces?: Array<{ id?: string; status?: string; budgetAllocated?: number; budgetSpent?: number }>;
  };
  expect(plan.candidateBudget).toBe(2);
  expect(plan.maxExperiments).toBe(2);
  expect(plan.spaces?.map((space) => space.id)).toEqual(families);

  const startResponse = await page.request.post(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/start`,
  );
  expect(startResponse.ok(), await startResponse.text()).toBe(true);

  let finalJob: { status?: string; failureMessage?: string | null; completionReason?: string | null } | null = null;
  await expect.poll(async () => {
    const response = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
    );
    if (!response.ok()) return `http-${response.status()}`;
    finalJob = (await response.json() as { data?: typeof finalJob }).data ?? null;
    return finalJob?.status ?? "missing";
  }, { timeout: 90_000, intervals: [500, 1000, 2000] }).toBe("completed");
  expect(finalJob?.failureMessage).toBeFalsy();
  expect(finalJob?.completionReason).toBe("MAX_CANDIDATE_BUDGET");
  const finalPlan = JSON.parse(fs.readFileSync(planPath, "utf8")) as typeof plan;
  expect(finalPlan.spaces?.map((space) => space.id)).toEqual(families);
  expect(finalPlan.spaces?.map((space) => space.status)).toEqual(["completed", "completed"]);
  expect(finalPlan.spaces?.map((space) => [space.budgetAllocated, space.budgetSpent]))
    .toEqual([[1, 1], [1, 1]]);

  const trialsResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`,
  );
  expect(trialsResponse.ok(), await trialsResponse.text()).toBe(true);
  const trialsBody = await trialsResponse.json() as {
    data?: { total?: number; trials?: Array<{ params?: Record<string, unknown>; paramsHash?: string }> };
  };
  expect(trialsBody.data?.total).toBe(2);
  expect(trialsBody.data?.trials).toHaveLength(2);
  const trials = trialsBody.data!.trials!;
  expect(trials.map((trial) => resolvePatternFamilyFromParams(trial.params ?? {})).sort())
    .toEqual([...families].sort());
  expect(trials.every((trial) => /^[a-f0-9]{12,64}$/i.test(trial.paramsHash ?? ""))).toBe(true);

  const trialDir = path.join(dataRoot, "strategy-search", "trials", jobId!);
  const persistedTrialFiles = fs.readdirSync(trialDir)
    .filter((name) => /^\d{8}\.json$/.test(name))
    .sort();
  expect(persistedTrialFiles).toHaveLength(2);
  const persistedTrials = persistedTrialFiles.map((name) =>
    JSON.parse(fs.readFileSync(path.join(trialDir, name), "utf8")) as {
      jobId?: string;
      searchSpaceId?: string;
      params?: Record<string, unknown>;
      paramsHash?: string;
    },
  );
  expect(persistedTrials.every((trial) => trial.jobId === jobId)).toBe(true);
  expect(persistedTrials.map((trial) => trial.searchSpaceId).sort()).toEqual([...families].sort());
  for (const trial of persistedTrials) {
    expect(resolvePatternFamilyFromParams(trial.params ?? {})).toBe(trial.searchSpaceId);
    expect(trial.paramsHash).toMatch(/^[a-f0-9]{12,64}$/i);
  }

  const summaryResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/results-summary`,
  );
  expect(summaryResponse.ok(), await summaryResponse.text()).toBe(true);
  const summaryBody = await summaryResponse.json() as {
    data?: { status?: string; counts?: { evaluatedStrategies?: number } };
  };
  expect(summaryBody.data).toMatchObject({
    status: "completed",
    counts: { evaluatedStrategies: 2 },
  });

  const evidenceDir = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.data-evidence`);
  const evidence = fs.readdirSync(evidenceDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(fs.readFileSync(path.join(evidenceDir, name), "utf8")) as {
      status?: string;
      source?: string;
      windows?: Array<{ candleCount?: number; candleSha256?: string }>;
    });
  expect(evidence.some((attempt) =>
    attempt.status === "captured" &&
    attempt.source === "binance_historical" &&
    attempt.windows?.some((window) =>
      (window.candleCount ?? 0) > 0 && /^[a-f0-9]{64}$/i.test(window.candleSha256 ?? ""),
    ),
  )).toBe(true);

  await page.goto(`/dashboard?jobId=${encodeURIComponent(jobId!)}`);
  await page.getByTestId("global-agent-fab").click();
  const drawer = page.getByTestId("global-agent-drawer");
  const question = "이 탐색 결과의 저장 실험 수와 추천 여부를 설명해 주세요.";
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === question,
  );
  await drawer.getByTestId("agent-input-textarea").fill(question);
  await drawer.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  expect(reportResponse.ok(), await reportResponse.text()).toBe(true);
  const reportBody = await reportResponse.json() as {
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    scope?: { jobId?: string | null };
    researchReport?: {
      experiments?: { persistedTrialCount?: number; evaluatedCount?: number };
      recommendationDecision?: { kind?: string };
    } | null;
  };
  expect(reportBody.scope?.jobId).toBe(jobId);
  expect(reportBody.conversationRoute?.requestedReadTools).toContain("research.summary");
  expect(reportBody.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
  expect(reportBody.researchReport?.experiments).toMatchObject({
    persistedTrialCount: 2,
    evaluatedCount: 2,
  });
  expect(reportBody.researchReport?.recommendationDecision?.kind).toBe("NO_RECOMMENDATION");
});
