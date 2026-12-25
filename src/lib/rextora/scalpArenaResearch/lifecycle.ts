import { accountNet } from "../scalpArena/journal";
import { exitFill, fundingCost, pricePnl, roundMoney, tradeFee } from "../scalpArena/money";
import {
  arenaEquity,
  createArenaSession,
  enterArena,
  tickArena,
  unrealizedOf,
  updateProtection,
} from "../scalpArena/sessionEngine";
import type { SymbolMarket } from "../scalpArena/types";
import { equityDrawdown } from "./metrics";
import type { TimeWindow } from "./split";

export interface LifecycleSettings {
  orderMargin: number;
  leverage: number;
  tpReturnPct: number;
  slReturnPct: number;
  breakevenTriggerPct: number;
  trailGapPct: number | null;
  trailActivationPct: number;
  maxHoldMs: number | null;
  maxPositions: number;
  feeRate: number;
  basis: string;
}

export interface LifecycleReport {
  settings: LifecycleSettings;
  eligible: number;
  executed: number;
  unexecuted: number;
  openPositions: number;
  censored: number;
  realizedGross: number | null;
  realizedFees: number | null;
  realizedNet: number | null;
  unrealized: number | null;
  incompleteHoldMs: number | null;
  exitReasons: Record<string, number>;
  averageHoldMs: number | null;
  longNet: number | null;
  shortNet: number | null;
  bySymbol: Record<string, { trades: number; net: number | null }>;
  markToMarketEquity: number[];
  markToMarketAbsoluteDrawdown: number | null;
  markToMarketPercentDrawdown: number | null;
  realizedAbsoluteDrawdown: number | null;
  realizedPercentDrawdown: number | null;
  maxExposure: number;
  artificialEndLiquidation: {
    net: number;
    labelKo: string;
    gross: number;
    exitFee: number;
    funding: number;
    entryFeeAlreadyCharged: number;
    entryFeeIncludedInNet: false;
  } | null;
  /** Same number as markToMarketPercentDrawdown. It is a fraction, not a 0–100 percentage. */
  markToMarketDrawdownFraction: number | null;
  markToMarketDrawdownPercentPoints: number | null;
  equitySamplingNoteKo: string;
  noteKo: string;
}

