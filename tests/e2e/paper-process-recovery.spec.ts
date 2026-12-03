import { expect, test } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createUser } from "../../src/lib/rextora/auth/userStore";
import { saveBacktestResult } from "../../src/lib/rextora/backtest/backtestStore";
import type { BacktestConfig, BacktestReport } from "../../src/lib/rextora/backtest/backtestTypes";
import { CONTEXT_FALLBACK_PARAMS } from "../../src/lib/rextora/strategy/safeV44Params";
import {
  applyActivePaperSessionRealizedPnl,
  activatePaperSession,
  preparePaperSession,
} from "../../src/lib/rextora/paper/paperSessionStore";
import { createStrategy } from "../../src/lib/rextora/strategy/strategyStore";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

async function findFreePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate E2E port");
  const { port } = address;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

test("an active isolated Paper session resumes after an actual Next process restart", async ({ page }) => {
  test.setTimeout(120_000);
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-process-recovery-"));
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  const strategyRoot = path.join(dataRoot, "strategies");
  const paperRoot = path.join(dataRoot, "paper-sessions");
  const backtestRoot = path.join(dataRoot, "backtests");
  const port = await findFreePort();
  const origin = `http://127.0.0.1:${port}`;
  const envKeys = [
    "REXTORA_DATA_DIR",
    "REXTORA_STRATEGIES_DIR",
    "REXTORA_PAPER_SESSIONS_DIR",
    "REXTORA_BACKTESTS_DIR",
  ] as const;
  const priorEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let server: ChildProcess | null = null;
  let recoveryLogs: string[] = [];

  const stopServer = async () => {
    const current = server;
    if (!current || current.exitCode !== null || current.signalCode !== null) return;
    current.kill("SIGKILL");
    await new Promise<void>((resolve) => {
      if (current.exitCode !== null || current.signalCode !== null) return resolve();
      current.once("exit", () => resolve());
    });
    server = null;
  };

  const startServer = async () => {
    const nextBin = path.join(process.cwd(), "node_modules/next/dist/bin/next");
    recoveryLogs = [];
    server = spawn(process.execPath, [nextBin, "start", "-p", String(port)], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "production",
        REXTORA_DATA_DIR: dataRoot,
        REXTORA_STRATEGIES_DIR: strategyRoot,
        REXTORA_PAPER_SESSIONS_DIR: paperRoot,
        REXTORA_BACKTESTS_DIR: backtestRoot,
        REXTORA_ORPHAN_AUTO_RESUME_LIMIT: "0",
        REXTORA_DEFAULT_MODE: "PAPER",
        REXTORA_LIVE_APPROVED: "0",
        BINANCE_TESTNET: "1",
        BINANCE_API_KEY: "",
        BINANCE_API_SECRET: "",
        OPENAI_API_KEY: "",
        GEMINI_API_KEY: "",
        GOOGLE_API_KEY: "",
        TG_TOKEN: "",
        TG_CHAT_ID: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (const stream of [server.stdout, server.stderr]) {
      stream?.on("data", (chunk: Buffer) => {
        const lines = chunk.toString("utf8").split(/\r?\n/);
        recoveryLogs.push(...lines.filter((line) => line.includes("[PAPER RECOVERY]")));
      });
    }
    await expect.poll(async () => {
      if (!server || server.exitCode !== null || server.signalCode !== null) return false;
      try {
        const response = await fetch(`${origin}/healthz`);
        return response.ok;
      } catch {
        return false;
      }
    }, { timeout: 30_000, intervals: [200, 500, 1_000] }).toBe(true);
  };

  try {
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_STRATEGIES_DIR = strategyRoot;
    process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
    process.env.REXTORA_BACKTESTS_DIR = backtestRoot;
    await fs.promises.mkdir(strategyRoot, { recursive: true });
    const user = await createUser({
      username: E2E_CEO_USERNAME,
      displayName: "격리 Paper 프로세스 복구 시험 사용자",
      role: "ceo",
      password: E2E_CEO_PASSWORD,
    });
    const strategy = createStrategy({
      name: "[격리 복구] PAPER 전용 전략",
      ownerUserId: user.userId,
      strategyType: "safe_params",
      params: CONTEXT_FALLBACK_PARAMS,
    });
    const backtest = saveBacktestResult({
      config: {
        strategyId: strategy.id,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        balance: 10_000,
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0,
        applyFunding: false,
        applySpread: false,
        spreadRate: 0,
        costStressMultipliers: [1],
        costGuardK: 3,
        dataMode: "binance",
      } as BacktestConfig,
      report: {
        strategyId: strategy.id,
        strategyHash: strategy.strategyHash,
        strategyName: strategy.name,
        symbol: "BTCUSDT",
        timeframe: "15m",
        fromDate: "2026-01-01",
        toDate: "2026-02-01",
        actualFirstCandleTime: "2026-01-01T00:00:00.000Z",
        actualLastCandleTime: "2026-02-01T00:00:00.000Z",
        totalReturn: 0.02,
        mdd: -0.08,
        tradeCount: 12,
        winRate: 0.5,
        profitFactor: 1.1,
        startingBalance: 10_000,
        endingBalance: 10_200,
        processedCandleCount: 100,
        candleCount: 100,
        dataSource: "binance",
        validation: { paramsHashVerified: true, noRealOrders: true },
      } as BacktestReport,
      trades: [],
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
      sourceType: "user_backtest_run",
      status: "completed",
      ownerUserId: user.userId,
      hasChartEvidence: false,
    });
    const prepared = preparePaperSession({
      strategyId: strategy.id,
      ownerUserId: user.userId,
      virtualBalance: 10_000,
      backtestRunId: backtest.id,
      symbol: "BTCUSDT",
      timeframe: "15m",
    }, { rootDir: paperRoot });
    const active = activatePaperSession(prepared.id, { rootDir: paperRoot });
    expect(active).toMatchObject({
      id: prepared.id,
      ownerUserId: user.userId,
      strategyId: strategy.id,
      status: "active",
      exchangeCalled: false,
      virtualBalance: 10_000,
    });
    applyActivePaperSessionRealizedPnl(-1_500, { rootDir: paperRoot });

    await startServer();
    const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
      data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
      headers: { Origin: origin },
    });
    expect(login.ok(), await login.text()).toBe(true);

    const readRuntime = async () => {
      const response = await page.request.get(`${origin}/api/rextora/bot/status`);
      if (!response.ok()) return null;
      const body = await response.json() as {
        data?: {
          runtime?: { running?: boolean; mode?: string; state?: string };
          bot?: { running?: boolean; mode?: string; state?: string };
        };
      };
      return body.data ? { runtime: body.data.runtime, bot: body.data.bot } : null;
    };
    try {
      await expect.poll(readRuntime, { timeout: 12_000, intervals: [250, 500, 1_000] })
        .toMatchObject({ runtime: { running: true, mode: "PAPER" }, bot: { running: true, mode: "PAPER" } });
    } catch (error) {
      const tradesPath = path.join(dataRoot, "trades.json");
      let paperStartEventPersisted = false;
      if (fs.existsSync(tradesPath)) {
        const logs = JSON.parse(fs.readFileSync(tradesPath, "utf8")) as Array<{ eventType?: string; serviceState?: string }>;
        paperStartEventPersisted = logs.some((item) => item.eventType === "자동매매 시작" && item.serviceState === "paper");
      }
      throw new Error(`${error instanceof Error ? error.message : String(error)}\n${JSON.stringify({ lastRuntime: await readRuntime(), paperStartEventPersisted, recoveryLogs })}`);
    }

    const readSession = async () => {
      const response = await page.request.get(`${origin}/api/rextora/paper/session?active=1`);
      if (!response.ok()) return null;
      const body = await response.json() as {
        data?: {
          active?: { id?: string; strategyId?: string; ownerUserId?: string; status?: string; exchangeCalled?: boolean; virtualBalance?: number; realizedPnl?: number; backtestRunId?: string } | null;
          monitoringAlerts?: { status?: string; events?: Array<{ transition?: string; paperMddPercentage?: number; backtestMddPercentage?: number }> };
        };
      };
      return body.data ? { ...body.data.active, monitoringAlerts: body.data.monitoringAlerts } : null;
    };
    await expect.poll(async () => {
      const session = await readSession();
      return session?.monitoringAlerts?.events?.[0]?.transition ?? null;
    }, { timeout: 30_000, intervals: [250, 500, 1_000] }).toBe("triggered");
    const beforeRestart = await readSession();
    expect(beforeRestart).toMatchObject({
      id: active.id,
      strategyId: strategy.id,
      ownerUserId: user.userId,
      status: "active",
      exchangeCalled: false,
      virtualBalance: 10_000,
      realizedPnl: -1_500,
      backtestRunId: backtest.id,
    });
    expect(beforeRestart?.monitoringAlerts).toMatchObject({
      status: "available",
      events: [{ transition: "triggered", paperMddPercentage: 15, backtestMddPercentage: 8 }],
    });

    await stopServer();
    await startServer();
    await expect.poll(readRuntime, { timeout: 30_000, intervals: [250, 500, 1_000] })
      .toMatchObject({
        runtime: { running: true, mode: "PAPER" },
        bot: { running: true, mode: "PAPER" },
      });
    const afterRestart = await readSession();
    expect(afterRestart).toMatchObject({
      id: beforeRestart!.id,
      strategyId: beforeRestart!.strategyId,
      ownerUserId: beforeRestart!.ownerUserId,
      status: "active",
      exchangeCalled: false,
      virtualBalance: beforeRestart!.virtualBalance,
      realizedPnl: beforeRestart!.realizedPnl,
    });
    expect(afterRestart?.id).toBe(active.id);
    expect(afterRestart?.strategyId).toBe(strategy.id);
    expect(afterRestart?.monitoringAlerts).toEqual(beforeRestart?.monitoringAlerts);

    const ordersPath = path.join(dataRoot, "orders.json");
    if (fs.existsSync(ordersPath)) {
      const orders = JSON.parse(fs.readFileSync(ordersPath, "utf8")) as Array<{ mode?: string; serviceState?: string }>;
      expect(Array.isArray(orders)).toBe(true);
      expect(orders.every((order) => order.mode === "PAPER" && ["paper", "simulated"].includes(order.serviceState ?? ""))).toBe(true);
    }

    const pauseRequest = {
      action: "pause",
      strategyId: strategy.id,
      idempotencyKey: "e2e-paper-pause-process-replay",
    };
    const pauseResponse = await page.request.post(
      `${origin}/api/rextora/paper/session/${encodeURIComponent(active.id)}`,
      { data: pauseRequest },
    );
    expect(pauseResponse.ok(), await pauseResponse.text()).toBe(true);
    const pausedBody = await pauseResponse.json() as {
      data?: { session?: { id?: string; status?: string; exchangeCalled?: boolean } };
    };
    expect(pausedBody.data?.session).toMatchObject({
      id: active.id,
      status: "paused",
      exchangeCalled: false,
    });
    const pauseReceiptsPath = path.join(paperRoot, "lifecycle-idempotency", "pause");
    const [pauseReceiptName] = fs.readdirSync(pauseReceiptsPath);
    expect(JSON.parse(fs.readFileSync(path.join(pauseReceiptsPath, pauseReceiptName), "utf8")))
      .toMatchObject({ action: "pause", sessionId: active.id, state: "completed" });

    await stopServer();
    await startServer();
    const pauseReplay = await page.request.post(
      `${origin}/api/rextora/paper/session/${encodeURIComponent(active.id)}`,
      { data: pauseRequest },
    );
    expect(pauseReplay.ok(), await pauseReplay.text()).toBe(true);
    const pauseReplayBody = await pauseReplay.json() as {
      data?: { session?: { id?: string; status?: string; exchangeCalled?: boolean } };
    };
    expect(pauseReplayBody.data?.session).toMatchObject({
      id: active.id,
      status: "paused",
      exchangeCalled: false,
    });
    await expect.poll(readRuntime, { timeout: 5_000, intervals: [250, 500] })
      .toMatchObject({ runtime: { running: false } });
  } finally {
    await stopServer();
    for (const key of envKeys) {
      const value = priorEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});
