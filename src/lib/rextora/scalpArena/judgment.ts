import { ARENA_STALE_MS } from "./constants";
import { clamp } from "./money";
import type { Judgment, SymbolMarket } from "./types";

function stdev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function tanh(value: number): number {
  if (value > 20) return 1;
  if (value < -20) return -1;
  const exp = Math.exp(2 * value);
  return (exp - 1) / (exp + 1);
}

function ema(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const weight = 2 / (period + 1);
  let value = values.slice(0, period).reduce((sum, item) => sum + item, 0) / period;
  for (const next of values.slice(period)) value = next * weight + value * (1 - weight);
  return value;
}

function blocked(reason: string): Judgment {
  return {
    direction: "wait",
    experimental: true,
    validated: false,
    reasonsMet: [],
    reasonsMissing: [reason],
    pressure: null,
    volatility: null,
    costBps: null,
    flow: "unknown",
    expectedMoveBps: null,
    blockedReason: reason,
    score: null,
  };
}

/**
 * Experimental scalp read. The score is not a win rate and has no historical pass.
 */
export function judgeSymbol(market: SymbolMarket, now: number, feeRate: number): Judgment {
  if (!market.bookValid) return blocked(market.bookIssue ?? "호가를 확인할 수 없습니다.");
  if (now - market.receivedAt > ARENA_STALE_MS) {
    return blocked("시세가 오래되어 신규 진입을 막았습니다.");
  }
  if (!(market.bid > 0) || !(market.ask > market.bid) || !(market.last > 0)) {
    return blocked("현재 가격이 없습니다.");
  }

  const mid = (market.bid + market.ask) / 2;
  const spreadBps = ((market.ask - market.bid) / mid) * 10_000;
  const depthBid = market.depthBidQty;
  const depthAsk = market.depthAskQty;
  const pressure = depthBid != null && depthAsk != null && depthBid + depthAsk > 0
    ? (depthBid - depthAsk) / (depthBid + depthAsk)
    : market.bidQty + market.askQty > 0
      ? (market.bidQty - market.askQty) / (market.bidQty + market.askQty)
      : null;
  const candles = market.candles;
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const older = candles[candles.length - 6];
  const reasonsMissing: string[] = [];
  const reasonsMet: string[] = [];

  const taker = last && last.volume > 0
    ? (last.takerBuy - (last.volume - last.takerBuy)) / last.volume
    : null;
  if (taker == null) reasonsMissing.push("최근 체결 방향이 없습니다.");
  else if (taker > 0.15) reasonsMet.push("최근 캔들에서 매수 체결이 많습니다.");
  else if (taker < -0.15) reasonsMet.push("최근 캔들에서 매도 체결이 많습니다.");
  else reasonsMissing.push("체결 방향이 어느 쪽으로도 기울지 않았습니다.");

  if (pressure == null) reasonsMissing.push("호가 잔량 차이를 계산할 수 없습니다.");
  else if (pressure > 0.2) reasonsMet.push("매수 호가 잔량이 더 많습니다.");
  else if (pressure < -0.2) reasonsMet.push("매도 호가 잔량이 더 많습니다.");
  else reasonsMissing.push("호가 잔량 차이가 작습니다.");

  const buy = market.tradeBuyQty;
  const sell = market.tradeSellQty;
  const flowNow = buy != null && sell != null && buy + sell > 0 ? (buy - sell) / (buy + sell) : null;
  const flowPrev = market.previousTradeImbalance;
  if (flowNow == null || flowPrev == null) reasonsMissing.push("주문 흐름 변화는 계산할 수 없습니다.");
  else if (flowNow - flowPrev > 0.08) reasonsMet.push("매수 체결 흐름이 직전보다 늘었습니다.");
  else if (flowPrev - flowNow > 0.08) reasonsMet.push("매도 체결 흐름이 직전보다 늘었습니다.");
  else reasonsMissing.push("주문 흐름 변화가 작습니다.");

  const returns: number[] = [];
  for (let i = 1; i < candles.length; i += 1) {
    const before = candles[i - 1]?.close ?? 0;
    const current = candles[i]?.close ?? 0;
    if (before > 0 && current > 0) returns.push((current - before) / before);
  }
  const volatility = stdev(returns);
  const ret1 = prev && last && prev.close > 0 ? (last.close - prev.close) / prev.close : null;
  const ret5 = older && last && older.close > 0 ? (last.close - older.close) / older.close : null;
  if (ret1 == null) reasonsMissing.push("직전 가격 움직임이 없습니다.");
  if (ret5 == null) reasonsMissing.push("다섯 캔들 흐름이 없습니다.");
  else if (ret1 != null && Math.sign(ret1) === Math.sign(ret5) && ret1 !== 0) {
    reasonsMet.push("짧은 구간과 다섯 캔들 흐름이 같은 방향입니다.");
  } else reasonsMissing.push("시간 구간별 방향이 서로 다릅니다.");

  let vwapNum = 0;
  let vwapDen = 0;
  for (const candle of candles.slice(-20)) {
    const typical = (candle.high + candle.low + candle.close) / 3;
    vwapNum += typical * candle.volume;
    vwapDen += candle.volume;
  }
  const vwap = vwapDen > 0 ? vwapNum / vwapDen : null;
  const vwapGap = vwap != null && vwap > 0 ? (mid - vwap) / vwap : null;
  if (vwapGap == null) reasonsMissing.push("평균 가격을 계산할 거래량이 없습니다.");
  else if (Math.abs(vwapGap) > 0.0004) {
    reasonsMet.push(vwapGap > 0 ? "현재 가격이 평균 가격보다 위입니다." : "현재 가격이 평균 가격보다 아래입니다.");
  }
  const ema20 = ema(candles.map((candle) => candle.close), 20);
  const emaGap = ema20 != null && ema20 > 0 ? (mid - ema20) / ema20 : null;
  if (emaGap == null) reasonsMissing.push("EMA를 계산할 캔들이 부족합니다.");
  else reasonsMet.push(emaGap >= 0 ? "현재 가격이 20캔들 EMA 위입니다." : "현재 가격이 20캔들 EMA 아래입니다.");

  const indexGap = market.indexPrice && market.indexPrice > 0
    ? (mid - market.indexPrice) / market.indexPrice
    : null;
  if (indexGap == null) reasonsMissing.push("현물 기준 가격 차이가 없습니다.");
  else reasonsMet.push("선물과 기준 가격 차이를 반영했습니다.");

  const m1 = ret1 == null ? 0 : tanh(ret1 / 0.0015);
  const m5 = ret5 == null ? 0 : tanh(ret5 / 0.003);
  const score = clamp(
    0.34 * (pressure ?? 0) +
      0.24 * (taker ?? 0) +
      0.18 * m1 +
      0.14 * m5 +
      0.1 * tanh((vwapGap ?? 0) / 0.0012),
    -1,
    1,
  );
  const volBps = volatility * 10_000;
  const damp = volBps > 120 ? 0.55 : 1;
  if (damp < 1) reasonsMissing.push("변동성이 커서 방향을 낮춰 봤습니다.");
  const adjusted = score * damp;
  const costBps = spreadBps + feeRate * 2 * 10_000;
  const recentBps = Math.max(Math.abs(ret1 ?? 0), Math.abs(ret5 ?? 0)) * 10_000;
  const expectedMoveBps = Math.max(
    recentBps * Math.abs(adjusted),
    Math.abs(adjusted) * Math.max(volBps, 6),
  );
  if (expectedMoveBps > costBps) reasonsMet.push("예상 움직임이 왕복 거래 비용보다 큽니다.");
  else reasonsMissing.push("거래 비용을 빼면 움직일 폭이 작습니다.");
  if (spreadBps >= 12) reasonsMissing.push("호가 간격이 넓습니다.");
  const depthQty = depthBid != null && depthAsk != null ? depthBid + depthAsk : null;
  if (depthQty == null) reasonsMissing.push("체결 가능성을 계산할 호가 잔량이 없습니다.");
  else if (depthQty * mid < 200) reasonsMissing.push("호가 잔량이 얕아 체결 가격이 벌어질 수 있습니다.");
  else reasonsMet.push("보이는 호가 잔량으로 체결 가능성을 계산했습니다.");

  const freshParts = taker != null && ret1 != null && ret5 != null && spreadBps < 12;
  let direction: Judgment["direction"] = "wait";
  if (freshParts && adjusted >= 0.45 && expectedMoveBps > costBps * 1.15) direction = "long";
  else if (freshParts && adjusted <= -0.45 && expectedMoveBps > costBps * 1.15) direction = "short";

  const flow = ret1 == null ? "unknown" : ret1 > 0.0002 ? "up" : ret1 < -0.0002 ? "down" : "flat";
  return {
    direction,
    experimental: true,
    validated: false,
    reasonsMet,
    reasonsMissing,
    pressure,
    volatility,
    costBps,
    flow,
    expectedMoveBps,
    blockedReason: null,
    score: adjusted,
  };
}
