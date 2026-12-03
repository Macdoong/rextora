import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("successful AI Desk provider response shows its reserved estimate and research cap", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  const providerRequests: string[] = [];
  page.on("request", (request) => {
    if (/api\.openai\.com|generativelanguage\.googleapis\.com/.test(request.url())) {
      providerRequests.push(request.url());
    }
  });

  await page.route("**/api/rextora/agent", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        intentType: "prepare_search_plan",
        conclusionKo: "테스트 응답입니다. 탐색은 생성되거나 실행되지 않았습니다.",
        explanationKo: "Provider 비용 안내 렌더링만 확인합니다.",
        facts: [],
        interpretationKo: "",
        interpretationSource: "llm",
        actions: [],
        safetyBlocked: false,
        respondedAt: "2026-10-23T00:00:00.000Z",
        providerMeta: {
          provider: "openai",
          model: "gpt-5-mini",
          latencyMs: 1200,
          spendBudgetEstimate: {
            requestMaximumUsd: 0.0045,
            monthUtc: "2026-10",
            configuredLimitUsd: 1,
            monthlyEstimatedCommittedUsd: 0.01,
            minimumLimitUsd: 0.0145,
            researchRunLimitUsd: 0.5,
            researchRunCommittedUsd: 0.02,
            researchRunMinimumLimitUsd: 0.0245,
          },
        },
        reasoningMeta: {
          reasoningId: "e2e-provider-estimate-only",
          fallbackUsed: false,
          provider: "openai",
          model: "gpt-5-mini",
          validationOk: true,
          toolIds: [],
          verifiedFactRefs: [],
          requestHash: null,
        },
        conversationRoute: { mode: "READ_AND_ANSWER", providerExpected: true },
      }),
    });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/ai-desk`);
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await input.fill("테스트용 비용 안내를 보여 주세요.");
  await workspace.getByTestId("agent-input-send").click();

  const turn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn.getByTestId("agent-conversational-answer")).toContainText(
    "탐색은 생성되거나 실행되지 않았습니다",
  );
  await expect(turn.getByTestId("agent-provider-fallback-notice")).toHaveCount(0);
  const estimate = turn.getByTestId("agent-provider-budget-estimate");
  await expect(estimate).toContainText("사전 예약 상한 추정액 $0.004500 USD");
  await expect(estimate).toContainText("월간 한도 $1.000000 USD");
  await expect(estimate).toContainText("연구 계획의 AI 요청 한도 $0.500000 USD");
  await expect(estimate).toContainText("실제 청구액이 아닙니다");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(providerRequests).toEqual([]);
});

test("unknown plan-spend evidence is not presented as zero in the customer conversation", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  const providerRequests: string[] = [];
  page.on("request", (request) => {
    if (/api\.openai\.com|generativelanguage\.googleapis\.com/.test(request.url())) {
      providerRequests.push(request.url());
    }
  });
  await page.route("**/api/rextora/agent", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        intentType: "prepare_search_plan",
        conclusionKo: "테스트 응답입니다. 연구는 생성되거나 실행되지 않았습니다.",
        explanationKo: "누락된 비용 증거 표기만 확인합니다.",
        facts: [],
        interpretationKo: "",
        interpretationSource: "llm",
        actions: [],
        safetyBlocked: false,
        respondedAt: "2026-11-09T00:00:00.000Z",
        providerMeta: {
          provider: "openai",
          model: "gpt-5-mini",
          latencyMs: 1200,
          spendBudgetEstimate: {
            requestMaximumUsd: 0.0045,
            monthUtc: "2026-11",
            configuredLimitUsd: 1,
            monthlyEstimatedCommittedUsd: 0.01,
            minimumLimitUsd: 0.0145,
            researchRunLimitUsd: 0.5,
            researchRunCommittedUsd: null,
            researchRunMinimumLimitUsd: null,
          },
        },
        reasoningMeta: {
          reasoningId: "e2e-provider-unknown-run-spend",
          fallbackUsed: false,
          provider: "openai",
          model: "gpt-5-mini",
          validationOk: true,
          toolIds: [],
          verifiedFactRefs: [],
          requestHash: null,
        },
        conversationRoute: { mode: "READ_AND_ANSWER", providerExpected: true },
      }),
    });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/ai-desk`);
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await input.fill("누락된 계획 비용 증거를 보여 주세요.");
  await workspace.getByTestId("agent-input-send").click();

  const turn = workspace.locator('[data-testid="agent-message-turn"]').last();
  const estimate = turn.getByTestId("agent-provider-budget-estimate");
  await expect(estimate).toContainText("요청 전 계획 누적액 확인 불가");
  await expect(estimate).not.toContainText("$0.000000 USD");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(providerRequests).toEqual([]);
});
