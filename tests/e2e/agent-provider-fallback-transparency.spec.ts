import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk labels a provider-expected local fallback before approval", async ({ page }) => {
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);

  await page.route("**/api/rextora/agent", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        intentType: "prepare_search_plan",
        conclusionKo: "탐색 초안을 준비했습니다.",
        explanationKo: "승인 전에 실행 범위를 확인하세요.",
        facts: [],
        interpretationKo: "",
        interpretationSource: "local",
        actions: [],
        safetyBlocked: false,
        respondedAt: "2026-10-18T00:00:00.000Z",
        providerMeta: {
          provider: "openai",
          model: "gpt-5-mini",
          latencyMs: 50_000,
          errorKo: "AI 제공자 요청 시간 초과",
          errorCategory: "provider_timeout",
          httpStatus: 504,
        },
        reasoningMeta: {
          reasoningId: "e2e-provider-fallback",
          fallbackUsed: true,
          provider: "local",
          model: "v1_fallback",
          validationOk: true,
          toolIds: ["search.create", "search.start"],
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

  await page.goto(`${origin}/ai-desk`);
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await input.fill("BTCUSDT 15분봉 탐색 계획을 준비해 주세요.");
  await workspace.getByTestId("agent-input-send").click();

  const turn = workspace.locator('[data-testid="agent-message-turn"]').last();
  const notice = turn.getByTestId("agent-provider-fallback-notice");
  await expect(notice).toBeVisible();
  await expect(notice).toContainText("외부 AI 응답을 받지 못했습니다");
  await expect(notice).toContainText("외부 모델이 작성한 응답이 아닌 로컬 처리 결과");
  await expect(notice).toContainText("실제 연구 실행이나 검증된 성과를 뜻하지 않습니다");
  await expect(notice).toContainText("AI 제공자 요청 시간 초과");
  await expect(workspace.getByTestId("agent-execution-result")).toHaveCount(0);
});