export function createResearchLifecycle(input: {
  symbols: string[];
  now: number;
  segment: TimeWindow;
  /** Default "virtual" for synthetic research replay; pass "live_paper" only for Binance public feed snapshots. */
  mode?: "virtual" | "live_paper";
  /** Applied only when a test passes the same values the session engine already accepts. */
  trailGapPct?: number | null;
  breakevenTriggerPct?: number;
  trailActivationPct?: number;
  protect?: {
    tpPrice?: number;
    slPrice?: number;
    trailGapPct?: number | null;
    breakevenTriggerPct?: number;
  };
}) {
  const session = createArenaSession({
    ownerUserId: "scalp-research",
    mode: input.mode ?? "virtual",
    now: input.now,
    symbols: input.symbols,
  });
  if (input.trailGapPct !== undefined) session.trailGapPct = input.trailGapPct;
  if (input.breakevenTriggerPct != null) session.breakevenTriggerPct = input.breakevenTriggerPct;
  if (input.trailActivationPct != null) session.trailActivationPct = input.trailActivationPct;
  const markEquity = [session.startingBalance];
  const realizedEquity = [session.startingBalance];
  let maxExposure = 0;
  let eligible = 0;
  let executed = 0;
  let unexecuted = 0;
  let lastSample = 0;
  let lastQuote: { symbol: string; bid: number; ask: number; at: number; market: SymbolMarket } | null = null;

  function inside(now: number): boolean {
    return now >= input.segment.start && now < input.segment.end;
  }

  function sample(now: number): void {
    const exposure = session.positions.reduce((sum, position) => sum + position.notional, 0);
    if (exposure > maxExposure) maxExposure = exposure;
    if (markEquity.length > 1 && now - lastSample < 1_000) return;
    lastSample = now;
    markEquity.push(arenaEquity(session, now));
    const locked = session.positions.reduce((sum, position) => sum + position.margin, 0);
    realizedEquity.push(roundMoney(session.cash + locked));
  }

  return {
    trades() {
      return session.closed.map((trade) => ({
        symbol: trade.symbol,
        side: trade.side,
        reason: trade.reason,
        entryPrice: trade.entryPrice,
        exitPrice: trade.exitPrice,
        gross: trade.grossPnl,
        entryFee: trade.entryFee,
        exitFee: trade.exitFee,
        net: roundMoney(trade.netPnl - trade.entryFee),
        openedAt: trade.openedAt,
        closedAt: trade.closedAt,
      }));
    },
    settings(): LifecycleSettings {
      return {
        orderMargin: session.orderMargin,
        leverage: session.leverage,
        tpReturnPct: session.tpReturnPct,
        slReturnPct: session.slReturnPct,
        breakevenTriggerPct: session.breakevenTriggerPct,
        trailGapPct: session.trailGapPct,
        trailActivationPct: session.trailActivationPct,
        maxHoldMs: session.maxHoldMs,
        maxPositions: session.risk.maxPositions,
        feeRate: session.fee.rate,
        basis: `${session.tpBasis}/${session.slBasis}`,
      };
    },
    onMarket(market: SymbolMarket, now: number): void {
      if (!inside(now) || !market.bookValid) return;
      tickArena(session, now, [market], null);
      lastQuote = { symbol: market.symbol, bid: market.bid, ask: market.ask, at: now, market };
      sample(now);
    },
    openCount(): number {
      return session.positions.length;
    },
    onDecision(market: SymbolMarket, now: number, side: "long" | "short" | null): void {
      if (!inside(now) || !market.bookValid || !side) return;
      eligible += 1;
      if (session.positions.length >= session.risk.maxPositions) {
        unexecuted += 1;
        return;
      }
      const result = enterArena(session, {
        side,
        actionId: `research-${market.symbol}-${now}`,
        now,
        symbol: market.symbol,
      });
      if (result.ok) {
        executed += 1;
        const opened = session.positions.find((position) => position.symbol === market.symbol);
        if (opened && input.protect) {
          updateProtection(session, { positionId: opened.id, ...input.protect });
        }
      } else unexecuted += 1;
      sample(now);
    },
    report(): LifecycleReport {
      const closed = session.closed;
      const open = session.positions;
      const realizedGross = closed.length ? roundMoney(closed.reduce((sum, trade) => sum + trade.grossPnl, 0)) : null;
      const realizedFees = closed.length
        ? roundMoney(closed.reduce((sum, trade) => sum + trade.entryFee + trade.exitFee, 0))
        : null;
      const realizedNet = closed.length ? roundMoney(closed.reduce((sum, trade) => sum + accountNet(trade), 0)) : null;
      const unrealized = open.length
        ? roundMoney(open.reduce((sum, position) => sum + unrealizedOf(session, position, Math.max(input.segment.start, input.segment.end - 1)), 0))
        : null;
      const holds = closed.map((trade) => trade.closedAt - trade.openedAt);
      const exitReasons: Record<string, number> = {};
      for (const trade of closed) exitReasons[trade.reason] = (exitReasons[trade.reason] ?? 0) + 1;
      const mtm = equityDrawdown(markEquity);
      const realized = equityDrawdown(realizedEquity);
      const bySymbol: LifecycleReport["bySymbol"] = {};
      for (const trade of closed) {
        const row = bySymbol[trade.symbol] ?? { trades: 0, net: 0 };
        row.trades += 1;
        row.net = roundMoney((row.net ?? 0) + accountNet(trade));
        bySymbol[trade.symbol] = row;
      }
      let artificial: LifecycleReport["artificialEndLiquidation"] = null;
      const position = open[0];
      if (position && lastQuote && lastQuote.symbol === position.symbol && lastQuote.at < input.segment.end) {
        const exit = exitFill(position.side, lastQuote.bid, lastQuote.ask);
        const gross = pricePnl(position.side, position.entryPrice, exit, position.notional);
        const exitFee = tradeFee(position.notional, session.fee.rate);
        const funding = fundingCost(
          position.side,
          position.notional,
          lastQuote.market?.fundingRate ?? null,
          Math.max(0, lastQuote.at - position.openedAt),
        );
        artificial = {
          gross,
          exitFee,
          funding,
          entryFeeAlreadyCharged: position.entryFee,
          entryFeeIncludedInNet: false,
          net: roundMoney(gross - exitFee - funding),
          labelKo: "구간 끝 강제 정리는 민감도 확인용입니다. 진입 수수료는 이미 현금에서 빠졌으므로 여기서 다시 빼지 않습니다. 정상 청산 성적에 넣지 않았습니다.",
        };
      }
      return {
        settings: {
          orderMargin: session.orderMargin,
          leverage: session.leverage,
          tpReturnPct: session.tpReturnPct,
          slReturnPct: session.slReturnPct,
          breakevenTriggerPct: session.breakevenTriggerPct,
          trailGapPct: session.trailGapPct,
          trailActivationPct: session.trailActivationPct,
          maxHoldMs: session.maxHoldMs,
          maxPositions: session.risk.maxPositions,
          feeRate: session.fee.rate,
          basis: `${session.tpBasis}/${session.slBasis}`,
        },
        eligible,
        executed,
        unexecuted,
        openPositions: open.length,
        censored: open.length,
        realizedGross,
        realizedFees,
        realizedNet,
        unrealized,
        incompleteHoldMs: open.length
          ? Math.max(...open.map((position) => input.segment.end - position.openedAt))
          : null,
        exitReasons,
        averageHoldMs: holds.length ? holds.reduce((sum, value) => sum + value, 0) / holds.length : null,
        longNet: sideNet(closed, "long"),
        shortNet: sideNet(closed, "short"),
        bySymbol,
        markToMarketEquity: markEquity,
        markToMarketAbsoluteDrawdown: mtm.absolute,
        markToMarketPercentDrawdown: mtm.percent,
        markToMarketDrawdownFraction: mtm.percent,
        markToMarketDrawdownPercentPoints: mtm.percent == null ? null : mtm.percent * 100,
        realizedAbsoluteDrawdown: realized.absolute,
        realizedPercentDrawdown: realized.percent,
        maxExposure,
        artificialEndLiquidation: artificial,
        equitySamplingNoteKo: "평가 잔액은 약 1초에 한 번만 기록합니다. 그 사이 가격 극값은 최대 낙폭에 들어가지 않을 수 있습니다.",
        noteKo: "이 수명 평가는 메모리 안의 연구 세션입니다. 실제 아레나 저장소에는 쓰지 않습니다. 최대 보유 시간은 현재 세션 기본값이 비어 있으면 적용하지 않습니다. 낙폭 비율 필드는 백분율이 아니라 소수 비율입니다.",
      };
    },
  };
}

function sideNet(trades: Array<{ side: "long" | "short"; netPnl: number; entryFee: number }>, side: "long" | "short"): number | null {
  const rows = trades.filter((trade) => trade.side === side);
  if (rows.length === 0) return null;
  return roundMoney(rows.reduce((sum, trade) => sum + trade.netPnl - trade.entryFee, 0));
}
