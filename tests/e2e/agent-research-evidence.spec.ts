import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  createStrategySearchJobApi,
  markSearchJobCompleted,
  markSearchJobRunning,
} from "../../src/lib/rextora/strategySearch";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("Agent evidence disclosure shows a persisted isolated research objective and validation limits", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  const searchRoot = path.join(dataRoot, "strategy-search");
  fs.mkdirSync(searchRoot, { recursive: true });
  const objective = "[테스트 전용] 낮은 낙폭을 우선하는 BTC 15분봉 전략을 연구합니다.";

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = (await login.json()) as {
    data?: { user?: { userId?: string } };
  };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const searchBody = operatorFormToCreateBody(createDefaultOperatorFormState());
  searchBody.symbols = ["BTCUSDT"];
  searchBody.timeframe = "15m";
  const job = createStrategySearchJobApi(
    searchBody,
    {
      rootDir: searchRoot,
      ownerUserId,
      researchObjectiveKo: objective,
    },
  );
  markSearchJobRunning(job.id, { rootDir: searchRoot });
  markSearchJobCompleted(job.id, { rootDir: searchRoot });

  const persistedJobsResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  const persistedJobsResponseText = await persistedJobsResponse.text();
  expect(persistedJobsResponse.ok(), persistedJobsResponseText).toBe(true);
  expect(persistedJobsResponseText).toContain(job.id);
  const persistedJobResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(job.id)}`);
  const persistedJobResponseText = await persistedJobResponse.text();
  expect(persistedJobResponse.status(), persistedJobResponseText).toBe(200);
  const persistedJobBody = (await persistedJobResponse.json()) as {
    data?: { id?: string; ownerUserId?: string };
  };
  expect(persistedJobBody.data?.id).toBe(job.id);
  expect(persistedJobBody.data?.ownerUserId).toBe(ownerUserId);

  await page.goto(`/dashboard?jobId=${encodeURIComponent(job.id)}`);
  await page.getByRole("button", { name: "AI 트레이딩 직원", exact: true }).click();
  const drawer = page.getByTestId("global-agent-drawer");
  const input = drawer.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  let agentResponsePayload: unknown = null;
  page.on("response", async (response) => {
    if (response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST") {
      try {
        agentResponsePayload = await response.json();
      } catch {
        agentResponsePayload = null;
      }
    }
  });
  await input.fill("이 탐색 결과가 무엇인지 근거와 한계를 설명해줘");
  await drawer.getByTestId("agent-input-send").click();

  const turn = page.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn.getByTestId("agent-conversational-answer")).toBeVisible({ timeout: 30_000 });
  const reportSummary = turn.getByTestId("agent-research-report-summary");
  await expect(reportSummary).toContainText("후보 검토");
  await expect(reportSummary).toContainText("사용자 검토 후보 0개");
  await expect(reportSummary).toContainText("순차 다중검정 보정은 적용되지 않았습니다");
  await turn.getByText("상세 연구 보고서 보기").click();
  const reportReviewPolicy = turn.getByTestId("agent-research-candidate-review-policy");
  await expect(reportReviewPolicy).toContainText("사용자 검토 정책 · candidate-review-v1");
  await expect(reportReviewPolicy).toContainText("모든 필수 검증 근거를 충족한 사용자 검토 후보가 없습니다");
  await expect(reportReviewPolicy).toContainText("모의매매 승인");
  await expect(reportReviewPolicy).toContainText("Live 승인 또는 거래 권한이 아닙니다");
  const settingProvenance = turn.getByTestId("agent-research-report-setting-provenance");
  await expect(settingProvenance).toBeVisible();
  await expect(settingProvenance).toContainText("사용자 요구사항과 설정 출처");
  await expect(settingProvenance).toContainText("기타 설정은 저장되어 있지만, 사용자 지정인지 기본값인지 출처가 기록되지 않았습니다.");
  await expect(settingProvenance).not.toContainText("확인된 기본 설정");
  await turn.getByTestId("agent-evidence-toggle").click();
  const evidence = turn.getByTestId("agent-evidence-section");
  expect(JSON.stringify(agentResponsePayload)).toContain("실험 퍼널");
  await expect(evidence).toContainText("목표 기록");
  await expect(evidence).toContainText(objective);
  await expect(evidence).toContainText("실험 퍼널");
  await expect(evidence).toContainText(
    "평가 0개 · 저장 실험 기록 0개 · 탐색 내부 게이트 통과 0개 · 파라미터 연결 확인 불가 0개 · 평가 구간 결과 확인 불가 0개 · 내부 게이트 통과 대표 0개 · 통과하지 못한 기록 0개 · 원인 분류 불가 0개",
  );
  await expect(evidence).toContainText("미사용 표본과 워크포워드 검증은 확인되지 않았습니다");
  await expect(evidence).not.toContainText(job.id);
});
