import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("an active bounded Search can be cancelled and remains cancelled after reload", async ({ page }) => {
  test.setTimeout(90_000);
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
  form.searchName = "[격리 취소] bounded active Search";
  form.candidateBudgetOverride = "100";
  form.maxExperimentsOverride = "100";
  form.maxRuntimeMinutesOverride = "5";
  form.stressEnabled = false;
  form.jitterEnabled = false;

  const createResponse = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: operatorFormToCreateBody(form),
    headers: { "Idempotency-Key": `e2e-research-cancel-${randomUUID()}` },
  });
  expect(createResponse.status(), await createResponse.text()).toBe(201);
  const created = await createResponse.json() as { data?: { id?: string; status?: string } };
  const jobId = created.data?.id;
  expect(jobId).toBeTruthy();
  expect(created.data?.status).toBe("queued");

  const startResponse = await page.request.post(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/start`,
  );
  expect(startResponse.ok(), await startResponse.text()).toBe(true);
  const started = await startResponse.json() as {
    data?: { id?: string; status?: string; ownerUserId?: string };
  };
  expect(started.data).toMatchObject({ id: jobId, status: "running" });

  const trialsUrl = `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials?limit=200&offset=0`;
  await expect.poll(async () => {
    const response = await page.request.get(trialsUrl);
    if (!response.ok()) return 0;
    const body = await response.json() as {
      data?: {
        total?: number;
        trials?: Array<{
          totalReturn?: number | null;
          mdd?: number | null;
          trades?: number | null;
        }>;
      };
    };
    return (body.data?.trials ?? []).some((trial) =>
      [trial.totalReturn, trial.mdd, trial.trades].some((value) =>
        typeof value === "number" && Number.isFinite(value),
      ),
    ) ? body.data?.total ?? 0 : 0;
  }, { timeout: 45_000, intervals: [250, 500, 1_000] }).toBeGreaterThan(0);

  const cancelResponse = await page.request.post(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/cancel`,
  );
  expect(cancelResponse.ok(), await cancelResponse.text()).toBe(true);

  await expect.poll(async () => {
    const response = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
    );
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { status?: string } };
    return body.data?.status ?? "missing";
  }, { timeout: 60_000, intervals: [200, 500, 1000] }).toBe("cancelled");

  const persisted = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
  );
  expect(persisted.ok()).toBe(true);
  const persistedBody = await persisted.json() as {
    data?: {
      id?: string;
      status?: string;
      finishedAt?: string | null;
      ownerUserId?: string;
      candidateBudget?: number;
      maxExperiments?: number;
      maxRuntimeMs?: number | null;
      executionActive?: boolean;
    };
  };
  expect(persistedBody.data).toMatchObject({
    id: jobId,
    status: "cancelled",
    candidateBudget: 100,
    maxExperiments: 100,
    maxRuntimeMs: 5 * 60_000,
    executionActive: false,
  });
  expect(persistedBody.data?.finishedAt).toBeTruthy();

  const partialReportResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/research-report`,
  );
  expect(partialReportResponse.ok(), await partialReportResponse.text()).toBe(true);
  const partialReportBody = await partialReportResponse.json() as {
    data?: {
      response?: {
        researchReport?: {
          outcomeKo?: string;
          experiments?: { persistedTrialCount?: number; evaluatedCount?: number | null };
          recommendationDecision?: { kind?: string };
          candidateReviewPolicy?: { eligibleCandidateCount?: number };
        };
      };
      activity?: { status?: string };
    };
  };
  expect(partialReportBody.data?.activity?.status).toBe("cancelled");
  expect(partialReportBody.data?.response?.researchReport?.outcomeKo).toMatch(/중지/);
  expect(partialReportBody.data?.response?.researchReport?.experiments?.persistedTrialCount ?? 0)
    .toBeGreaterThan(0);
  expect(partialReportBody.data?.response?.researchReport?.experiments?.evaluatedCount ?? 0)
    .toBeGreaterThan(0);
  expect(partialReportBody.data?.response?.researchReport?.recommendationDecision?.kind)
    .toBe("NO_RECOMMENDATION");
  expect(partialReportBody.data?.response?.researchReport?.candidateReviewPolicy?.eligibleCandidateCount)
    .toBe(0);

  const cancelledTrialsResponse = await page.request.get(trialsUrl);
  expect(cancelledTrialsResponse.ok()).toBe(true);
  const cancelledTrials = await cancelledTrialsResponse.json() as {
    data?: {
      total?: number;
      trials?: unknown[];
    };
  };
  expect(cancelledTrials.data?.total ?? 0).toBeGreaterThan(0);
  expect(cancelledTrials.data?.trials?.length).toBe(cancelledTrials.data?.total);
  expect(cancelledTrials.data?.trials?.some((trial) => {
    if (!trial || typeof trial !== "object") return false;
    const row = trial as { totalReturn?: unknown; mdd?: unknown; trades?: unknown };
    return [row.totalReturn, row.mdd, row.trades].some((value) =>
      typeof value === "number" && Number.isFinite(value),
    );
  })).toBe(true);
  const cancelledTrialSnapshot = cancelledTrials.data?.trials ?? [];

  // A terminal cancellation must not keep appending evaluations in the background.
  await page.waitForTimeout(1_000);
  const afterCancelTrialsResponse = await page.request.get(trialsUrl);
  expect(afterCancelTrialsResponse.ok()).toBe(true);
  const afterCancelTrials = await afterCancelTrialsResponse.json() as {
    data?: {
      total?: number;
      trials?: unknown[];
    };
  };
  expect(afterCancelTrials.data?.total).toBe(cancelledTrials.data?.total);
  expect(afterCancelTrials.data?.trials ?? []).toEqual(cancelledTrialSnapshot);

  await page.goto(`/strategy-search?jobId=${encodeURIComponent(jobId!)}`);
  await page.reload();
  const terminal = page.getByTestId("ss-v5-terminal");
  await expect(terminal.getByText("탐색이 중지되었습니다.", { exact: true })).toBeVisible();
  await expect(terminal.getByRole("heading", { name: "[격리 취소] bounded active Search" })).toBeVisible();
  const recovered = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
  );
  expect(recovered.ok()).toBe(true);
  const recoveredBody = await recovered.json() as { data?: { id?: string; status?: string } };
  expect(recoveredBody.data).toMatchObject({ id: jobId, status: "cancelled" });
});
