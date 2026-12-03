import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  eligibilityInputFromReport,
  evaluateBacktestEligibility,
} from "../../src/lib/rextora/backtest/backtestEligibility";
import type { BacktestReport } from "../../src/lib/rextora/backtest/backtestTypes";
import { buildPatternSearchDefinition } from "../../src/lib/rextora/strategySearch/patternEventSequence";
import { ORDER_BLOCK_BASE_PARAMS } from "../../src/lib/rextora/strategySearch/patternSearchSpaces";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

test("saved event-sequence Backtest preserves the execution-price model without preparing Paper or Live", async ({ page }) => {
  test.setTimeout(180_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  const orderLedgerBefore = snapshotPaperOrderLedger(dataRoot);
  const strategyIndexPath = path.join(dataRoot, "strategies", "index.json");
  const liveTargetsBefore = fs.existsSync(strategyIndexPath)
    ? (JSON.parse(fs.readFileSync(strategyIndexPath, "utf8")) as {
        strategies?: Array<{ id?: string; liveActive?: boolean }>;
      }).strategies?.filter((row) => row.liveActive).map((row) => row.id).sort() ?? []
    : [];
  const forbiddenRequests: string[] = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (/\/(?:paper|live)(?:\/|$)/i.test(pathname)) {
      forbiddenRequests.push(`${request.method()} ${pathname}`);
    }
  });

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const name = "[E2E] event-sequence cost provenance";
  const definition = buildPatternSearchDefinition({
    candidateId: "pending",
    strategyName: name,
    timeframe: "15m",
    params: { ...ORDER_BLOCK_BASE_PARAMS, minImpulseAtrMult: 1.7 },
    family: "order_block",
  });
  expect(definition?.eventSequence).toBeTruthy();
  if (!definition) throw new Error("event-sequence fixture could not be constructed");
  const create = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "create",
      name,
      strategyType: "condition_builder",
      timeframe: "15m",
      definition,
    },
    headers: { Origin: origin },
  });
  expect(create.ok(), await create.text()).toBe(true);
  const createBody = await create.json() as {
    data?: { id?: string; ownerUserId?: string; strategyHash?: string };
  };
  const strategyId = createBody.data?.id;
  expect(strategyId).toBeTruthy();
  expect(createBody.data).toMatchObject({ ownerUserId });

  const intervalMs = 15 * 60_000;
  const toOpenTime = Math.floor((Date.now() - 2 * 86_400_000) / intervalMs) * intervalMs;
  const fromOpenTime = toOpenTime - 21 * 86_400_000;
  const run = await page.request.post(`${origin}/api/rextora/backtest/run`, {
    data: {
      strategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime,
      toOpenTime,
      balance: 10_000,
      save: true,
    },
    headers: { Origin: origin },
  });
  const runText = await run.text();
  expect(run.ok(), runText).toBe(true);
  const runBody = JSON.parse(runText) as {
    data?: {
      report?: {
        dataSource?: string;
        slippageModelVersion?: string;
        costAssumptions?: { slippage?: { modelVersion?: string } };
        tradeCount?: number;
      };
      saved?: { id?: string; resultHash?: string; strategyHash?: string; ownerUserId?: string };
    };
  };
  expect(runBody.data?.report).toMatchObject({
    dataSource: "binance",
    slippageModelVersion: "execution_price_v1",
    costAssumptions: { slippage: { modelVersion: "execution_price_v1" } },
  });
  expect(runBody.data?.saved).toMatchObject({
    strategyHash: createBody.data?.strategyHash,
    ownerUserId,
  });
  expect(runBody.data?.saved?.id).toMatch(/^bt_/);
  expect(runBody.data?.saved?.resultHash).toMatch(/^[a-f0-9]{16}$/);

  const reload = await page.request.get(
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(runBody.data!.saved!.id!)}`,
  );
  expect(reload.ok(), await reload.text()).toBe(true);
  const reloaded = await reload.json() as {
    data?: {
      id?: string;
      resultHash?: string;
      report?: BacktestReport;
    };
  };
  expect(reloaded.data?.report).toMatchObject({
    slippageModelVersion: "execution_price_v1",
    costAssumptions: { slippage: { modelVersion: "execution_price_v1" } },
  });
  expect(reloaded.data?.id).toBe(runBody.data?.saved?.id);
  expect(reloaded.data?.resultHash).toBe(runBody.data?.saved?.resultHash);
  const gate = evaluateBacktestEligibility(
    eligibilityInputFromReport(reloaded.data!.report!, "completed"),
  );
  expect(gate.reasons.map((reason) => reason.code)).not.toContain("legacy_slippage_model");

  const liveTargetsAfter = (JSON.parse(fs.readFileSync(strategyIndexPath, "utf8")) as {
    strategies?: Array<{ id?: string; liveActive?: boolean }>;
  }).strategies?.filter((row) => row.liveActive).map((row) => row.id).sort() ?? [];
  expect(liveTargetsAfter).toEqual(liveTargetsBefore);
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(orderLedgerBefore);
  expect(forbiddenRequests).toEqual([]);
});
