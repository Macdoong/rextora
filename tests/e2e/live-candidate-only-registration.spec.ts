import { expect, test } from "@playwright/test";
import { CONTEXT_FALLBACK_PARAMS } from "../../src/lib/rextora/strategy/safeV44Params";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

test("candidate registration changes eligibility only and never activates Live", async ({ page }) => {
  test.setTimeout(90_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  expect(dataRoot).toBeTruthy();
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const identityResponse = await page.request.get(`${origin}/api/rextora/auth/me`);
  expect(identityResponse.ok()).toBe(true);
  const identityBody = await identityResponse.json() as {
    data?: { user?: { userId?: string } };
  };
  const ownerUserId = identityBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const strategyName = `[E2E] candidate-only ${Date.now()}`;
  const createResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "create",
      name: strategyName,
      strategyType: "safe_params",
      timeframe: "15m",
      params: CONTEXT_FALLBACK_PARAMS,
    },
    headers: { Origin: origin },
  });
  const createText = await createResponse.text();
  expect(createResponse.ok(), createText).toBe(true);
  const createBody = JSON.parse(createText) as {
    data?: {
      id?: string;
      ownerUserId?: string;
      strategyHash?: string;
      paramsHash?: string;
      liveEligible?: boolean;
      liveActive?: boolean;
    };
  };
  const candidate = createBody.data;
  expect(candidate?.id).toBeTruthy();
  expect(candidate?.ownerUserId).toBe(ownerUserId);
  expect(candidate?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  expect(candidate?.paramsHash).toMatch(/^[a-f0-9]{12}$/);
  expect(candidate).toMatchObject({ liveEligible: false, liveActive: false });

  const beforeListResponse = await page.request.get(`${origin}/api/rextora/strategies?includeTest=1`);
  expect(beforeListResponse.ok()).toBe(true);
  const beforeListBody = await beforeListResponse.json() as {
    data?: Array<{ id: string; liveActive?: boolean }>;
  };
  const activeTargetBefore = beforeListBody.data?.find((strategy) => strategy.liveActive)?.id ?? null;
  const orderLedgerBefore = snapshotPaperOrderLedger(dataRoot!);
  const forbiddenMutationRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/(?:live|bot\/start|orders)(?:\/|\?|$)/i.test(request.url())) {
      forbiddenMutationRequests.push(`${request.method()} ${request.url()}`);
    }
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/strategies?expert=1");
  await expect(page.getByTestId("strategy-builder")).toBeVisible();
  await page.getByTestId(`strategy-row-${candidate!.id}`).click();
  await page.getByTestId("strategy-step-chip-8").click();
  const registrationResponse = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/strategies") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.action === "mark_live_candidate",
  );
  await page.getByTestId("strategy-apply-live").click();
  const registered = await registrationResponse;
  const registeredText = await registered.text();
  expect(registered.status(), registeredText).toBe(200);

  const reloadedStrategyResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(candidate!.id!)}`,
  );
  expect(reloadedStrategyResponse.ok()).toBe(true);
  const reloadedStrategyBody = await reloadedStrategyResponse.json() as {
    data?: typeof candidate;
  };
  expect(reloadedStrategyBody.data).toMatchObject({
    id: candidate!.id,
    ownerUserId,
    strategyHash: candidate!.strategyHash,
    paramsHash: candidate!.paramsHash,
    liveEligible: true,
    liveActive: false,
  });

  const afterListResponse = await page.request.get(`${origin}/api/rextora/strategies?includeTest=1`);
  expect(afterListResponse.ok()).toBe(true);
  const afterListBody = await afterListResponse.json() as {
    data?: Array<{ id: string; liveActive?: boolean; liveEligible?: boolean }>;
  };
  expect(afterListBody.data?.find((strategy) => strategy.liveActive)?.id ?? null).toBe(activeTargetBefore);
  expect(afterListBody.data?.find((strategy) => strategy.id === candidate!.id)).toMatchObject({
    liveEligible: true,
    liveActive: false,
  });
  expect(snapshotPaperOrderLedger(dataRoot!)).toEqual(orderLedgerBefore);
  expect(forbiddenMutationRequests).toEqual([]);
});
