import { accountNet } from "../scalpArena/journal";
import { buildFixtureMarkets } from "../scalpArena/fixtures";
import {
  exitFill,
  pricePnl,
  roundMoney,
  tradeFee,
} from "../scalpArena/money";
import {
  arenaEquity,
  closeArena,
  createArenaSession,
  enterArena,
  tickArena,
  unrealizedOf,
  updateProtection,
} from "../scalpArena/sessionEngine";
import { equityDrawdown } from "./metrics";

function roundTrip(side: "long" | "short", exitBid: number, exitAsk: number) {
  const now = 1_700_000_400_000;
  const session = createArenaSession({
    ownerUserId: "research-audit",
    mode: "virtual",
    now,
    symbols: ["BTCUSDT"],
  });
  session.risk.maxLossPerTradeUsdt = 100;
  session.trailGapPct = null;
  const entryMarket = buildFixtureMarkets(side, ["BTCUSDT"], now)[0]!;
  tickArena(session, now, [entryMarket], null);
  const opened = enterArena(session, { side, actionId: `${side}-open`, now, symbol: "BTCUSDT" });
  const position = session.positions[0];
  if (!position || !opened.ok) {
    return { ok: false as const, message: opened.message };
  }
  const entryFee = tradeFee(position.notional, session.fee.rate);
  const cashAfterEntry = session.cash;
  const reservedMargin = position.margin;
  const availableAfterEntry = session.cash;
  updateProtection(session, { positionId: position.id, tpPrice: side === "long" ? 1_000 : 1, slPrice: side === "long" ? 1 : 1_000 });
  const exitMarket = { ...entryMarket, bid: exitBid, ask: exitAsk, last: (exitBid + exitAsk) / 2, receivedAt: now + 1_000 };
  tickArena(session, now + 1_000, [exitMarket], null);
  const unrealizedBeforeClose = unrealizedOf(session, position, now + 1_000);
  const equityBeforeClose = arenaEquity(session, now + 1_000);
  const exit = exitFill(side, exitBid, exitAsk);
  const gross = pricePnl(side, position.entryPrice, exit, position.notional);
  const openExitFee = tradeFee(position.notional, session.fee.rate);
  const closeExitNotional = position.entryPrice > 0
    ? (position.notional / position.entryPrice) * exit
    : position.notional;
  const exitFee = tradeFee(closeExitNotional, session.fee.rate);
  const closed = closeArena(session, { positionId: position.id, actionId: `${side}-close`, now: now + 1_000 });
  const trade = session.closed[0];
  const reconstructedOpenEquity = roundMoney(cashAfterEntry + reservedMargin + gross - openExitFee);
  const independentEquity = roundMoney(session.startingBalance - entryFee + gross - exitFee);
  return {
    ok: closed.ok && trade != null,
    side,
    startingBalance: session.startingBalance,
    availableAfterEntry,
    reservedMargin,
    entryNotional: position.notional,
    entryPrice: position.entryPrice,
    entryFee,
    cashAfterEntry,
    marginReturnedSeparately: reservedMargin,
    gross,
    exitFee,
    unrealizedBeforeClose,
    unrealizedIncludesEntryFee: false,
    unrealizedIncludesExitFee: true,
    equityBeforeClose,
    equityFormula: "현금 + 예약한 증거금 + 가격 손익 - 청산 수수료 - 펀딩",
    reconstructedOpenEquity,
    marginDoubleCounted: reconstructedOpenEquity !== equityBeforeClose,
    independentEquityAfterClose: independentEquity,
    engineCashAfterClose: session.cash,
    engineNetPnl: trade?.netPnl ?? null,
    engineNetIncludesEntryFee: true,
    accountRealizedPnl: trade ? accountNet(trade) : null,
    entryFeeChargedOnce: trade ? roundMoney(session.startingBalance + accountNet(trade)) === session.cash : false,
  };
}

export function verifyAccounting(): {
  long: ReturnType<typeof roundTrip>;
  short: ReturnType<typeof roundTrip>;
  previousIncomplete: {
    reportedUnrealized: number;
    reportedHypotheticalClose: number;
    gap: number;
    entryFeeOn200Notional: number;
    residualAfterOneEntryFee: number;
    noteKo: string;
  };
  drawdown: {
    equity: number[];
    absolute: number | null;
    fraction: number | null;
    percentPoints: number | null;
    ratioKind: "fraction";
    sampledOnly: true;
    noteKo: string;
  };
} {
  const long = roundTrip("long", 101, 101.02);
  const short = roundTrip("short", 99, 99.02);
  const reportedUnrealized = 0.25729316;
  const reportedHypotheticalClose = 0.17689211;
  const gap = roundMoney(reportedUnrealized - reportedHypotheticalClose);
  const entryFee = tradeFee(200, 0.0004);
  const curve = [10_000, 10_010, 9_990];
  const drawdown = equityDrawdown(curve);
  return {
    long,
    short,
    previousIncomplete: {
      reportedUnrealized,
      reportedHypotheticalClose,
      gap,
      entryFeeOn200Notional: entryFee,
      residualAfterOneEntryFee: roundMoney(gap - entryFee),
      noteKo: "미실현 손익은 가격 손익에서 청산 수수료와 펀딩만 뺍니다. 진입 수수료는 이미 현금에서 빠졌습니다. 11단계 가정 정리는 진입 수수료를 한 번 더 뺐습니다. 둘의 차이 0.08040105 가운데 0.08은 그 중복이고, 남은 0.00040105는 당시 포지션 원문이 없어 가격 차이로 확정하지 않습니다.",
    },
    drawdown: {
      equity: curve,
      absolute: drawdown.absolute,
      fraction: drawdown.percent,
      percentPoints: drawdown.percent == null ? null : drawdown.percent * 100,
      ratioKind: "fraction",
      sampledOnly: true,
      noteKo: "비율은 고점 대비 하락폭입니다. 백분율로 보려면 100을 곱합니다. 1초 샘플은 그 사이의 최저가를 놓칠 수 있어 기간 중 전체 최대 낙폭이라고 하지 않습니다.",
    },
  };
}
