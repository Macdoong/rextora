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
import { saveSearchTrial } from "../../src/lib/rextora/strategySearch/jobStore";
import { createEmptySearchPlan, saveSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { buildResearchResultsSummary } from "../../src/lib/rextora/strategySearch/researchResultsSummary";
import { ENGINE_COST_MODEL_SAFE, GROUP_SAFE } from "../../src/lib/rextora/strategySearch/researchEvaluationIdentity";
import type { StrategySearchTrial } from "../../src/lib/rextora/strategySearch/types";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk candidate review disposition persists for its owner and is hidden from another user", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  const searchRoot = path.join(dataRoot, "strategy-search");
  fs.mkdirSync(searchRoot, { recursive: true });
  const origin = "http://127.0.0.1:3100";

  const ownerLogin = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(ownerLogin.ok(), await ownerLogin.text()).toBe(true);
  const ownerBody = await ownerLogin.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = ownerBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const searchBody = operatorFormToCreateBody(createDefaultOperatorFormState());
  searchBody.searchName = "[격리 E2E synthetic fixture] 후보 검토 제외 지속성";
  searchBody.symbols = ["BTCUSDT"];
  searchBody.timeframe = "15m";
  searchBody.maxIterations = 1;
  const created = createStrategySearchJobApi(searchBody, {
    rootDir: searchRoot,
    ownerUserId,
    researchObjectiveKo: "격리 브라우저에서 저장 후보의 사용자 검토 제외 상태를 확인합니다.",
  });
  const trial: StrategySearchTrial = {
    jobId: created.id,
    iteration: 0,
    candidateId: "browser-review-candidate-1",
    params: { ema_fast: 20, ema_slow: 80, sl_atr_mult: 1.5, tp_atr_mult: 2.5 },
    paramsHash: "browser-review-params-hash-1",
    generatorType: "random",
    parentCandidateIds: [],
    score: 1,
    passed: true,
    failureReasons: [],
    windowResults: [{
      windowId: "w1",
      symbol: "BTCUSDT",
      totalReturn: 0.12,
      mdd: -0.04,
      trades: 40,
      profitFactor: 1.4,
      winRate: 0.6,
    }],
    costStressResults: [{ passed: true, multiplier: 1.5 }],
    jitterResults: [{ passed: true, sample: 1 }],
    durationMs: 5,
    createdAt: new Date().toISOString(),
    engineCostModel: ENGINE_COST_MODEL_SAFE,
    rankingCompatibilityGroup: GROUP_SAFE,
    rankingEligible: true,
    promotionEligible: true,
  };
  markSearchJobRunning(created.id, { rootDir: searchRoot });
  saveSearchTrial(trial, { rootDir: searchRoot });
  const plan = createEmptySearchPlan({
    searchName: "isolated browser candidate review",
    depthProfile: "standard",
    qualificationProfile: "balanced",
    qualifiedTarget: 1,
    stopWhenQualifiedTarget: false,
    candidateBudget: 1,
    stageBatchSize: 1,
    maxRuntimeMs: null,
    spaces: [{ id: "browser-review", labelKo: "브라우저 검증" }],
  });
  plan.uniqueEvaluatedCount = 1;
  plan.qualifiedHashes = [trial.paramsHash];
  saveSearchPlan(created.id, plan, { rootDir: searchRoot });
  markSearchJobCompleted(created.id, { rootDir: searchRoot });
  const initialSearchCandidate = buildResearchResultsSummary(created.id, { rootDir: searchRoot }).top10[0];
  expect(initialSearchCandidate).toBeTruthy();

  await page.goto(`/ai-desk?jobId=${encodeURIComponent(created.id)}`);
  const workspace = page.getByTestId("dashboard-agent-workspace");
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await input.fill("이 탐색 결과와 후보 근거를 설명해줘");
  await workspace.getByTestId("agent-input-send").click();

  const turn = page.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn.getByTestId("agent-conversational-answer")).toBeVisible({ timeout: 30_000 });
  await turn.getByText("상세 연구 보고서 보기").click();
  const reviewAction = turn.getByTestId("research-candidate-review-1");
  const excludeButton = reviewAction.getByRole("button", { name: "후보 1 내 검토에서 제외" });
  await expect(excludeButton).toBeEnabled();
  await excludeButton.click();
  await expect(reviewAction).toContainText("사용자가 검토에서 제외");
  await expect(reviewAction).toContainText("Search 순위·추천 자격·저장 증거는 변경되지 않습니다.");

  const unchangedSearchCandidate = buildResearchResultsSummary(created.id, { rootDir: searchRoot }).top10[0];
  expect(unchangedSearchCandidate).toMatchObject({
    candidateId: initialSearchCandidate?.candidateId,
    iteration: initialSearchCandidate?.iteration,
    paramsHash: initialSearchCandidate?.paramsHash,
    netReturn: initialSearchCandidate?.netReturn,
    maxDrawdown: initialSearchCandidate?.maxDrawdown,
  });

  await input.fill("이 탐색 결과와 후보 근거를 다시 설명해줘");
  await workspace.getByTestId("agent-input-send").click();
  const refreshedTurn = page.locator('[data-testid="agent-message-turn"]').last();
  await expect(refreshedTurn.getByTestId("agent-conversational-answer")).toBeVisible({ timeout: 30_000 });
  await refreshedTurn.getByText("상세 연구 보고서 보기").click();
  await expect(refreshedTurn).toContainText("사용자가 내 검토에서 제외");

  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const reloadedTurn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(reloadedTurn.getByTestId("agent-conversational-answer")).toBeVisible({ timeout: 30_000 });
  await reloadedTurn.getByText("상세 연구 보고서 보기").click();
  const reloadedReviewAction = reloadedTurn.getByTestId("research-candidate-review-1");
  await expect(reloadedReviewAction.getByRole("button", { name: "후보 1 검토 제외 취소" })).toBeEnabled();

  const ownerReload = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(created.id)}/candidate-review`);
  expect(ownerReload.ok(), await ownerReload.text()).toBe(true);
  expect((await ownerReload.json()).data.dispositions).toMatchObject([
    { rank: 1, disposition: "excluded_from_review" },
  ]);

  const secondUsername = `candidate_review_${Date.now()}`;
  const secondPassword = "e2e-review-owner-pass-8k5p";
  const createSecondUser = await page.request.post(`${origin}/api/rextora/admin/users`, {
    data: { username: secondUsername, displayName: "격리 검토 사용자", role: "operator", password: secondPassword },
    headers: { Origin: origin },
  });
  expect(createSecondUser.ok(), await createSecondUser.text()).toBe(true);
  const secondLogin = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: secondUsername, password: secondPassword },
    headers: { Origin: origin },
  });
  expect(secondLogin.ok(), await secondLogin.text()).toBe(true);
  const hidden = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(created.id)}/candidate-review`);
  expect(hidden.status()).toBe(404);

  const ownerRelogin = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(ownerRelogin.ok(), await ownerRelogin.text()).toBe(true);
  const reloadedOwnerState = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(created.id)}/candidate-review`);
  expect(reloadedOwnerState.ok(), await reloadedOwnerState.text()).toBe(true);
  expect((await reloadedOwnerState.json()).data.dispositions).toMatchObject([
    { rank: 1, disposition: "excluded_from_review" },
  ]);

  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const undoTurn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(undoTurn.getByTestId("agent-conversational-answer")).toBeVisible({ timeout: 30_000 });
  await undoTurn.getByText("상세 연구 보고서 보기").click();
  const undoReviewAction = undoTurn.getByTestId("research-candidate-review-1");
  const undoButton = undoReviewAction.getByRole("button", { name: "후보 1 검토 제외 취소" });
  await expect(undoButton).toHaveAttribute("aria-pressed", "true");
  await undoButton.click();
  const excludeAgainButton = undoReviewAction.getByRole("button", { name: "후보 1 내 검토에서 제외" });
  await expect(excludeAgainButton).toHaveAttribute("aria-pressed", "false");
  await expect(undoReviewAction).not.toContainText("사용자가 검토에서 제외");

  const cleared = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(created.id)}/candidate-review`);
  expect(cleared.ok(), await cleared.text()).toBe(true);
  expect((await cleared.json()).data.dispositions).toEqual([]);
  const afterUndoCandidate = buildResearchResultsSummary(created.id, { rootDir: searchRoot }).top10[0];
  expect(afterUndoCandidate).toMatchObject({
    candidateId: initialSearchCandidate?.candidateId,
    iteration: initialSearchCandidate?.iteration,
    paramsHash: initialSearchCandidate?.paramsHash,
    netReturn: initialSearchCandidate?.netReturn,
    maxDrawdown: initialSearchCandidate?.maxDrawdown,
  });

  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const finalTurn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(finalTurn.getByTestId("agent-conversational-answer")).toBeVisible({ timeout: 30_000 });
  await finalTurn.getByText("상세 연구 보고서 보기").click();
  const finalReviewAction = finalTurn.getByTestId("research-candidate-review-1");
  const finalExcludeButton = finalReviewAction.getByRole("button", { name: "후보 1 내 검토에서 제외" });
  await expect(finalExcludeButton).toHaveAttribute("aria-pressed", "false");
  const finalOwnerState = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(created.id)}/candidate-review`);
  expect(finalOwnerState.ok(), await finalOwnerState.text()).toBe(true);
  expect((await finalOwnerState.json()).data.dispositions).toEqual([]);
});

