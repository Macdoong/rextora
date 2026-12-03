import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { getPersistedJitterPassStatus } from "../../src/lib/rextora/strategySearch/persistedJitterGate";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("bounded Search persists executed cost-stress and parameter-sensitivity evidence into the AI report", async ({ page }) => {
  test.setTimeout(180_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);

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
  form.searchName = "[테스트 전용] 스트레스·민감도 증거 확인";
  form.candidateBudgetOverride = "1";
  form.maxExperimentsOverride = "1";
  form.maxRuntimeMinutesOverride = "2";
  form.stressEnabled = true;
  form.jitterEnabled = true;
  form.jitterSamples = 2;
  const createBody = operatorFormToCreateBody(form);
  expect(createBody.costStressScenarios.length).toBeGreaterThan(0);
  expect(createBody.jitterConfig).toMatchObject({ enabled: true, sampleCount: 2 });

  const create = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: createBody,
    headers: { "Idempotency-Key": `e2e-robustness-evidence-${randomUUID()}` },
  });
  expect(create.status(), await create.text()).toBe(201);
  const createPayload = await create.json() as { data?: { id?: string; status?: string } };
  const jobId = createPayload.data?.id;
  expect(jobId).toBeTruthy();
  expect(createPayload.data?.status).toBe("queued");

  const startResponse = await page.request.post(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/start`,
  );
  expect(startResponse.ok(), await startResponse.text()).toBe(true);
  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { status?: string } };
    return body.data?.status ?? "missing";
  }, { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const trialsResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`,
  );
  expect(trialsResponse.ok()).toBe(true);
  const trialsPayload = await trialsResponse.json() as {
    data?: { total?: number; trials?: Array<{
      stressPassed?: boolean | null;
      jitterPassed?: boolean | null;
      jitterEnabled?: boolean | null;
    }> };
  };
  expect(trialsPayload.data?.total).toBe(1);
  expect(trialsPayload.data?.trials).toHaveLength(1);
  const trial = trialsPayload.data!.trials![0];
  const persistedTrialPath = path.join(
    dataRoot,
    "strategy-search",
    "trials",
    jobId!,
    "00000000.json",
  );
  const persistedTrial = JSON.parse(fs.readFileSync(persistedTrialPath, "utf8")) as {
    paramsHash?: string;
    score?: number | null;
    researchEvaluationIdentity?: Record<string, unknown> | null;
    researchEvaluationHash?: string | null;
    costStressResults?: Array<{ scenarioId?: string; passed?: boolean }>;
    jitterResults?: Array<{ sampleIndex?: number; paramsHash?: string; passed?: boolean; score?: number }>;
  };
  expect(persistedTrial.costStressResults).toHaveLength(createBody.costStressScenarios.length);
  expect(persistedTrial.costStressResults?.map((result) => result.scenarioId)).toEqual(
    createBody.costStressScenarios.map((scenario) => scenario.id),
  );
  expect(persistedTrial.costStressResults?.every((result) => typeof result.passed === "boolean")).toBe(true);
  expect(persistedTrial.jitterResults).toHaveLength(2);
  expect(persistedTrial.jitterResults?.map((result) => result.sampleIndex)).toEqual([0, 1]);
  expect(persistedTrial.jitterResults?.every((result) =>
    typeof result.passed === "boolean" && /^[a-f0-9]{12}$/i.test(result.paramsHash ?? ""),
  )).toBe(true);
  expect(trial.stressPassed).toBe(persistedTrial.costStressResults!.every((result) => result.passed));
  expect(trial.jitterEnabled).toBe(true);
  expect(trial.jitterPassed).toBe(getPersistedJitterPassStatus({
    paramsHash: persistedTrial.paramsHash ?? "",
    score: persistedTrial.score ?? null,
    jitterResults: persistedTrial.jitterResults ?? [],
    researchEvaluationIdentity: persistedTrial.researchEvaluationIdentity ?? null,
    researchEvaluationHash: persistedTrial.researchEvaluationHash ?? null,
  }));

  await page.goto(`/dashboard?jobId=${encodeURIComponent(jobId!)}`);
  await page.getByTestId("global-agent-fab").click();
  const drawer = page.getByTestId("global-agent-drawer");
  const input = drawer.getByTestId("agent-input-textarea");
  let responsePayload: { researchReport?: {
    validation?: { checks?: Array<{ labelKo: string; statusKo: string }> };
  } } | null = null;
  page.on("response", async (response) => {
    if (response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST") {
      try { responsePayload = await response.json(); } catch { responsePayload = null; }
    }
  });
  await input.fill("이 탐색에서 실행한 비용 스트레스와 파라미터 민감도 결과 및 근거 한계를 설명해줘");
  await drawer.getByTestId("agent-input-send").click();
  const turn = page.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn.getByTestId("agent-conversational-answer")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => responsePayload?.researchReport?.validation?.checks?.length ?? 0).toBeGreaterThan(0);

  const checks = responsePayload!.researchReport!.validation!.checks!;
  const expectedStatus = (results: Array<{ passed?: boolean }> | undefined) =>
    results?.length && results.every((result) => result.passed === true)
      ? "통과"
      : "기준 미충족";
  expect(checks.find((check) => check.labelKo === "전체 실험 비용 스트레스")?.statusKo)
    .toBe(expectedStatus(persistedTrial.costStressResults));
  expect(checks.find((check) => check.labelKo === "전체 실험 파라미터 민감도")?.statusKo)
    .toBe(expectedStatus(persistedTrial.jitterResults));
  await turn.getByTestId("agent-evidence-toggle").click();
  const evidence = turn.getByTestId("agent-evidence-section");
  await expect(evidence).toContainText("비용 민감도 점검");
  const evidenceStatus = (results: Array<{ passed?: boolean }> | undefined) =>
    results?.length && results.every((result) => result.passed === true) ? "통과" : "미통과";
  await expect(evidence).toContainText(
    `전체 실험 비용 스트레스 ${evidenceStatus(persistedTrial.costStressResults)} · 전체 실험 파라미터 민감도 ${evidenceStatus(persistedTrial.jitterResults)}`,
  );
  await expect(evidence).not.toContainText(jobId!);
});
