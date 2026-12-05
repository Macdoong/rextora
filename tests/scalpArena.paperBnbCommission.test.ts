import { describe, expect, it } from "vitest";
import { createArenaSession } from "../src/lib/rextora/scalpArena/sessionEngine";
import { closeArena, enterArena, tickArena } from "../src/lib/rextora/scalpArena/sessionEngine";
import { paperTradeFee } from "../src/lib/rextora/scalpArena/money";
import { buildPaperFeeAssumption } from "../src/lib/rextora/scalpArena/paperFeeAssumption";
import { ARENA_ASSUMED_TAKER_FEE } from "../src/lib/rextora/scalpArena/constants";
import { buildVirtualMarkets } from "../src/lib/rextora/scalpArena/virtualMarket";

const observedAt = 1_800_000_000_000;

describe("Arena Paper BNB commission assumptions", () => {
  it("snapshots verified enabled BNB fee mode and applies the documented discount exactly once", () => {
    const fee = buildPaperFeeAssumption({
      symbol: "BTCUSDT", takerRate: 0.0004, feeBurnEnabled: true,
      bnbAvailableBalance: 1, bnbUsdtPrice: 600, observedAt,
    });
    expect(fee?.rate).toBe(0.0004);
    expect(fee?.bnbDiscount?.status).toBe("eligible");
    expect(fee?.label).toContain("Paper 시뮬레이션");
    const charged = paperTradeFee(10_000, fee!);
    expect(charged).toBe(3.6);
    expect(fee?.bnbDiscount?.remainingBalance).toBeCloseTo(0.994);
    expect(paperTradeFee(10_000, fee!)).toBe(3.6);
    expect(fee?.bnbDiscount?.remainingBalance).toBeCloseTo(0.988);
  });

  it("uses the undiscounted rate when the verified Futures BNB balance is empty", () => {
    const fee = buildPaperFeeAssumption({
      symbol: "BTCUSDT", takerRate: 0.0004, feeBurnEnabled: true,
      bnbAvailableBalance: 0, bnbUsdtPrice: 600, observedAt,
    });
    expect(fee?.bnbDiscount?.status).toBe("insufficient-balance");
    expect(paperTradeFee(10_000, fee!)).toBe(4);
  });

  it("falls back to the undiscounted fee when the simulated BNB budget is insufficient for a fill", () => {
    const fee = buildPaperFeeAssumption({
      symbol: "BTCUSDT", takerRate: 0.0004, feeBurnEnabled: true,
      bnbAvailableBalance: 0.005, bnbUsdtPrice: 600, observedAt,
    })!;
    expect(paperTradeFee(10_000, fee)).toBe(4);
    expect(fee.bnbDiscount?.status).toBe("insufficient-balance");
    expect(fee.bnbDiscount?.remainingBalance).toBe(0.005);
  });

  it("uses the current rate without a BNB discount when the account toggle is off", () => {
    const fee = buildPaperFeeAssumption({ symbol: "ETHUSDT", takerRate: 0.0005, feeBurnEnabled: false, observedAt });
    expect(fee?.bnbDiscount?.status).toBe("disabled");
    expect(paperTradeFee(10_000, fee!)).toBe(5);
  });

  it("does not partially apply unverifiable account inputs and preserves the existing Paper default", () => {
    expect(buildPaperFeeAssumption({
      symbol: "BTCUSDT", takerRate: 0.0004, feeBurnEnabled: true,
      bnbAvailableBalance: 0.1, observedAt,
    })).toBeNull();
    const session = createArenaSession({ ownerUserId: "fee-fallback", mode: "live_paper", now: observedAt });
    expect(session.fee.rate).toBe(ARENA_ASSUMED_TAKER_FEE);
    expect(session.fee.source).toBe("assumed");
    expect(session.fee.bnbDiscount?.status).toBe("unavailable");
    expect(paperTradeFee(10_000, session.fee)).toBe(10_000 * ARENA_ASSUMED_TAKER_FEE);
  });

  it("stores an immutable new-session assumption snapshot without changing existing assumptions", () => {
    const assumption = buildPaperFeeAssumption({
      symbol: "BTCUSDT", takerRate: 0.0004, feeBurnEnabled: true,
      bnbAvailableBalance: 0.5, bnbUsdtPrice: 600, observedAt,
    })!;
    const session = createArenaSession({ ownerUserId: "fee-snapshot", mode: "live_paper", now: observedAt, paperFeeAssumption: assumption });
    assumption.bnbDiscount!.remainingBalance = 0;
    expect(session.fee.bnbDiscount?.remainingBalance).toBe(0.5);
    const legacy = createArenaSession({ ownerUserId: "fee-legacy", mode: "live_paper", now: observedAt });
    expect(legacy.fee.rate).toBe(ARENA_ASSUMED_TAKER_FEE);
    expect(legacy.fee.bnbDiscount?.status).toBe("unavailable");
  });

  it("uses the simulated BNB budget only for confirmed Paper entry and exit fills", () => {
    const fee = buildPaperFeeAssumption({
      symbol: "BTCUSDT", takerRate: 0.0004, feeBurnEnabled: true,
      bnbAvailableBalance: 1, bnbUsdtPrice: 600, observedAt,
    })!;
    const session = createArenaSession({
      ownerUserId: "paper-fee-execution", mode: "live_paper", now: observedAt, symbols: ["BTCUSDT"],
      practice: { marketSource: "live_paper", gameplayMode: "free_manual", syntheticScenario: null },
      paperFeeAssumption: fee,
    });
    session.orderMargin = 100;
    session.leverage = 2;
    session.risk.maxLossPerTradeUsdt = 100;
    const source = buildVirtualMarkets(["BTCUSDT"], observedAt, 42)[0]!;
    const market = {
      ...source, source: "binance-public" as const, bid: 100, ask: 100.05, last: 100.025,
      bidQty: 2, askQty: 2, bookValid: true, bookIssue: null, receivedAt: observedAt,
      bookDepth: { bids: [[100, 2] as [number, number]], asks: [[100.05, 2] as [number, number]], receivedAt: observedAt, eventAt: observedAt },
    };
    tickArena(session, observedAt, [market], null);
    const opened = enterArena(session, { side: "long", actionId: "bnb-entry-001", now: observedAt, symbol: "BTCUSDT" });
    expect(opened.ok).toBe(true);
    const position = session.positions[0]!;
    expect(position.entryFee).toBeLessThan(position.notional * session.fee.rate);
    const bnbAfterEntry = session.fee.bnbDiscount?.remainingBalance;
    expect(bnbAfterEntry).toBeLessThan(1);

    tickArena(session, observedAt + 1, [{ ...market, receivedAt: observedAt + 1, bookDepth: { ...market.bookDepth, receivedAt: observedAt + 1, eventAt: observedAt + 1 } }], null);
    const closed = closeArena(session, { positionId: position.id, actionId: "bnb-exit-001", now: observedAt + 1 });
    expect(closed.ok).toBe(true);
    expect(session.closed[0]?.exitFee).toBeLessThan(session.closed[0]!.notional * session.fee.rate);
    expect(session.fee.bnbDiscount?.remainingBalance).toBeLessThan(bnbAfterEntry!);
  });
});
