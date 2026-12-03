import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import path from "node:path";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { handleResearchSummary } from "../../src/lib/rextora/agent/v2/tools/readHandlers";
import { projectCustomerResearchReport } from "../../src/lib/rextora/agent/v2/research/researchReport";
import { getPaperSession, stopPaperSession } from "../../src/lib/rextora/paper/paperSessionStore";
import { createStrategy } from "../../src/lib/rextora/strategy/strategyStore";
import { listSearchTrials } from "../../src/lib/rextora/strategySearch/jobStore";
import { getSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

let preparedPaperFixture: { id: string; rootDir: string } | null = null;

async function expectNoAxeViolations(page: Page, surface: string) {
  await page.addScriptTag({ content: fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8") });
  const violations = await page.evaluate(async () => {
    const axe = (window as Window & {
      axe?: {
        run: (
          context: Document,
          options: unknown,
        ) => Promise<{
          violations: Array<{
            id: string;
            impact: string | null;
            nodes: Array<{ target: string[]; any: Array<{ data?: Record<string, unknown> }> }>;
          }>;
        }>;
      };
    }).axe;
    if (!axe) throw new Error("axe did not initialize");
    const result = await axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    });
    return result.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      nodes: violation.nodes.map((node) => ({
        target: node.target,
        contrast: node.any
          .map((check) => check.data)
          .filter((data): data is Record<string, unknown> => Boolean(data))
          .map((data) => ({ foreground: data.fgColor, background: data.bgColor, ratio: data.contrastRatio })),
      })),
    }));
  });
  expect(violations, `${surface} accessibility violations: ${JSON.stringify(violations)}`).toEqual([]);
}

test.afterEach(() => {
  const fixture = preparedPaperFixture;
  preparedPaperFixture = null;
  if (!fixture) return;
  const session = getPaperSession(fixture.id, { rootDir: fixture.rootDir });
  if (session && session.status !== "stopped" && session.status !== "failed") {
    stopPaperSession(fixture.id, { rootDir: fixture.rootDir }, "isolated_e2e_cleanup");
  }
});

