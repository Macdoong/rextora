import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { buildCandleSequenceConditions } from "../../src/lib/rextora/strategy/conditions/candleSequenceDrawing";
import { defaultDefinition } from "../../src/lib/rextora/strategy/definition/validator";
import {
  evaluateBacktestEligibility,
  eligibilityBlocksPaperLive,
  eligibilityInputFromReport,
} from "../../src/lib/rextora/backtest/backtestEligibility";
import type { BacktestReport } from "../../src/lib/rextora/backtest/backtestTypes";
import { stopPaperSession } from "../../src/lib/rextora/paper/paperSessionStore";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";
import { getCommand } from "../../src/lib/rextora/agent/commandStore";
import { getSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { resolveTimeframe } from "../../src/lib/rextora/data/timeframes";

let preparedPaperSessionId: string | null = null;

test.afterEach(() => {
  if (preparedPaperSessionId) {
    stopPaperSession(preparedPaperSessionId);
    preparedPaperSessionId = null;
  }
});

test("a persisted candle-drawn condition strategy runs through canonical Backtest and saves chart evidence", async ({ page }) => {
  test.setTimeout(240_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  const paperOrdersBefore = snapshotPaperOrderLedger(dataRoot);
  const origin = "http://127.0.0.1:3100";

  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const name = "[E2E] canonical candle-drawn Backtest fixture";
  const definition = defaultDefinition({
    strategyId: "pending",
    strategyName: name,
    timeframe: "15m",
  });
  let nextConditionId = 0;
  const drawn = buildCandleSequenceConditions(
    [
      { time: 1, open: 100, high: 103, low: 99, close: 102, volume: 10 },
      { time: 2, open: 102, high: 105, low: 101, close: 104, volume: 11 },
      { time: 3, open: 104, high: 107, low: 103, close: 106, volume: 12 },
    ],
    [0, 1, 2],
    0,
    () => `drawn-candle-${++nextConditionId}`,
  );
  expect(drawn.ok).toBe(true);
  if (!drawn.ok) throw new Error(drawn.errors.join("; "));
  definition.entryConditions.long.children = [drawn.group];
  definition.risk.maxHoldBars = 3;

  const strategyResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "create",
      name,
      strategyType: "condition_builder",
      timeframe: "15m",
      definition,
    },
    headers: { Origin: origin },
  });
  expect(strategyResponse.ok(), await strategyResponse.text()).toBe(true);
  const strategyBody = await strategyResponse.json() as {
    data?: { id?: string; strategyHash?: string; ownerUserId?: string; definition?: unknown };
  };
  const strategy = strategyBody.data;
  expect(strategy?.id).toBeTruthy();
  expect(strategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  expect(strategy?.ownerUserId).toBe(ownerUserId);

  const storedStrategyResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategy!.id!)}`,
  );
  expect(storedStrategyResponse.ok()).toBe(true);
  const storedStrategyBody = await storedStrategyResponse.json() as {
    data?: { definition?: { entryConditions?: { long?: { children?: unknown[] } } } };
  };
  expect(storedStrategyBody.data?.definition?.entryConditions?.long?.children).toEqual([drawn.group]);

  await page.goto(`/backtest?strategyId=${encodeURIComponent(strategy!.id!)}&symbol=BTCUSDT&timeframe=15m`);
  await expect(page.getByTestId("backtest-strategy-context")).toContainText(name);
  const setupDisclosure = page.getByTestId("backtest-setup-disclosure");
  if ((await setupDisclosure.getAttribute("open")) === null) {
    await setupDisclosure.locator(":scope > summary").click();
  }
  await expect(page.getByTestId("backtest-from")).toBeVisible();
  const endDate = new Date(Date.now() - 3 * 86_400_000);
  const startDate = new Date(endDate.getTime() - 6 * 86_400_000);
  await page.getByTestId("backtest-from").fill(startDate.toISOString().slice(0, 10));
  await page.getByTestId("backtest-to").fill(endDate.toISOString().slice(0, 10));
  await expect(page.getByTestId("backtest-run")).toBeEnabled();

  const runResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/backtest/run") &&
    response.request().method() === "POST",
  );
  await page.getByTestId("backtest-run").click();
  const runResponse = await runResponsePromise;
  const runText = await runResponse.text();
  expect(runResponse.ok(), runText).toBe(true);
  const submissionBody = JSON.parse(runText) as {
    data?: { id?: string; status?: string; statusUrl?: string };
  };
  expect(runResponse.status()).toBe(202);
  expect(runResponse.request().postDataJSON()).toMatchObject({ asyncJob: true, save: true });
  expect(runResponse.request().postDataJSON()?.idempotencyKey).toBeTruthy();
  expect(submissionBody.data?.id).toMatch(/^btx_[a-z0-9]+_[a-f0-9]{12}$/);
  expect(submissionBody.data?.statusUrl).toContain(encodeURIComponent(submissionBody.data!.id!));

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}${submissionBody.data!.statusUrl!}`);
    const body = await response.json() as { data?: { status?: string } };
    return body.data?.status;
  }, { timeout: 105_000, intervals: [500, 1_000, 2_000] }).toBe("completed");
  const jobStatusResponse = await page.request.get(`${origin}${submissionBody.data!.statusUrl!}`);
  const jobStatusBody = await jobStatusResponse.json() as {
    data?: { savedRunId?: string | null; status?: string };
  };
  expect(jobStatusBody.data?.status).toBe("completed");
  const savedRunId = jobStatusBody.data?.savedRunId;
  expect(savedRunId).toBeTruthy();

  const persistedResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(savedRunId!)}`,
  );
  expect(persistedResponse.ok()).toBe(true);
  const persistedBody = await persistedResponse.json() as {
    data?: {
      id?: string;
      strategyId?: string;
      strategyHash?: string;
      ownerUserId?: string;
      processedCandleCount?: number;
      report?: BacktestReport;
    };
  };
  expect(persistedBody.data).toMatchObject({
    id: savedRunId,
    strategyId: strategy!.id,
    strategyHash: strategy!.strategyHash,
    ownerUserId,
  });
  expect(persistedBody.data?.report).toMatchObject({ strategyId: strategy!.id, strategyHash: strategy!.strategyHash });
  expect(persistedBody.data?.report?.processedCandleCount).toBeGreaterThan(100);
  const runBody = { data: { report: persistedBody.data?.report } };

  const chartResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(savedRunId!)}&hydrateChart=1`,
  );
  expect(chartResponse.ok()).toBe(true);
  const chartBody = await chartResponse.json() as {
    data?: { chartSource?: string; reproducibilityGuaranteed?: boolean; chartCandles?: unknown[] };
  };
  expect(chartBody.data).toMatchObject({
    chartSource: "persisted",
    reproducibilityGuaranteed: true,
  });
  expect(chartBody.data?.chartCandles?.length).toBeGreaterThan(100);
  await expect(page.getByTestId("backtest-kpi-grid")).toBeVisible();

  // The advanced Builder path must feed the same persisted run identity into
  // the primary AI Desk context, rather than losing provenance at navigation.
  await expect(page.getByTestId("agent-context-strip"))
    .toHaveAttribute("data-context-source", "backtest");
  await expect.poll(() => new URL(page.url()).searchParams.get("runId"))
    .toBe(savedRunId);
  const agentWorkspace = page.getByTestId("global-agent-drawer")
    .getByTestId("dashboard-agent-workspace");
  const agentQuestionPrefix = "방금 저장한 백테스트의 근거와 결과를 설명해줘.";
  const followUpRequestPromise = page.waitForRequest((request) =>
    request.url().endsWith("/api/rextora/strategy-search/follow-up") &&
    request.method() === "POST",
  );
  const agentRequestPromise = page.waitForRequest((request) =>
    request.url().endsWith("/api/rextora/agent") &&
    request.method() === "POST" &&
    request.postDataJSON()?.context?.runId === savedRunId &&
    request.postDataJSON()?.query?.startsWith(agentQuestionPrefix),
  );
  const agentResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.context?.runId === savedRunId &&
    response.request().postDataJSON()?.query?.startsWith(agentQuestionPrefix),
  );
  const researchWrites: string[] = [];
  const recordResearchWrite = (request: import("@playwright/test").Request) => {
    if (request.method() === "POST" && (
      request.url().endsWith("/api/rextora/strategy-search") ||
      /\/api\/rextora\/strategy-search\/[^/]+\/start$/.test(request.url())
    )) researchWrites.push(request.url());
  };
  page.on("request", recordResearchWrite);
  await page.getByTestId("agent-context-strip-open").click();
  await expect(agentWorkspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const followUpRequest = await followUpRequestPromise;
  expect(followUpRequest.postDataJSON()).toMatchObject({
    source: "backtest",
    backtestRunId: savedRunId,
    strategyId: strategy!.id,
  });
  const agentRequest = await agentRequestPromise;
  expect(agentRequest.postDataJSON()?.context?.route).toBe("/backtest");
  expect(agentRequest.postDataJSON()?.context?.runId).toBe(savedRunId);
  expect(agentRequest.postDataJSON()?.context?.strategyId).toBe(strategy!.id);
  expect(agentRequest.postDataJSON()?.query).toContain(`"backtestRunId":"${savedRunId}"`);
  const agentResponse = await agentResponsePromise;
  const agentText = await agentResponse.text();
  expect(agentResponse.ok(), agentText).toBe(true);
  const agentBody = JSON.parse(agentText) as {
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    scope?: { runId?: string | null };
    facts?: Array<{ labelKo?: string; value?: string; source?: string }>;
  };
  expect(
    agentBody.conversationRoute?.requestedReadTools,
    JSON.stringify({ route: agentBody.conversationRoute, scope: agentBody.scope }),
  ).toContain("backtest.detail");
  expect(agentBody.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
  expect(agentBody.scope?.runId).toBe(savedRunId);
  expect(agentBody.facts).toContainEqual(expect.objectContaining({
    labelKo: "총 수익률",
    value: `${((runBody.data!.report!.totalReturn ?? 0) * 100).toFixed(2)}%`,
    source: "backtest_store",
  }));
  expect(researchWrites).toEqual([]);

  // The dedicated Backtest CTA must prepare the same exact-run approval plan,
  // but it remains inert until the user approves that plan.
  await page.getByTestId("global-agent-close").click();
  const planShortcutRequestPromise = page.waitForRequest((request) =>
    request.url().endsWith("/api/rextora/agent") &&
    request.method() === "POST" &&
    request.postDataJSON()?.query?.includes("후속 탐색 계획을 준비해줘") === true,
  );
  const planShortcutResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query?.includes("후속 탐색 계획을 준비해줘") === true,
  );
  await page.getByTestId("agent-context-strip-backtest-plan").click();
  const planShortcutRequest = await planShortcutRequestPromise;
  expect(planShortcutRequest.postDataJSON()?.context).toMatchObject({
    route: "/backtest",
    runId: savedRunId,
    strategyId: strategy!.id,
  });
  expect(planShortcutRequest.postDataJSON()?.query).toContain("승인 전에는 탐색을 생성하거나 시작하지 마");
  expect(planShortcutRequest.postDataJSON()?.query).not.toContain("analysisPeriodUtc");
  const planShortcutResponse = await planShortcutResponsePromise;
  const planShortcutText = await planShortcutResponse.text();
  expect(planShortcutResponse.ok(), planShortcutText).toBe(true);
  const planShortcutBody = JSON.parse(planShortcutText) as {
    conversationRoute?: { mode?: string; requestedWriteTools?: string[]; requiresApproval?: boolean };
    plan?: { requiresApproval?: boolean; typedCommand?: { commandId?: string; parameters?: { createBody?: { researchBasis?: Record<string, unknown> } } } | null } | null;
  };
  expect(planShortcutBody.conversationRoute).toMatchObject({
    mode: "PLAN_AND_APPROVE",
    requestedWriteTools: ["search.create", "search.start"],
    requiresApproval: true,
  });
  expect(planShortcutBody.plan?.requiresApproval).toBe(true);
  expect(planShortcutBody.plan?.typedCommand?.parameters?.createBody?.researchBasis).toEqual({
    source: "backtest",
    backtestRunId: savedRunId,
    strategyId: strategy!.id,
  });
  const shortcutApprovalId = planShortcutBody.plan?.typedCommand?.commandId;
  expect(shortcutApprovalId).toBeTruthy();
  expect(getCommand(shortcutApprovalId!, ownerUserId!)?.approvalStatus).toBe("pending_approval");
  const shortcutApproval = page.getByTestId("global-agent-drawer")
    .getByTestId("dashboard-agent-workspace")
    .getByTestId("agent-approval-center");
  await expect(shortcutApproval).toBeVisible();
  expect(researchWrites).toEqual([]);
  const cancelShortcutResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "취소" &&
    response.request().postDataJSON()?.context?.runId === savedRunId,
  );
  await shortcutApproval.getByTestId("agent-approval-cancel").click();
  const cancelShortcutResponse = await cancelShortcutResponsePromise;
  expect(cancelShortcutResponse.ok(), await cancelShortcutResponse.text()).toBe(true);
  await expect.poll(() => getCommand(shortcutApprovalId!, ownerUserId!)?.approvalStatus)
    .toBe("cancelled");
  expect(researchWrites).toEqual([]);
  const followUpPlanQuestion = "이 백테스트 결과를 바탕으로 후보 최대 1개, 실험 최대 1회, 실행 최대 1분으로 제한한 후속 탐색 계획을 준비해줘";
  await agentWorkspace.getByTestId("agent-input-textarea").fill(followUpPlanQuestion);
  await expect(agentWorkspace.getByTestId("agent-input-send")).toBeEnabled();

  const planRequestPromise = page.waitForRequest((request) =>
    request.url().endsWith("/api/rextora/agent") &&
    request.method() === "POST" &&
    request.postDataJSON()?.query === followUpPlanQuestion,
  );
  const planResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === followUpPlanQuestion,
  );
  await agentWorkspace.getByTestId("agent-input-send").click();
  const planRequest = await planRequestPromise;
  expect(planRequest.postDataJSON()?.context).toMatchObject({
    route: "/backtest",
    runId: savedRunId,
    strategyId: strategy!.id,
    symbol: "BTCUSDT",
    timeframe: "15m",
  });
  const planResponse = await planResponsePromise;
  const planText = await planResponse.text();
  expect(planResponse.ok(), planText).toBe(true);
  const planBody = JSON.parse(planText) as {
    conversationRoute?: {
      mode?: string;
      requestedReadTools?: string[];
      requestedWriteTools?: string[];
      requiresApproval?: boolean;
    };
    plan?: {
      validationOk?: boolean;
      requiresApproval?: boolean;
      typedCommand?: {
        commandType?: string;
      commandId?: string;
        parameters?: {
          createBody?: {
            symbols?: string[];
            timeframe?: string;
            evaluationWindows?: Array<{
              fromOpenTime?: number;
              toOpenTime?: number;
            }>;
            dataRef?: {
              availableFrom?: number;
              availableTo?: number;
            };
            maxIterations?: number;
            operatorPlan?: {
              candidateBudget?: number;
              maxExperiments?: number;
              maxRuntimeMs?: number;
            };
            researchBasis?: Record<string, unknown>;
          };
        };
      } | null;
    } | null;
  };
  expect(planBody.conversationRoute?.mode).toBe("PLAN_AND_APPROVE");
  expect(planBody.conversationRoute?.requestedReadTools).toContain("backtest.detail");
  expect(planBody.conversationRoute?.requestedWriteTools).toEqual(["search.create", "search.start"]);
  expect(planBody.conversationRoute?.requiresApproval).toBe(true);
  expect(planBody.plan?.validationOk).toBe(true);
  expect(planBody.plan?.requiresApproval).toBe(true);
  expect(planBody.plan?.typedCommand?.commandType).toBe("create_strategy_search_job");
  expect(planBody.plan?.typedCommand?.commandId).toBeTruthy();
  expect(planBody.plan?.typedCommand?.parameters?.createBody).toMatchObject({
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    operatorPlan: {
      candidateBudget: 1,
      maxExperiments: 1,
      maxRuntimeMs: 60_000,
    },
    researchBasis: {
      source: "backtest",
      backtestRunId: savedRunId,
      strategyId: strategy!.id,
    },
  });
  const proposedCreateBody = planBody.plan!.typedCommand!.parameters!.createBody!;
  const proposedWindow = proposedCreateBody.evaluationWindows?.[0];
  const intervalMs = resolveTimeframe("15m").intervalMs;
  expect(proposedWindow?.fromOpenTime).toEqual(expect.any(Number));
  expect(proposedWindow?.toOpenTime).toEqual(expect.any(Number));
  expect(proposedWindow!.fromOpenTime! % intervalMs).toBe(0);
  expect(proposedWindow!.toOpenTime! % intervalMs).toBe(0);
  expect(proposedWindow!.fromOpenTime).toBeLessThan(proposedWindow!.toOpenTime!);
  expect(proposedWindow!.toOpenTime).toBeLessThan(Date.now());
  expect(proposedCreateBody.dataRef).toMatchObject({
    availableFrom: proposedWindow!.fromOpenTime,
    availableTo: proposedWindow!.toOpenTime,
    timeframe: "15m",
  });
  expect(JSON.stringify(planBody.plan?.typedCommand?.parameters?.createBody))
    .not.toContain("metrics");
  const persistedApproval = getCommand(
    planBody.plan!.typedCommand!.commandId!,
    ownerUserId!,
  );
  expect(persistedApproval?.approvalStatus).toBe("pending_approval");
  expect(persistedApproval?.executionStatus).toBe("not_started");
  expect(persistedApproval?.parameters.createBody).toMatchObject({
    researchBasis: {
      source: "backtest",
      backtestRunId: savedRunId,
      strategyId: strategy!.id,
    },
  });
  const followUpApproval = agentWorkspace.getByTestId("agent-approval-center");
  await expect(followUpApproval).toBeVisible();
  await expect(followUpApproval.getByTestId("agent-approval-plan-fields")).toContainText("후보 최대 1개");
  await expect(followUpApproval.getByTestId("agent-approval-plan-fields")).toContainText(/최대 실험 수\s*1회/);
  await expect(followUpApproval.getByTestId("agent-approval-plan-fields")).toContainText("최대 1분");
  await expect(followUpApproval).toContainText("승인");
  expect(researchWrites).toEqual([]);

  // The source-bound proposal remains inert until the user explicitly approves
  // it. This isolated one-candidate run verifies actual persisted execution,
  // not a UI-only plan or a simulated report.
  const approvalExecutionResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.context?.runId === savedRunId,
  );
  await followUpApproval.getByTestId("agent-approval-approve").click();
  const approvalExecutionResponse = await approvalExecutionResponsePromise;
  const approvalExecutionText = await approvalExecutionResponse.text();
  expect(approvalExecutionResponse.ok(), approvalExecutionText).toBe(true);
  const approvalExecution = JSON.parse(approvalExecutionText) as {
    executionResult?: { commandId?: string; jobId?: string | null; executionStatus?: string };
  };
  const followUpJobId = approvalExecution.executionResult?.jobId;
  expect(followUpJobId).toBeTruthy();
  expect(approvalExecution.executionResult?.executionStatus).toBe("succeeded");
  const persistedFollowUpPlan = getSearchPlan(followUpJobId!, {
    rootDir: path.join(dataRoot, "strategy-search"),
  });
  expect(persistedFollowUpPlan?.maxExperiments).toBe(1);
  expect(persistedFollowUpPlan?.candidateBudget).toBe(1);
  expect(persistedFollowUpPlan?.backtestResearchBasis).toMatchObject({
    source: "backtest",
    backtestRunId: savedRunId,
    strategyId: strategy!.id,
    symbol: "BTCUSDT",
    timeframe: "15m",
  });
  expect(persistedFollowUpPlan?.backtestResearchBasis?.metrics.totalReturn)
    .toBe(persistedBody.data?.report?.totalReturn);
  await expect.poll(async () => {
    const response = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(followUpJobId!)}`,
    );
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as {
      data?: { status?: string; initialCandidateBudget?: number; failureMessage?: string | null };
    };
    expect(body.data?.initialCandidateBudget).toBe(1);
    return body.data?.status === "failed"
      ? `failed: ${body.data.failureMessage ?? "no failure detail"}`
      : body.data?.status ?? "missing";
  }, { timeout: 90_000, intervals: [500, 1_000, 2_000] }).toBe("completed");

  const completedFollowUpResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(followUpJobId!)}`,
  );
  expect(completedFollowUpResponse.ok()).toBe(true);
  const completedFollowUpEnvelope = await completedFollowUpResponse.json() as {
    data?: {
      config?: {
        evaluationWindows?: Array<{
          id?: string;
          fromOpenTime?: number;
          toOpenTime?: number;
        }>;
      };
    };
  };
  expect(completedFollowUpEnvelope.data?.config?.evaluationWindows).toContainEqual(
    expect.objectContaining({
      id: "full",
      fromOpenTime: proposedWindow!.fromOpenTime,
      toOpenTime: proposedWindow!.toOpenTime,
    }),
  );

  const followUpTrialsResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(followUpJobId!)}/trials`,
  );
  expect(followUpTrialsResponse.ok()).toBe(true);
  const followUpTrialsEnvelope = await followUpTrialsResponse.json() as {
    data?: { total?: number; trials?: Array<{ paramsHash?: string; windowResults?: unknown[] }> };
  };
  expect(followUpTrialsEnvelope.data?.total).toBe(1);
  expect(followUpTrialsEnvelope.data?.trials).toHaveLength(1);
  expect(followUpTrialsEnvelope.data?.trials?.[0]?.paramsHash).toMatch(/^[a-f0-9]{12,64}$/i);
  const followUpTrialDir = path.join(dataRoot, "strategy-search", "trials", followUpJobId!);
  const followUpTrialFiles = fs.readdirSync(followUpTrialDir)
    .filter((file) => /^\d{8}\.json$/.test(file))
    .sort();
  expect(followUpTrialFiles).toHaveLength(1);
  const persistedFollowUpTrial = JSON.parse(
    fs.readFileSync(path.join(followUpTrialDir, followUpTrialFiles[0]!), "utf8"),
  ) as { paramsHash?: string; windowResults?: Array<Record<string, unknown>> };
  expect(persistedFollowUpTrial.paramsHash).toBe(followUpTrialsEnvelope.data?.trials?.[0]?.paramsHash);
  expect(persistedFollowUpTrial.windowResults?.length).toBeGreaterThan(0);
  // Both supported approval executors persist a terminal receipt. Typed
  // commands return their command ID and record the command type; a V2
  // tool-plan execution returns the approval-receipt-prefixed ID and records
  // its canonical tool sequence.
  const receiptCommandId = approvalExecution.executionResult?.commandId;
  expect(receiptCommandId).toMatch(/^(?:approval_receipt_)?(?:pa|cmd)_[a-z0-9]+$/);
  const typedCommandReceipt = !receiptCommandId!.startsWith("approval_receipt_");
  const receiptApprovalId = receiptCommandId!.startsWith("approval_receipt_")
    ? receiptCommandId!.slice("approval_receipt_".length)
    : receiptCommandId!;
  const receiptRoot = path.join(dataRoot, "agent-approval-receipts");
  const persistedReceipt = fs.readdirSync(receiptRoot)
    .filter((file) => file.endsWith(".json"))
    .map((file) => JSON.parse(fs.readFileSync(path.join(receiptRoot, file), "utf8")) as {
      approvalId?: string;
      ok?: boolean;
      jobId?: string | null;
      inFlight?: boolean;
      stepToolIds?: string[];
    })
    .find((receipt) => receipt.approvalId === receiptApprovalId);
  expect(persistedReceipt).toMatchObject({
    approvalId: receiptApprovalId,
    ok: true,
    jobId: followUpJobId,
    inFlight: false,
    stepToolIds: typedCommandReceipt
      ? ["create_strategy_search_job"]
      : ["search.create", "search.start"],
  });

  // Ask AI Desk to read the completed Search, then reload the browser and
  // verify its persisted report still carries the exact Backtest provenance.
  await page.goto(`/dashboard?jobId=${encodeURIComponent(followUpJobId!)}`);
  await page.getByRole("button", { name: "AI 트레이딩 직원", exact: true }).click();
  const reportDrawer = page.getByTestId("global-agent-drawer");
  const reportQuestion = "완료된 후속 탐색의 실제 실행 결과를 설명해줘";
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuestion,
  );
  await reportDrawer.getByTestId("agent-input-textarea").fill(reportQuestion);
  await reportDrawer.getByTestId("agent-input-send").click();
  const followUpReportResponse = await reportResponsePromise;
  const followUpReportText = await followUpReportResponse.text();
  expect(followUpReportResponse.ok(), followUpReportText).toBe(true);
  const followUpReport = JSON.parse(followUpReportText) as {
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    researchReport?: {
      experiments?: { persistedTrialCount?: number; evaluatedCount?: number };
      backtestFollowUpEvidence?: {
        strategyName?: string;
        symbol?: string;
        timeframe?: string;
        backtestRunId?: string;
        metrics?: { totalReturn?: number; mdd?: number };
      } | null;
    } | null;
  };
  expect(followUpReport.conversationRoute?.requestedReadTools).toContain("research.summary");
  expect(followUpReport.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
  expect(followUpReport.researchReport?.experiments).toMatchObject({
    persistedTrialCount: 1,
    evaluatedCount: 1,
  });
  expect(followUpReport.researchReport?.backtestFollowUpEvidence).toMatchObject({
    strategyName: name,
    symbol: "BTCUSDT",
    timeframe: "15m",
    backtestRunId: savedRunId,
    metrics: {
      totalReturn: persistedBody.data?.report?.totalReturn,
      mdd: persistedBody.data?.report?.mdd,
    },
  });
  await expect(reportDrawer.getByTestId("agent-research-report-summary").last()).toContainText(
    "기준 백테스트 근거",
  );
  await page.reload();
  await page.getByRole("button", { name: "AI 트레이딩 직원", exact: true }).click();
  const reloadedWorkspace = page.getByTestId("global-agent-drawer")
    .getByTestId("dashboard-agent-workspace");
  await expect(reloadedWorkspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const reloadedReport = page.getByTestId("global-agent-drawer")
    .getByTestId("agent-research-report-summary").last();
  await expect(reloadedReport).toBeVisible();
  await expect(reloadedReport).toContainText("기준 백테스트 근거");
  await expect(reloadedReport).toContainText("비트코인");

  page.off("request", recordResearchWrite);

  // A direct strategy selection without a saved run must clear the prior
  // conversation/workspace run reference instead of silently explaining it.
  await page.goto(`/backtest?strategyId=${encodeURIComponent(strategy!.id!)}&symbol=BTCUSDT&timeframe=15m`);
  await expect(page.getByTestId("backtest-strategy-select")).toHaveValue(strategy!.id!);
  await expect(page.getByTestId("backtest-strategy-context")).toContainText(name);
  await expect.poll(() => new URL(page.url()).searchParams.get("runId"))
    .toBeNull();
  await expect(page.getByTestId("agent-context-strip"))
    .toHaveAttribute("data-context-source", "backtest");
  await page.getByTestId("agent-context-strip-open").click();
  const secondWorkspace = page.getByTestId("global-agent-drawer")
    .getByTestId("dashboard-agent-workspace");
  await expect(secondWorkspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const secondQuestion = "최근 백테스트 결과를 보여줘";
  const secondRequestPromise = page.waitForRequest((request) =>
    request.url().endsWith("/api/rextora/agent") &&
    request.method() === "POST" &&
    request.postDataJSON()?.query === secondQuestion,
  );
  const secondResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === secondQuestion,
  );
  await secondWorkspace.getByTestId("agent-input-textarea").fill(secondQuestion);
  await secondWorkspace.getByTestId("agent-input-send").click();
  const secondRequest = await secondRequestPromise;
  expect(secondRequest.postDataJSON()?.context?.runId).toBeNull();
  expect(secondRequest.postDataJSON()?.context?.strategyId).toBe(strategy!.id);
  const secondResponse = await secondResponsePromise;
  const secondText = await secondResponse.text();
  expect(secondResponse.ok(), secondText).toBe(true);
  const secondBody = JSON.parse(secondText) as {
    conversationRoute?: { requestedReadTools?: string[] };
    scope?: { runId?: string | null };
    facts?: Array<{ labelKo?: string; value?: string; source?: string }>;
  };
  expect(secondBody.conversationRoute?.requestedReadTools).toContain("backtest.list");
  expect(secondBody.conversationRoute?.requestedReadTools ?? []).not.toContain("backtest.detail");
  // No run is selected on the new strategy URL; the unselected "recent" query
  // is answered from the owner's persisted latest-run summary, not stale page context.
  expect(secondBody.scope?.runId).toBe(savedRunId);
  expect(secondBody.facts).toContainEqual(expect.objectContaining({
    labelKo: "총 수익률",
    value: `${((runBody.data!.report!.totalReturn ?? 0) * 100).toFixed(2)}%`,
    source: "backtest_store",
  }));
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);

  // Return to the exact real, persisted condition-builder run and verify that
  // the rendered Paper gate agrees with the canonical eligibility contract.
  await page.goto(
    `/backtest?strategyId=${encodeURIComponent(strategy!.id!)}&runId=${encodeURIComponent(savedRunId!)}&symbol=BTCUSDT&timeframe=15m`,
  );
  await expect(page.getByTestId("backtest-kpi-grid")).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get("runId"))
    .toBe(savedRunId);
  await expect(page.getByTestId("backtest-run-select")).toHaveValue(savedRunId!);
  await expect(page.getByTestId("chart-repro-ok")).toBeVisible();
  await page.getByTestId("backtest-workspace-tab-price").click();
  await expect(page.getByTestId("backtest-price-chart")).toBeVisible();
  await expect(page.getByTestId("candlestick-chart-root")).toBeVisible();
  await expect(page.getByTestId("candle-body").first()).toBeVisible();
  expect(await page.getByTestId("candle-body").count()).toBeGreaterThan(0);

  if ((persistedBody.data!.report!.tradeCount ?? 0) > 0) {
    await page.getByTestId("backtest-workspace-tab-trades").click();
    const firstTrade = page.getByTestId("trade-row").first();
    await expect(firstTrade).toBeVisible();
    const persistedTradeId = await firstTrade.getAttribute("data-trade-id");
    expect(persistedTradeId).toBeTruthy();
    await firstTrade.click();
    await expect(page.getByTestId("selected-trade-inspector")).toBeVisible();
    await expect.poll(() => new URL(page.url()).searchParams.get("tradeId"))
      .toBe(persistedTradeId);
    await expect(page.getByTestId("chart-trade-link-id")).toHaveText(persistedTradeId!);
  } else {
    await page.getByTestId("backtest-workspace-tab-trades").click();
    await expect(page.getByTestId("backtest-trade-list")).toHaveCount(0);
    expect(new URL(page.url()).searchParams.has("tradeId")).toBe(false);
  }

  const eligibility = evaluateBacktestEligibility(
    eligibilityInputFromReport(persistedBody.data!.report!, "completed"),
  );
  expect(persistedBody.data!.report!.slippageModelVersion).toBe("legacy_v0");
  expect(eligibility.reasons.map((reason) => reason.code)).toContain(
    "legacy_slippage_model",
  );
  const paperAction = page.getByTestId("backtest-paper-action");
  const expectedBlocked = eligibilityBlocksPaperLive(eligibility);
  if (expectedBlocked) await expect(paperAction).toBeDisabled();
  else await expect(paperAction).toBeEnabled();

  if (expectedBlocked) {
    await expect(paperAction).toHaveAttribute("title", eligibility.verdictLabel);
    expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
  } else {
    const applyRequest = page.waitForRequest((request) =>
      request.url().endsWith("/api/rextora/strategies") &&
      request.method() === "POST" &&
      request.postDataJSON()?.action === "apply_paper",
    );
    const applyResponse = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/strategies") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.action === "apply_paper",
    );
    await paperAction.click();
    const request = await applyRequest;
    expect(request.postDataJSON()).toMatchObject({
      action: "apply_paper",
      id: strategy!.id,
      backtestRunId: savedRunId,
      backtestResultId: savedRunId,
      symbol: "BTCUSDT",
    });
    expect(request.postDataJSON()?.idempotencyKey).toMatch(/^paper-ui-/);
    const response = await applyResponse;
    const responseText = await response.text();
    expect(response.ok(), responseText).toBe(true);
    const responseBody = JSON.parse(responseText) as {
      data?: {
        session?: {
          id?: string;
          status?: string;
          strategyId?: string;
          strategyHash?: string;
          backtestRunId?: string;
          exchangeCalled?: boolean;
        };
      };
    };
    const paperSession = responseBody.data?.session;
    expect(paperSession).toMatchObject({
      status: "pending_approval",
      strategyId: strategy!.id,
      strategyHash: strategy!.strategyHash,
      backtestRunId: savedRunId,
      exchangeCalled: false,
    });
    expect(paperSession?.id).toBeTruthy();
    preparedPaperSessionId = paperSession!.id!;

    const persistedPaperResponse = await page.request.get(
      `${origin}/api/rextora/paper/session/${encodeURIComponent(preparedPaperSessionId)}`,
    );
    expect(persistedPaperResponse.ok(), await persistedPaperResponse.text()).toBe(true);
    const persistedPaperText = await persistedPaperResponse.text();
    const persistedPaperBody = JSON.parse(persistedPaperText) as {
      data?: { session?: { status?: string; backtestRunId?: string; exchangeCalled?: boolean } };
    };
    expect(persistedPaperBody.data?.session).toMatchObject({
      status: "pending_approval",
      backtestRunId: savedRunId,
      exchangeCalled: false,
    });
    expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
  }
});
