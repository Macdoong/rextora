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
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

for (const family of ["order_block", "fvg", "trendline", "support_resistance", "supply_demand"] as const) {
  const familyLabel = family === "order_block"
    ? "Order Block"
    : family === "fvg"
      ? "Fair Value Gap"
      : family === "trendline"
        ? "Trendline"
        : family === "support_resistance"
          ? "Support / Resistance"
          : "Supply / Demand";
  test(`isolated ${familyLabel} Search persists owner-linked canonical event-sequence Backtest evidence`, async ({ page }) => {
  test.setTimeout(120_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(
    path.resolve(process.cwd(), "data/rextora"),
  );
  const paperOrdersBefore = snapshotPaperOrderLedger(dataRoot);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = (await login.json()) as {
    data?: { user?: { userId?: string } };
  };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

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
  form.searchName = `[격리 검증] ${familyLabel} 실제 탐색`;
  form.patternConfigLevel = "basic";
  form.autoStrategyCombo = false;
  form.selectedSpaceIds = [family];
  form.candidateBudgetOverride = "1";
  form.maxExperimentsOverride = "1";
  form.maxRuntimeMinutesOverride = "2";
  form.stressEnabled = false;
  form.jitterEnabled = false;

  const create = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: operatorFormToCreateBody(form),
    headers: { "Idempotency-Key": `e2e-real-pattern-search-${randomUUID()}` },
  });
  expect(create.status(), await create.text()).toBe(201);
  const created = (await create.json()) as {
    data?: {
      id?: string;
      status?: string;
      ownerUserId?: string;
      config?: { maxIterations?: number };
    };
  };
  const jobId = created.data?.id;
  expect(jobId).toBeTruthy();
  expect(created.data).toMatchObject({
    status: "queued",
    ownerUserId,
    config: { maxIterations: 1 },
  });

  const planPath = path.join(
    dataRoot,
    "strategy-search",
    "jobs",
    `${jobId}.plan.json`,
  );
  const plan = JSON.parse(fs.readFileSync(planPath, "utf8")) as {
    patternSelectionMode?: string;
    patternConfigLevel?: string;
    spaces?: Array<{ id?: string }>;
  };
  expect(plan).toMatchObject({
    patternSelectionMode: "manual",
    patternConfigLevel: "basic",
    spaces: [{ id: family }],
  });

  const startResponse = await page.request.post(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/start`,
  );
  expect(startResponse.ok(), await startResponse.text()).toBe(true);

  let finalJob: { status?: string; failureMessage?: string | null } | null = null;
  await expect.poll(async () => {
    const response = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
    );
    if (!response.ok()) return `http-${response.status()}`;
    const body = (await response.json()) as { data?: typeof finalJob };
    finalJob = body.data ?? null;
    return finalJob?.status ?? "missing";
  }, { timeout: 90_000, intervals: [500, 1000, 2000] }).toBe("completed");
  expect(finalJob?.failureMessage).toBeFalsy();

  const trialsResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`,
  );
  expect(trialsResponse.ok()).toBe(true);
  const trialsBody = (await trialsResponse.json()) as {
    data?: { total?: number; trials?: Array<Record<string, unknown>> };
  };
  expect(trialsBody.data?.total).toBe(1);
  expect(trialsBody.data?.trials).toHaveLength(1);

  const trialDir = path.join(dataRoot, "strategy-search", "trials", jobId!);
  const trialFiles = fs.readdirSync(trialDir).filter((name) => /^\d{8}\.json$/.test(name));
  expect(trialFiles).toHaveLength(1);
  const trial = JSON.parse(
    fs.readFileSync(path.join(trialDir, trialFiles[0]!), "utf8"),
  ) as {
    jobId?: string;
    params?: Record<string, unknown>;
    paramsHash?: string;
    engineCostModel?: string;
    rankingCompatibilityGroup?: string;
    lookAheadAudit?: { status?: string };
    failureReasons?: Array<{ code?: string; message?: string }>;
    windowResults?: Array<{
      symbol?: string;
      windowId?: string;
      totalReturn?: number;
      mdd?: number;
      trades?: number;
    }>;
  };
  expect(trial.jobId).toBe(jobId);
  expect(trial.paramsHash).toMatch(/^[a-f0-9]{12,64}$/i);
  expect(resolvePatternFamilyFromParams(trial.params ?? {})).toBe(family);
  expect(trial.engineCostModel).toBe("event_sequence_execution_price_v1");
  expect(trial.rankingCompatibilityGroup).toBe("event_sequence_execution_price_v1");
  expect(trial.windowResults, JSON.stringify({ failureReasons: trial.failureReasons, params: trial.params })).toHaveLength(1);
  expect(
    trial.lookAheadAudit,
    JSON.stringify({
      engineCostModel: trial.engineCostModel,
      windowResults: trial.windowResults,
      failureReasons: trial.failureReasons,
    }),
  ).toBeTruthy();
  expect(trial.windowResults?.[0]).toMatchObject({ symbol: "BTCUSDT", windowId: "full" });
  expect(Number.isFinite(trial.windowResults?.[0]?.totalReturn)).toBe(true);
  expect(Number.isFinite(trial.windowResults?.[0]?.mdd)).toBe(true);
  expect(Number.isInteger(trial.windowResults?.[0]?.trades)).toBe(true);

  const evidenceDir = path.join(
    dataRoot,
    "strategy-search",
    "jobs",
    `${jobId}.data-evidence`,
  );
  const evidenceFiles = fs.readdirSync(evidenceDir).filter((name) => name.endsWith(".json"));
  const evidence = evidenceFiles.map((name) =>
    JSON.parse(fs.readFileSync(path.join(evidenceDir, name), "utf8")) as {
      status?: string;
      jobId?: string;
      windows?: Array<{ candleCount?: number; candleSha256?: string }>;
    },
  );
  expect(evidence.some((attempt) =>
    attempt.status === "captured" &&
    attempt.jobId === jobId &&
    attempt.windows?.some((window) =>
      (window.candleCount ?? 0) > 0 &&
      /^[a-f0-9]{64}$/i.test(window.candleSha256 ?? ""),
    ),
  )).toBe(true);

  const reportResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/results-summary`,
  );
  expect(reportResponse.ok()).toBe(true);
  const report = (await reportResponse.json()) as {
    data?: {
      jobId?: string;
      status?: string;
      counts?: { evaluatedStrategies?: number };
    };
  };
  expect(report.data).toMatchObject({
    jobId,
    status: "completed",
    counts: { evaluatedStrategies: 1 },
  });
  // A one-candidate execution proves the adapter path, not strategy suitability.
  await page.goto(`/strategy-search?jobId=${encodeURIComponent(jobId!)}`);
  await expect(page.getByTestId("strategy-search-workbench")).toBeVisible();
  await expect(page.getByTestId("ss-completed-dashboard")).toBeVisible();
  await expect(page.getByTestId("ss-completed-recommendation-scope")).toContainText(
    "독립 OOS·워크포워드·시장 국면 검증 전에는 AI 추천이나 Paper 승인 자격을 뜻하지 않습니다",
  );
  expect(
    fs.existsSync(path.join(dataRoot, "paper", "sessions.json")),
  ).toBe(false);
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
  });
}
