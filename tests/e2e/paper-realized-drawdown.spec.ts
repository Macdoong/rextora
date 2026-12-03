import path from "node:path";
import { expect, test } from "@playwright/test";
import { createStrategy } from "../../src/lib/rextora/strategy/strategyStore";
import {
  activatePaperSession,
  applySafePaperSessionCloseAccounting,
  preparePaperSession,
  stopPaperSession,
} from "../../src/lib/rextora/paper/paperSessionStore";
import { buildPatternSearchDefinition } from "../../src/lib/rextora/strategySearch/patternEventSequence";
import { ORDER_BLOCK_BASE_PARAMS } from "../../src/lib/rextora/strategySearch/patternSearchSpaces";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

let activeFixture: { id: string; rootDir: string } | null = null;

test.afterEach(() => {
  if (activeFixture) {
    stopPaperSession(activeFixture.id, { rootDir: activeFixture.rootDir });
    activeFixture = null;
  }
});

test("Paper page shows persisted realized-only drawdown and its evidence scope", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  process.env.REXTORA_DATA_DIR = path.resolve(dataRoot);
  process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
  process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(dataRoot, "paper-sessions");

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

  // Create and activate only an isolated persisted fixture. activatePaperSession
  // changes the fixture state; it does not start the Paper executor.
  const strategy = createStrategy({
    name: "[E2E] realized drawdown fixture",
    ownerUserId,
    strategyType: "condition_builder",
    definition: buildPatternSearchDefinition({
      candidateId: "e2e-paper-drawdown",
      strategyName: "[E2E] realized drawdown fixture",
      timeframe: "15m",
      params: { ...ORDER_BLOCK_BASE_PARAMS },
      family: "order_block",
    })!,
  });
  const paperRoot = path.join(dataRoot, "paper-sessions");
  const prepared = preparePaperSession(
    { strategyId: strategy.id, ownerUserId, virtualBalance: 10_000 },
    { rootDir: paperRoot },
  );
  activeFixture = { id: prepared.id, rootDir: paperRoot };
  activatePaperSession(prepared.id, { rootDir: paperRoot });
  for (const [closeId, realizedNetUsdt] of [
    ["loss", -1_000],
    ["recovery", 2_000],
    ["new-loss", -2_200],
  ] as const) {
    applySafePaperSessionCloseAccounting({
      paperSessionId: prepared.id,
      paperStrategyId: strategy.id,
      closeId,
      realizedNetUsdt,
      options: { rootDir: paperRoot },
    });
  }

  const persistedResponse = await page.request.get(
    `${origin}/api/rextora/paper/session`,
  );
  expect(persistedResponse.ok()).toBe(true);
  const persistedBody = (await persistedResponse.json()) as {
    data?: { active?: { realizedMaxDrawdownPct?: number; exchangeCalled?: boolean } };
  };
  expect(persistedBody.data?.active).toMatchObject({
    realizedMaxDrawdownPct: 20,
    exchangeCalled: false,
  });

  await page.goto(`/paper-trading?sessionId=${encodeURIComponent(prepared.id)}`);
  const metric = page.getByTestId("paper-realized-drawdown-metric");
  await expect(metric).toBeVisible();
  await expect(page.getByTestId("paper-realized-drawdown-value")).toHaveText(
    "20.00%",
  );
  await expect(page.getByTestId("paper-realized-drawdown-scope")).toContainText(
    "완료 거래 기준 · 미실현 손익 제외",
  );

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(metric).toBeVisible();
  const metricBox = await metric.boundingBox();
  expect(metricBox).not.toBeNull();
  expect(metricBox!.x).toBeGreaterThanOrEqual(0);
  expect(metricBox!.x + metricBox!.width).toBeLessThanOrEqual(390);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);

  await page.getByTestId("agent-context-strip-open").click();
  const monitoringDrawer = page.getByTestId("global-agent-drawer");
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
    conclusionKo?: string;
    explanationKo?: string;
    interpretationKo?: string;
    recommendedActionKo?: string;
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    facts?: Array<{ labelKo?: string; value?: string; source?: string }>;
    executionResult?: unknown;
  };
  expect(monitoringBody.conversationRoute).toMatchObject({
    requestedReadTools: ["paper.session"],
    requestedWriteTools: [],
  });
  expect(monitoringBody.facts).toEqual(expect.arrayContaining([
    expect.objectContaining({ labelKo: "Paper 실현 손익", value: "-1200 USDT", source: "paper_session_store" }),
    expect.objectContaining({ labelKo: "Paper 실현 최대 낙폭", value: "20% (완료 거래 기준)", source: "paper_session_store" }),
    expect.objectContaining({ labelKo: "Paper 낙폭 비교", value: expect.stringContaining("검증된 연결 Backtest 기준이 없어"), source: "paper_session_store" }),
  ]));
  expect(monitoringBody.executionResult).toBeUndefined();
  const customerFacingMonitoring = [
    monitoringBody.conclusionKo,
    monitoringBody.explanationKo,
    monitoringBody.interpretationKo,
    monitoringBody.recommendedActionKo,
    ...(monitoringBody.facts ?? []).flatMap((item) => [item.labelKo, item.value]),
  ].join(" ");
  expect(customerFacingMonitoring).not.toContain(prepared.id);

  await page.route("**/api/rextora/agent", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        conclusionKo: "후속 탐색 제안 준비 완료",
        explanationKo: "저장된 Paper 세션을 기준으로 확인합니다.",
        facts: [
          { labelKo: "[E2E 테스트 전용] 연결 기준", value: "격리된 Paper fixture" },
          { labelKo: "[E2E 테스트 전용] 백테스트 수익률", value: "12.34%" },
        ],
        actions: [],
      }),
    });
  });
  const agentRequestPromise = page.waitForRequest(
    (request) =>
      request.url().includes("/api/rextora/agent") &&
      request.method() === "POST",
  );
  const followUpInput = monitoringDrawer.getByTestId("agent-input-textarea");
  await followUpInput.fill("이 모의매매 세션의 실제 기록을 검토해서 후속 탐색안을 제안해줘");
  await monitoringDrawer.getByTestId("agent-input-send").click();
  const agentRequest = await agentRequestPromise;
  const agentPayload = agentRequest.postDataJSON() as {
    query?: string;
    context?: { paperSessionId?: string };
  };
  expect(agentPayload.query).toContain("후속 탐색안");
  expect(agentPayload.context?.paperSessionId).toBe(prepared.id);
  await expect(page.getByTestId("global-agent-overlay")).toBeVisible();
  const turn = page.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn.getByTestId("agent-evidence-toggle")).toBeVisible();
  await turn.getByTestId("agent-evidence-toggle").click();
  const evidence = turn.getByTestId("agent-evidence-section");
  await expect(evidence).toContainText("[E2E 테스트 전용] 연결 기준");
  await expect(evidence).toContainText("격리된 Paper fixture");
  await expect(evidence).toContainText("[E2E 테스트 전용] 백테스트 수익률");
  await expect(evidence).toContainText("12.34%");
});