test("AI Desk preparation and Paper start preserve one explicitly approved persisted session", async ({ page }) => {
  test.setTimeout(180_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  const paperOrdersBefore = snapshotPaperOrderLedger(dataRoot);
  process.env.REXTORA_DATA_DIR = path.resolve(dataRoot);
  process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
  process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(dataRoot, "strategy-search");
  process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(dataRoot, "paper-sessions");

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const strategy = createStrategy({
    name: "[E2E] isolated Paper approval-flow fixture",
    ownerUserId,
    strategyType: "safe_params",
    params: {
      allow_in_range: false,
      confirm_bear: false,
      confirm_bull: true,
      max_atr_pct: 0,
      max_atr_pct_break: 0,
      vol_ratio_min: 5,
      vol_ratio_min_break: 5,
    },
  });
  const agentSessionId = `agent_paper_${Math.random().toString(36).slice(2, 12)}`;
  const sessionPatch = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId: agentSessionId,
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
      entityMemory: {
        ...emptyEntityMemory(),
        strategyId: strategy.id,
        strategyLabel: strategy.name,
        symbol: "BTCUSDT",
        timeframe: "15m",
      },
    },
  });
  expect(sessionPatch.ok(), await sessionPatch.text()).toBe(true);

  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: "rextora.agent.v2.sessionId",
    value: agentSessionId,
  });
  await page.goto("/dashboard");
  await page.getByTestId("global-agent-fab").click();
  const drawer = page.getByTestId("global-agent-drawer");
  const input = drawer.getByTestId("agent-input-textarea");
  const request = "현재 선택한 전략으로 모의매매 계획 준비해";
  await input.fill(request);
  const planResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === request,
  );
  await drawer.getByTestId("agent-input-send").click();
  const planResponse = await planResponsePromise;
  const planText = await planResponse.text();
  expect(planResponse.ok(), planText).toBe(true);
  const planBody = JSON.parse(planText) as {
    conversationRoute?: { mode?: string; requestedWriteTools?: string[] };
  };
  expect(planBody.conversationRoute).toMatchObject({
    mode: "PLAN_AND_APPROVE",
    requestedWriteTools: ["paper.prepare"],
  });
  const approval = drawer.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  await expect(approval.getByTestId("agent-approval-policy")).toContainText(
    "대기 상태 Paper 세션만 준비합니다",
  );
  await expect(approval.getByTestId("agent-approval-policy")).toContainText(
    "AI 추천이나 독립 검증 통과를 의미하지 않으며",
  );
  await expect(approval.getByTestId("agent-approval-policy")).toContainText(
    "실제 Paper 시작에는 별도 승인이 필요합니다",
  );
  const prepareResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const prepareResponse = await prepareResponsePromise;
  const prepareText = await prepareResponse.text();
  expect(prepareResponse.ok(), prepareText).toBe(true);
  const prepareBody = JSON.parse(prepareText) as {
    entityMemory?: { paperSessionId?: string | null };
  };

  const listResponse = await page.request.get(`${origin}/api/rextora/paper/session`);
  expect(listResponse.ok()).toBe(true);
  const listBody = await listResponse.json() as {
    data?: { active?: { id?: string; strategyId?: string; ownerUserId?: string; status?: string; exchangeCalled?: boolean; sourceResearchJobId?: string | null } };
  };
  const prepared = listBody.data?.active;
  expect(prepared).toMatchObject({
    strategyId: strategy.id,
    ownerUserId,
    status: "pending_approval",
    exchangeCalled: false,
    symbol: "BTCUSDT",
    timeframe: "15m",
  });
  expect(prepared?.id).toBeTruthy();
  const preparedId = prepared!.id!;
  preparedPaperFixture = { id: preparedId, rootDir: path.join(dataRoot, "paper-sessions") };
  expect(prepareBody.entityMemory?.paperSessionId).toBe(preparedId);
  await page.getByTestId("global-agent-close").click();

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/paper-trading?sessionId=${encodeURIComponent(preparedId)}`);
  await expect(page.getByTestId("paper-approval-pending-copy")).toBeVisible();
  await expect(page.getByTestId("paper-start")).toBeVisible();
  await expectNoAxeViolations(page, "desktop pending Paper approval");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/paper-trading?sessionId=${encodeURIComponent(preparedId)}`);
  await expect(page.getByTestId("paper-approval-pending-copy")).toBeVisible();
  await expect(page.getByTestId("paper-start")).toBeVisible();
  await expectNoAxeViolations(page, "mobile pending Paper approval");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const pageStartResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/rextora/paper/session/${preparedId}`) &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.action === "approve",
  );
  await page.getByTestId("paper-start").focus();
  await expect(page.getByTestId("paper-start")).toBeFocused();
  await page.keyboard.press("Enter");
  const pageStartResponse = await pageStartResponsePromise;
  expect(pageStartResponse.request().postDataJSON()?.idempotencyKey).toMatch(/^paper-ui-/);
  const startText = await pageStartResponse.text();
  expect(pageStartResponse.ok(), startText).toBe(true);
  const startBody = await pageStartResponse.json() as {
    data?: { session?: { id?: string; strategyId?: string; status?: string; exchangeCalled?: boolean; sourceResearchJobId?: string | null } };
  };
  expect(startBody.data?.session).toMatchObject({
    id: preparedId,
    strategyId: strategy.id,
    status: "active",
    exchangeCalled: false,
  });
  expect(startBody.data?.session?.sourceResearchJobId).toBe(prepared?.sourceResearchJobId ?? null);
  const paperRuntimeResponse = await page.request.get(`${origin}/api/rextora/bot/status`);
  expect(paperRuntimeResponse.ok()).toBe(true);
  const paperRuntimeBody = await paperRuntimeResponse.json() as {
    data?: {
      runtime?: { running?: boolean; mode?: string };
      bot?: { running?: boolean; mode?: string };
    };
  };
  expect(paperRuntimeBody.data).toMatchObject({
    runtime: { running: true, mode: "PAPER" },
    bot: { running: true, mode: "PAPER" },
  });
  const readPaperEvaluationEvidence = async () => {
    const response = await page.request.get(
      `${origin}/api/rextora/paper/session/${encodeURIComponent(preparedId)}`,
    );
    if (!response.ok()) return null;
    const body = await response.json() as {
      data?: {
        session?: {
          status?: string;
          exchangeCalled?: boolean;
          evaluationTrackingStartedAt?: string | null;
          evaluationCount?: number;
          rejectedEvaluationCount?: number;
          evaluationCursors?: Array<{
            key?: string;
            candleOpenTime?: number;
            passed?: boolean;
            marketDataSource?: string;
          }>;
        };
      };
    };
    const session = body.data?.session;
    const btc15mCursor = session?.evaluationCursors?.find((cursor) => {
      try {
        const identity = JSON.parse(cursor.key ?? "null") as unknown[];
        return identity[2] === "BTCUSDT" && identity[3] === "15m";
      } catch {
        return false;
      }
    });
    return {
      status: session?.status,
      exchangeCalled: session?.exchangeCalled,
      evaluationTrackingStartedAt: session?.evaluationTrackingStartedAt,
      evaluationCount: session?.evaluationCount,
      rejectedEvaluationCount: session?.rejectedEvaluationCount,
      cursor: btc15mCursor,
    };
  };
  await expect.poll(readPaperEvaluationEvidence, {
    timeout: 30_000,
    intervals: [250, 500, 1_000, 2_000],
  }).toMatchObject({
    status: "active",
    exchangeCalled: false,
    evaluationTrackingStartedAt: expect.any(String),
    evaluationCount: expect.any(Number),
    rejectedEvaluationCount: expect.any(Number),
    cursor: expect.objectContaining({
      candleOpenTime: expect.any(Number),
      passed: expect.any(Boolean),
      marketDataSource: "binance",
    }),
  });

  await page.reload();
  await expect(page.getByTestId("paper-session-state-chip")).toHaveText("모의매매 실행 중");
  await expect(page.getByTestId("paper-session-pause")).toBeVisible();
  await expectNoAxeViolations(page, "mobile active Paper monitoring");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(page.getByTestId("paper-open-position")).toHaveCount(0);
  const emptyPaperDashboardResponse = await page.request.get(
    `${origin}/api/rextora/trading/dashboard`,
  );
  expect(emptyPaperDashboardResponse.ok()).toBe(true);
  const emptyPaperDashboard = await emptyPaperDashboardResponse.json() as {
    data?: { status?: { paperPositions?: Array<{ symbol?: string }> } };
  };
  expect(emptyPaperDashboard.data?.status?.paperPositions).toEqual([]);

  await page.goto("/dashboard");
  const agentSessionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(agentSessionId)}`,
  );
  expect(agentSessionResponse.ok()).toBe(true);
  const agentSessionBody = await agentSessionResponse.json() as {
    session?: { entityMemory?: { paperSessionId?: string | null } };
    activePaperStatus?: {
      id?: string;
      status?: string;
      exchangeCalled?: boolean;
      unrealizedPnlAvailable?: boolean;
      unrealizedPnlUsdt?: number | null;
      openPositionCount?: number | null;
      evaluationCount?: number | null;
      rejectedEvaluationCount?: number | null;
      signalCount?: number | null;
      evaluationTrackingStartedAt?: string | null;
    } | null;
  };
  expect(agentSessionBody.session?.entityMemory?.paperSessionId).toBe(preparedId);
  expect(agentSessionBody.activePaperStatus).toMatchObject({
    id: preparedId,
    status: "active",
    exchangeCalled: false,
  });
  expect(typeof agentSessionBody.activePaperStatus?.unrealizedPnlAvailable).toBe("boolean");
  if (agentSessionBody.activePaperStatus?.evaluationTrackingStartedAt) {
    expect(Number.isSafeInteger(agentSessionBody.activePaperStatus.evaluationCount)).toBe(true);
    expect(Number.isSafeInteger(agentSessionBody.activePaperStatus.rejectedEvaluationCount)).toBe(true);
    expect(Number.isSafeInteger(agentSessionBody.activePaperStatus.signalCount)).toBe(true);
  } else {
    expect(agentSessionBody.activePaperStatus?.evaluationCount).toBeNull();
    expect(agentSessionBody.activePaperStatus?.rejectedEvaluationCount).toBeNull();
    expect(agentSessionBody.activePaperStatus?.signalCount).toBeNull();
  }
  if (agentSessionBody.activePaperStatus?.unrealizedPnlAvailable) {
    expect(Number.isFinite(agentSessionBody.activePaperStatus.unrealizedPnlUsdt)).toBe(true);
    expect(agentSessionBody.activePaperStatus.openPositionCount).not.toBeNull();
  } else {
    expect(agentSessionBody.activePaperStatus?.unrealizedPnlUsdt).toBeNull();
  }
  await page.getByTestId("global-agent-fab").click();
  const monitoringDrawer = page.getByTestId("global-agent-drawer");
  await monitoringDrawer.getByTestId("agent-details-toggle").click();
  const evaluationCount = monitoringDrawer.getByTestId("agent-paper-evaluation-count");
  const rejectedEvaluationCount = monitoringDrawer.getByTestId("agent-paper-rejected-evaluation-count");
  const workspacePaperPnl = monitoringDrawer.getByTestId("agent-paper-unrealized-pnl");
  await expect.poll(async () => {
    const latestResponse = await page.request.get(
      `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(agentSessionId)}`,
    );
    if (!latestResponse.ok()) return { countsMatch: false, pnlMatch: false };
    const latestBody = await latestResponse.json() as {
      activePaperStatus?: {
        unrealizedPnlAvailable?: boolean;
        unrealizedPnlUsdt?: number | null;
        evaluationCount?: number | null;
        rejectedEvaluationCount?: number | null;
        evaluationTrackingStartedAt?: string | null;
      } | null;
    };
    const paper = latestBody.activePaperStatus;
    const trackingStarted = Boolean(
      paper?.evaluationTrackingStartedAt &&
      Number.isFinite(Date.parse(paper.evaluationTrackingStartedAt)),
    );
    const expectedEvaluationCount = trackingStarted && Number.isSafeInteger(paper?.evaluationCount)
      ? `${paper?.evaluationCount}회`
      : trackingStarted
        ? "기록 없음"
        : "추적 전";
    const expectedRejectedCount = trackingStarted && Number.isSafeInteger(paper?.rejectedEvaluationCount)
      ? `${paper?.rejectedEvaluationCount}회`
      : trackingStarted
        ? "기록 없음"
        : "추적 전";
    const pnlValue = paper?.unrealizedPnlUsdt;
    const expectedPnl = paper?.unrealizedPnlAvailable && typeof pnlValue === "number" && Number.isFinite(pnlValue)
      ? `${pnlValue > 0 ? "+" : ""}${new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2 }).format(pnlValue)} USDT · 저장된 포지션 기준`
      : "저장된 포지션 자료 없음";
    return {
      countsMatch:
        await evaluationCount.innerText() === expectedEvaluationCount &&
        await rejectedEvaluationCount.innerText() === expectedRejectedCount,
      pnlMatch: await workspacePaperPnl.innerText() === expectedPnl,
    };
  }, { timeout: 30_000 }).toEqual({ countsMatch: true, pnlMatch: true });
  await monitoringDrawer.getByTestId("agent-details-toggle").click();
  const monitoringInput = monitoringDrawer.getByTestId("agent-input-textarea");
  const monitoringQuery = "현재 모의매매 상태와 성과 알려줘";
  await monitoringInput.fill(monitoringQuery);
  const monitoringResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === monitoringQuery,
  );
  await monitoringDrawer.getByTestId("agent-input-send").click();
  const monitoringResponse = await monitoringResponsePromise;
  const monitoringText = await monitoringResponse.text();
  expect(monitoringResponse.ok(), monitoringText).toBe(true);
  const monitoringBody = JSON.parse(monitoringText) as {
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    facts?: Array<{ labelKo?: string; value?: string; source?: string }>;
  };
  expect(monitoringBody.conversationRoute).toMatchObject({
    requestedReadTools: ["paper.session"],
    requestedWriteTools: [],
  });
  expect(monitoringBody.facts).toEqual(expect.arrayContaining([
    expect.objectContaining({ labelKo: "Paper 세션 상태", value: "실행 중", source: "paper_session_store" }),
    expect.objectContaining({ labelKo: "Paper 실행 방식", value: "시뮬레이션 · 실제 거래소 호출 없음", source: "paper_session_store" }),
    expect.objectContaining({ labelKo: "Paper 실현 손익", source: "paper_session_store" }),
    expect.objectContaining({ labelKo: "Paper 실현 최대 낙폭", source: "paper_session_store" }),
  ]));
  const evaluationFacts = monitoringBody.facts?.filter((fact) =>
    fact.labelKo === "Paper 기록된 평가 수" || fact.labelKo === "Paper 평가 이력",
  ) ?? [];
  expect(evaluationFacts).toHaveLength(1);
  expect(evaluationFacts[0]?.source).toBe("paper_session_store");
  if (evaluationFacts[0]?.labelKo === "Paper 기록된 평가 수") {
    expect(evaluationFacts[0]?.labelKo).toBe("Paper 기록된 평가 수");
    expect(evaluationFacts[0]?.value).toContain("추적 시작");
  } else {
    expect(evaluationFacts[0]?.labelKo).toBe("Paper 평가 이력");
    expect(evaluationFacts[0]?.value).toContain("확인할 수 없습니다");
  }

  await page.goto(`/paper-trading?sessionId=${encodeURIComponent(preparedId)}`);
  const pauseResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/rextora/paper/session/${preparedId}`) &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.action === "pause",
  );
  await page.getByTestId("paper-session-pause").click();
  const pauseResponse = await pauseResponsePromise;
  expect(pauseResponse.request().postDataJSON()?.idempotencyKey).toMatch(/^paper-ui-/);
  expect(pauseResponse.ok(), await pauseResponse.text()).toBe(true);
  const pauseBody = await pauseResponse.json() as {
    data?: { session?: { id?: string; status?: string; exchangeCalled?: boolean } };
  };
  expect(pauseBody.data?.session).toMatchObject({
    id: preparedId,
    status: "paused",
    exchangeCalled: false,
  });
  await expectNoAxeViolations(page, "mobile paused Paper session");

  const resumeResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/rextora/paper/session/${preparedId}`) &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.action === "resume",
  );
  await page.getByTestId("paper-session-resume").focus();
  await expect(page.getByTestId("paper-session-resume")).toBeFocused();
  await page.keyboard.press("Enter");
  const resumeResponse = await resumeResponsePromise;
  expect(resumeResponse.request().postDataJSON()?.idempotencyKey).toMatch(/^paper-ui-/);
  expect(resumeResponse.ok(), await resumeResponse.text()).toBe(true);
  const resumeBody = await resumeResponse.json() as {
    data?: { session?: { id?: string; status?: string; exchangeCalled?: boolean } };
  };
  expect(resumeBody.data?.session).toMatchObject({
    id: preparedId,
    status: "active",
    exchangeCalled: false,
  });

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/dashboard");
  await page.getByTestId("global-agent-fab").click();
  const resumedMonitoringDrawer = page.getByTestId("global-agent-drawer");
  const jobsBeforeProposalResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(jobsBeforeProposalResponse.ok()).toBe(true);
  const jobsBeforeProposal = await jobsBeforeProposalResponse.json() as { data?: unknown[] };
  expect(Array.isArray(jobsBeforeProposal.data)).toBe(true);
  const followUpInput = resumedMonitoringDrawer.getByTestId("agent-input-textarea");
  const followUpQuery = "이 모의매매 세션의 실제 기록을 검토해서 후속 탐색안을 제안해줘. 탐색을 생성하거나 시작하지 마.";
  await followUpInput.fill(followUpQuery);
  const followUpRequestPromise = page.waitForRequest((request) =>
    request.url().endsWith("/api/rextora/agent") &&
    request.method() === "POST" &&
    request.postDataJSON()?.query === followUpQuery,
  );
  const followUpResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === followUpQuery,
  );
  await resumedMonitoringDrawer.getByTestId("agent-input-send").click();
  const followUpRequest = await followUpRequestPromise;
  expect(followUpRequest.postDataJSON()?.entityMemory?.paperSessionId).toBe(preparedId);
  const followUpResponse = await followUpResponsePromise;
  expect(followUpResponse.ok()).toBe(true);
  const followUpBody = await followUpResponse.json() as {
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    facts?: Array<{ labelKo?: string; value?: string; source?: string }>;
    executionResult?: unknown;
  };
  expect(followUpBody.conversationRoute).toMatchObject({
    requestedReadTools: ["paper.follow_up_proposal"],
    requestedWriteTools: [],
  });
  expect(followUpBody.facts).toEqual(expect.arrayContaining([
    expect.objectContaining({ labelKo: "실현 손익", source: "paper_session_store" }),
    expect.objectContaining({ labelKo: "Paper 신호 수", value: expect.stringMatching(/^\d+회 \/ 평가 \d+회$/), source: "paper_session_store" }),
    expect.objectContaining({ labelKo: "모의매매에서 확인된 약점", source: "paper_session_store" }),
    expect.objectContaining({ labelKo: "후속 탐색 제안", source: "system_status" }),
    expect.objectContaining({ labelKo: "실행 상태", value: expect.stringContaining('"jobCreated":false'), source: "system_status" }),
    expect.objectContaining({ labelKo: "연결 Backtest 기준 상태", value: "연결된 저장 Backtest 없음", source: "backtest_store" }),
  ]));
  expect(followUpBody.executionResult).toBeUndefined();
  const jobsAfterProposalResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(jobsAfterProposalResponse.ok()).toBe(true);
  const jobsAfterProposal = await jobsAfterProposalResponse.json() as { data?: unknown[] };
  expect(Array.isArray(jobsAfterProposal.data)).toBe(true);
  expect(jobsAfterProposal.data ?? []).toHaveLength(jobsBeforeProposal.data?.length ?? 0);

  const followUpEnd = new Date();
  followUpEnd.setUTCDate(followUpEnd.getUTCDate() - 14);
  const followUpStart = new Date(followUpEnd);
  followUpStart.setUTCDate(followUpStart.getUTCDate() - 7);
  const followUpPeriod = `${followUpStart.toISOString().slice(0, 10)}부터 ${followUpEnd.toISOString().slice(0, 10)}까지`;
  const followUpPlanQuery = `이 제안과 모의매매 기록을 바탕으로 약점을 보완하는 전략 탐색 계획을 준비해줘. 분석 기간은 ${followUpPeriod}로 하고 후보 최대 1개, 최대 실험 1회, 탐색을 최대 60초 이내로 제한해. 승인 전에는 탐색을 생성하거나 시작하지 마.`;
  const followUpPlanResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === followUpPlanQuery,
  );
  await followUpInput.fill(followUpPlanQuery);
  await resumedMonitoringDrawer.getByTestId("agent-input-send").click();
  const followUpPlanResponse = await followUpPlanResponsePromise;
  const followUpPlanText = await followUpPlanResponse.text();
  expect(followUpPlanResponse.ok(), followUpPlanText).toBe(true);
  const followUpPlanBody = JSON.parse(followUpPlanText) as {
    proposedAction?: { actionType?: string; requiresApproval?: boolean } | null;
    plan?: {
      requiresApproval?: boolean;
      typedCommand?: {
        parameters?: {
          createBody?: {
            researchBasis?: {
              source?: string;
              paperSessionId?: string;
              strategyId?: string;
            };
            symbols?: string[];
            timeframe?: string;
          };
        };
      } | null;
    } | null;
    conversationRoute?: { mode?: string; requestedReadTools?: string[]; requestedWriteTools?: string[]; requiresApproval?: boolean };
    facts?: Array<{ labelKo?: string; value?: string; source?: string }>;
    executionResult?: unknown;
  };
  expect(followUpPlanBody.conversationRoute).toMatchObject({
    mode: "PLAN_AND_APPROVE",
    requestedReadTools: ["paper.follow_up_proposal"],
    requestedWriteTools: ["search.create", "search.start"],
    requiresApproval: true,
  });
  expect(followUpPlanBody.proposedAction?.requiresApproval, JSON.stringify(followUpPlanBody)).toBe(true);
  expect(followUpPlanBody.plan?.requiresApproval).toBe(true);
  expect(followUpPlanBody.plan?.typedCommand?.parameters?.createBody?.researchBasis).toMatchObject({
    source: "paper",
    paperSessionId: preparedId,
    strategyId: strategy.id,
  });
  expect({
    symbols: followUpPlanBody.plan?.typedCommand?.parameters?.createBody?.symbols,
    timeframe: followUpPlanBody.plan?.typedCommand?.parameters?.createBody?.timeframe,
  }, followUpPlanText).toEqual({ symbols: ["BTCUSDT"], timeframe: "15m" });
  expect(followUpPlanBody.facts).toEqual(expect.arrayContaining([
    expect.objectContaining({ labelKo: "제안 근거 유형", value: "paper_supplement", source: "system_status" }),
    expect.objectContaining({ labelKo: "모의매매에서 확인된 약점", source: "paper_session_store" }),
    expect.objectContaining({ labelKo: "초안 심볼", value: "BTCUSDT", source: "strategy_search_jobs" }),
  ]));
  expect(followUpPlanBody.facts).toEqual(expect.arrayContaining([
    expect.objectContaining({ labelKo: "데이터 공백", value: expect.stringContaining("저장된 Paper 기록") }),
  ]));
  expect(followUpPlanBody.executionResult).toBeUndefined();
  await expect(resumedMonitoringDrawer.getByTestId("agent-approval-center")).toBeVisible();
  const jobsAfterPlanResponse = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(jobsAfterPlanResponse.ok()).toBe(true);
  const jobsAfterPlan = await jobsAfterPlanResponse.json() as { data?: unknown[] };
  expect(jobsAfterPlan.data ?? []).toHaveLength(jobsBeforeProposal.data?.length ?? 0);
  const paperAfterPlanResponse = await page.request.get(`${origin}/api/rextora/paper/session`);
  expect(paperAfterPlanResponse.ok()).toBe(true);
  const paperAfterPlan = await paperAfterPlanResponse.json() as {
    data?: { active?: { id?: string; status?: string; exchangeCalled?: boolean } | null };
  };
  expect(paperAfterPlan.data?.active).toMatchObject({
    id: preparedId,
    status: "active",
    exchangeCalled: false,
  });

  const followUpExecutionResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await resumedMonitoringDrawer.getByTestId("agent-approval-center")
    .getByTestId("agent-approval-approve").click();
  const followUpExecutionResponse = await followUpExecutionResponsePromise;
  const followUpExecutionText = await followUpExecutionResponse.text();
  expect(followUpExecutionResponse.ok(), followUpExecutionText).toBe(true);
  const followUpExecutionBody = JSON.parse(followUpExecutionText) as {
    executionResult?: { jobId?: string | null; executionStatus?: string; alreadyExecuted?: boolean };
  };
  const followUpJobId = followUpExecutionBody.executionResult?.jobId;
  expect(followUpJobId, followUpExecutionText).toBeTruthy();
  expect(followUpExecutionBody.executionResult).toMatchObject({
    executionStatus: "succeeded",
    alreadyExecuted: false,
  });

  await expect.poll(async () => {
    const response = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(followUpJobId!)}`,
    );
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { ownerUserId?: string; status?: string; failureMessage?: string | null } };
    expect(body.data?.ownerUserId).toBe(ownerUserId);
    return body.data?.status === "failed"
      ? `failed: ${body.data.failureMessage ?? "failure reason unavailable"}`
      : body.data?.status ?? "missing";
  }, { timeout: 90_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const persistedFollowUpPlan = getSearchPlan(followUpJobId!, {
    rootDir: path.join(dataRoot, "strategy-search"),
  });
  expect(persistedFollowUpPlan?.paperResearchBasis).toMatchObject({
    version: 1,
    source: "paper",
    paperSessionId: preparedId,
    strategyId: strategy.id,
    strategyHash: strategy.strategyHash,
    symbol: "BTCUSDT",
    timeframe: "15m",
  });
  expect(persistedFollowUpPlan).toMatchObject({
    candidateBudget: 1,
    maxExperiments: 1,
    maxRuntimeMs: 60_000,
  });
  const persistedFollowUpTrials = listSearchTrials(followUpJobId!, {
    rootDir: path.join(dataRoot, "strategy-search"),
  });
  expect(persistedFollowUpTrials).toHaveLength(1);
  expect(persistedFollowUpTrials[0]).toMatchObject({
    jobId: followUpJobId,
    iteration: 0,
    paramsHash: expect.stringMatching(/^[a-f0-9]{12}$/),
  });
  const followUpReportResult = await handleResearchSummary({ jobId: followUpJobId }, {
    sessionId: null,
    userId: ownerUserId!,
    userRole: "ceo",
    approved: false,
    approvalId: null,
    lifecycleContext: null,
    entityMemory: null,
  }) as { report?: unknown };
  const customerFollowUpReport = projectCustomerResearchReport(followUpReportResult.report as never);
  expect(customerFollowUpReport.experiments).toMatchObject({
    persistedTrialCount: persistedFollowUpTrials.length,
    evaluatedCount: 1,
    gatePassedCount: persistedFollowUpTrials.filter((trial) => trial.passed).length,
  });
  expect(customerFollowUpReport.candidates.every((candidate) =>
    persistedFollowUpTrials.some((trial) =>
      trial.jobId === followUpJobId &&
      trial.iteration === candidate.iteration &&
      trial.paramsHash === candidate.paramsHash,
    ),
  )).toBe(true);
  expect(customerFollowUpReport.linkedBacktests).toEqual([]);
  expect(customerFollowUpReport.candidateReviewPolicy?.eligibleCandidateCount).toBe(0);
  expect(customerFollowUpReport.recommendationDecision.kind).toBe("NO_RECOMMENDATION");
  const paperFollowUpEvidence = {
    jobId: followUpJobId,
    persistedTrialCount: persistedFollowUpTrials.length,
    evaluatedCount: customerFollowUpReport.experiments.evaluatedCount,
    gatePassedCount: customerFollowUpReport.experiments.gatePassedCount,
    trialPassed: persistedFollowUpTrials[0]?.passed ?? null,
    searchGateCandidateCount: customerFollowUpReport.experiments.searchGateCandidateCount,
    reportedCandidateCount: customerFollowUpReport.candidates.length,
    linkedBacktestCount: customerFollowUpReport.linkedBacktests.length,
    reviewEligibleCandidateCount: customerFollowUpReport.candidateReviewPolicy?.eligibleCandidateCount ?? null,
    recommendationKind: customerFollowUpReport.recommendationDecision.kind,
    rejectionReasons: customerFollowUpReport.experiments.rejectionReasons,
  };
  const paperFollowUpEvidencePath = test.info().outputPath("paper-follow-up-search-evidence.json");
  fs.mkdirSync(path.dirname(paperFollowUpEvidencePath), { recursive: true });
  fs.writeFileSync(paperFollowUpEvidencePath, JSON.stringify(paperFollowUpEvidence, null, 2), { mode: 0o600 });
  await test.info().attach("paper-follow-up-search-evidence.json", {
    path: paperFollowUpEvidencePath,
    contentType: "application/json",
  });
  expect(customerFollowUpReport.paperFollowUpEvidence).toMatchObject({
    paperSessionId: preparedId,
    strategyName: strategy.name,
    symbol: "BTCUSDT",
    timeframe: "15m",
    paperMetrics: expect.objectContaining({
      tradeCount: expect.any(Number),
    }),
  });
  expect(JSON.stringify(customerFollowUpReport.paperFollowUpEvidence)).not.toContain(strategy.strategyHash);

  await expect.poll(async () => {
    const response = await page.request.get(
      `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(agentSessionId)}`,
    );
    if (!response.ok()) return null;
    const body = await response.json() as { session?: { entityMemory?: { jobId?: string | null } } };
    return body.session?.entityMemory?.jobId ?? null;
  }).toBe(followUpJobId);
  const researchReportQuery = "이 후속 탐색 결과의 실제 평가 수와 검증 한계를 근거와 함께 설명해 주세요.";
  await followUpInput.fill(researchReportQuery);
  const researchReportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === researchReportQuery,
  );
  await resumedMonitoringDrawer.getByTestId("agent-input-send").click();
  const researchReportResponse = await researchReportResponsePromise;
  const researchReportText = await researchReportResponse.text();
  expect(researchReportResponse.ok(), researchReportText).toBe(true);
  const researchReportBody = JSON.parse(researchReportText) as {
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    researchReport?: {
      paperFollowUpEvidence?: {
        paperSessionId?: string;
        strategyName?: string;
        symbol?: string;
        timeframe?: string;
        paperMetrics?: { tradeCount?: number | null };
      } | null;
    } | null;
  };
  expect(researchReportBody.conversationRoute?.requestedReadTools).toContain("research.summary");
  expect(researchReportBody.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
  expect(researchReportBody.researchReport?.paperFollowUpEvidence).toMatchObject({
    paperSessionId: preparedId,
    strategyName: strategy.name,
    symbol: "BTCUSDT",
    timeframe: "15m",
    paperMetrics: { tradeCount: expect.any(Number) },
  });
  expect(researchReportText).not.toContain(strategy.strategyHash);
  const visibleResearchReport = resumedMonitoringDrawer.getByTestId("agent-research-report-summary").last();
  await expect(visibleResearchReport).toBeVisible();
  const visibleReportDetails = visibleResearchReport.getByTestId("agent-research-report-details");
  await visibleReportDetails.locator("summary").click();
  const visibleCandidatePolicy = visibleReportDetails.getByTestId("agent-research-candidate-review-policy");
  await expect(visibleCandidatePolicy).toContainText("모든 필수 검증 근거를 충족한 사용자 검토 후보가 없습니다");
  const visibleRejectedTrials = visibleReportDetails.getByTestId("agent-research-rejected-trials");
  await expect(visibleRejectedTrials).toBeVisible();
  await expect(visibleRejectedTrials).toContainText("추천 후보나 Paper 승인 대상이 아닙니다");
  for (const reason of customerFollowUpReport.experiments.rejectionReasons) {
    await expect(visibleRejectedTrials).toContainText(reason.labelKo);
  }
  const backtestIdsBeforeRejectedCandidateRequestResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?limit=100`,
  );
  expect(backtestIdsBeforeRejectedCandidateRequestResponse.ok()).toBe(true);
  const backtestIdsBeforeRejectedCandidateRequestBody = await backtestIdsBeforeRejectedCandidateRequestResponse.json() as {
    data?: Array<{ id?: string }>;
  };
  const backtestIdsBeforeRejectedCandidateRequest = (backtestIdsBeforeRejectedCandidateRequestBody.data ?? [])
    .map((run) => run.id).sort();
  const rejectedCandidateBacktestQuery = "후보 1 백테스트 계획 준비해줘";
  await followUpInput.fill(rejectedCandidateBacktestQuery);
  const rejectedCandidateBacktestResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === rejectedCandidateBacktestQuery,
  );
  await resumedMonitoringDrawer.getByTestId("agent-input-send").click();
  const rejectedCandidateBacktestResponse = await rejectedCandidateBacktestResponsePromise;
  const rejectedCandidateBacktestText = await rejectedCandidateBacktestResponse.text();
  expect(rejectedCandidateBacktestResponse.ok(), rejectedCandidateBacktestText).toBe(true);
  const rejectedCandidateBacktestBody = JSON.parse(rejectedCandidateBacktestText) as {
    conclusionKo?: string;
    proposedAction?: { requiresApproval?: boolean; parameters?: { toolPlan?: unknown[] } } | null;
    executionResult?: unknown;
  };
  expect(rejectedCandidateBacktestBody.conclusionKo)
    .toContain("후보 근거를 확인할 수 없어 백테스트 승인을 만들지 않았습니다.");
  expect(rejectedCandidateBacktestBody.proposedAction?.requiresApproval).not.toBe(true);
  expect(rejectedCandidateBacktestBody.proposedAction?.parameters?.toolPlan ?? []).toEqual([]);
  expect(rejectedCandidateBacktestBody.executionResult).toBeUndefined();
  const backtestIdsAfterRejectedCandidateRequestResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?limit=100`,
  );
  expect(backtestIdsAfterRejectedCandidateRequestResponse.ok()).toBe(true);
  const backtestIdsAfterRejectedCandidateRequestBody = await backtestIdsAfterRejectedCandidateRequestResponse.json() as {
    data?: Array<{ id?: string }>;
  };
  expect((backtestIdsAfterRejectedCandidateRequestBody.data ?? []).map((run) => run.id).sort())
    .toEqual(backtestIdsBeforeRejectedCandidateRequest);
  const visiblePaperEvidence = visibleReportDetails.getByTestId("agent-research-paper-follow-up-evidence");
  await expect(visiblePaperEvidence).toContainText("모의매매 후속 탐색 근거");
  await expect(visiblePaperEvidence).toContainText("[E2E] isolated 모의매매 approval-flow fixture");
  await expect(visiblePaperEvidence).toContainText("비트코인 · 15분봉");
  await expect(visiblePaperEvidence.getByTestId("agent-research-paper-source-link"))
    .toHaveAttribute("href", `/paper-trading?sessionId=${encodeURIComponent(preparedId)}`);

  await page.goto(`/paper-trading?sessionId=${encodeURIComponent(preparedId)}`);
  const stopResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith(`/api/rextora/paper/session/${preparedId}`) &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.action === "stop",
  );
  await page.getByTestId("paper-session-stop").click();
  const stopResponse = await stopResponsePromise;
  expect(stopResponse.ok(), await stopResponse.text()).toBe(true);
  const stopBody = await stopResponse.json() as {
    data?: { session?: { id?: string; status?: string; exchangeCalled?: boolean } };
  };
  expect(stopBody.data?.session).toMatchObject({
    id: preparedId,
    status: "stopped",
    exchangeCalled: false,
  });

  await page.goto("/dashboard");
  await page.getByTestId("global-agent-fab").click();
  const stoppedMonitoringDrawer = page.getByTestId("global-agent-drawer");
  const stoppedStatusQuery = "현재 모의매매 상태와 성과 알려줘";
  const stoppedStatusRequestPromise = page.waitForRequest((request) =>
    request.url().endsWith("/api/rextora/agent") &&
    request.method() === "POST" &&
    request.postDataJSON()?.query === stoppedStatusQuery,
  );
  const stoppedStatusResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === stoppedStatusQuery,
  );
  await stoppedMonitoringDrawer.getByTestId("agent-input-textarea").fill(stoppedStatusQuery);
  await stoppedMonitoringDrawer.getByTestId("agent-input-send").click();
  const stoppedStatusRequest = await stoppedStatusRequestPromise;
  expect(stoppedStatusRequest.postDataJSON()?.entityMemory?.paperSessionId).toBe(preparedId);
  const stoppedStatusResponse = await stoppedStatusResponsePromise;
  const stoppedStatusText = await stoppedStatusResponse.text();
  expect(stoppedStatusResponse.ok(), stoppedStatusText).toBe(true);
  const stoppedStatusBody = JSON.parse(stoppedStatusText) as {
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    facts?: Array<{ labelKo?: string; value?: string; source?: string }>;
    executionResult?: unknown;
  };
  expect(stoppedStatusBody.conversationRoute).toMatchObject({
    requestedReadTools: ["paper.session"],
    requestedWriteTools: [],
  });
  expect(stoppedStatusBody.facts).toEqual(expect.arrayContaining([
    expect.objectContaining({ labelKo: "Paper 세션 상태", value: "종료", source: "paper_session_store" }),
    expect.objectContaining({ labelKo: "Paper 실행 방식", value: "시뮬레이션 · 실제 거래소 호출 없음", source: "paper_session_store" }),
  ]));
  expect(stoppedStatusBody.executionResult).toBeUndefined();

  await page.goto(`/paper-trading?strategyId=${encodeURIComponent(strategy.id)}`);
  await expect(page.getByTestId("paper-drawdown-alert-threshold-input")).toBeVisible();
  const invalidThresholdPosts: string[] = [];
  const captureInvalidThresholdPost = (request: import("@playwright/test").Request) => {
    if (request.url().endsWith("/api/rextora/paper/session") && request.method() === "POST") {
      invalidThresholdPosts.push(request.url());
    }
  };
  page.on("request", captureInvalidThresholdPost);
  await page.getByTestId("paper-drawdown-alert-threshold-input").fill("25.5");
  await page.getByTestId("paper-start").click();
  await expect(page.getByText("Backtest 대비 낙폭 검토 기준은 1~25%p 범위에서 0.5%p 단위로 설정하세요.")).toBeVisible();
  expect(invalidThresholdPosts).toEqual([]);
  page.off("request", captureInvalidThresholdPost);
  await page.getByTestId("paper-drawdown-alert-threshold-input").fill("3.5");
  const configuredStartResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/paper/session") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.approve === true,
  );
  await page.getByTestId("paper-start").click();
  const configuredStartResponse = await configuredStartResponsePromise;
  const configuredStartText = await configuredStartResponse.text();
  expect(configuredStartResponse.ok(), configuredStartText).toBe(true);
  const configuredStartBody = JSON.parse(configuredStartText) as {
    data?: { session?: { id?: string; status?: string; exchangeCalled?: boolean; drawdownDeviationAlertThresholdPct?: number } };
  };
  expect(configuredStartBody.data?.session).toMatchObject({
    status: "active",
    exchangeCalled: false,
    drawdownDeviationAlertThresholdPct: 3.5,
  });
  const configuredSessionId = configuredStartBody.data?.session?.id;
  expect(configuredSessionId).toBeTruthy();
  const configuredStopResponse = await page.request.post(
    `${origin}/api/rextora/paper/session/${encodeURIComponent(configuredSessionId!)}`,
    {
      data: {
        action: "stop",
        strategyId: strategy.id,
        idempotencyKey: `paper-ui-configured-stop:${configuredSessionId}`,
      },
      headers: { Origin: origin },
    },
  );
  expect(configuredStopResponse.ok(), await configuredStopResponse.text()).toBe(true);
  const configuredStopBody = await configuredStopResponse.json() as {
    data?: { session?: { id?: string; status?: string; drawdownDeviationAlertThresholdPct?: number; exchangeCalled?: boolean } };
  };
  expect(configuredStopBody.data?.session).toMatchObject({
    id: configuredSessionId,
    status: "stopped",
    drawdownDeviationAlertThresholdPct: 3.5,
    exchangeCalled: false,
  });

  const learningResponse = await page.request.get(`${origin}/api/rextora/learning?limit=50`);
  expect(learningResponse.ok()).toBe(true);
  const learningBody = await learningResponse.json() as {
    data?: { logs?: Array<{ eventType?: string; entryReason?: string }> };
  };
  expect(
    learningBody.data?.logs?.filter((log) =>
      log.eventType === "오류" && log.entryReason?.includes("자동매매 스캔 오류"),
    ) ?? [],
  ).toEqual([]);
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
});
