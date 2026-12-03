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
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { saveSearchTrial } from "../../src/lib/rextora/strategySearch/jobStore";
import { createEmptySearchPlan, saveSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { buildResearchResultsSummary, listSearchTrials } from "../../src/lib/rextora/strategySearch";
import { ENGINE_COST_MODEL_SAFE, GROUP_SAFE } from "../../src/lib/rextora/strategySearch/researchEvaluationIdentity";
import type { StrategySearchTrial } from "../../src/lib/rextora/strategySearch/types";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

test("cancelling an excluded-candidate follow-up plan creates no child and preserves parent evidence after reload", async ({ page }) => {
  test.setTimeout(90_000);
  expect(process.env.REXTORA_E2E_LOCAL_APPROVAL).toBe("1");
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  const origin = "http://127.0.0.1:3100";
  const searchRoot = path.join(dataRoot, "strategy-search");
  fs.mkdirSync(searchRoot, { recursive: true });
  const paperLedgerBefore = snapshotPaperOrderLedger(dataRoot);

  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const ownerUserId = ((await login.json()) as { data?: { user?: { userId?: string } } }).data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  // This explicitly labelled synthetic fixture exercises the review/cancellation
  // workflow only; its metrics are not real research evidence or a recommendation.
  const searchBody = operatorFormToCreateBody(createDefaultOperatorFormState());
  searchBody.searchName = "[격리 synthetic E2E fixture] 후보 제외 후 후속 계획 취소";
  searchBody.symbols = ["BTCUSDT"];
  searchBody.timeframe = "15m";
  searchBody.maxIterations = 1;
  const created = createStrategySearchJobApi(searchBody, {
    rootDir: searchRoot,
    ownerUserId,
    researchObjectiveKo: "격리 테스트 fixture: 제외 후보 후속 계획 취소 상태 전이를 검증합니다.",
  });
  const trial: StrategySearchTrial = {
    jobId: created.id,
    iteration: 0,
    candidateId: "fixture-cancel-candidate-1",
    params: { ema_fast: 20, ema_slow: 80, sl_atr_mult: 1.5, tp_atr_mult: 2.5 },
    paramsHash: "fixture-cancel-params-hash-1",
    generatorType: "random",
    parentCandidateIds: [],
    score: 1,
    passed: true,
    failureReasons: [],
    windowResults: [{
      windowId: "fixture-window-1",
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
  const sourcePlan = createEmptySearchPlan({
    searchName: "isolated follow-up cancellation fixture",
    depthProfile: "standard",
    qualificationProfile: "balanced",
    qualifiedTarget: 1,
    stopWhenQualifiedTarget: false,
    candidateBudget: 1,
    stageBatchSize: 1,
    maxRuntimeMs: null,
    spaces: [{ id: "fixture-review", labelKo: "격리 검증" }],
  });
  sourcePlan.uniqueEvaluatedCount = 1;
  sourcePlan.qualifiedHashes = [trial.paramsHash];
  saveSearchPlan(created.id, sourcePlan, { rootDir: searchRoot });
  markSearchJobCompleted(created.id, { rootDir: searchRoot });

  const candidateBefore = buildResearchResultsSummary(created.id, { rootDir: searchRoot }).top10[0];
  expect(candidateBefore).toBeTruthy();
  const candidateIdentityBefore = {
    candidateId: candidateBefore?.candidateId,
    iteration: candidateBefore?.iteration,
    paramsHash: candidateBefore?.paramsHash,
    netReturn: candidateBefore?.netReturn,
    maxDrawdown: candidateBefore?.maxDrawdown,
  };
  const trialsBefore = listSearchTrials(created.id, { rootDir: searchRoot });
  expect(trialsBefore).toHaveLength(1);
  const jobsResponseBefore = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(jobsResponseBefore.ok(), await jobsResponseBefore.text()).toBe(true);
  const jobIdsBefore = ((await jobsResponseBefore.json()) as { data?: Array<{ id?: string }> }).data
    ?.map((job) => job.id).filter((id): id is string => Boolean(id)).sort() ?? [];
  expect(jobIdsBefore).toContain(created.id);

  await page.goto(`/ai-desk?jobId=${encodeURIComponent(created.id)}`);
  const workspace = page.getByTestId("dashboard-agent-workspace");
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const sessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
  expect(sessionId).toBeTruthy();
  const seeded = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId,
      updatedAt: new Date(Date.now() + 1000).toISOString(),
      entityMemory: { ...emptyEntityMemory(), jobId: created.id, symbol: "BTCUSDT", timeframe: "15m" },
      workspace: { currentSearchJobId: created.id },
    },
  });
  expect(seeded.ok(), await seeded.text()).toBe(true);
  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");

  const reportQuestion = "이 격리 테스트 탐색의 저장 후보 근거와 검증 한계를 설명해 주세요.";
  await workspace.getByTestId("agent-input-textarea").fill(reportQuestion);
  const reportPromise = page.waitForResponse((response) => response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" && response.request().postDataJSON()?.query === reportQuestion);
  await workspace.getByTestId("agent-input-send").click();
  const reportResponse = await reportPromise;
  expect(reportResponse.ok(), await reportResponse.text()).toBe(true);
  const reportBody = await reportResponse.json() as {
    scope?: { jobId?: string | null };
    researchReport?: { candidates?: Array<{ rank?: number; reviewToken?: string }> };
  };
  expect(reportBody.scope?.jobId).toBe(created.id);
  expect(reportBody.researchReport?.candidates?.find((candidate) => candidate.rank === 1)?.reviewToken)
    .toMatch(/^cr1_[A-Za-z0-9_-]{43}$/);
  const reportTurn = workspace.locator('[data-testid="agent-message-turn"]')
    .filter({ hasText: reportQuestion }).last();
  await reportTurn.getByText("상세 연구 보고서 보기").click();
  const review = reportTurn.getByTestId("research-candidate-review-1");
  await review.getByRole("button", { name: "후보 1 내 검토에서 제외" }).click();
  await expect(review).toContainText("사용자가 검토에서 제외");

  const dispositionPath = `${origin}/api/rextora/strategy-search/${encodeURIComponent(created.id)}/candidate-review`;
  const excluded = await page.request.get(dispositionPath);
  expect(excluded.ok(), await excluded.text()).toBe(true);
  expect((await excluded.json()).data.dispositions).toMatchObject([
    { rank: 1, disposition: "excluded_from_review" },
  ]);

  const changedConstraints = "앞의 탐색에서 제외한 후보를 검토 대상에서 빼고, 같은 목적의 후속 탐색 작업을 새로 만들어 승인 대기 계획을 준비해 주세요. 이번에는 BTCUSDT 15분봉, 최대 낙폭 8% 이하, 최소 거래 수 20회 이상, 후보 1개, 최대 1회 실험, 최대 실행 시간 1분으로 제한해 주세요. 계획만 준비하고 아직 실행하지 마세요.";
  await workspace.getByTestId("agent-input-textarea").fill(changedConstraints);
  const planPromise = page.waitForResponse((response) => response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" && response.request().postDataJSON()?.query === changedConstraints);
  await workspace.getByTestId("agent-input-send").click();
  const planResponse = await planPromise;
  expect(planResponse.ok(), await planResponse.text()).toBe(true);
  const planResult = await planResponse.json() as {
    conversationRoute?: { requiresApproval?: boolean; requestedWriteTools?: string[] };
    plan?: { validationOk?: boolean; typedCommand?: { commandType?: string } };
    executionResult?: unknown;
  };
  expect(planResult.conversationRoute).toMatchObject({
    requiresApproval: true,
    requestedWriteTools: ["search.create", "search.start"],
  });
  expect(planResult.plan?.validationOk).toBe(true);
  expect(planResult.plan?.typedCommand?.commandType).toBe("create_strategy_search_job");
  expect(planResult.executionResult).toBeUndefined();
  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  await expect(approval.getByTestId("agent-approval-plan-fields")).toContainText("최대 낙폭 8%");
  await expect(approval.getByTestId("agent-approval-plan-fields")).toContainText("최소 거래 20회");

  const pendingSessionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`,
  );
  expect(pendingSessionResponse.ok(), await pendingSessionResponse.text()).toBe(true);
  const pendingSession = await pendingSessionResponse.json() as {
    session?: { sessionId?: string; pendingApproval?: { actionId?: string; parameters?: { planId?: string } } | null };
  };
  const persistedSessionId = pendingSession.session?.sessionId;
  expect(persistedSessionId).toBeTruthy();
  const pendingApproval = pendingSession.session?.pendingApproval;
  expect(pendingApproval?.actionId).toBeTruthy();
  expect(pendingApproval?.parameters?.planId).toBeTruthy();

  const cancelPromise = page.waitForResponse((response) => response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" && response.request().postDataJSON()?.query === "취소");
  await approval.getByTestId("agent-approval-cancel").click();
  const cancelResponse = await cancelPromise;
  expect(cancelResponse.ok(), await cancelResponse.text()).toBe(true);
  await expect(workspace.getByTestId("agent-approval-center-empty")).toBeVisible();
  await expect.poll(async () => {
    const response = await page.request.get(
      `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`,
    );
    if (!response.ok()) return false;
    const body = await response.json() as {
      session?: { taskQueueSummary?: { pendingCommandCount?: number }; pendingApproval?: unknown; entityMemory?: { pendingProposedAction?: unknown } };
    };
    return body.session?.taskQueueSummary?.pendingCommandCount === 0 &&
      body.session?.pendingApproval == null && body.session?.entityMemory?.pendingProposedAction == null;
  }, { timeout: 10_000, intervals: [200, 500, 1000] }).toBe(true);

  const planLedgerPath = path.join(dataRoot, "agent-plans-v2", `${persistedSessionId}.json`);
  const planLedger = JSON.parse(fs.readFileSync(planLedgerPath, "utf8")) as {
    plans?: Array<{ planId?: string; status?: string; parameters?: { typedCommandId?: string } }>;
  };
  const cancelledPlan = planLedger.plans?.find((plan) => plan.planId === pendingApproval?.parameters?.planId);
  expect(cancelledPlan?.status).toBe("cancelled");
  const taskLedgerPath = path.join(dataRoot, "agent-tasks", `${persistedSessionId}.json`);
  const taskLedger = JSON.parse(fs.readFileSync(taskLedgerPath, "utf8")) as {
    tasks?: Array<{ planId?: string; state?: string; steps?: Array<{ status?: string }> }>;
  };
  const cancelledTask = taskLedger.tasks?.find((task) => task.planId === cancelledPlan?.planId);
  expect(cancelledTask?.state).toBe("cancelled");
  expect(cancelledTask?.steps?.every((step) => step.status === "cancelled")).toBe(true);

  const afterCancelJobsResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(afterCancelJobsResponse.ok(), await afterCancelJobsResponse.text()).toBe(true);
  const jobIdsAfterCancel = ((await afterCancelJobsResponse.json()) as { data?: Array<{ id?: string }> }).data
    ?.map((job) => job.id).filter((id): id is string => Boolean(id)).sort() ?? [];
  expect(jobIdsAfterCancel).toEqual(jobIdsBefore);
  expect(listSearchTrials(created.id, { rootDir: searchRoot })).toEqual(trialsBefore);
  expect(buildResearchResultsSummary(created.id, { rootDir: searchRoot }).top10[0]).toMatchObject(candidateIdentityBefore);
  const dispositionAfterCancel = await page.request.get(dispositionPath);
  expect(dispositionAfterCancel.ok(), await dispositionAfterCancel.text()).toBe(true);
  expect((await dispositionAfterCancel.json()).data.dispositions).toMatchObject([
    { rank: 1, disposition: "excluded_from_review" },
  ]);

  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  await expect(workspace.getByTestId("agent-approval-center-empty")).toBeVisible();
  const reloadedSessionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`,
  );
  expect(reloadedSessionResponse.ok(), await reloadedSessionResponse.text()).toBe(true);
  const reloadedSession = await reloadedSessionResponse.json() as {
    session?: { taskQueueSummary?: { pendingCommandCount?: number }; pendingApproval?: unknown; entityMemory?: { pendingProposedAction?: unknown } };
  };
  expect(reloadedSession.session?.taskQueueSummary?.pendingCommandCount).toBe(0);
  expect(reloadedSession.session?.pendingApproval).toBeNull();
  expect(reloadedSession.session?.entityMemory?.pendingProposedAction).toBeNull();
  expect(listSearchTrials(created.id, { rootDir: searchRoot })).toEqual(trialsBefore);
  expect(buildResearchResultsSummary(created.id, { rootDir: searchRoot }).top10[0]).toMatchObject(candidateIdentityBefore);
  const finalDisposition = await page.request.get(dispositionPath);
  expect(finalDisposition.ok(), await finalDisposition.text()).toBe(true);
  expect((await finalDisposition.json()).data.dispositions).toMatchObject([
    { rank: 1, disposition: "excluded_from_review" },
  ]);
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperLedgerBefore);
});