test("Paper page refreshes saved monitoring transitions while a session stays selected", async ({ page }) => {
  test.setTimeout(45_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  process.env.REXTORA_DATA_DIR = path.resolve(dataRoot);
  process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
  process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(dataRoot, "paper-sessions");

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const ownerUserId = ((await login.json()) as { data?: { user?: { userId?: string } } }).data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const strategy = createStrategy({ name: "[E2E] monitoring refresh", ownerUserId });
  const paperRoot = path.join(dataRoot, "paper-sessions");
  const prepared = preparePaperSession({ strategyId: strategy.id, ownerUserId }, { rootDir: paperRoot });
  activeFixture = { id: prepared.id, rootDir: paperRoot };

  let transitionPersisted = false;
  let detailReads = 0;
  await page.route(`**/api/rextora/paper/session/${encodeURIComponent(prepared.id)}`, async (route) => {
    detailReads += 1;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        data: {
          monitoringAlerts: {
            status: "available",
            events: transitionPersisted ? [{
              id: "e2e-monitoring-transition",
              transition: "triggered",
              occurredAt: "2026-10-24T00:00:00.000Z",
              differencePercentagePoints: 7,
              thresholdPercentagePoints: 5,
              paperMddPercentage: 15,
              backtestMddPercentage: 8,
            }] : [],
          },
        },
      }),
    });
  });

  await page.goto(`/paper-trading?sessionId=${encodeURIComponent(prepared.id)}`);
  const history = page.getByTestId("paper-session-monitoring-alert-history");
  await expect(history).toContainText("저장된 낙폭 편차 신호가 없습니다.");
  expect(detailReads).toBe(1);

  // Simulate the already-persisted server ledger gaining an advisory transition
  // while this customer remains on the same Paper session page.
  transitionPersisted = true;
  await expect.poll(() => detailReads, { timeout: 15_000 }).toBeGreaterThan(1);
  await expect(history).toContainText("검토 신호 발생");
  await expect(history).toContainText("+7.00%p");
});

