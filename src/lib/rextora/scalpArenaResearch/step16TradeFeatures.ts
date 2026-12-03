import { exchangeMillis, parseAggTradeCsv } from "./events";
import { aggTradeFromLine } from "./historicalAdapter";
import type { CausalCandle } from "./historicalCandleBuilder";
import { QUANTITY_MATCH_EPSILON } from "./historicalCandleBuilder";

export const ENTRY_IDS = [
  "flow-15",
  "flow-60",
  "accel-15",
  "breakout-60",
  "momentum-60",
  "momentum-15",
  "revert-60",
  "revert-price-60",
  "vwap-revert-300",
  "vwap-trend-300",
  "divergence-60",
  "vol-break-60",
  "cost-combo",
  "wait",
] as const;
export type EntryId = (typeof ENTRY_IDS)[number];

export const FEATURE_WARMUP_SECONDS = 900;
export const HORIZONS_SEC = [1, 3, 5, 15, 30, 60, 120, 300, 900] as const;

/** Locked before any STEP 16 performance number was computed. */
export const LOCKED_THRESHOLDS = {
  flow15Imbalance: 0.25,
  flow15Ratio: 0.62,
  flow60Imbalance: 0.2,
  flow60Ratio: 0.58,
  accelImbalance: 0.15,
  breakoutRatio: 0.55,
  breakoutIntensity: 1.2,
  momentum60: 0.0008,
  momentum15: 0.0004,
  momentum15Imbalance: 0.1,
  persistenceMomentum: 0.65,
  persistenceTrend: 0.7,
  persistenceMinSamples: 10,
  revert60: 0.0012,
  revert60Imbalance: 0.05,
  revertPrice60: 0.0015,
  vwapRevert: 0.0008,
  vwapTrend: 0.0005,
  vwapTrendImbalance: 0.1,
  divergenceReturn: 0.0008,
  divergenceImbalance: 0.2,
  compressionRatio: 0.7,
  costComboImbalance: 0.35,
  costComboReturn: 0.0006,
  costComboVwapAbs: 0.002,
  trendReturn300: 0.0015,
  volHighRatio: 1.5,
  volLowRatio: 0.7,
  intensityHighRatio: 1.5,
  intensityLowRatio: 0.7,
} as const;

export const FEATURE_DEFINITIONS = [
  { id: "A", name: "aggressive-trade-imbalance", formula: "(aggressiveBuyBase - aggressiveSellBase) / (aggressiveBuyBase + aggressiveSellBase)", unit: "ratio [-1,1]", lookbackSec: [15, 60] },
  { id: "B", name: "aggressive-buy-ratio", formula: "aggressiveBuyBase / (aggressiveBuyBase + aggressiveSellBase)", unit: "ratio [0,1]", lookbackSec: [15, 60] },
  { id: "C", name: "aggressive-sell-ratio", formula: "aggressiveSellBase / (aggressiveBuyBase + aggressiveSellBase)", unit: "ratio [0,1]", lookbackSec: [15, 60] },
  { id: "D", name: "trade-flow-acceleration", formula: "imbalance(last 15s) - imbalance(previous 15s)", unit: "ratio change", lookbackSec: [15, 30] },
  { id: "E", name: "trade-intensity", formula: "aggregateTradeCount / seconds, compared with the previous 300s rate", unit: "aggregate trades per second", lookbackSec: [15, 300] },
  { id: "F", name: "notional-acceleration", formula: "quoteNotional(last 15s) - quoteNotional(previous 15s)", unit: "USDT", lookbackSec: [15, 30] },
  { id: "G", name: "short-term-momentum", formula: "(lastTrade - trade at lookback) / trade at lookback", unit: "fractional price return", lookbackSec: [15, 60] },
  { id: "H", name: "short-term-reversal", formula: "negative of the same fractional return", unit: "fractional price return", lookbackSec: [60] },
  { id: "I", name: "price-breakout", formula: "last trade above the max high, or below the min low, of the previous 60 completed seconds excluding the latest second", unit: "price", lookbackSec: [60] },
  { id: "J", name: "realized-volatility", formula: "standard deviation of 1-second simple returns", unit: "fraction per second", lookbackSec: [15, 60, 300, 900] },
  { id: "K", name: "vwap-deviation", formula: "(lastTrade - baseVwap) / baseVwap, baseVwap = quoteNotional / baseVolume", unit: "fraction", lookbackSec: [300] },
  { id: "L", name: "price-flow-divergence", formula: "60s return and 15s imbalance have opposite signs and both pass the locked thresholds", unit: "boolean", lookbackSec: [15, 60] },
  { id: "M", name: "volatility-compression", formula: "stdev(15s) / stdev(300s)", unit: "ratio", lookbackSec: [15, 300] },
  { id: "N", name: "trend-persistence", formula: "count of positive 1s returns / count of non-zero 1s returns over 30s", unit: "ratio", lookbackSec: [30] },
] as const;

