import { expect, test } from "@playwright/test";
import {
  createDefaultOperatorFormState,
} from "../../components/rextora/strategySearch/formDefaults";
import { operatorFormSessionKey } from "../../components/rextora/strategySearch/operatorFormSession";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("walk-forward launch persists the protocol before its coordinator request", async ({ page }) => {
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
  const me = await page.request.get(`${origin}/api/rextora/auth/me`);
  expect(me.ok()).toBe(true);
  const {data:{user}} = await me.json();

  const form = createDefaultOperatorFormState();
  form.periodPreset = "custom";
  form.availableFromDate = "2025-01-01";
  form.availableToDate = "2025-01-31";
  form.heldOutValidationEnabled = false;
  form.walkForwardEnabled = true;
  form.heldOutFromDate = "2025-02-01";
  form.heldOutToDate = "2025-02-07";
  form.heldOutSecondFromDate = "2025-02-08";
  form.heldOutSecondToDate = "2025-02-14";
  form.candidateBudgetOverride = "1";
  form.maxExperimentsOverride = "1";
  form.durationPreset = "custom";
  form.maxRuntimeMinutesOverride = "1";
  form.searchName = "[격리 브라우저] 워크포워드 런치 순서";

  await page.addInitScript(
    ({ key, storedForm }) => {
      sessionStorage.setItem(key, JSON.stringify({
        schemaVersion: 1,
        updatedAt: "2025-03-01T00:00:00.000Z",
        form: storedForm,
      }));
    },
    { key: operatorFormSessionKey(user.userId), storedForm: form },
  );

  const writes: Array<{ method: string; url: string; body: Record<string, any> }> = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      url.pathname.startsWith("/api/rextora/strategy-search") &&
      ["POST", "PUT"].includes(request.method())
    ) {
      writes.push({
        method: request.method(),
        url: request.url(),
        body: (request.postDataJSON() as Record<string, any> | null) ?? {},
      });
    }
  });

  await page.route("**/api/rextora/strategy-search/*/walk-forward", async (route) => {
    const method = route.request().method();
    if (method === "PUT") {
      await route.continue();
      return;
    }
    if (method === "POST") {
      const body = route.request().postDataJSON() as { protocolId: string };
      await route.fulfill({ status: 202, contentType: "application/json", body: JSON.stringify({ ok: true, data: { protocolId: body.protocolId, alreadyRunning: false, state: { status: "queued" } } }) });
      return;
    }
    await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ ok: false, code: "NOT_FOUND" }) });
  });
  await page.route("**/api/rextora/strategy-search/*/start", async (route) => {
    await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ ok: false, code: "UNEXPECTED_LEGACY_START" }) });
  });

  await page.goto("/strategy-search");
  await expect(page.getByTestId("strategy-search-create")).toBeVisible();
  for (let index = 0; index < 3; index += 1) await page.getByTestId("ss-guided-next").click();
  await expect(page.getByTestId("ss-walk-forward-enabled")).toBeChecked();
  await expect(page.getByTestId("ss-heldout-second-from")).toHaveValue("2025-02-08");
  await page.getByTestId("ss-guided-next").click();
  await expect(page.getByTestId("ss-guided-final-review")).toContainText("확장 학습 2회");
  const submit = page.getByTestId("ss-create-submit");
  await expect(submit).toBeEnabled();
  const createResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/rextora/strategy-search" && response.request().method() === "POST";
  });
  await submit.click();

  await expect(page.getByText("탐색과 워크포워드 검증을 시작했습니다.")).toBeVisible({ timeout: 20_000 });
  const createResponse = await createResponsePromise;
  const createBody = await createResponse.json() as { data?: { id?: string; status?: string } };
  expect(createResponse.status()).toBe(201);
  const createdJobId = createBody.data?.id;
  expect(createdJobId).toBeTruthy();
  expect(createBody.data?.status).toBe("queued");
  const createPayload = writes[0]?.body;
  expect(createPayload).toBeTruthy();
  expect(createPayload?.heldOutValidationWindow).toEqual({
    fromOpenTime: Date.parse("2025-02-01T00:00:00.000Z"),
    toOpenTime: Date.parse("2025-02-07T23:45:00.000Z"),
  });
  expect(createPayload?.heldOutValidationWindows).toBeUndefined();
  expect(createPayload?.operatorPlan?.candidateBudget).toBe(1);
  expect(createPayload?.operatorPlan?.maxExperiments).toBe(1);
  expect(writes.map((write) => write.method)).toEqual(["POST", "PUT", "POST"]);
  const protocolRequest = writes[1]!.body;
  expect(protocolRequest.rankingCompatibilityGroup).toBe("safe_execution_price_v1");
  expect(protocolRequest.folds).toEqual([
    {
      id: "fold-1",
      training: {
        fromOpenTime: Date.parse("2025-01-01T00:00:00.000Z"),
        toOpenTime: Date.parse("2025-01-31T23:45:00.000Z"),
      },
      test: {
        fromOpenTime: Date.parse("2025-02-01T00:00:00.000Z"),
        toOpenTime: Date.parse("2025-02-07T23:45:00.000Z"),
      },
    },
    {
      id: "fold-2",
      training: {
        fromOpenTime: Date.parse("2025-01-01T00:00:00.000Z"),
        toOpenTime: Date.parse("2025-02-07T23:45:00.000Z"),
      },
      test: {
        fromOpenTime: Date.parse("2025-02-08T00:00:00.000Z"),
        toOpenTime: Date.parse("2025-02-14T23:45:00.000Z"),
      },
    },
  ]);
  const startRequest = writes[2]?.body;
  expect(typeof startRequest?.protocolId).toBe("string");
  expect(startRequest?.protocolId).toMatch(/^walk_forward_[a-f0-9]{20}$/);

  const persistedResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(createdJobId!)}/walk-forward`);
  expect(persistedResponse.ok(), await persistedResponse.text()).toBe(true);
  const persisted = await persistedResponse.json() as {
    data?: { protocol?: { protocolId?: string; folds?: unknown[]; recommendationEligible?: boolean }; state?: unknown };
  };
  expect(persisted.data?.protocol?.protocolId).toBe(startRequest?.protocolId);
  expect(persisted.data?.protocol?.folds).toHaveLength(2);
  expect(persisted.data?.protocol?.recommendationEligible).toBe(false);
  expect(persisted.data?.state).toBeNull();
  const queuedResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(createdJobId!)}`);
  const queued = await queuedResponse.json() as { data?: { status?: string; startedAt?: string | null } };
  expect(queued.data?.status).toBe("queued");
  expect(queued.data?.startedAt).toBeNull();
});
