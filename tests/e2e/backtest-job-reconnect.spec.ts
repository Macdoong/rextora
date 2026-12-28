import { expect, test, type Page } from "@playwright/test";
import { defaultDefinition } from "../../src/lib/rextora/strategy/definition/validator";
import { resolveCanonicalBacktestConfig, type StoredStrategyWithCanonicalProfile } from "../../src/lib/rextora/backtest/canonicalBacktestConfig";
import { DEFAULT_FEE_RATE, DEFAULT_SLIPPAGE_RATE } from "../../src/lib/rextora/backtest/costAssumptions";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

async function ensureSetupDisclosureOpen(page: Page) {
  const disclosure = page.getByTestId("backtest-setup-disclosure");
  if ((await disclosure.getAttribute("open")) === null) {
    await disclosure.locator(":scope > summary").click();
  }
  await expect(page.getByTestId("backtest-from")).toBeVisible();
}

test("Exact UTC handoff bounds reach the intercepted request without executing a backtest", async ({ page }) => {
  const root = process.env.REXTORA_E2E_DATA_ROOT;
  if (!root || root.includes(`${process.cwd()}/data/rextora`)) throw new Error("isolated E2E root required");
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD }, headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const name = "[E2E] exact UTC request fixture";
  const definition = defaultDefinition({ strategyId: "pending", strategyName: name, timeframe: "15m" });
  const created = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name, strategyType: "condition_builder", timeframe: "15m", definition }, headers: { Origin: origin },
  });
  expect(created.ok()).toBe(true);
  const strategy = (await created.json() as { data: StoredStrategyWithCanonicalProfile }).data;
  const canonical = resolveCanonicalBacktestConfig({
    strategy, symbol: "BTCUSDT", fromDate: "2026-01-01", toDate: "2026-01-02",
    feeRate: DEFAULT_FEE_RATE, slippageRate: DEFAULT_SLIPPAGE_RATE,
    canonicalProfile: strategy.canonicalBacktestProfile ?? null,
  });
  expect(canonical.ok).toBe(true);
  if (!canonical.ok) throw new Error("Fixture canonical configuration unavailable");
  const config = canonical.config;
  const posts: Array<Record<string, unknown>> = [];
  await page.route("**/api/rextora/backtest/run**", async (route) => {
    if (route.request().method() === "POST") {
      posts.push(route.request().postDataJSON() as Record<string, unknown>);
      await route.fulfill({ status: 400, json: { ok: false, code: "INTERCEPTED", error: "test interception only" } });
    } else if (new URL(route.request().url()).searchParams.has("dataRange")) {
      await route.fulfill({ status: 200, json: { ok: true, data: {
        fromOpenTime: 1787788800000, toOpenTime: 1798227899999,
        fromDate: "2026-08-27", toDate: "2026-12-25", symbol: "BTCUSDT", timeframe: "15m",
      } } });
    } else await route.continue();
  });
  await page.route("**/api/rextora/charts/candles?*", (route) => route.fulfill({ status: 200, json: { ok: true, data: { candles: [] } } }));
  let expectedPosts = 0;
  for (const [from, to] of [[1792972800000, 1798227899999], [1787788800000, 1792972799000]]) {
    await page.goto(`/backtest?strategyId=${encodeURIComponent(strategy.id)}&symbol=BTCUSDT&fromOpenTime=${from}&toOpenTime=${to}`);
    await expect(page.getByTestId("backtest-strategy-context")).toContainText(name);
    const disclosure = page.getByTestId("backtest-setup-disclosure");
    if ((await disclosure.getAttribute("open")) === null) await disclosure.locator(":scope > summary").click();
    await expect(page.getByTestId("backtest-exact-from")).toHaveValue(new Date(from!).toISOString());
    await page.getByTestId("backtest-run").click();
    expectedPosts += 1;
    await expect.poll(() => posts.length).toBe(expectedPosts);
    expect(posts.at(-1)).toMatchObject({
      fromOpenTime: from, toOpenTime: to, strategyId: strategy.id, strategyHash: config.strategyHash,
      symbols: ["BTCUSDT"], timeframe: config.timeframe, balance: config.balance,
      feeRate: config.feeRate, slippageRate: config.slippageRate, applySpread: config.applySpread,
      spreadRate: config.spreadRate, applyFunding: config.applyFunding, fundingRate: config.fundingRate,
      costGuardK: config.costGuardK, costStressMultipliers: config.costStressMultipliers,
      save: true, asyncJob: true,
      ...(config.baseBalPct === undefined ? {} : { baseBalPct: config.baseBalPct }),
    });
  }
  expect(posts).toHaveLength(2);
});