export function aggressiveTakerSide(buyerIsMaker: boolean | null): "buy" | "sell" | null {
  if (buyerIsMaker === true) return "sell";
  if (buyerIsMaker === false) return "buy";
  return null;
}

export interface AggPrint {
  id: number;
  exchangeMs: number;
  price: number;
  qty: number;
  buyerIsMaker: boolean;
  firstTradeId: number;
  lastTradeId: number;
  individualCount: number;
}

export function parseAggPrint(line: string): { print: AggPrint | null; issues: string[] } {
  if (!line.trim() || line.startsWith("agg_trade_id,")) return { print: null, issues: [] };
  const parsed = parseAggTradeCsv(line);
  const fromLine = aggTradeFromLine(line);
  if (!fromLine.trade || parsed.buyerIsMaker == null) {
    return { print: null, issues: parsed.issues.length ? parsed.issues : fromLine.issues };
  }
  const cells = line.split(",");
  const firstTradeId = Number(cells[3]);
  const lastTradeId = Number(cells[4]);
  const span = lastTradeId - firstTradeId + 1;
  if (!Number.isFinite(firstTradeId) || !Number.isFinite(lastTradeId) || span < 1 || span > 1_000_000) {
    return { print: null, issues: ["invalid-trade-id-span"] };
  }
  const exchangeMs = exchangeMillis(parsed.exchangeTimestamp, parsed.timestampUnit);
  if (exchangeMs == null) return { print: null, issues: ["unsupported-timestamp"] };
  return {
    print: {
      id: fromLine.trade.id,
      exchangeMs,
      price: fromLine.trade.price,
      qty: fromLine.trade.qty,
      buyerIsMaker: parsed.buyerIsMaker,
      firstTradeId,
      lastTradeId,
      individualCount: span,
    },
    issues: [],
  };
}

export interface SecondTape {
  startMs: number;
  seconds: number;
  open: Float64Array;
  high: Float64Array;
  low: Float64Array;
  close: Float64Array;
  volume: Float64Array;
  buyVolume: Float64Array;
  sellVolume: Float64Array;
  notional: Float64Array;
  aggCount: Float64Array;
  individualCount: Float64Array;
  firstMs: Float64Array;
  firstPrice: Float64Array;
  lastMs: Float64Array;
  lastPrice: Float64Array;
  after500Ms: Float64Array;
  after500Price: Float64Array;
}

export interface IngestStats {
  rows: number;
  invalid: number;
  duplicateIds: number;
  outOfOrder: number;
  aggressiveBuy: number;
  aggressiveSell: number;
  individualTrades: number;
  outside: number;
  emptySeconds: number;
}

const FIELD_COUNT = 16;

export function createSecondTape(startMs: number, seconds: number): SecondTape {
  const blank = () => new Float64Array(seconds);
  return {
    startMs,
    seconds,
    open: blank(),
    high: blank(),
    low: blank(),
    close: blank(),
    volume: blank(),
    buyVolume: blank(),
    sellVolume: blank(),
    notional: blank(),
    aggCount: blank(),
    individualCount: blank(),
    firstMs: blank(),
    firstPrice: blank(),
    lastMs: blank(),
    lastPrice: blank(),
    after500Ms: blank(),
    after500Price: blank(),
  };
}

