import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { createStrategy, ensureStrategyStore, updateStrategyDisplayMeta } from "../../src/lib/rextora/strategy/strategyStore";
import {
  activatePaperSession,
  applySafePaperSessionCloseAccounting,
  pausePaperSession,
  resumePaperSession,
  stopPaperSession,
} from "../../src/lib/rextora/paper/paperSessionStore";
import { synchronizePaperMonitoringAlert } from "../../src/lib/rextora/paper/paperMonitoringAlertRuntime";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

let preparedPaperFixture: { id: string; rootDir: string } | null = null;

test.afterEach(() => {
  if (preparedPaperFixture) {
    stopPaperSession(preparedPaperFixture.id, { rootDir: preparedPaperFixture.rootDir });
    preparedPaperFixture = null;
  }
});

test("Paper shows only owner- and strategy-matched saved Backtest baseline without starting execution", async ({ page }) => {
  test.setTimeout(120_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  const paperOrdersBefore = snapshotPaperOrderLedger(dataRoot);
  process.env.REXTORA_DATA_DIR = path.resolve(dataRoot);
  process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
  process.env.REXTORA_BACKTESTS_DIR = path.join(dataRoot, "backtests");
  process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(dataRoot, "paper-sessions");
  ensureStrategyStore();

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const strategy = createStrategy({
    name: "[E2E] Paper baseline evidence fixture",
    ownerUserId,
    strategyType: "safe_params",
    timeframe: "15m",
  });
  const fromOpenTime = Date.UTC(2026, 7, 1, 0, 0);
  const toOpenTime = fromOpenTime + 5 * 24 * 60 * 60 * 1000 - 15 * 60 * 1000;
  const backtestResponse = await page.request.post(`${origin}/api/rextora/backtest/run`, {
    data: {
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime,
      toOpenTime,
      balance: 10_000,
      save: true,
    },
    headers: { Origin: origin },
  });
  const backtestText = await backtestResponse.text();
  expect(backtestResponse.ok(), backtestText).toBe(true);
  const backtestBody = JSON.parse(backtestText) as {
    data?: {
      saved?: { id?: string };
      report?: { totalReturn?: number; mdd?: number; tradeCount?: number; profitFactor?: number };
    };
  };
  const backtestRunId = backtestBody.data?.saved?.id;
  expect(backtestRunId).toBeTruthy();
  expect(backtestBody.data?.report).toBeTruthy();

  const prepareResponse = await page.request.post(`${origin}/api/rextora/paper/session`, {
    data: {
      strategyId: strategy.id,
      backtestRunId,
      symbol: "BTCUSDT",
      timeframe: "15m",
      requireApproval: true,
    },
    headers: { Origin: origin },
  });
  const prepareText = await prepareResponse.text();
  expect(prepareResponse.status(), prepareText).toBe(201);
  const prepareBody = JSON.parse(prepareText) as {
    data?: { session?: { id?: string; status?: string; strategyId?: string; strategyHash?: string; exchangeCalled?: boolean } };
  };
  const prepared = prepareBody.data?.session;
  expect(prepared).toMatchObject({
    status: "pending_approval",
    strategyId: strategy.id,
    strategyHash: strategy.strategyHash,
    exchangeCalled: false,
  });
  expect(prepared?.id).toBeTruthy();
  preparedPaperFixture = { id: prepared!.id!, rootDir: path.join(dataRoot, "paper-sessions") };

  updateStrategyDisplayMeta(strategy.id, { name: "[E2E] Renamed baseline fixture" });
  const listedResponse = await page.request.get(`${origin}/api/rextora/paper/session`);
  expect(listedResponse.ok(), await listedResponse.text()).toBe(true);
  const listedBody = await listedResponse.json() as {
    data?: { sessions?: Array<{ id?: string; backtestBaseline?: Record<string, unknown> }> };
  };
  const listedSession = listedBody.data?.sessions?.find((item) => item.id === prepared!.id);
  expect(listedSession?.backtestBaseline).toMatchObject({
    status: "verified",
    symbol: "BTCUSDT",
    timeframe: "15m",
    metrics: {
      totalReturn: backtestBody.data?.report?.totalReturn,
      mdd: backtestBody.data?.report?.mdd,
      tradeCount: backtestBody.data?.report?.tradeCount,
      profitFactor: backtestBody.data?.report?.profitFactor,
    },
  });
  const baselineJson = JSON.stringify(listedSession?.backtestBaseline);
  expect(baselineJson).not.toContain(backtestRunId);
  expect(baselineJson).not.toContain(strategy.strategyHash);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/paper-trading?sessionId=${encodeURIComponent(prepared!.id!)}`);
  const baselineCard = page.getByTestId("paper-backtest-baseline");
  await expect(baselineCard).toBeVisible();
  await expect(baselineCard).toContainText("Binance 과거 데이터");
  await expect(baselineCard).toContainText("백테스트 수익률");
  await expect(baselineCard).toContainText("백테스트 MDD");
  await expect(baselineCard).toContainText("실제 캔들 (UTC)");
  await expect(baselineCard).toContainText(`${((backtestBody.data!.report!.totalReturn ?? 0) * 100).toFixed(2)}%`);
  await expect(page.getByTestId("paper-approval-pending-copy")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  const savedPaper = await page.request.get(`${origin}/api/rextora/paper/session/${prepared!.id}`);
  expect(savedPaper.ok(), await savedPaper.text()).toBe(true);
  const savedPaperBody = await savedPaper.json() as {
    data?: { session?: { status?: string; exchangeCalled?: boolean }; backtestBaseline?: Record<string, unknown> };
  };
  expect(savedPaperBody.data?.session).toMatchObject({ status: "pending_approval", exchangeCalled: false });
  expect(savedPaperBody.data?.backtestBaseline).toEqual(listedSession?.backtestBaseline);
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);

  // Fixture-only activation updates the isolated session record but does not
  // start the Paper executor. A persisted close then exercises the real
  // owner/strategy-matched Backtest deviation read path in AI Desk.
  const paperRoot = path.join(dataRoot, "paper-sessions");
  const activePaper = activatePaperSession(prepared!.id!, { rootDir: paperRoot });
  expect(activePaper).toMatchObject({ status: "active", exchangeCalled: false });
  const baselineMddPct = Math.abs(backtestBody.data?.report?.mdd ?? 0) * 100;
  const targetPaperMddPct = Math.min(99, baselineMddPct + 10);
  const paperLossUsdt = -(targetPaperMddPct * 100);
  const accountedPaper = applySafePaperSessionCloseAccounting({
    paperSessionId: prepared!.id!,
    paperStrategyId: strategy.id,
    closeId: `e2e-paper-drawdown-${prepared!.id}`,
    realizedNetUsdt: paperLossUsdt,
    options: { rootDir: paperRoot },
  });
  expect(accountedPaper?.realizedMaxDrawdownPct).toBeCloseTo(targetPaperMddPct, 6);
  expect(synchronizePaperMonitoringAlert(prepared!.id!)).toBe("triggered");
  // The Paper page was kept open above: its owner-backed alert history should
  // refresh from the persisted transition without navigation or reload.
  const paperPageAlertHistory = page.getByTestId("paper-session-monitoring-alert-history");
  await expect(paperPageAlertHistory).toContainText("검토 신호 발생", { timeout: 12_000 });
  await expect(paperPageAlertHistory).toContainText("+10.00%p");
  expect(synchronizePaperMonitoringAlert(prepared!.id!)).toBe("unchanged");
  const paperStoreOptions = { rootDir: paperRoot };
  pausePaperSession(prepared!.id!, paperStoreOptions);
  expect(synchronizePaperMonitoringAlert(prepared!.id!)).toBe("unchanged");
  resumePaperSession(prepared!.id!, paperStoreOptions);
  expect(synchronizePaperMonitoringAlert(prepared!.id!)).toBe("unchanged");

  const monitoringResponse = await page.request.post(`${origin}/api/rextora/agent`, {
    data: {
      query: "선택한 모의매매 세션의 저장된 검토 신호를 알려줘",
      entityMemory: { paperSessionId: prepared!.id },
    },
  });
  const monitoringText = await monitoringResponse.text();
  expect(monitoringResponse.ok(), monitoringText).toBe(true);
  const monitoringBody = JSON.parse(monitoringText) as {
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    facts?: Array<{ labelKo?: string; value?: string; source?: string }>;
    recommendedActionKo?: string;
    executionResult?: unknown;
    proposedAction?: unknown;
  };
  expect(monitoringBody.conversationRoute).toMatchObject({
    requestedReadTools: ["paper.session"],
    requestedWriteTools: [],
  });
  const drawdownFact = monitoringBody.facts?.find((fact) => fact.labelKo === "Paper 낙폭 비교");
  expect(drawdownFact?.source).toBe("paper_session_store");
  expect(drawdownFact?.value).toContain("검토 신호");
  expect(drawdownFact?.value).toContain("자동 중지 한도는 아님");
  const savedAlertFact = monitoringBody.facts?.find((fact) => fact.labelKo === "저장된 Paper 검토 신호");
  expect(savedAlertFact?.value).toContain("검토 신호 발생 · +10.00%p");
  expect(savedAlertFact?.value).toContain("기준 5.00%p");
  expect(monitoringBody.recommendedActionKo)
    .toContain("완료 거래와 연결 Backtest 범위를 검토");
  expect(monitoringBody.recommendedActionKo)
    .toContain("후속 탐색안은 별도 승인 전까지 생성·실행되지 않습니다");
  expect(monitoringBody.executionResult).toBeUndefined();
  expect(monitoringBody.proposedAction).toBeNull();

  const paperMonitorResponse = await page.request.get(`${origin}/api/rextora/paper/session?active=1`);
  expect(paperMonitorResponse.ok(), await paperMonitorResponse.text()).toBe(true);
  const paperMonitorBody = await paperMonitorResponse.json() as {
    data?: {
      active?: { id?: string; exchangeCalled?: boolean } | null;
      monitoring?: {
        id?: string;
        exchangeCalled?: boolean;
        heartbeatFreshness?: { state?: string } | null;
        drawdownComparison?: { alert?: boolean };
      } | null;
      monitoringAlerts?: {
        status?: string;
        events?: Array<{
          transition?: string;
          differencePercentagePoints?: number;
          thresholdPercentagePoints?: number;
          paperMddPercentage?: number;
          backtestMddPercentage?: number;
        }>;
      };
    };
  };
  expect(paperMonitorBody.data?.active).toMatchObject({ id: prepared!.id, exchangeCalled: false });
  expect(paperMonitorBody.data?.monitoring).toMatchObject({
    id: prepared!.id,
    exchangeCalled: false,
    heartbeatFreshness: { state: "fresh" },
    drawdownComparison: { alert: true },
  });
  expect(paperMonitorBody.data?.monitoringAlerts).toMatchObject({
    status: "available",
    events: [expect.objectContaining({
      transition: "triggered",
      differencePercentagePoints: 10,
      thresholdPercentagePoints: 5,
      paperMddPercentage: targetPaperMddPct,
      backtestMddPercentage: Number(baselineMddPct.toFixed(4)),
    })],
  });

  await page.goto("/alerts");
  const alertsPaperMonitor = page.getByTestId("alerts-paper-monitoring");
  await expect(alertsPaperMonitor).toBeVisible();
  await expect(alertsPaperMonitor).toContainText("완료 거래 기준 Paper MDD가 연결 Backtest보다 +10.00%p 높습니다");
  await expect(alertsPaperMonitor.getByTestId("paper-monitoring-alert-history"))
    .toContainText("검토 신호 발생");
  await expect(alertsPaperMonitor.getByTestId("paper-monitoring-alert-history"))
    .toContainText("기준 5.00%p");
  await expect(alertsPaperMonitor).not.toContainText("Paper 실행 확인 기록이 없습니다");
  await expect(alertsPaperMonitor).toContainText("자동 중지 또는 Telegram 발송을 의미하지 않습니다");

  await page.goto("/dashboard");
  await page.getByTestId("global-agent-fab").click();
  const agentDrawer = page.getByTestId("global-agent-drawer");
  await agentDrawer.getByTestId("agent-details-toggle").click();
  await expect(agentDrawer.getByTestId("agent-paper-drawdown-comparison"))
    .toContainText("검토 신호");
  await expect(agentDrawer.getByTestId("agent-paper-drawdown-comparison"))
    .toContainText("자동 중지 한도는 아닙니다");
  stopPaperSession(prepared!.id!, paperStoreOptions, "isolated_e2e_complete");
  expect(synchronizePaperMonitoringAlert(prepared!.id!)).toBe("unchanged");
  const stoppedSessionResponse = await page.request.post(`${origin}/api/rextora/agent`, {
    data: {
      query: "현재 모의매매 상태와 성과 알려줘",
      entityMemory: { paperSessionId: prepared!.id },
    },
  });
  const stoppedSessionText = await stoppedSessionResponse.text();
  expect(stoppedSessionResponse.ok(), stoppedSessionText).toBe(true);
  const stoppedSessionBody = JSON.parse(stoppedSessionText) as {
    facts?: Array<{ labelKo?: string; value?: string }>;
  };
  expect(stoppedSessionBody.facts?.find((fact) => fact.labelKo === "Paper 세션 상태")?.value)
    .toBe("종료");
  expect(stoppedSessionBody.facts?.find((fact) => fact.labelKo === "저장된 Paper 검토 신호")?.value)
    .toContain("검토 신호 발생 · +10.00%p");

  await page.goto(`/paper-trading?sessionId=${encodeURIComponent(prepared!.id!)}`);
  const selectedSessionHistory = page.getByTestId("paper-session-monitoring-alert-history");
  await expect(selectedSessionHistory).toBeVisible();
  await expect(selectedSessionHistory).toContainText("검토 신호 발생 · +10.00%p");
  await expect(selectedSessionHistory).toContainText("기준 5.00%p");
  await expect(page.getByTestId("paper-session-state-chip")).toContainText("종료");
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
});
