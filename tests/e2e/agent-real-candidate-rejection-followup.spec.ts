import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { getJobExecutionProfile } from "../../src/lib/rextora/strategySearch/jobExecutionProfile";
import { getSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { buildResearchResultsSummary, listSearchTrials } from "../../src/lib/rextora/strategySearch";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

test("real candidate rejection stays evidence-only through an approved changed-constraint follow-up", async ({ page }) => {
  test.setTimeout(300_000);
  expect(process.env.REXTORA_E2E_LOCAL_APPROVAL).toBe("1");
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  const origin = "http://127.0.0.1:3100";
  const searchRoot = path.join(dataRoot, "strategy-search");
  const paperOrdersBefore = snapshotPaperOrderLedger(dataRoot);
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const ownerUserId = ((await login.json()) as { data?: { user?: { userId?: string } } }).data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const form = createDefaultOperatorFormState();
  const endDate = new Date();
  endDate.setUTCDate(endDate.getUTCDate() - 14);
  const startDate = new Date(endDate);
  startDate.setUTCDate(startDate.getUTCDate() - 60);
  form.searchName = `[격리 R67] 실제 후보 제외 후 후속 탐색 ${randomUUID().slice(0, 8)}`;
  form.symbol = "BTCUSDT";
  form.timeframe = "15m";
  form.periodPreset = "custom";
  form.availableFromDate = startDate.toISOString().slice(0, 10);
  form.availableToDate = endDate.toISOString().slice(0, 10);
  form.depthProfile = "fast";
  form.qualificationProfile = "balanced";
  form.candidateBudgetOverride = "1";
  form.maxExperimentsOverride = "1";
  form.maxRuntimeMinutesOverride = "2";
  form.stressEnabled = false;
  form.jitterEnabled = false;
  const sourceObjective = `실제 BTCUSDT 15분봉 ${form.availableFromDate}~${form.availableToDate} 데이터에서 후보 1개를 최대 1회 평가하고 저장 근거와 검증 한계를 보고해 주세요. 필수 기준이 모두 충족되지 않으면 추천하지 마세요.`;
  const createBody = operatorFormToCreateBody(form);
  createBody.searchName = form.searchName;
  createBody.researchObjectiveKo = sourceObjective;
  createBody.passPolicy.thresholds = {
    minTradeCount: 1,
    minTotalReturn: -1,
    maxMdd: -1,
    minWinRate: null,
  };
  createBody.operatorPlan = {
    ...createBody.operatorPlan!,
    candidateBudget: 1,
    maxExperiments: 1,
    maxRuntimeMs: 120_000,
  };

  const sourceCreate = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: createBody,
    headers: { "Idempotency-Key": `e2e-r67-source-${randomUUID()}` },
  });
  expect(sourceCreate.status(), await sourceCreate.text()).toBe(201);
  const sourceJob = (await sourceCreate.json() as { data?: { id?: string; ownerUserId?: string; status?: string } }).data;
  const sourceJobId = sourceJob?.id;
  expect(sourceJob).toMatchObject({ ownerUserId, status: "queued" });
  expect(sourceJobId).toBeTruthy();
  const sourceStart = await page.request.post(`${origin}/api/rextora/strategy-search/${encodeURIComponent(sourceJobId!)}/start`);
  expect(sourceStart.ok(), await sourceStart.text()).toBe(true);
  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(sourceJobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    return ((await response.json()) as { data?: { status?: string } }).data?.status ?? "missing";
  }, { timeout: 180_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const sourceResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(sourceJobId!)}`);
  expect(sourceResponse.ok(), await sourceResponse.text()).toBe(true);
  const persistedSource = (await sourceResponse.json() as { data?: { ownerUserId?: string; status?: string; config?: { symbols?: string[]; timeframe?: string } } }).data;
  expect(persistedSource).toMatchObject({ ownerUserId, status: "completed", config: { symbols: ["BTCUSDT"], timeframe: "15m" } });
  const sourceProfile = getJobExecutionProfile(sourceJobId!, { rootDir: searchRoot });
  const sourcePlan = getSearchPlan(sourceJobId!, { rootDir: searchRoot });
  expect(sourceProfile?.dataRef.source).toBe("binance_historical");
  expect(sourcePlan).toMatchObject({ candidateBudget: 1, maxExperiments: 1, maxRuntimeMs: 120_000 });
  const sourceEvidenceRoot = path.join(searchRoot, "jobs", `${sourceJobId}.data-evidence`);
  const sourceEvidence = fs.readdirSync(sourceEvidenceRoot)
    .filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(fs.readFileSync(path.join(sourceEvidenceRoot, name), "utf8")) as {
      status?: string; source?: string; windows?: Array<{ candleCount?: number; candleSha256?: string }>;
    });
  expect(sourceEvidence.some((attempt) => attempt.status === "captured" && attempt.source === "binance_historical" &&
    attempt.windows?.some((window) => (window.candleCount ?? 0) > 0 && /^[a-f0-9]{64}$/i.test(window.candleSha256 ?? "")),
  )).toBe(true);
  const sourceTrialsBefore = listSearchTrials(sourceJobId!, { rootDir: searchRoot });
  expect(sourceTrialsBefore).toHaveLength(1);
  const sourceCandidateBefore = buildResearchResultsSummary(sourceJobId!, { rootDir: searchRoot }).top10[0];
  expect(sourceCandidateBefore).toBeTruthy();
  const sourceCandidateIdentity = {
    candidateId: sourceCandidateBefore!.candidateId,
    iteration: sourceCandidateBefore!.iteration,
    paramsHash: sourceCandidateBefore!.paramsHash,
    netReturn: sourceCandidateBefore!.netReturn,
    maxDrawdown: sourceCandidateBefore!.maxDrawdown,
  };

  const beforePlanResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(beforePlanResponse.ok(), await beforePlanResponse.text()).toBe(true);
  const idsBeforePlan = ((await beforePlanResponse.json()) as { data?: Array<{ id?: string }> }).data
    ?.map((job) => job.id).filter((id): id is string => Boolean(id)).sort() ?? [];
  expect(idsBeforePlan).toContain(sourceJobId);

  await page.goto(`/ai-desk?jobId=${encodeURIComponent(sourceJobId!)}`);
  const workspace = page.getByTestId("dashboard-agent-workspace");
  await expect(workspace).toBeVisible();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const sessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
  expect(sessionId).toBeTruthy();
  const seeded = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId,
      updatedAt: new Date(Date.now() + 1000).toISOString(),
      entityMemory: { ...emptyEntityMemory(), jobId: sourceJobId, symbol: "BTCUSDT", timeframe: "15m" },
      workspace: { currentSearchJobId: sourceJobId },
    },
  });
  expect(seeded.ok(), await seeded.text()).toBe(true);
  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");

  const sourceReportQuestion = "이 실제 탐색의 저장 후보 근거와 검증 한계를 설명해 주세요.";
  await workspace.getByTestId("agent-input-textarea").fill(sourceReportQuestion);
  const sourceReportPromise = page.waitForResponse((response) => response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" && response.request().postDataJSON()?.query === sourceReportQuestion);
  await workspace.getByTestId("agent-input-send").click();
  const sourceReportResponse = await sourceReportPromise;
  const sourceReportText = await sourceReportResponse.text();
  expect(sourceReportResponse.ok(), sourceReportText).toBe(true);
  const sourceReport = JSON.parse(sourceReportText) as {
    scope?: { jobId?: string | null };
    researchReport?: {
      objectiveKo?: string | null;
      recommendationDecision?: { kind?: string };
      candidates?: Array<{ rank?: number; reviewToken?: string }>;
      experiments?: { persistedTrialCount?: number };
    };
  };
  expect(sourceReport.scope?.jobId).toBe(sourceJobId);
  expect(sourceReport.researchReport?.objectiveKo).toBe(sourceObjective);
  expect(sourceReport.researchReport?.experiments?.persistedTrialCount).toBe(sourceTrialsBefore.length);
  const rankOne = sourceReport.researchReport?.candidates?.find((candidate) => candidate.rank === 1);
  expect(rankOne?.reviewToken).toMatch(/^cr1_[A-Za-z0-9_-]{43}$/);
  if (sourceReport.researchReport?.recommendationDecision?.kind === "NO_RECOMMENDATION") {
    await expect(workspace).toContainText("추천 없음");
  }
  const sourceTurn = workspace.locator('[data-testid="agent-message-turn"]')
    .filter({ hasText: sourceReportQuestion }).last();
  await sourceTurn.getByText("상세 연구 보고서 보기").click();
  const sourceReview = sourceTurn.getByTestId("research-candidate-review-1");
  const exclude = sourceReview.getByRole("button", { name: "후보 1 내 검토에서 제외" });
  await expect(exclude).toBeEnabled();
  await exclude.click();
  await expect(sourceReview).toContainText("사용자가 검토에서 제외");

  const dispositionResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(sourceJobId!)}/candidate-review`);
  expect(dispositionResponse.ok(), await dispositionResponse.text()).toBe(true);
  expect((await dispositionResponse.json()).data.dispositions).toMatchObject([
    { rank: 1, disposition: "excluded_from_review" },
  ]);
  expect(buildResearchResultsSummary(sourceJobId!, { rootDir: searchRoot }).top10[0]).toMatchObject(sourceCandidateIdentity);
  expect(listSearchTrials(sourceJobId!, { rootDir: searchRoot })).toEqual(sourceTrialsBefore);

  const changedConstraints = "같은 조건을 재검증하기 위해 다시 탐색 계획을 준비해 주세요. 이번 후속 탐색은 최대 낙폭 8% 이하, 최소 거래 수 20회 이상으로 바꾸고 후보 1개, 최대 1회 실험으로 제한해 주세요. 최대 실행 시간은 1분으로 제한해 주세요. 아직 실행하지 말고 계획만 제시해 주세요.";
  await workspace.getByTestId("agent-input-textarea").fill(changedConstraints);
  const planResponsePromise = page.waitForResponse((response) => response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" && response.request().postDataJSON()?.query === changedConstraints);
  await workspace.getByTestId("agent-input-send").click();
  const planResponse = await planResponsePromise;
  const planText = await planResponse.text();
  expect(planResponse.ok(), planText).toBe(true);
  const planResult = JSON.parse(planText) as {
    conversationRoute?: { requiresApproval?: boolean; requestedWriteTools?: string[] };
    plan?: { validationOk?: boolean; typedCommand?: { commandType?: string; parameters?: { createBody?: Record<string, unknown> } } };
    executionResult?: unknown;
  };
  expect(planResult.conversationRoute?.requiresApproval, planText).toBe(true);
  expect(planResult.conversationRoute?.requestedWriteTools).toEqual(["search.create", "search.start"]);
  expect(planResult.plan?.validationOk, planText).toBe(true);
  expect(planResult.plan?.typedCommand?.commandType).toBe("create_strategy_search_job");
  expect(planResult.executionResult).toBeUndefined();
  const proposedBody = planResult.plan?.typedCommand?.parameters?.createBody as {
    symbols?: string[]; timeframe?: string;
    passPolicy?: { thresholds?: { maxMdd?: number; minTradeCount?: number } };
    operatorPlan?: { candidateBudget?: number; maxExperiments?: number; maxRuntimeMs?: number | null };
  } | undefined;
  expect(proposedBody).toMatchObject({
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    passPolicy: { thresholds: { maxMdd: -0.08, minTradeCount: 20 } },
    operatorPlan: { candidateBudget: 1, maxExperiments: 1, maxRuntimeMs: 60_000 },
  });

  const afterPlanResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(afterPlanResponse.ok(), await afterPlanResponse.text()).toBe(true);
  const idsAfterPlan = ((await afterPlanResponse.json()) as { data?: Array<{ id?: string }> }).data
    ?.map((job) => job.id).filter((id): id is string => Boolean(id)).sort() ?? [];
  expect(idsAfterPlan).toEqual(idsBeforePlan);
  expect(listSearchTrials(sourceJobId!, { rootDir: searchRoot })).toEqual(sourceTrialsBefore);
  expect(buildResearchResultsSummary(sourceJobId!, { rootDir: searchRoot }).top10[0]).toMatchObject(sourceCandidateIdentity);

  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  await expect(approval.getByTestId("agent-approval-plan-fields")).toContainText("최대 낙폭 8%");
  await expect(approval.getByTestId("agent-approval-plan-fields")).toContainText("최소 거래 20회");
  const executeResponsePromise = page.waitForResponse((response) => response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" && response.request().postDataJSON()?.query === "진행해");
  await approval.getByTestId("agent-approval-approve").click();
  const executeResponse = await executeResponsePromise;
  const executeText = await executeResponse.text();
  expect(executeResponse.ok(), executeText).toBe(true);
  const executeResult = JSON.parse(executeText) as { executionResult?: { executionStatus?: string; jobId?: string | null } };
  expect(executeResult.executionResult?.executionStatus).toBe("succeeded");
  const childJobId = executeResult.executionResult?.jobId;
  expect(childJobId).toBeTruthy();
  expect(childJobId).not.toBe(sourceJobId);
  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(childJobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    return ((await response.json()) as { data?: { status?: string } }).data?.status ?? "missing";
  }, { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const childResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(childJobId!)}`);
  expect(childResponse.ok(), await childResponse.text()).toBe(true);
  const child = (await childResponse.json() as { data?: { id?: string; ownerUserId?: string; status?: string; config?: { symbols?: string[]; timeframe?: string } } }).data;
  expect(child).toMatchObject({ id: childJobId, ownerUserId, status: "completed", config: { symbols: ["BTCUSDT"], timeframe: "15m" } });
  const childPlan = getSearchPlan(childJobId!, { rootDir: searchRoot });
  const childProfile = getJobExecutionProfile(childJobId!, { rootDir: searchRoot });
  expect(childPlan).toMatchObject({ candidateBudget: 1, maxExperiments: 1, maxRuntimeMs: 60_000 });
  expect(childPlan?.researchObjectiveKo).toContain(changedConstraints);
  expect(childProfile?.dataRef.source).toBe("binance_historical");
  expect(childProfile?.passPolicy.thresholds).toMatchObject({ maxMdd: -0.08, minTradeCount: 20 });
  expect(listSearchTrials(childJobId!, { rootDir: searchRoot })).toHaveLength(1);

  const childReportQuestion = "이 후속 탐색 결과의 실제 평가와 이전 탐색에서 이어진 기준을 근거로 설명해 주세요.";
  await page.goto(`/ai-desk?jobId=${encodeURIComponent(childJobId!)}`);
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  await workspace.getByTestId("agent-input-textarea").fill(childReportQuestion);
  const childReportResponsePromise = page.waitForResponse((response) => response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" && response.request().postDataJSON()?.query === childReportQuestion);
  await workspace.getByTestId("agent-input-send").click();
  const childReportResponse = await childReportResponsePromise;
  const childReportText = await childReportResponse.text();
  expect(childReportResponse.ok(), childReportText).toBe(true);
  const childReport = JSON.parse(childReportText) as {
    scope?: { jobId?: string | null };
    researchReport?: { objectiveKo?: string | null; experiments?: { persistedTrialCount?: number } };
  };
  const childTrials = listSearchTrials(childJobId!, { rootDir: searchRoot });
  expect(childReport.scope?.jobId).toBe(childJobId);
  expect(childReport.researchReport?.objectiveKo).toContain(changedConstraints);
  expect(childReport.researchReport?.objectiveKo).toContain(sourceObjective);
  expect(childReport.researchReport?.objectiveKo).toContain("8%");
  expect(childReport.researchReport?.experiments?.persistedTrialCount).toBe(childTrials.length);

  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const persistedChildTurn = workspace.locator('[data-testid="agent-message-turn"]')
    .filter({ hasText: childReportQuestion }).last();
  await expect(persistedChildTurn.getByTestId("agent-research-report-summary")).toBeVisible();
  await expect(persistedChildTurn.getByTestId("agent-research-report-open-results"))
    .toHaveAttribute("href", `/results?jobId=${childJobId}`);
  const persistedSession = await page.request.get(`${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`);
  expect(persistedSession.ok(), await persistedSession.text()).toBe(true);
  const sessionBody = await persistedSession.json() as {
    session?: { conversationTurns?: Array<{ query?: string; response?: { scope?: { jobId?: string | null }; researchReport?: { objectiveKo?: string | null } | null } | null }> };
  };
  const savedSourceTurn = sessionBody.session?.conversationTurns?.find((turn) => turn.query === sourceReportQuestion);
  const savedChildTurn = sessionBody.session?.conversationTurns?.find((turn) => turn.query === childReportQuestion);
  expect(savedSourceTurn?.response?.scope?.jobId).toBe(sourceJobId);
  expect(savedSourceTurn?.response?.researchReport?.objectiveKo).toBe(sourceObjective);
  expect(savedChildTurn?.response?.scope?.jobId).toBe(childJobId);
  expect(savedChildTurn?.response?.researchReport?.objectiveKo).toContain(changedConstraints);
  expect(savedChildTurn?.response?.researchReport?.objectiveKo).toContain("8%");

  const persistedDisposition = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(sourceJobId!)}/candidate-review`);
  expect(persistedDisposition.ok(), await persistedDisposition.text()).toBe(true);
  expect((await persistedDisposition.json()).data.dispositions).toMatchObject([
    { rank: 1, disposition: "excluded_from_review" },
  ]);
  expect(buildResearchResultsSummary(sourceJobId!, { rootDir: searchRoot }).top10[0]).toMatchObject(sourceCandidateIdentity);
  expect(listSearchTrials(sourceJobId!, { rootDir: searchRoot })).toEqual(sourceTrialsBefore);
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
});