export function createIngestor(tape: SecondTape): { stats: IngestStats; add(print: AggPrint): void } {
  const stats: IngestStats = {
    rows: 0,
    invalid: 0,
    duplicateIds: 0,
    outOfOrder: 0,
    aggressiveBuy: 0,
    aggressiveSell: 0,
    individualTrades: 0,
    outside: 0,
    emptySeconds: 0,
  };
  let lastId = Number.NEGATIVE_INFINITY;
  let lastMs = Number.NEGATIVE_INFINITY;
  return {
    stats,
    add(print) {
      stats.rows += 1;
      if (!(print.price > 0) || !(print.qty >= 0) || !Number.isFinite(print.exchangeMs)) {
        stats.invalid += 1;
        return;
      }
      if (print.id === lastId) {
        stats.duplicateIds += 1;
        return;
      }
      if (print.exchangeMs < lastMs) stats.outOfOrder += 1;
      lastId = print.id;
      if (print.exchangeMs >= lastMs) lastMs = print.exchangeMs;
      const index = Math.floor((print.exchangeMs - tape.startMs) / 1000);
      if (index < 0 || index >= tape.seconds) {
        stats.outside += 1;
        return;
      }
      const side = aggressiveTakerSide(print.buyerIsMaker);
      if (side == null) {
        stats.invalid += 1;
        return;
      }
      const secondStart = tape.startMs + index * 1000;
      if (tape.firstMs[index] === 0 || print.exchangeMs < (tape.firstMs[index] ?? 0)) {
        tape.firstMs[index] = print.exchangeMs;
        tape.firstPrice[index] = print.price;
        tape.open[index] = print.price;
      }
      if (tape.lastMs[index] === 0 || print.exchangeMs >= (tape.lastMs[index] ?? 0)) {
        tape.lastMs[index] = print.exchangeMs;
        tape.lastPrice[index] = print.price;
        tape.close[index] = print.price;
      }
      if (print.exchangeMs >= secondStart + 500 && (tape.after500Ms[index] === 0 || print.exchangeMs < (tape.after500Ms[index] ?? 0))) {
        tape.after500Ms[index] = print.exchangeMs;
        tape.after500Price[index] = print.price;
      }
      const high = tape.high[index] ?? 0;
      const low = tape.low[index] ?? 0;
      tape.high[index] = high === 0 ? print.price : Math.max(high, print.price);
      tape.low[index] = low === 0 ? print.price : Math.min(low, print.price);
      tape.volume[index] = (tape.volume[index] ?? 0) + print.qty;
      tape.notional[index] = (tape.notional[index] ?? 0) + print.price * print.qty;
      tape.aggCount[index] = (tape.aggCount[index] ?? 0) + 1;
      tape.individualCount[index] = (tape.individualCount[index] ?? 0) + print.individualCount;
      if (side === "buy") {
        tape.buyVolume[index] = (tape.buyVolume[index] ?? 0) + print.qty;
        stats.aggressiveBuy += 1;
      } else {
        tape.sellVolume[index] = (tape.sellVolume[index] ?? 0) + print.qty;
        stats.aggressiveSell += 1;
      }
      stats.individualTrades += print.individualCount;
    },
  };
}

export function countEmptySeconds(tape: SecondTape): number {
  let empty = 0;
  for (let i = 0; i < tape.seconds; i += 1) if ((tape.aggCount[i] ?? 0) === 0) empty += 1;
  return empty;
}

export function copyTapeInto(target: SecondTape, source: SecondTape, offset: number): void {
  const fields: Array<keyof SecondTape> = [
    "open", "high", "low", "close", "volume", "buyVolume", "sellVolume", "notional",
    "aggCount", "individualCount", "firstMs", "firstPrice", "lastMs", "lastPrice", "after500Ms", "after500Price",
  ];
  for (const field of fields) {
    const from = source[field];
    const into = target[field];
    if (typeof from === "number" || typeof into === "number") continue;
    into.set(from, offset);
  }
}

