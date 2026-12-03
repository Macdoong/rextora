import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("a blocked AI spend budget links directly to untouched AI settings", async ({ page }) => {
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
        conclusionKo: "로컬 규칙으로 탐색 초안을 준비했습니다.",
        explanationKo: "외부 AI 추정 비용 한도를 확인하세요.",
        facts: [],
        interpretationKo: "",
        interpretationSource: "local",
        actions: [],
        safetyBlocked: false,
        respondedAt: "2026-10-19T00:00:00.000Z",
        providerMeta: {
          provider: "local",
          model: "v1_fallback",
          latencyMs: 0,
          errorKo: "외부 AI 요청 전에 월간 추정 사용 한도를 설정해야 합니다.",
          errorCategory: "provider_spend_budget_not_configured",
          spendBudgetEstimate: {
            requestMaximumUsd: 0.0185,
            monthUtc: "2026-10",
            configuredLimitUsd: null,
            monthlyEstimatedCommittedUsd: null,
            minimumLimitUsd: null,
          },
        },
        reasoningMeta: {
          reasoningId: "e2e-budget-blocked",
          fallbackUsed: true,
          provider: "local",
          model: "v1_fallback",
          validationOk: true,
          toolIds: [],
          verifiedFactRefs: [],
          requestHash: null,
        },
        conversationRoute: {
          mode: "PLAN_AND_APPROVE",
          topic: "research",
          confidence: 1,
          resolvedReference: null,
          needsWorkspaceFacts: false,
          requestedReadTools: [],
          requestedWriteTools: ["search.create"],
          requiresApproval: true,
          providerExpected: true,
          lifecycleInfluencedRouting: false,
          reason: "research planning",
        },
      }),
    });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/ai-desk`);
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await input.fill("BTCUSDT 15분봉 탐색 계획을 준비해 주세요.");
  await workspace.getByTestId("agent-input-send").click();

  const notice = workspace.getByTestId("agent-provider-fallback-notice");
  await expect(notice).toContainText("월간 추정 사용 한도를 설정해야 합니다");
  const estimate = notice.getByTestId("agent-provider-budget-estimate");
  await expect(estimate).toContainText("요청 비용 상한 추정액 $0.018500 USD");
  await expect(estimate).toContainText("실제 청구액이 아닙니다");
  await expect(estimate).not.toContainText("필요 최소 한도");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  const settingsLink = notice.getByTestId("agent-provider-budget-settings-link");
  await expect(settingsLink).toHaveAttribute("href", "/settings#ai");
  await settingsLink.click();

  await expect(page).toHaveURL(/\/settings#ai$/);
  await expect(page.getByTestId("settings-tab-ai")).toBeVisible();
  const aiSettings = page.getByTestId("ai-provider-settings");
  await expect(aiSettings).toBeVisible();
  await expect(aiSettings.getByTestId("ai-provider-owner-spend-cap")).toHaveValue("");
  expect(providerRequests).toEqual([]);
});
