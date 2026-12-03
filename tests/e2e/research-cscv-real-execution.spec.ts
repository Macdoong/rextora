import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { validateStrategySearchForm } from "../../components/rextora/strategySearch/formValidation";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("bounded real Search persists and renders CSCV only from complete equal-partition evidence", async ({ page }) => {
  test.setTimeout(180_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  const end = new Date();
  end.setUTCDate(end.getUTCDate() - 14);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 15);
  const form = {
    ...createDefaultOperatorFormState(),
    searchName: "[E2E] equal-partition CSCV diagnostic",
    periodPreset: "custom" as const,
    availableFromDate: start.toISOString().slice(0, 10),
    availableToDate: end.toISOString().slice(0, 10),
    depthProfile: "fast" as const,
    durationPreset: "60" as const,
    selectedSpaceIds: ["ema_core"],
    autoStrategyCombo: false,
    patternConfigLevel: "expert" as const,
    cscvPartitionCount: "4" as const,
    candidateBudgetOverride: "2",
    maxExperimentsOverride: "2",
    maxRuntimeMinutesOverride: "60",
    stressEnabled: true,
    jitterEnabled: false,
  };
  expect(validateStrategySearchForm(form)).toEqual([]);
  const createBody = operatorFormToCreateBody(form);
  expect(createBody.evaluationWindows).toHaveLength(4);
  expect(createBody.operatorPlan).toMatchObject({
    candidateBudget: 2,
    maxExperiments: 2,
    stopWhenQualifiedTarget: false,
  });
  const partitionBars = createBody.evaluationWindows.map((window) =>
    (window.toOpenTime - window.fromOpenTime) / (15 * 60_000) + 1,
  );
  expect(new Set(partitionBars).size).toBe(1);
  for (let index = 1; index < createBody.evaluationWindows.length; index += 1) {
    expect(createBody.evaluationWindows[index]!.fromOpenTime).toBe(
      createBody.evaluationWindows[index - 1]!.toOpenTime + 15 * 60_000,
    );
  }

  const create = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: createBody,
    headers: { "Idempotency-Key": `e2e-cscv-execution-${randomUUID()}` },
  });
  expect(create.status(), await create.text()).toBe(201);
  const createBodyResult = await create.json() as { data?: { id?: string; status?: string } };
  const jobId = createBodyResult.data?.id;
  expect(jobId).toBeTruthy();
  expect(createBodyResult.data?.status).toBe("queued");

  const startResponse = await page.request.post(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/start`,
  );
  expect(startResponse.ok(), await startResponse.text()).toBe(true);
  await expect.poll(async () => {
    const response = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
    );
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as {
      data?: { status?: string; failureMessage?: string | null };
    };
    return body.data?.status === "failed"
      ? `failed: ${body.data.failureMessage ?? "failure reason unavailable"}`
      : body.data?.status ?? "missing";
  }, { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const trialsResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`,
  );
  expect(trialsResponse.ok(), await trialsResponse.text()).toBe(true);
  const trialsBody = await trialsResponse.json() as {
    data?: { total?: number; trials?: Array<{ iteration?: number }> };
  };
  expect(trialsBody.data?.total).toBe(2);
  expect(trialsBody.data?.trials).toHaveLength(2);
  const trialDir = path.join(dataRoot, "strategy-search", "trials", jobId!);
  const trialFiles = fs.readdirSync(trialDir).filter((name) => /^\d{8}\.json$/.test(name));
  expect(trialFiles).toHaveLength(2);
  const persistedTrials = trialFiles.map((file) => JSON.parse(
    fs.readFileSync(path.join(trialDir, file), "utf8"),
  ) as { windowResults?: Array<{ windowId?: string; totalReturn?: number }> });
  expect(persistedTrials.every((trial) => trial.windowResults?.length === 4)).toBe(true);
  expect(persistedTrials.every((trial) =>
    trial.windowResults?.every((window) =>
      typeof window.windowId === "string" && Number.isFinite(window.totalReturn),
    ),
  )).toBe(true);

  const evidenceDir = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.data-evidence`);
  const evidenceFiles = fs.readdirSync(evidenceDir).filter((name) => name.endsWith(".json"));
  expect(evidenceFiles).toHaveLength(1);
  const dataEvidence = JSON.parse(
    fs.readFileSync(path.join(evidenceDir, evidenceFiles[0]!), "utf8"),
  ) as {
    status?: string;
    source?: string;
    windows?: Array<{
      windowId?: string;
      candleCount?: number;
      candleSha256?: string;
      coverageVerified?: boolean;
    }>;
  };
  expect(dataEvidence).toMatchObject({ status: "captured", source: "binance_historical" });
  expect(dataEvidence.windows).toHaveLength(4);
  expect(dataEvidence.windows?.every((window) =>
    Number.isSafeInteger(window.candleCount) &&
    /^[a-f0-9]{64}$/i.test(window.candleSha256 ?? "") &&
    window.coverageVerified === true,
  )).toBe(true);
  expect(new Set(dataEvidence.windows?.map((window) => window.candleCount)).size).toBe(1);

  const summaryResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/results-summary`,
  );
  expect(summaryResponse.ok(), await summaryResponse.text()).toBe(true);
  const summaryBody = await summaryResponse.json() as {
    data?: {
      cscvEvidence?: {
        available?: boolean;
        method?: string;
        candidateCount?: number;
        partitionCount?: number;
        splitCount?: number;
        pbo?: number;
      };
    };
  };
  expect(summaryBody.data?.cscvEvidence).toMatchObject({
    available: true,
    method: "cscv_compounded_net_return_v2",
    candidateCount: 2,
    partitionCount: 4,
    splitCount: 6,
  });
  expect(Number.isFinite(summaryBody.data?.cscvEvidence?.pbo)).toBe(true);
  expect(summaryBody.data!.cscvEvidence!.pbo).toBeGreaterThanOrEqual(0);
  expect(summaryBody.data!.cscvEvidence!.pbo).toBeLessThanOrEqual(1);

  const agentReportResponse = await page.request.post(`${origin}/api/rextora/agent`, {
    data: {
      query: "이 탐색 결과와 사용자 검토 자격, 부족한 증거를 설명해줘",
      history: [],
      entityMemory: { ...emptyEntityMemory(), jobId },
      pendingApprovals: [],
    },
    headers: { Origin: origin },
  });
  const agentReportText = await agentReportResponse.text();
  expect(agentReportResponse.ok(), agentReportText).toBe(true);
  const agentReportBody = JSON.parse(agentReportText) as {
    intentType?: string;
    conversationRoute?: { mode?: string; requestedReadTools?: string[]; reason?: string };
    researchReport?: {
      validation?: {
        overfittingDiagnostic?: {
          status?: string;
          methodLabelKo?: string;
          candidateCount?: number;
          partitionCount?: number;
          splitCount?: number;
          pbo?: number;
          interpretationKo?: string;
          reason?: string;
        };
      };
    };
  };
  expect(agentReportBody.researchReport?.validation?.overfittingDiagnostic).toMatchObject({
    status: "available",
    methodLabelKo: "CSCV · 복리 순수익 v2",
    candidateCount: summaryBody.data!.cscvEvidence!.candidateCount,
    partitionCount: summaryBody.data!.cscvEvidence!.partitionCount,
    splitCount: summaryBody.data!.cscvEvidence!.splitCount,
    pbo: summaryBody.data!.cscvEvidence!.pbo,
  });
  expect(agentReportBody.researchReport!.validation!.overfittingDiagnostic!.interpretationKo)
    .toContain("Sharpe 기반 PBO가 아닙니다");
  expect(agentReportBody.researchReport!.validation!.overfittingDiagnostic).not.toHaveProperty("reason");

  await page.goto(`/strategy-search?jobId=${encodeURIComponent(jobId!)}`);
  const card = page.getByTestId("ss-completed-cscv");
  await expect(card).toBeVisible();
  await expect(card.getByTestId("ss-cscv-pbo")).toHaveText(
    `${(summaryBody.data!.cscvEvidence!.pbo * 100).toFixed(1)}%`,
  );
  await expect(card).toContainText("과거 표본 내 순위 안정성 진단");
  await expect(card).toContainText("미래 손실 확률이나 승인 기준이 아닙니다");
});
