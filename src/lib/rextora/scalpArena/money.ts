import type { Side } from "./types";

export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 1e8) / 1e8;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function entryFill(side: Side, bid: number, ask: number): number {
  return side === "long" ? ask : bid;
}

export function exitFill(side: Side, bid: number, ask: number): number {
  return side === "long" ? bid : ask;
}

export function pricePnl(side: Side, entry: number, exit: number, notional: number): number {
  if (!(entry > 0) || !(notional > 0)) return 0;
  const move = side === "long" ? (exit - entry) / entry : (entry - exit) / entry;
  return roundMoney(move * notional);
}

export function tradeFee(notional: number, rate: number): number {
  return roundMoney(Math.max(0, notional) * Math.max(0, rate));
}

/** Positive funding rate is a cost for longs and a credit for shorts. */
export function fundingCost(
  side: Side,
  notional: number,
  rate: number | null,
  holdMs: number,
): number {
  if (rate == null || !Number.isFinite(rate) || holdMs <= 0) return 0;
  const periods = holdMs / (8 * 60 * 60 * 1000);
  const signed = side === "long" ? rate : -rate;
  return roundMoney(notional * signed * periods);
}

export function priceForPriceMove(
  entry: number,
  side: Side,
  movePct: number,
): number {
  const move = movePct / 100;
  const next = side === "long" ? entry * (1 + move) : entry * (1 - move);
  return roundMoney(Math.max(next, 0));
}

export function priceForMarginReturn(
  entry: number,
  side: Side,
  leverage: number,
  returnPct: number,
): number {
  const move = (returnPct / 100) / Math.max(leverage, 0.01);
  const next = side === "long" ? entry * (1 + move) : entry * (1 - move);
  return roundMoney(Math.max(next, 0));
}

export function marginReturnPct(
  side: Side,
  entry: number,
  mark: number,
  leverage: number,
): number {
  if (!(entry > 0)) return 0;
  const move = side === "long" ? (mark - entry) / entry : (entry - mark) / entry;
  return move * leverage * 100;
}