test("Backtest workbench reconnects to the same owner-bound job after reload", async ({ page }) => {
  test.setTimeout(60_000);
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

  const name = "[E2E] durable Backtest reconnect fixture";
  const definition = defaultDefinition({ strategyId: "pending", strategyName: name, timeframe: "15m" });
  const created = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name, strategyType: "condition_builder", timeframe: "15m", definition },
    headers: { Origin: origin },
  });
  expect(created.ok()).toBe(true);
  const strategy = (await created.json() as { data?: { id?: string; strategyHash?: string } }).data;
  expect(strategy?.id).toBeTruthy();

  const jobId = "btx_e2ereconnect_abcdef123456";
  const posts: Record<string, unknown>[] = [];
  await page.route("**/api/rextora/backtest/run**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "POST") {
      posts.push(request.postDataJSON() as Record<string, unknown>);
      await route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: { id: jobId, status: "running", created: posts.length === 1, statusUrl: `/api/rextora/backtest/run?jobId=${jobId}` },
        }),
      });
      return;
    }
    if (url.searchParams.has("jobId")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, data: {
          id: jobId,
          status: "running",
          attemptCount: 1,
          savedRunId: null,
          errorCode: null,
        } }),
      });
      return;
    }
    if (url.searchParams.has("dataRange")) {
      const now = Date.now();
      const fromOpenTime = now - 90 * 86_400_000;
      const toOpenTime = now - 15 * 60_000;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, data: {
          fromDate: new Date(fromOpenTime).toISOString().slice(0, 10),
          toDate: new Date(toOpenTime).toISOString().slice(0, 10),
          fromOpenTime,
          toOpenTime,
          symbol: "BTCUSDT",
          timeframe: "15m",
        } }),
      });
      return;
    }
    if (url.searchParams.has("strategyId")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: [] }) });
      return;
    }
    await route.continue();
  });

  await page.goto(`/backtest?strategyId=${encodeURIComponent(strategy!.id!)}&symbol=BTCUSDT`);
  await expect(page.getByTestId("backtest-strategy-context")).toContainText(name);
  await ensureSetupDisclosureOpen(page);
  const endDate = new Date(Date.now() - 3 * 86_400_000);
  const startDate = new Date(endDate.getTime() - 6 * 86_400_000);
  await page.getByTestId("backtest-from").fill(startDate.toISOString().slice(0, 10));
  await page.getByTestId("backtest-to").fill(endDate.toISOString().slice(0, 10));
  await page.getByTestId("backtest-run").click();

  await expect.poll(() => posts.length).toBe(1);
  const firstRequest = posts[0]!;
  expect(firstRequest).toMatchObject({
    strategyId: strategy!.id,
    strategyHash: strategy!.strategyHash,
    symbols: ["BTCUSDT"],
    save: true,
    asyncJob: true,
  });
  expect(typeof firstRequest.idempotencyKey).toBe("string");
  await expect(page.getByTestId("backtest-run-status")).toContainText("실행 시도 1");
  const pendingState = await page.evaluate(() => JSON.parse(sessionStorage.getItem("rextora.backtest.pendingJob") ?? "null"));
  expect(pendingState).toMatchObject({ version: 1, jobId, idempotencyKey: firstRequest.idempotencyKey });

  await page.reload();
  await expect(page.getByTestId("backtest-strategy-context")).toContainText(name);
  await expect.poll(() => posts.length).toBe(2);
  expect(posts[1]).toEqual(firstRequest);
  await expect(page.getByTestId("backtest-run-status")).toContainText("실행 시도 1");
  expect(await page.evaluate(() => sessionStorage.getItem("rextora.backtest.pendingJob"))).toBeTruthy();
});

test("Backtest cancellation stays pending until the owner-scoped job reports cancelled", async ({ page }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const name = "[E2E] durable Backtest cancellation fixture";
  const definition = defaultDefinition({ strategyId: "pending", strategyName: name, timeframe: "15m" });
  const created = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name, strategyType: "condition_builder", timeframe: "15m", definition },
    headers: { Origin: origin },
  });
  expect(created.ok()).toBe(true);
  const strategy = (await created.json() as { data?: { id?: string; strategyHash?: string } }).data;
  expect(strategy?.id).toBeTruthy();

  const jobId = "btx_e2ecancel_abcdef123456";
  let status: "running" | "cancelled" = "running";
  let cancelRequests = 0;
  await page.route("**/api/rextora/backtest/run**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "POST") {
      await route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, data: { id: jobId, status: "running", created: true, statusUrl: `/api/rextora/backtest/run?jobId=${jobId}` } }),
      });
      return;
    }
    if (url.searchParams.has("jobId")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, data: { id: jobId, status, attemptCount: 1, savedRunId: null, errorCode: status === "cancelled" ? "CANCELLED_BY_OWNER" : null } }),
      });
      return;
    }
    if (url.searchParams.has("dataRange")) {
      const now = Date.now();
      const fromOpenTime = now - 90 * 86_400_000;
      const toOpenTime = now - 15 * 60_000;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: {
        fromDate: new Date(fromOpenTime).toISOString().slice(0, 10),
        toDate: new Date(toOpenTime).toISOString().slice(0, 10),
        fromOpenTime, toOpenTime, symbol: "BTCUSDT", timeframe: "15m",
      } }) });
      return;
    }
    if (url.searchParams.has("strategyId")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data: [] }) });
      return;
    }
    await route.continue();
  });
  await page.route("**/api/rextora/backtest/jobs/*/cancel", async (route) => {
    cancelRequests += 1;
    status = "cancelled";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, data: { id: jobId, status, errorCode: "CANCELLED_BY_OWNER" } }),
    });
  });

  await page.goto(`/backtest?strategyId=${encodeURIComponent(strategy!.id!)}&symbol=BTCUSDT`);
  await expect(page.getByTestId("backtest-strategy-context")).toContainText(name);
  await ensureSetupDisclosureOpen(page);
  const endDate = new Date(Date.now() - 3 * 86_400_000);
  const startDate = new Date(endDate.getTime() - 6 * 86_400_000);
  await page.getByTestId("backtest-from").fill(startDate.toISOString().slice(0, 10));
  await page.getByTestId("backtest-to").fill(endDate.toISOString().slice(0, 10));
  await page.getByTestId("backtest-run").click();
  await expect(page.getByTestId("backtest-cancel")).toBeVisible();
  await expect(page.getByTestId("backtest-run-status")).toContainText("실행 시도 1");

  await page.getByTestId("backtest-cancel").click();
  await expect.poll(() => cancelRequests).toBe(1);
  await expect(page.getByTestId("backtest-run-status")).toContainText("백테스트가 취소되었습니다. 저장 결과는 생성되지 않았습니다.");
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("rextora.backtest.pendingJob"))).toBeNull();
});
