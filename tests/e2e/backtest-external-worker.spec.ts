import { expect, test } from "@playwright/test";
import { defaultDefinition } from "../../src/lib/rextora/strategy/definition/validator";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("external Backtest worker claims a persisted HTTP job and saves canonical evidence", async ({ page }) => {
  test.skip(
    process.env.REXTORA_E2E_EXTERNAL_BACKTEST_WORKER !== "1",
    "Run with REXTORA_E2E_EXTERNAL_BACKTEST_WORKER=1 to start the isolated external worker.",
  );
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
  const ownerUserId = ((await login.json()) as { data?: { user?: { userId?: string } } }).data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const name = "[E2E] external Backtest worker fixture";
  const definition = defaultDefinition({ strategyId: "pending", strategyName: name, timeframe: "15m" });
  const created = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name, strategyType: "condition_builder", timeframe: "15m", definition },
    headers: { Origin: origin },
  });
  expect(created.ok()).toBe(true);
  const strategy = (await created.json() as { data?: { id?: string; strategyHash?: string } }).data;
  expect(strategy?.id).toBeTruthy();

  const intervalMs = 15 * 60_000;
  const toOpenTime = Math.floor((Date.now() - 2 * 86_400_000) / intervalMs) * intervalMs;
  const fromOpenTime = Math.floor((Date.now() - 5 * 86_400_000) / intervalMs) * intervalMs;
  const jobResponse = await page.request.post(`${origin}/api/rextora/backtest/run`, {
    data: {
      strategyId: strategy!.id,
      strategyHash: strategy!.strategyHash,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime,
      toOpenTime,
      save: true,
      asyncJob: true,
      idempotencyKey: `external-worker-e2e-${crypto.randomUUID()}`,
    },
    headers: { Origin: origin },
  });
  expect(jobResponse.status()).toBe(202);
  const createdJob = (await jobResponse.json() as { data: { id: string; status: string } }).data;
  expect(createdJob.status).toBe("queued");

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/backtest/run?jobId=${encodeURIComponent(createdJob.id)}`);
    if (!response.ok()) return `HTTP_${response.status()}`;
    const body = (await response.json()) as { data?: { status?: string } };
    return body.data?.status ?? "missing_status";
  }, { timeout: 150_000, intervals: [500, 1_000, 2_000] }).toBe("completed");

  const finalStatusResponse = await page.request.get(`${origin}/api/rextora/backtest/run?jobId=${encodeURIComponent(createdJob.id)}`);
  const finalStatus = (await finalStatusResponse.json()) as { data: { id: string; status: string; savedRunId: string | null } };
  expect(finalStatus.data).toMatchObject({ id: createdJob.id, status: "completed" });
  expect(finalStatus.data.savedRunId).toBeTruthy();

  const resultResponse = await page.request.get(`${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(finalStatus.data.savedRunId!)}`);
  expect(resultResponse.ok()).toBe(true);
  const result = (await resultResponse.json()) as { data?: { ownerUserId?: string; strategyId?: string; status?: string; report?: { dataSource?: string }; hasChartEvidence?: boolean } };
  expect(result.data).toMatchObject({
    ownerUserId,
    strategyId: strategy!.id,
    status: "completed",
    hasChartEvidence: true,
  });
  expect(result.data?.report?.dataSource).toBe("binance");
});
