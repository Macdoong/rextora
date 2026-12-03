import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  createStrategy,
  ensureStrategyStore,
} from "../../src/lib/rextora/strategy/strategyStore";
import { applySafePaperSessionCloseAccounting } from "../../src/lib/rextora/paper/paperSessionStore";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const origin = "http://127.0.0.1:3100";
let paperSession: { id: string; strategyId: string; rootDir: string } | null = null;

async function stopIsolatedSession(page: Page) {
  const current = paperSession;
  paperSession = null;
  if (!current) return;
  await page.request.post(`${origin}/api/rextora/paper/session/${encodeURIComponent(current.id)}`, {
    data: {
      action: "stop",
      strategyId: current.strategyId,
      stopReason: "isolated_monitoring_test_complete",
      idempotencyKey: `monitoring-test-stop-${current.id}`,
    },
    headers: { Origin: origin },
  });
}

test.afterEach(async ({ page }) => {
  await stopIsolatedSession(page);
});

test("a real isolated Paper scan persists its linked-Backtest monitoring alert for a fresh read", async ({ page }) => {
  test.setTimeout(180_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  process.env.REXTORA_DATA_DIR = path.resolve(dataRoot);
  process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
  process.env.REXTORA_BACKTESTS_DIR = path.join(dataRoot, "backtests");
  process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(dataRoot, "paper-sessions");
  ensureStrategyStore();

  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const strategy = createStrategy({
    name: "[E2E] isolated Paper scan monitoring",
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
    data?: { saved?: { id?: string }; report?: { mdd?: number } };
  };
  const backtestRunId = backtestBody.data?.saved?.id;
  expect(backtestRunId).toBeTruthy();

  const prepareResponse = await page.request.post(`${origin}/api/rextora/paper/session`, {
    data: {
      strategyId: strategy.id,
      backtestRunId,
      symbol: "BTCUSDT",
      timeframe: "15m",
      drawdownDeviationAlertThresholdPct: 5,
      requireApproval: true,
    },
    headers: { Origin: origin },
  });
  const prepareText = await prepareResponse.text();
  expect(prepareResponse.status(), prepareText).toBe(201);
  const prepareBody = JSON.parse(prepareText) as {
    data?: { session?: { id?: string; strategyId?: string; status?: string; virtualBalance?: number; exchangeCalled?: boolean } };
  };
  const prepared = prepareBody.data?.session;
  expect(prepared).toMatchObject({
    status: "pending_approval",
    strategyId: strategy.id,
    exchangeCalled: false,
  });
  expect(prepared?.id).toBeTruthy();
  paperSession = {
    id: prepared!.id!,
    strategyId: strategy.id,
    rootDir: path.join(dataRoot, "paper-sessions"),
  };

  const approveResponse = await page.request.post(
    `${origin}/api/rextora/paper/session/${encodeURIComponent(prepared!.id!)}`,
    {
      data: {
        action: "approve",
        strategyId: strategy.id,
        idempotencyKey: `monitoring-test-approve-${prepared!.id}`,
      },
      headers: { Origin: origin },
    },
  );
  const approveText = await approveResponse.text();
  expect(approveResponse.ok(), approveText).toBe(true);
  const approvedBody = JSON.parse(approveText) as {
    data?: { session?: { id?: string; status?: string; strategyHash?: string; backtestRunId?: string | null; exchangeCalled?: boolean } };
  };
  expect(approvedBody.data?.session).toMatchObject({
    id: prepared!.id,
    status: "active",
    strategyHash: strategy.strategyHash,
    backtestRunId,
    exchangeCalled: false,
  });

  // A deterministic close fixture supplies the already-persisted Paper drawdown;
  // the actual application executor scan must observe it and persist the alert.
  // This is disposable Paper accounting, not a real order or a claimed customer trade.
  const baselineMddPct = Math.abs(backtestBody.data?.report?.mdd ?? 0) * 100;
  const targetPaperMddPct = Math.min(99, baselineMddPct + 10);
  const virtualBalance = prepared?.virtualBalance ?? 10_000;
  const accounted = applySafePaperSessionCloseAccounting({
    paperSessionId: prepared!.id!,
    paperStrategyId: strategy.id,
    closeId: `isolated-monitoring-close-${prepared!.id}`,
    realizedNetUsdt: -(targetPaperMddPct * virtualBalance / 100),
    options: { rootDir: paperSession!.rootDir },
  });
  expect(accounted?.realizedMaxDrawdownPct).toBeCloseTo(targetPaperMddPct, 4);

  // Read the server-backed endpoint repeatedly; no test-side call to the alert
  // synchronizer is made. A persisted event can only appear after an unblocked
  // same-session Paper executor scan reaches the runtime sync hook.
  await expect.poll(async () => {
    const response = await page.request.get(
      `${origin}/api/rextora/paper/session/${encodeURIComponent(prepared!.id!)}`,
    );
    if (!response.ok()) return { ok: response.status(), events: [] };
    const body = await response.json() as {
      data?: {
        session?: { status?: string; ownerUserId?: string; strategyId?: string; strategyHash?: string; backtestRunId?: string | null; exchangeCalled?: boolean };
        backtestBaseline?: { status?: string };
        monitoringAlerts?: { status?: string; events?: Array<{ transition?: string; paperMddPercentage?: number; backtestMddPercentage?: number }> };
      };
    };
    return {
      ok: response.status(),
      status: body.data?.session?.status,
      ownerUserId: body.data?.session?.ownerUserId,
      strategyId: body.data?.session?.strategyId,
      strategyHash: body.data?.session?.strategyHash,
      backtestRunId: body.data?.session?.backtestRunId,
      exchangeCalled: body.data?.session?.exchangeCalled,
      baseline: body.data?.backtestBaseline,
      alertStatus: body.data?.monitoringAlerts?.status,
      event: body.data?.monitoringAlerts?.events?.[0] ?? null,
    };
  }, { timeout: 120_000, intervals: [250, 500, 1_000] }).toMatchObject({
    ok: 200,
    status: "active",
    ownerUserId,
    strategyId: strategy.id,
    strategyHash: strategy.strategyHash,
    exchangeCalled: false,
    baseline: { status: "verified" },
    backtestRunId,
    alertStatus: "available",
    event: {
      transition: "triggered",
      paperMddPercentage: targetPaperMddPct,
      backtestMddPercentage: Number(baselineMddPct.toFixed(4)),
    },
  });

  // A separate OS process cold-reads the persisted ledger after the app scan.
  const ledgerKey = createHash("sha256")
    .update(`${ownerUserId}\0${prepared!.id}`)
    .digest("hex");
  const ledgerPath = path.join(paperSession!.rootDir, "monitoring-alerts", `${ledgerKey}.json`);
  const coldReader = spawnSync(process.execPath, [
    "-e",
    [
      "const fs = require('node:fs');",
      "const row = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));",
      "const same = row.ownerUserId === process.argv[2] && row.sessionId === process.argv[3] && row.strategyId === process.argv[4] && row.strategyHash === process.argv[5] && row.backtestRunId === process.argv[6] && row.events?.[0]?.transition === 'triggered';",
      "if (!same) process.exit(1);",
      "process.stdout.write('verified');",
    ].join(" "),
    ledgerPath,
    ownerUserId!,
    prepared!.id!,
    strategy.id,
    strategy.strategyHash,
    backtestRunId!,
  ], { encoding: "utf8" });
  expect(coldReader.status, coldReader.stderr).toBe(0);
  expect(coldReader.stdout).toBe("verified");
});
