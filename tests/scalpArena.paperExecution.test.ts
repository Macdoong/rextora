import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { executePaperMarketOrder } from "../src/lib/rextora/scalpArena/paperExecution";
import { cancelPendingArenaPaperOrder, closeArena, configureArena, createArenaSession, endArena, enterArena, tickArena, viewArena } from "../src/lib/rextora/scalpArena/sessionEngine";
import { readArenaSession, writeArenaSession } from "../src/lib/rextora/scalpArena/store";
import type { SymbolMarket } from "../src/lib/rextora/scalpArena/types";

const now = 1_800_000_000_000;
const priorDataRoot = process.env.REXTORA_DATA_DIR;
let isolatedDataRoot: string | null = null;

afterEach(() => {
  if (isolatedDataRoot) fs.rmSync(isolatedDataRoot, { recursive: true, force: true });
  isolatedDataRoot = null;
  if (priorDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
  else process.env.REXTORA_DATA_DIR = priorDataRoot;
});

function market(overrides: Partial<SymbolMarket> = {}): SymbolMarket {
  return {
    symbol: "BTCUSDT",
    bid: 100,
    ask: 100.05,
    bidQty: 1,
    askQty: 1,
    last: 100.025,
    candles: [],
    fundingRate: null,
    markPrice: 100.025,
    markPriceAt: now,
    indexPrice: 100.025,
    openInterest: null,
    bookValid: true,
    bookIssue: null,
    receivedAt: now,
    source: "binance-public",
    fundingHistoryAvailable: true,
    fundingHistoryFetchedAt: now,
    fundingHistoryOldestAt: now,
    fundingSettlements: [],
    bookDepth: {
      bids: [[100, 1], [99.95, 2]],
      asks: [[100.05, 1], [100.1, 2]],
      receivedAt: now,
      eventAt: now,
      updateId: 10,
    },
    ...overrides,
  };
}

function paperSession(): ReturnType<typeof createArenaSession> {
  const session = createArenaSession({
    ownerUserId: "paper-execution-test",
    mode: "live_paper",
    now,
    symbols: ["BTCUSDT"],
    practice: { marketSource: "live_paper", gameplayMode: "free_manual", syntheticScenario: null },
  });
  session.orderMargin = 100;
  session.leverage = 2;
  session.risk.maxLossPerTradeUsdt = 100;
  return session;
}

describe("STEP 28-B observed-book paper execution", () => {
  it("consumes multiple ask levels for buys and records spread separately from depth slippage", () => {
    const result = executePaperMarketOrder({
      market: market(),
      side: "buy",
      requestedQuantity: 2,
      now,
      maxAgeMs: 2_000,
    });

    expect(result.status).toBe("FILLED");
    expect(result.fills).toEqual([
      { price: 100.05, quantity: 1, notional: 100.05 },
      { price: 100.1, quantity: 1, notional: 100.1 },
    ]);
    expect(result.averagePrice).toBeCloseTo(100.075);
    expect(result.referenceMidpoint).toBe(100.025);
    expect(result.spreadCost).toBeCloseTo(0.05);
    expect(result.depthSlippage).toBeCloseTo(0.05);
  });

  it("consumes bids in descending price order for sell orders", () => {
    const result = executePaperMarketOrder({
      market: market(),
      side: "sell",
      requestedQuantity: 2,
      now,
      maxAgeMs: 2_000,
    });

    expect(result.status).toBe("FILLED");
    expect(result.fills.map((fill) => fill.price)).toEqual([100, 99.95]);
    expect(result.averagePrice).toBe(99.975);
    expect(result.spreadCost).toBeCloseTo(0.05);
    expect(result.depthSlippage).toBeCloseTo(0.05);
  });

  it("partially fills against observed depth and never invents additional levels", () => {
    const result = executePaperMarketOrder({
      market: market({ bookDepth: { bids: [[100, 0.4]], asks: [[100.05, 0.3]], receivedAt: now, eventAt: now } }),
      side: "buy",
      requestedQuantity: 1,
      now,
      maxAgeMs: 2_000,
    });

    expect(result.status).toBe("PARTIALLY_FILLED");
    expect(result.executedQuantity).toBeCloseTo(0.3);
    expect(result.remainingQuantity).toBeCloseTo(0.7);
    expect(result.availableLiquidity).toBeCloseTo(0.3);
    expect(result.fills).toHaveLength(1);
    expect(result.reason).toContain("IOC");
  });

  it("uses only best bid/ask quantity when multi-level depth is unavailable", () => {
    const result = executePaperMarketOrder({
      market: market({ bookDepth: undefined, askQty: 0.25 }),
      side: "buy",
      requestedQuantity: 1,
      now,
      maxAgeMs: 2_000,
    });

    expect(result.status).toBe("PARTIALLY_FILLED");
    expect(result.availableLiquidity).toBe(0.25);
    expect(result.fills).toEqual([{ price: 100.05, quantity: 0.25, notional: 25.0125 }]);
  });

  it("rejects stale snapshots and empty liquidity without changing execution state", () => {
    const stale = executePaperMarketOrder({ market: market(), side: "buy", requestedQuantity: 1, now: now + 5_000, maxAgeMs: 2_000 });
    const empty = executePaperMarketOrder({
      market: market({ askQty: 0, bookDepth: { bids: [], asks: [], receivedAt: now, eventAt: now } }),
      side: "buy",
      requestedQuantity: 1,
      now,
      maxAgeMs: 2_000,
    });

    expect(stale.status).toBe("REJECTED");
    expect(stale.reason).toContain("오래");
    expect(empty.status).toBe("REJECTED");
    expect(empty.executedQuantity).toBe(0);
  });

  it("charges only exchange-confirmed settled funding once and uses the funding-time mark", () => {
    const session = paperSession();
    const entryMarket = market({ receivedAt: now, bookDepth: { bids: [[100, 1]], asks: [[100.05, 2]], receivedAt: now, eventAt: now } });
    tickArena(session, now, [entryMarket], null);
    expect(enterArena(session, { side: "long", actionId: "funding-entry", now, symbol: "BTCUSDT" }).ok).toBe(true);
    const position = session.positions[0]!;
    const cashBeforeFunding = session.cash;
    const settlementAt = now + 500;
    const fundingMark = 100.2;
    const rate = 0.001;
    const event = { symbol: "BTCUSDT", fundingTime: settlementAt, fundingRate: rate, markPrice: fundingMark, rateType: "Regular" };
    const settlementMarket = market({
      receivedAt: now + 1_000,
      fundingHistoryFetchedAt: now + 1_000,
      fundingSettlements: [event],
      bookDepth: { bids: [[100, 2]], asks: [[100.05, 2]], receivedAt: now + 1_000, eventAt: now + 1_000 },
    });
    tickArena(session, now + 1_000, [settlementMarket], null);
    const expected = position.quantity! * fundingMark * rate;
    expect(position.fundingAccrued).toBeCloseTo(expected);
    expect(session.cash).toBeCloseTo(cashBeforeFunding - expected);
    expect(session.paperFundingEvents).toHaveLength(1);
    expect(viewArena(session, now + 1_000).fundingWarning).toBeNull();
    expect(viewArena(session, now + 1_000).unrealized).toBeLessThan(-expected);

    tickArena(session, now + 2_000, [market({
      receivedAt: now + 2_000,
      fundingHistoryFetchedAt: now + 2_000,
      fundingSettlements: [event],
      bookDepth: { bids: [[100, 2]], asks: [[100.05, 2]], receivedAt: now + 2_000, eventAt: now + 2_000 },
    })], null);
    expect(position.fundingAccrued).toBeCloseTo(expected);
    expect(session.paperFundingEvents).toHaveLength(1);
    const closed = closeArena(session, { positionId: position.id, actionId: "funding-exit", now: now + 2_000 });
    expect(closed.ok).toBe(true);
    expect(session.closed[0]?.funding).toBeCloseTo(expected);
    expect(session.cash - session.startingBalance).toBeCloseTo(session.closed.reduce((sum, trade) => sum + trade.netPnl, 0));
  });

  it("applies the opposite funding sign for shorts and does not estimate when history is missing", () => {
    const session = paperSession();
    const entry = market({ fundingHistoryAvailable: false, fundingHistoryFetchedAt: null, fundingHistoryOldestAt: null, bookDepth: { bids: [[100, 2]], asks: [[100.05, 2]], receivedAt: now, eventAt: now } });
    tickArena(session, now, [entry], null);
    expect(enterArena(session, { side: "short", actionId: "funding-short-entry", now, symbol: "BTCUSDT" }).ok).toBe(true);
    const position = session.positions[0]!;
    const before = session.cash;
    const event = { symbol: "BTCUSDT", fundingTime: now + 500, fundingRate: 0.001, markPrice: 100, rateType: "Regular" };
    tickArena(session, now + 1_000, [market({
      receivedAt: now + 1_000,
      fundingHistoryAvailable: false,
      fundingHistoryFetchedAt: null,
      fundingHistoryOldestAt: null,
      fundingSettlements: [event],
      bookDepth: { bids: [[100, 2]], asks: [[100.05, 2]], receivedAt: now + 1_000, eventAt: now + 1_000 },
    })], null);
    expect(position.fundingAccrued).toBe(0);
    expect(session.cash).toBe(before);
    expect(viewArena(session, now + 1_000).fundingWarning).toContain("미추정");
  });

  it("persists partial entry quantity and margin only for executed fills", () => {
    const session = paperSession();
    tickArena(session, now, [market({ bookDepth: { bids: [[100, 1]], asks: [[100.05, 0.5]], receivedAt: now, eventAt: now } })], null);
    const beforeCash = session.cash;
    const result = enterArena(session, { side: "long", actionId: "entry-partial", now, symbol: "BTCUSDT" });

    expect(result.ok).toBe(true);
    expect(result.message).toContain("부분 체결");
    expect(session.positions).toHaveLength(1);
    const position = session.positions[0]!;
    expect(position.quantity).toBeCloseTo(0.5);
    expect(position.notional).toBeCloseTo(50.025);
    expect(position.margin).toBeCloseTo(25.0125);
    expect(position.entryExecution?.status).toBe("CANCELED");
    expect(position.entryExecution?.transitions.map((event) => event.status)).toEqual(["REQUESTED", "PENDING", "PARTIALLY_FILLED", "CANCELED"]);
    expect(session.cash).toBeCloseTo(beforeCash - position.margin - position.entryFee);
    expect(session.paperOrders).toHaveLength(1);
    expect(session.paperOrders?.[0]?.modeledLatencyMs).toBe(0);
    expect(session.paperOrders?.[0]?.latencyAssumption).toBe("same-snapshot");
  });

  it("waits through a bounded modeled latency and fills only from the latest observation at or before execution time", () => {
    const session = paperSession();
    session.paperExecutionLatencyMs = 1_000;
    tickArena(session, now, [market()], null);
    const before = session.cash;
    const pending = enterArena(session, { side: "long", actionId: "delayed-entry", now, symbol: "BTCUSDT" });
    expect(pending).toMatchObject({ ok: true, pending: true });
    expect(session.positions).toHaveLength(0);
    expect(session.cash).toBe(before);
    expect(session.pendingPaperOrders).toHaveLength(1);
    expect(session.paperOrders?.[0]).toMatchObject({ requestedAt: now, modeledExecutionAt: now + 1_000, executedAt: null, status: "PENDING" });

    const eligible = market({ bid: 100.1, ask: 100.15, last: 100.125, receivedAt: now + 500,
      bookDepth: { bids: [[100.1, 5]], asks: [[100.15, 5]], receivedAt: now + 500, eventAt: now + 500, updateId: 11 } });
    tickArena(session, now + 500, [eligible], null);
    expect(session.positions).toHaveLength(0);

    const future = market({ bid: 100.2, ask: 100.25, last: 100.225, receivedAt: now + 1_200,
      bookDepth: { bids: [[100.2, 5]], asks: [[100.25, 5]], receivedAt: now + 1_200, eventAt: now + 1_200, updateId: 12 } });
    tickArena(session, now + 1_200, [future], null);
    expect(session.pendingPaperOrders).toHaveLength(0);
    expect(session.positions).toHaveLength(1);
    const execution = session.positions[0]!.entryExecution!;
    expect(execution.marketSnapshotAt).toBe(now + 500);
    expect(execution.modeledExecutionAt).toBe(now + 1_000);
    expect(execution.averagePrice).toBe(100.15);
    expect(execution.latencyPriceMovementCost).toBeGreaterThan(0);
    expect(execution.latencyAssumption).toBe("observed-book-at-modeled-execution-time");
    expect(session.actionResults["delayed-entry"]).toMatchObject({ ok: true });
    expect(session.actionResults["delayed-entry"]).not.toHaveProperty("pending", true);
    expect(session.cash).toBeCloseTo(before - session.positions[0]!.margin - session.positions[0]!.entryFee);
  });

  it.each([
    { patch: { entriesPaused: true }, reason: "신규 진입이 일시 중지" },
    { patch: { maxLeverage: 1 }, reason: "레버리지가 허용 한도" },
  ])("rechecks current risk at the delayed fill: $reason", ({ patch, reason }) => {
    const session = paperSession();
    session.paperExecutionLatencyMs = 500;
    tickArena(session, now, [market()], null);
    const cash = session.cash;
    expect(enterArena(session, { side: "long", actionId: "pending-risk", now }))
      .toMatchObject({ ok: true, pending: true });
    expect(configureArena(session, { risk: patch }).ok).toBe(true);
    tickArena(session, now + 500, [market({ receivedAt: now + 500 })], null);
    expect(session.positions).toHaveLength(0);
    expect(session.closed).toHaveLength(0);
    expect(session.cash).toBe(cash);
    expect(session.pendingPaperOrders).toHaveLength(0);
    expect(session.paperOrders?.[0]).toMatchObject({ status: "REJECTED", executedQuantity: 0 });
    expect(session.actionResults["pending-risk"]).toMatchObject({ ok: false, message: expect.stringContaining(reason) });
    expect(session.riskBreaches).toBe(1);
  });

  it("persists pending Paper orders across a reload and cancels them idempotently without an exchange action", () => {
    isolatedDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "arena-paper-pending-"));
    process.env.REXTORA_DATA_DIR = isolatedDataRoot;
    const session = paperSession();
    session.paperExecutionLatencyMs = 750;
    tickArena(session, now, [market()], null);
    const pending = enterArena(session, { side: "short", actionId: "persist-pending", now, symbol: "BTCUSDT" });
    expect(pending.pending).toBe(true);
    writeArenaSession(session);

    const restored = readArenaSession(session.ownerUserId, "live_paper")!;
    expect(restored.pendingPaperOrders).toHaveLength(1);
    expect(restored.pendingPaperOrders?.[0]?.id).toBe(session.pendingPaperOrders?.[0]?.id);
    const orderId = restored.pendingPaperOrders![0]!.id;
    const canceled = cancelPendingArenaPaperOrder(restored, { orderId, actionId: "cancel-persisted", now: now + 100 });
    expect(canceled).toMatchObject({ ok: true });
    expect(canceled).not.toHaveProperty("pending", true);
    expect(cancelPendingArenaPaperOrder(restored, { orderId, actionId: "cancel-persisted", now: now + 200 })).toEqual(canceled);
    expect(restored.pendingPaperOrders).toHaveLength(0);
    expect(restored.positions).toHaveLength(0);
    expect(restored.paperOrders?.find((order) => order.id === orderId)?.status).toBe("CANCELED");
    expect(restored.actionResults["persist-pending"]?.message).toContain("취소");
  });

  it("keeps a position open while delayed close waits, then reconciles only the partial observed fill", () => {
    const session = paperSession();
    tickArena(session, now, [market()], null);
    expect(enterArena(session, { side: "long", actionId: "latency-exit-entry", now, symbol: "BTCUSDT" }).ok).toBe(true);
    const position = session.positions[0]!;
    const initialQuantity = position.quantity!;
    session.paperExecutionLatencyMs = 500;
    const closeRequested = closeArena(session, { positionId: position.id, actionId: "latency-exit", now: now + 100 });
    expect(closeRequested).toMatchObject({ ok: true, pending: true });
    expect(session.positions[0]?.quantity).toBe(initialQuantity);

    const marketAtExecution = market({ bid: 100.025, ask: 100.075, last: 100.05, receivedAt: now + 500,
      bookDepth: { bids: [[100.025, initialQuantity / 2]], asks: [[100.075, 5]], receivedAt: now + 500, eventAt: now + 500, updateId: 13 } });
    tickArena(session, now + 700, [marketAtExecution], null);
    expect(session.pendingPaperOrders).toHaveLength(0);
    expect(session.closed).toHaveLength(1);
    expect(session.closed[0]?.quantity).toBeCloseTo(initialQuantity / 2);
    expect(session.positions).toHaveLength(1);
    expect(session.positions[0]?.quantity).toBeCloseTo(initialQuantity / 2);
    expect(session.actionResults["latency-exit"]?.ok).toBe(true);
  });

  it("keeps session running until a latency-modeled final close is confirmed", () => {
    const session = paperSession();
    tickArena(session, now, [market()], null);
    expect(enterArena(session, { side: "short", actionId: "latency-end-entry", now, symbol: "BTCUSDT" }).ok).toBe(true);
    session.paperExecutionLatencyMs = 500;
    const ending = endArena(session, now + 100);
    expect(ending.status).toBe("running");
    expect(ending.endingRequestedAt).toBe(now + 100);
    expect(ending.pendingPaperOrders).toHaveLength(1);
    expect(ending.positions).toHaveLength(1);

    tickArena(session, now + 700, [market({ receivedAt: now + 700, bookDepth: { bids: [[100, 5]], asks: [[100.05, 5]], receivedAt: now + 700, eventAt: now + 700, updateId: 14 } })], null);
    expect(session.status).toBe("ended");
    expect(session.positions).toHaveLength(0);
    expect(session.pendingPaperOrders).toHaveLength(0);
    expect(session.closed).toHaveLength(1);
    expect(session.endingRequestedAt).toBeNull();
  });

  it("partial close preserves remaining exposure and reconciles realized net PnL including both fees", () => {
    const session = paperSession();
    tickArena(session, now, [market({ bookDepth: { bids: [[100, 1]], asks: [[100.05, 2]], receivedAt: now, eventAt: now } })], null);
    const entered = enterArena(session, { side: "long", actionId: "entry-full", now, symbol: "BTCUSDT" });
    expect(entered.ok).toBe(true);
    const position = session.positions[0]!;
    const initialQty = position.quantity!;
    const initialEntryFee = position.entryFee;
    const beforeCloseCash = session.cash;

    tickArena(session, now + 1_000, [market({
      receivedAt: now + 1_000,
      bookDepth: { bids: [[100.025, initialQty / 2]], asks: [[100.075, 2]], receivedAt: now + 1_000, eventAt: now + 1_000 },
    })], null);
    const firstClose = closeArena(session, { positionId: position.id, actionId: "exit-partial", now: now + 1_000 });

    expect(firstClose.ok).toBe(true);
    expect(firstClose.message).toContain("일부");
    expect(session.positions).toHaveLength(1);
    expect(session.positions[0]?.quantity).toBeCloseTo(initialQty / 2);
    const partialTrade = session.closed[0]!;
    expect(partialTrade.quantity).toBeCloseTo(initialQty / 2);
    expect(partialTrade.entryFee).toBeCloseTo(initialEntryFee / 2);
    expect(partialTrade.netPnl).toBeCloseTo(partialTrade.grossPnl - partialTrade.entryFee - partialTrade.exitFee - partialTrade.funding);
    expect(partialTrade.exitExecution?.status).toBe("CANCELED");
    expect(session.cash).toBeGreaterThan(beforeCloseCash);

    const firstResponse = session.actionResults["exit-partial"];
    const closeCount = session.closed.length;
    expect(closeArena(session, { positionId: position.id, actionId: "exit-partial", now: now + 2_000 })).toEqual(firstResponse);
    expect(session.closed).toHaveLength(closeCount);

    tickArena(session, now + 3_000, [market({
      receivedAt: now + 3_000,
      bookDepth: { bids: [[100.025, 5]], asks: [[100.075, 5]], receivedAt: now + 3_000, eventAt: now + 3_000 },
    })], null);
    const finalClose = closeArena(session, { positionId: position.id, actionId: "exit-final", now: now + 3_000 });
    expect(finalClose.ok).toBe(true);
    expect(session.positions).toHaveLength(0);
    expect(session.closed).toHaveLength(2);
    const ledgerNet = session.closed.reduce((sum, trade) => sum + trade.netPnl, 0);
    expect(session.cash - session.startingBalance).toBeCloseTo(ledgerNet);
  });

  it("uses a fresh account tier to trigger estimated liquidation through the existing observed-book close ledger once", () => {
    const session = paperSession();
    session.paperLeverageBrackets = { BTCUSDT: { observedAt: now, brackets: [
      { bracket: 1, notionalFloor: 0, notionalCap: 1_000, maintMarginRatio: 0.01, cum: 0 },
    ] } };
    session.slReturnPct = 99;
    session.tpReturnPct = 99;
    tickArena(session, now, [market()], null);
    expect(enterArena(session, { side: "long", actionId: "tier-liquidation-entry", now, symbol: "BTCUSDT" }).ok).toBe(true);
    const position = session.positions[0]!;
    const liquidationMarket = market({ bid: 40, ask: 40.004, last: 40.002, markPrice: 40, markPriceAt: now + 1_000, receivedAt: now + 1_000,
      bookDepth: { bids: [[40, 5]], asks: [[40.004, 5]], receivedAt: now + 1_000, eventAt: now + 1_000, updateId: 15 } });
    tickArena(session, now + 1_000, [liquidationMarket], null);
    expect(session.positions).toHaveLength(0);
    expect(session.closed).toHaveLength(1);
    expect(session.closed[0]).toMatchObject({ reason: "liquidation" });
    expect(session.paperOrders?.filter((order) => order.action === "exit")).toHaveLength(1);
    expect(session.cash - session.startingBalance).toBeCloseTo(session.closed.reduce((sum, trade) => sum + trade.netPnl, 0));
    expect(viewArena(session, now + 1_001).openPositions).toHaveLength(0);
    expect(position.entryFee).toBeGreaterThan(0);
  });

  it("keeps liquidation unsupported without account tiers and does not substitute a universal rate", () => {
    const session = paperSession();
    session.paperLeverageBrackets = {};
    session.slReturnPct = 99;
    session.tpReturnPct = 99;
    tickArena(session, now, [market()], null);
    expect(enterArena(session, { side: "long", actionId: "no-tier-entry", now, symbol: "BTCUSDT" }).ok).toBe(true);
    const mark = market({ bid: 90, ask: 90.009, last: 90.0045, markPrice: 90, markPriceAt: now + 1_000, receivedAt: now + 1_000,
      bookDepth: { bids: [[90, 5]], asks: [[90.009, 5]], receivedAt: now + 1_000, eventAt: now + 1_000, updateId: 16 } });
    tickArena(session, now + 1_000, [mark], null);
    const view = viewArena(session, now + 1_000);
    expect(view.openPositions).toHaveLength(1);
    expect(view.openPositions[0]?.estimatedLiquidation).toMatchObject({ supported: false, reason: expect.stringContaining("티어") });
    expect(view.liquidationWarnings.join(" ")).toContain("티어");
    expect(session.closed.some((trade) => trade.reason === "liquidation")).toBe(false);
  });
});