export function tapeToBytes(tape: SecondTape): Buffer {
  const header = Buffer.alloc(32);
  header.write("S16B", 0, "ascii");
  header.writeUInt32LE(1, 4);
  header.writeDoubleLE(tape.startMs, 8);
  header.writeUInt32LE(tape.seconds, 16);
  header.writeUInt32LE(FIELD_COUNT, 20);
  const body = Buffer.alloc(tape.seconds * FIELD_COUNT * 8);
  const fields = [
    tape.open, tape.high, tape.low, tape.close, tape.volume, tape.buyVolume, tape.sellVolume, tape.notional,
    tape.aggCount, tape.individualCount, tape.firstMs, tape.firstPrice, tape.lastMs, tape.lastPrice, tape.after500Ms, tape.after500Price,
  ];
  for (let field = 0; field < fields.length; field += 1) {
    const view = Buffer.from(fields[field].buffer, fields[field].byteOffset, fields[field].byteLength);
    view.copy(body, field * tape.seconds * 8);
  }
  return Buffer.concat([header, body]);
}

export function tapeFromBytes(bytes: Buffer): SecondTape {
  if (bytes.toString("ascii", 0, 4) !== "S16B") throw new Error("1초 요약 형식이 아닙니다.");
  const startMs = bytes.readDoubleLE(8);
  const seconds = bytes.readUInt32LE(16);
  const fields = bytes.readUInt32LE(20);
  if (fields !== FIELD_COUNT) throw new Error("1초 요약 열 수가 다릅니다.");
  const tape = createSecondTape(startMs, seconds);
  const stored = [
    tape.open, tape.high, tape.low, tape.close, tape.volume, tape.buyVolume, tape.sellVolume, tape.notional,
    tape.aggCount, tape.individualCount, tape.firstMs, tape.firstPrice, tape.lastMs, tape.lastPrice, tape.after500Ms, tape.after500Price,
  ];
  for (let field = 0; field < stored.length; field += 1) {
    const slice = bytes.subarray(32 + field * seconds * 8, 32 + (field + 1) * seconds * 8);
    Buffer.from(stored[field].buffer, stored[field].byteOffset, stored[field].byteLength).set(slice);
  }
  return tape;
}

function prefix(values: Float64Array): Float64Array {
  const out = new Float64Array(values.length + 1);
  for (let i = 0; i < values.length; i += 1) out[i + 1] = (out[i] ?? 0) + (values[i] ?? 0);
  return out;
}

function windowSum(sums: Float64Array, end: number, length: number): number {
  if (end < length) return Number.NaN;
  return (sums[end] ?? 0) - (sums[end - length] ?? 0);
}

function priorExtreme(values: Float64Array, window: number, mode: "max" | "min"): Float64Array {
  const out = new Float64Array(values.length);
  const indexes: number[] = [];
  let head = 0;
  const better = (left: number, right: number) => (mode === "max" ? left >= right : left <= right);
  for (let last = 0; last < values.length; last += 1) {
    const previous = last - 1;
    if (previous >= 0 && (values[previous] ?? 0) > 0) {
      while (indexes.length > head && better(values[previous] ?? 0, values[indexes[indexes.length - 1] ?? 0] ?? 0)) indexes.pop();
      indexes.push(previous);
    }
    const oldest = last - window;
    while (indexes.length > head && (indexes[head] ?? 0) < oldest) head += 1;
    const decision = last + 1;
    if (decision < values.length) out[decision] = indexes.length > head ? (values[indexes[head] ?? 0] ?? 0) : 0;
  }
  return out;
}

export interface PreparedTape {
  carried: Float64Array;
  signals: Record<EntryId, Int8Array>;
  trend: Uint8Array;
  volatility: Uint8Array;
  intensity: Uint8Array;
}