test("Paper session switching ignores a late alert-history response from the previous session", async ({ page }) => {
  test.setTimeout(45_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  process.env.REXTORA_DATA_DIR = path.resolve(dataRoot);
  process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
  process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(dataRoot, "paper-sessions");

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const ownerUserId = ((await login.json()) as { data?: { user?: { userId?: string } } }).data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const paperRoot = path.join(dataRoot, "paper-sessions");
  const firstStrategy = createStrategy({ name: "[E2E] first monitoring session", ownerUserId });
  const first = preparePaperSession({ strategyId: firstStrategy.id, ownerUserId }, { rootDir: paperRoot });
  const secondStrategy = createStrategy({ name: "[E2E] second monitoring session", ownerUserId });
  const second = preparePaperSession({ strategyId: secondStrategy.id, ownerUserId }, { rootDir: paperRoot });
  activeFixture = { id: second.id, rootDir: paperRoot };

  let releaseFirstResponse!: () => void;
  let markFirstRequestStarted!: () => void;
  const firstResponseGate = new Promise<void>((resolve) => { releaseFirstResponse = resolve; });
  const firstRequestStarted = new Promise<void>((resolve) => { markFirstRequestStarted = resolve; });
  await page.route("**/api/rextora/paper/session/*", async (route) => {
    const requestedSessionId = new URL(route.request().url()).pathname.split("/").at(-1);
    if (requestedSessionId === first.id) {
      markFirstRequestStarted();
      await firstResponseGate;
    }
    const isFirst = requestedSessionId === first.id;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        data: {
          monitoringAlerts: {
            status: "available",
            events: [{
              id: isFirst ? "first-session-alert" : "second-session-alert",
              transition: "triggered",
              occurredAt: "2026-10-24T00:00:00.000Z",
              differencePercentagePoints: isFirst ? 7 : 3,
              thresholdPercentagePoints: 2,
              paperMddPercentage: isFirst ? 15 : 11,
              backtestMddPercentage: 8,
            }],
          },
        },
      }),
    });
  });

  await page.goto(`/paper-trading?sessionId=${encodeURIComponent(first.id)}`);
  await firstRequestStarted;
  const selector = page.getByTestId("paper-session-select");
  await expect(selector).toBeVisible();
  await selector.selectOption(second.id);
  const history = page.getByTestId("paper-session-monitoring-alert-history");
  await expect(history).toContainText("+3.00%p");
  await expect(history).not.toContainText("+7.00%p");

  releaseFirstResponse();
  await expect(history).toContainText("+3.00%p");
  await expect(history).not.toContainText("+7.00%p");
});
