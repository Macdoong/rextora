import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  createStrategySearchJobApi,
  markSearchJobCompleted,
  markSearchJobRunning,
} from "../../src/lib/rextora/strategySearch";
import {
  associateProviderUsageWithPlan,
  associateProviderUsageWithResearchJob,
  recordProviderUsage,
} from "../../src/lib/rextora/agent/v2/providers/providerUsageLedger";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk research report attributes isolated provider-usage evidence as an estimate", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  const searchRoot = path.join(dataRoot, "strategy-search");
  fs.mkdirSync(searchRoot, { recursive: true });

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginHeaders = login.headers();
  if (!loginHeaders["content-type"]?.includes("application/json")) {
    throw new Error(
      `Unexpected auth response: status=${login.status()} url=${login.url()} ` +
      `location=${loginHeaders.location ?? "none"} content-type=${loginHeaders["content-type"] ?? "missing"}`,
    );
  }
  const loginBody = (await login.json()) as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const objective = "[테스트 전용] 실제 청구 내역이 아닌 격리된 AI 사용량 표시를 확인합니다.";
  const searchBody = operatorFormToCreateBody(createDefaultOperatorFormState());
  searchBody.symbols = ["BTCUSDT"];
  searchBody.timeframe = "15m";
  const job = createStrategySearchJobApi(searchBody, {
    rootDir: searchRoot,
    ownerUserId,
    researchObjectiveKo: objective,
  });
  markSearchJobRunning(job.id, { rootDir: searchRoot });
  markSearchJobCompleted(job.id, { rootDir: searchRoot });

  const sessionId = "e2e_provider_usage_session_0001";
  const reasoningRequestId = "e2e_provider_usage_request_0001";
  const planId = "e2e_provider_usage_plan_0001";
  expect(recordProviderUsage({
    ownerUserId: ownerUserId!,
    reasoningRequestId,
    turnId: "e2e_provider_usage_turn_0001",
    sessionId,
    provider: "openai",
    model: "gpt-5-mini",
    inputTokens: 1_000,
    outputTokens: 500,
    totalTokens: 1_500,
  })).toBe(true);
  expect(associateProviderUsageWithPlan({
    ownerUserId: ownerUserId!, sessionId, reasoningRequestId, planId,
  })).toBe("linked");
  expect(associateProviderUsageWithResearchJob({
    ownerUserId: ownerUserId!, sessionId, planId, jobId: job.id,
  })).toBe("linked");

  await page.goto(`/dashboard?jobId=${encodeURIComponent(job.id)}`);
  await page.getByTestId("global-agent-fab").click();
  const drawer = page.getByTestId("global-agent-drawer");
  const input = drawer.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();

  let responsePayload: unknown = null;
  page.on("response", async (response) => {
    if (response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST") {
      try {
        responsePayload = await response.json();
      } catch {
        responsePayload = null;
      }
    }
  });
  await input.fill("이 탐색 결과가 무엇인지 근거와 한계를 설명해줘");
  await drawer.getByTestId("agent-input-send").click();

  const turn = page.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn.getByTestId("agent-conversational-answer")).toBeVisible({ timeout: 30_000 });
  const reportSummary = turn.getByTestId("agent-research-report-summary");
  await expect(reportSummary).toBeVisible();
  await turn.getByText("상세 연구 보고서 보기").click();
  const usage = turn.getByTestId("agent-research-report-provider-usage");
  await expect(usage).toContainText("연결된 요청 1회 · 입력 1,000 토큰 · 출력 500 토큰");
  await expect(usage).toContainText("표준 요금 기준 추정액 $0.001250 USD");
  await expect(usage).toContainText("실제 청구액은 공급자 청구 내역에서 확인해야 합니다.");
  await expect(usage).not.toContainText("실제 비용");
  await turn.getByTestId("agent-evidence-toggle").click();
  await expect(turn.getByTestId("agent-evidence-section")).toContainText(objective);

  const serializedResponse = JSON.stringify(responsePayload);
  expect(serializedResponse).toContain('"attributionStatus":"linked"');
  expect(serializedResponse).toContain('"requestCount":1');
  expect(serializedResponse).toContain('"estimatedCostUsd":0.00125');
  expect(serializedResponse).toContain('"actualCostUsd":null');
  expect(serializedResponse).not.toContain(reasoningRequestId);
  expect(serializedResponse).not.toContain(ownerUserId);
});