export function prepareTape(tape: SecondTape): PreparedTape {
  const n = tape.seconds;
  const carried = new Float64Array(n);
  const ret = new Float64Array(n);
  let last = 0;
  for (let i = 0; i < n; i += 1) {
    if ((tape.close[i] ?? 0) > 0) last = tape.close[i] ?? 0;
    carried[i] = last;
    const prev = i === 0 ? 0 : (carried[i - 1] ?? 0);
    ret[i] = prev > 0 && last > 0 ? (last - prev) / prev : 0;
  }
  const buy = prefix(tape.buyVolume);
  const sell = prefix(tape.sellVolume);
  const notional = prefix(tape.notional);
  const volume = prefix(tape.volume);
  const agg = prefix(tape.aggCount);
  const retSum = prefix(ret);
  const ret2 = prefix(Float64Array.from(ret, (value) => value * value));
  const pos = new Float64Array(n);
  const nz = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    if ((ret[i] ?? 0) > 0) {
      pos[i] = 1;
      nz[i] = 1;
    } else if ((ret[i] ?? 0) < 0) nz[i] = 1;
  }
  const posSum = prefix(pos);
  const nzSum = prefix(nz);
  const priorHigh = priorExtreme(tape.high, 60, "max");
  const priorLow = priorExtreme(tape.low, 60, "min");
  const signals = Object.fromEntries(ENTRY_IDS.map((id) => [id, new Int8Array(n)])) as Record<EntryId, Int8Array>;
  const trend = new Uint8Array(n);
  const volatility = new Uint8Array(n);
  const intensity = new Uint8Array(n);
  trend.fill(3);
  volatility.fill(3);
  intensity.fill(3);

  const imbalance = (end: number, length: number) => {
    const buyQty = windowSum(buy, end, length);
    const sellQty = windowSum(sell, end, length);
    const total = buyQty + sellQty;
    if (!(total > 0)) return { imb: Number.NaN, buyRatio: Number.NaN, sellRatio: Number.NaN };
    return { imb: (buyQty - sellQty) / total, buyRatio: buyQty / total, sellRatio: sellQty / total };
  };
  const stdev = (end: number, length: number) => {
    const sum = windowSum(retSum, end, length);
    const sum2 = windowSum(ret2, end, length);
    if (!Number.isFinite(sum) || !Number.isFinite(sum2)) return Number.NaN;
    const mean = sum / length;
    return Math.sqrt(Math.max(0, sum2 / length - mean * mean));
  };
  const rate = (end: number, length: number) => {
    const count = windowSum(agg, end, length);
    return Number.isFinite(count) ? count / length : Number.NaN;
  };

  for (let i = FEATURE_WARMUP_SECONDS; i < n; i += 1) {
    const price = carried[i - 1] ?? 0;
    if (!(price > 0)) continue;
    const flow15 = imbalance(i, 15);
    const flow60 = imbalance(i, 60);
    const prev15 = imbalance(i - 15, 15);
    const notion15 = windowSum(notional, i, 15);
    const notionPrev = windowSum(notional, i - 15, 15);
    const base60 = carried[i - 61] ?? 0;
    const base15 = carried[i - 16] ?? 0;
    const base300 = carried[i - 301] ?? 0;
    const ret60 = base60 > 0 ? (price - base60) / base60 : Number.NaN;
    const ret15 = base15 > 0 ? (price - base15) / base15 : Number.NaN;
    const ret300 = base300 > 0 ? (price - base300) / base300 : Number.NaN;
    const vol15 = stdev(i, 15);
    const vol60 = stdev(i, 60);
    const vol300 = stdev(i, 300);
    const vol900 = stdev(i, 900);
    const intensity15 = rate(i, 15);
    const intensity300 = rate(i, 300);
    const intensity60 = rate(i, 60);
    const intensity900 = rate(i, 900);
    const intensityRatio = intensity300 > 0 ? intensity15 / intensity300 : Number.NaN;
    const quote300 = windowSum(notional, i, 300);
    const base300Qty = windowSum(volume, i, 300);
    const vwap = base300Qty > 0 ? quote300 / base300Qty : Number.NaN;
    const vwapDev = vwap > 0 ? (price - vwap) / vwap : Number.NaN;
    const positives = windowSum(posSum, i, 30);
    const nonZero = windowSum(nzSum, i, 30);
    const persistence = nonZero >= LOCKED_THRESHOLDS.persistenceMinSamples ? positives / nonZero : Number.NaN;
    const high = priorHigh[i] ?? 0;
    const low = priorLow[i] ?? 0;
    const accel = Number.isFinite(flow15.imb) && Number.isFinite(prev15.imb) ? flow15.imb - prev15.imb : Number.NaN;
    const notionalUp = Number.isFinite(notion15) && Number.isFinite(notionPrev) && notion15 > notionPrev;
    const notionalDown = Number.isFinite(notion15) && Number.isFinite(notionPrev) && notion15 < notionPrev;

    const set = (id: EntryId, side: -1 | 0 | 1) => {
      signals[id][i] = side;
    };
    const flowSide = (imb: number, buyRatio: number, sellRatio: number, imbCut: number, ratioCut: number): -1 | 0 | 1 => {
      if (imb >= imbCut && buyRatio >= ratioCut) return 1;
      if (imb <= -imbCut && sellRatio >= ratioCut) return -1;
      return 0;
    };
    set("flow-15", flowSide(flow15.imb, flow15.buyRatio, flow15.sellRatio, LOCKED_THRESHOLDS.flow15Imbalance, LOCKED_THRESHOLDS.flow15Ratio));
    set("flow-60", flowSide(flow60.imb, flow60.buyRatio, flow60.sellRatio, LOCKED_THRESHOLDS.flow60Imbalance, LOCKED_THRESHOLDS.flow60Ratio));
    if (accel >= LOCKED_THRESHOLDS.accelImbalance && flow15.imb > 0 && notionalUp) set("accel-15", 1);
    else if (accel <= -LOCKED_THRESHOLDS.accelImbalance && flow15.imb < 0 && notionalDown) set("accel-15", -1);
    if (high > 0 && price > high && flow15.buyRatio >= LOCKED_THRESHOLDS.breakoutRatio && intensityRatio >= LOCKED_THRESHOLDS.breakoutIntensity) set("breakout-60", 1);
    else if (low > 0 && price < low && flow15.sellRatio >= LOCKED_THRESHOLDS.breakoutRatio && intensityRatio >= LOCKED_THRESHOLDS.breakoutIntensity) set("breakout-60", -1);
    if (ret60 >= LOCKED_THRESHOLDS.momentum60 && flow15.imb > 0 && persistence >= LOCKED_THRESHOLDS.persistenceMomentum) set("momentum-60", 1);
    else if (ret60 <= -LOCKED_THRESHOLDS.momentum60 && flow15.imb < 0 && persistence <= 1 - LOCKED_THRESHOLDS.persistenceMomentum) set("momentum-60", -1);
    if (ret15 >= LOCKED_THRESHOLDS.momentum15 && flow15.imb >= LOCKED_THRESHOLDS.momentum15Imbalance) set("momentum-15", 1);
    else if (ret15 <= -LOCKED_THRESHOLDS.momentum15 && flow15.imb <= -LOCKED_THRESHOLDS.momentum15Imbalance) set("momentum-15", -1);
    if (ret60 <= -LOCKED_THRESHOLDS.revert60 && flow15.imb >= LOCKED_THRESHOLDS.revert60Imbalance) set("revert-60", 1);
    else if (ret60 >= LOCKED_THRESHOLDS.revert60 && flow15.imb <= -LOCKED_THRESHOLDS.revert60Imbalance) set("revert-60", -1);
    if (ret60 <= -LOCKED_THRESHOLDS.revertPrice60) set("revert-price-60", 1);
    else if (ret60 >= LOCKED_THRESHOLDS.revertPrice60) set("revert-price-60", -1);
    if (vwapDev <= -LOCKED_THRESHOLDS.vwapRevert && flow15.imb >= 0) set("vwap-revert-300", 1);
    else if (vwapDev >= LOCKED_THRESHOLDS.vwapRevert && flow15.imb <= 0) set("vwap-revert-300", -1);
    if (vwapDev >= LOCKED_THRESHOLDS.vwapTrend && ret60 > 0 && flow15.imb >= LOCKED_THRESHOLDS.vwapTrendImbalance && persistence >= LOCKED_THRESHOLDS.persistenceTrend) set("vwap-trend-300", 1);
    else if (vwapDev <= -LOCKED_THRESHOLDS.vwapTrend && ret60 < 0 && flow15.imb <= -LOCKED_THRESHOLDS.vwapTrendImbalance && persistence <= 1 - LOCKED_THRESHOLDS.persistenceTrend) set("vwap-trend-300", -1);
    if (ret60 <= -LOCKED_THRESHOLDS.divergenceReturn && flow15.imb >= LOCKED_THRESHOLDS.divergenceImbalance) set("divergence-60", 1);
    else if (ret60 >= LOCKED_THRESHOLDS.divergenceReturn && flow15.imb <= -LOCKED_THRESHOLDS.divergenceImbalance) set("divergence-60", -1);
    const compressed = Number.isFinite(vol15) && Number.isFinite(vol300) && vol300 > 0 && vol15 / vol300 < LOCKED_THRESHOLDS.compressionRatio;
    if (compressed && high > 0 && price > high && flow15.buyRatio >= LOCKED_THRESHOLDS.breakoutRatio) set("vol-break-60", 1);
    else if (compressed && low > 0 && price < low && flow15.sellRatio >= LOCKED_THRESHOLDS.breakoutRatio) set("vol-break-60", -1);
    if (flow15.imb >= LOCKED_THRESHOLDS.costComboImbalance && ret15 >= LOCKED_THRESHOLDS.costComboReturn && intensityRatio >= LOCKED_THRESHOLDS.breakoutIntensity && notionalUp && Number.isFinite(vwapDev) && Math.abs(vwapDev) < LOCKED_THRESHOLDS.costComboVwapAbs) set("cost-combo", 1);
    else if (flow15.imb <= -LOCKED_THRESHOLDS.costComboImbalance && ret15 <= -LOCKED_THRESHOLDS.costComboReturn && intensityRatio >= LOCKED_THRESHOLDS.breakoutIntensity && notionalDown && Number.isFinite(vwapDev) && Math.abs(vwapDev) < LOCKED_THRESHOLDS.costComboVwapAbs) set("cost-combo", -1);

    if (Number.isFinite(ret300)) {
      trend[i] = ret300 > LOCKED_THRESHOLDS.trendReturn300 ? 1 : ret300 < -LOCKED_THRESHOLDS.trendReturn300 ? 2 : 0;
    }
    if (Number.isFinite(vol60) && Number.isFinite(vol900) && vol900 > 0) {
      const ratio = vol60 / vol900;
      volatility[i] = ratio > LOCKED_THRESHOLDS.volHighRatio ? 1 : ratio < LOCKED_THRESHOLDS.volLowRatio ? 2 : 0;
    }
    if (Number.isFinite(intensity60) && Number.isFinite(intensity900) && intensity900 > 0) {
      const ratio = intensity60 / intensity900;
      intensity[i] = ratio > LOCKED_THRESHOLDS.intensityHighRatio ? 1 : ratio < LOCKED_THRESHOLDS.intensityLowRatio ? 2 : 0;
    }
  }
  return { carried, signals, trend, volatility, intensity };
}

