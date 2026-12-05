import { describe, expect, it } from "vitest";
import { createArenaLiveAccountingSnapshot, type ArenaLiveOwnedOrder } from "../src/lib/rextora/scalpArena/liveAccounting";
import type { BinanceIncomeRecord, BinanceUserTrade } from "../src/lib/rextora/binance/binanceTypes";

const binding = "a".repeat(64);
const started = 1_700_000_000_000;
const orders: ArenaLiveOwnedOrder[] = [
  { symbol: "BTCUSDT", exchangeOrderId: 1001, positionSide: "LONG", action: "long", status: "FILLED", confirmedAt: new Date(started + 1000).toISOString() },
  { symbol: "BTCUSDT", exchangeOrderId: 1002, positionSide: "LONG", action: "close", status: "FILLED", confirmedAt: new Date(started + 5000).toISOString() },
];

function fill(overrides: Partial<BinanceUserTrade> = {}): BinanceUserTrade {
  return {
    symbol: "BTCUSDT", id: 7, orderId: 1002, side: "SELL", positionSide: "LONG", price: "101", qty: "1",
    realizedPnl: "10", commission: "0.00012", commissionAsset: "BNB", maker: false, buyer: false, time: started + 5000,
    ...overrides,
  };
}

function income(overrides: Partial<BinanceIncomeRecord> = {}): BinanceIncomeRecord {
  return { symbol: "BTCUSDT", incomeType: "FUNDING_FEE", income: "-0.75", asset: "USDT", info: "funding", time: started + 5000, tranId: 88, tradeId: "7", ...overrides };
}

function reconcile(input: Partial<Parameters<typeof createArenaLiveAccountingSnapshot>[0]> = {}) {
  return createArenaLiveAccountingSnapshot({
    accountBindingHash: binding, sessionStartedAt: started, sessionEndedAt: started + 20_000,
    ownedOrders: orders, exchangeTrades: [fill()], fundingIncome: [income()],
    historicalQuotes: { [`BNB:${started + 5000}`]: { price: 600, tradeAt: started + 4800 } },
    tradesComplete: true, fundingComplete: true, withinExchangeRetention: true,
    reconciledAt: "2026-12-05T00:00:00.000Z", ...input,
  });
}

describe("Arena Live exchange accounting", () => {
  it("preserves BNB commission and uses only a close historical Spot quote", () => {
    const state = reconcile();
    expect(state.fills[0]).toMatchObject({ commissionAmount: 0.00012, commissionAsset: "BNB", commissionUsdt: 0.072, conversion: { source: "binance-spot-aggTrades", price: 600, tradeAt: started + 4800 } });
    expect(state.netPnlUsdt).toBeCloseTo(10 - 0.072 - 0.75);
  });

  it("uses exchange USDT commission directly and supports mixed assets without a second discount", () => {
    const state = reconcile({ exchangeTrades: [
      fill({ id: 7, commission: "0.2", commissionAsset: "USDT" }),
      fill({ id: 8, commission: "0.0001", commissionAsset: "BNB", realizedPnl: "0" }),
    ], historicalQuotes: { [`BNB:${started + 5000}`]: { price: 600, tradeAt: started + 5000 } } });
    expect(state.fills.map((item) => item.commissionAsset)).toEqual(["USDT", "BNB"]);
    expect(state.commissionUsdt).toBeCloseTo(0.26);
    expect(state.fills[1]?.commissionAmount).toBe(0.0001);
    expect(state.netPnlUsdt).toBeCloseTo(10 - 0.26 - 0.75);
  });

  it("does not value missing or stale historical conversion as zero", () => {
    const state = reconcile({ historicalQuotes: { [`BNB:${started + 5000}`]: { price: 600, tradeAt: started + 2000 } } });
    expect(state.fills[0]?.commissionUsdt).toBeNull();
    expect(state.commissionUsdt).toBeNull();
    expect(state.netPnlUsdt).toBeNull();
    expect(state.unresolvedReasons.join(" ")).toContain("BNB 수수료의 체결 시각 환산가");
  });

  it("deduplicates realized fill and funding identifiers on repeated reconciliation", () => {
    const first = reconcile();
    const again = reconcile({ existing: first, exchangeTrades: [fill(), fill()] , fundingIncome: [income(), income()] });
    expect(again.fills).toHaveLength(1);
    expect(again.funding).toHaveLength(1);
    expect(again.netPnlUsdt).toBeCloseTo(9.178);
  });

  it("keeps signed positive and negative funding and excludes unrelated/external trades", () => {
    const state = reconcile({
      exchangeTrades: [fill(), fill({ id: 99, orderId: 9999, realizedPnl: "500", commission: "0.1", commissionAsset: "USDT" })],
      fundingIncome: [income({ tranId: 88, income: "-0.75" }), income({ tranId: 89, income: "0.25", tradeId: "9999" })],
    });
    expect(state.fills).toHaveLength(1);
    expect(state.grossRealizedPnlUsdt).toBe(10);
    expect(state.fundingUsdt).toBeNull();
    expect(state.netPnlUsdt).toBeNull();
    expect(state.funding.map((item) => item.status)).toEqual(["attributed", "unresolved"]);
  });

  it("does not finalize while history windows are incomplete or older than exchange retention", () => {
    const state = reconcile({ tradesComplete: false, withinExchangeRetention: false });
    expect(state.grossRealizedPnlUsdt).toBeNull();
    expect(state.netPnlUsdt).toBeNull();
    expect(state.unresolvedReasons.join(" ")).toContain("3개월");
  });

  it("does not treat an unconfirmed exchange order as a session fill", () => {
    const state = reconcile({ ownedOrders: [{ ...orders[0]!, exchangeOrderId: null, status: "UNCERTAIN" }] });
    expect(state.fills).toHaveLength(0);
    expect(state.netPnlUsdt).toBeNull();
  });
});
