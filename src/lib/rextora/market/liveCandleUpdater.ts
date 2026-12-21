import type { CandlePoint } from "@/src/lib/rextora/charts/types";

const INTERVAL_MS_MAP: Record<string, number> = {
  "1m": 60_000,
  "3m": 180_000,
  "5m": 300_000,
  "15m": 900_000,
  "30m": 1_800_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
};

export function intervalToMs(interval: string): number {
  return INTERVAL_MS_MAP[interval.trim()] ?? 900_000;
}

export interface LiveTradeTick {
  price: number;
  qty: number;
  eventTime: number;
}

export interface LiveKlineTick {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface CandleUpdateResult {
  candles: CandlePoint[];
  updated: boolean;
  rolledOver: boolean;
  gapDetected: boolean;
}

/**
 * Pure, chronological, duplicate-free OHLCV updater for live exchange ticks.
 * Never fabricates prices or intermediate missing candles.
 */
export function applyLiveTradeToCandles(
  candles: CandlePoint[],
  interval: string,
  trade: LiveTradeTick,
  maxLength = 240,
): CandleUpdateResult {
  if (
    candles.length === 0 ||
    !Number.isFinite(trade.price) ||
    trade.price <= 0 ||
    !Number.isFinite(trade.qty) ||
    trade.qty < 0 ||
    !Number.isFinite(trade.eventTime) ||
    trade.eventTime <= 0
  ) {
    return { candles, updated: false, rolledOver: false, gapDetected: false };
  }

  const ms = intervalToMs(interval);
  const bucketStart = Math.floor(trade.eventTime / ms) * ms;
  const last = candles[candles.length - 1]!;

  // Drop out-of-order / stale events belonging to an already closed older bucket.
  if (bucketStart < last.time) {
    return { candles, updated: false, rolledOver: false, gapDetected: false };
  }

  if (bucketStart === last.time) {
    const nextCandle: CandlePoint = {
      time: last.time,
      open: last.open,
      high: Math.max(last.high, trade.price),
      low: Math.min(last.low, trade.price),
      close: trade.price,
      volume: (last.volume ?? 0) + trade.qty,
    };
    const next = candles.slice(0, -1);
    next.push(nextCandle);
    return { candles: next, updated: true, rolledOver: false, gapDetected: false };
  }

  // Timeframe rollover: finalize previous candle chronologically & append new active bucket.
  const gapDetected = bucketStart - last.time > ms;
  const rolled: CandlePoint = {
    time: bucketStart,
    open: trade.price,
    high: trade.price,
    low: trade.price,
    close: trade.price,
    volume: trade.qty,
  };
  const appended = [...candles, rolled];
  const next = appended.length > maxLength ? appended.slice(-maxLength) : appended;
  return { candles: next, updated: true, rolledOver: true, gapDetected };
}

/**
 * Reconciles a live exchange kline message when viewing the 1m timeframe.
 * Rejects older timestamps and duplicate candles.
 */
export function applyLiveKlineToCandles(
  candles: CandlePoint[],
  interval: string,
  kline: LiveKlineTick,
  maxLength = 240,
): CandleUpdateResult {
  if (
    interval !== "1m" ||
    candles.length === 0 ||
    !Number.isFinite(kline.openTime) ||
    !Number.isFinite(kline.open) ||
    !Number.isFinite(kline.high) ||
    !Number.isFinite(kline.low) ||
    !Number.isFinite(kline.close) ||
    kline.close <= 0
  ) {
    return { candles, updated: false, rolledOver: false, gapDetected: false };
  }

  const last = candles[candles.length - 1]!;
  if (kline.openTime < last.time) {
    return { candles, updated: false, rolledOver: false, gapDetected: false };
  }

  const normalized: CandlePoint = {
    time: kline.openTime,
    open: kline.open,
    high: Math.max(kline.high, kline.open, kline.close),
    low: Math.min(kline.low, kline.open, kline.close),
    close: kline.close,
    volume: Number.isFinite(kline.volume) && kline.volume >= 0 ? kline.volume : (last.volume ?? 0),
  };

  if (kline.openTime === last.time) {
    const next = candles.slice(0, -1);
    // Preserve high/low envelope if an intrabar trade arrived fractions before kline push.
    next.push({
      time: normalized.time,
      open: normalized.open,
      high: Math.max(normalized.high, last.high),
      low: Math.min(normalized.low, last.low),
      close: normalized.close,
      volume: Math.max(normalized.volume ?? 0, last.volume ?? 0),
    });
    return { candles: next, updated: true, rolledOver: false, gapDetected: false };
  }

  const ms = intervalToMs("1m");
  const gapDetected = kline.openTime - last.time > ms;
  const appended = [...candles, normalized];
  const next = appended.length > maxLength ? appended.slice(-maxLength) : appended;
  return { candles: next, updated: true, rolledOver: true, gapDetected };
}

/**
 * Formats financial prices cleanly using instrument precision or tickSize without
 * truncating meaningful precision on very small/large cryptocurrency pairs.
 */
export function formatInstrumentPrice(
  value: number,
  options?: { pricePrecision?: number | null; tickSize?: number | null },
): string {
  if (!Number.isFinite(value)) return "—";
  let decimals: number | null = null;

  if (options?.tickSize && Number.isFinite(options.tickSize) && options.tickSize > 0) {
    const fixed = options.tickSize.toString();
    if (fixed.includes("e-")) {
      decimals = Number(fixed.split("e-")[1] ?? 4);
    } else if (fixed.includes(".")) {
      decimals = fixed.replace(/0+$/, "").split(".")[1]?.length ?? 0;
    } else {
      decimals = 0;
    }
  } else if (
    typeof options?.pricePrecision === "number" &&
    Number.isSafeInteger(options.pricePrecision) &&
    options.pricePrecision >= 0
  ) {
    decimals = Math.min(8, options.pricePrecision);
  }

  if (decimals == null) {
    const abs = Math.abs(value);
    if (abs >= 10_000) decimals = 1;
    else if (abs >= 100) decimals = 2;
    else if (abs >= 1) decimals = 3;
    else if (abs >= 0.05) decimals = 4;
    else if (abs >= 0.001) decimals = 5;
    else decimals = 6;
  }

  const clamped = Math.max(0, Math.min(8, decimals));
  return Number(value).toLocaleString("en-US", {
    minimumFractionDigits: clamped,
    maximumFractionDigits: clamped,
  });
}