export function conditionLabel(trend: number, volatility: number, intensity: number): string {
  const trendName = trend === 1 ? "up" : trend === 2 ? "down" : trend === 0 ? "side" : "na";
  const volName = volatility === 1 ? "highvol" : volatility === 2 ? "lowvol" : volatility === 0 ? "midvol" : "na";
  const flowName = intensity === 1 ? "highflow" : intensity === 2 ? "lowflow" : intensity === 0 ? "midflow" : "na";
  return `${trendName}/${volName}/${flowName}`;
}

export function minuteCandlesFromSeconds(tape: SecondTape, dayStartMs: number): CausalCandle[] {
  const rows: CausalCandle[] = [];
  const offset = Math.round((dayStartMs - tape.startMs) / 1000);
  for (let minute = 0; minute < 1440; minute += 1) {
    const start = offset + minute * 60;
    if (start < 0 || start + 60 > tape.seconds) continue;
    let open = 0;
    let high = 0;
    let low = 0;
    let close = 0;
    let volume = 0;
    let takerBuy = 0;
    for (let sec = start; sec < start + 60; sec += 1) {
      if ((tape.aggCount[sec] ?? 0) === 0) continue;
      if (open === 0) open = tape.open[sec] ?? 0;
      high = Math.max(high, tape.high[sec] ?? 0);
      low = low === 0 ? (tape.low[sec] ?? 0) : Math.min(low, tape.low[sec] ?? 0);
      close = tape.close[sec] ?? close;
      volume += tape.volume[sec] ?? 0;
      takerBuy += tape.buyVolume[sec] ?? 0;
    }
    if (open > 0) rows.push({ time: dayStartMs + minute * 60_000, open, high, low, close, volume, takerBuy });
  }
  return rows;
}

export function compareMinuteCandles(rebuilt: CausalCandle[], official: CausalCandle[]): {
  compared: number;
  matched: number;
  priceMismatches: number;
  quantityMismatches: number;
  missingRebuilt: number;
  extraRebuilt: number;
} {
  const ours = new Map(rebuilt.map((row) => [row.time, row]));
  let matched = 0;
  let priceMismatches = 0;
  let quantityMismatches = 0;
  let missingRebuilt = 0;
  const seen = new Set<number>();
  for (const row of official) {
    seen.add(row.time);
    const left = ours.get(row.time);
    if (!left) {
      missingRebuilt += 1;
      continue;
    }
    const priceSame = left.open === row.open && left.high === row.high && left.low === row.low && left.close === row.close;
    const qtySame = Math.abs(left.volume - row.volume) <= QUANTITY_MATCH_EPSILON && Math.abs(left.takerBuy - row.takerBuy) <= QUANTITY_MATCH_EPSILON;
    if (!priceSame) priceMismatches += 1;
    if (!qtySame) quantityMismatches += 1;
    if (priceSame && qtySame) matched += 1;
  }
  let extraRebuilt = 0;
  for (const row of rebuilt) if (!seen.has(row.time)) extraRebuilt += 1;
  return { compared: official.length, matched, priceMismatches, quantityMismatches, missingRebuilt, extraRebuilt };
}

export interface HorizonObservation {
  horizonSec: number;
  samples: number;
  meanPriceReturn: number | null;
  buyFlowSamples: number;
  buyFlowMeanReturn: number | null;
  sellFlowSamples: number;
  sellFlowMeanReturn: number | null;
  noteKo: string;
}

export function observeForwardReturns(tape: SecondTape, carried: Float64Array): HorizonObservation[] {
  const buy = prefix(tape.buyVolume);
  const sell = prefix(tape.sellVolume);
  return HORIZONS_SEC.map((horizon) => {
    let samples = 0;
    let sum = 0;
    let buySamples = 0;
    let buySum = 0;
    let sellSamples = 0;
    let sellSum = 0;
    for (let i = FEATURE_WARMUP_SECONDS; i + horizon < tape.seconds; i += 60) {
      const before = carried[i - 1] ?? 0;
      const after = carried[i + horizon - 1] ?? 0;
      if (!(before > 0) || !(after > 0)) continue;
      const ret = (after - before) / before;
      samples += 1;
      sum += ret;
      const buyQty = windowSum(buy, i, 15);
      const sellQty = windowSum(sell, i, 15);
      const total = buyQty + sellQty;
      if (!(total > 0)) continue;
      const imb = (buyQty - sellQty) / total;
      if (imb >= LOCKED_THRESHOLDS.flow15Imbalance) {
        buySamples += 1;
        buySum += ret;
      } else if (imb <= -LOCKED_THRESHOLDS.flow15Imbalance) {
        sellSamples += 1;
        sellSum += ret;
      }
    }
    return {
      horizonSec: horizon,
      samples,
      meanPriceReturn: samples ? sum / samples : null,
      buyFlowSamples: buySamples,
      buyFlowMeanReturn: buySamples ? buySum / buySamples : null,
      sellFlowSamples: sellSamples,
      sellFlowMeanReturn: sellSamples ? sellSum / sellSamples : null,
      noteKo: "결정 시각에 이미 있던 마지막 체결과, 그 시각에서 수평선만큼 지난 뒤의 마지막 체결을 비교한 가격 관찰입니다. 수수료와 체결 대리를 뺀 매매 손익이 아닙니다.",
    };
  });
}
