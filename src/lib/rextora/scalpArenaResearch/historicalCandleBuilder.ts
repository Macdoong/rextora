export interface CausalCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuy: number;
}

export interface CausalTrade {
  id: number;
  exchangeMs: number;
  price: number;
  qty: number;
  takerBuy: boolean;
}

export interface CandleDiscrepancy {
  time: number;
  field: string;
  reconstructed: number | null;
  official: number | null;
}

/**
 * One-minute candles from trades already observed.
 * A minute stays incomplete until its close time. The official final close is not copied in.
 */
export function createCausalCandleBuilder(warmup: CausalCandle[]) {
  const closed: CausalCandle[] = warmup.map((candle) => ({ ...candle }));
  let forming: CausalCandle | null = null;
  let lastTradeMs = -1;
  let lastId = Number.NEGATIVE_INFINITY;
  let rows = 0;
  let duplicateIds = 0;
  let outOfOrder = 0;
  let invalid = 0;

  function seal(atMs: number): void {
    if (forming && forming.time + 60_000 <= atMs) {
      closed.push(forming);
      forming = null;
    }
  }

  return {
    stats() {
      return { rows, duplicateIds, outOfOrder, invalid, closed: closed.length, forming: forming != null };
    },
    add(trade: CausalTrade): void {
      rows += 1;
      if (!(trade.price > 0) || !(trade.qty >= 0) || !Number.isFinite(trade.exchangeMs)) {
        invalid += 1;
        return;
      }
      if (trade.id === lastId) {
        duplicateIds += 1;
        return;
      }
      if (trade.exchangeMs < lastTradeMs) {
        outOfOrder += 1;
        return;
      }
      lastId = trade.id;
      lastTradeMs = trade.exchangeMs;
      const minute = Math.floor(trade.exchangeMs / 60_000) * 60_000;
      seal(minute);
      if (!forming || forming.time !== minute) {
        forming = {
          time: minute,
          open: trade.price,
          high: trade.price,
          low: trade.price,
          close: trade.price,
          volume: 0,
          takerBuy: 0,
        };
      }
      forming.high = Math.max(forming.high, trade.price);
      forming.low = Math.min(forming.low, trade.price);
      forming.close = trade.price;
      forming.volume += trade.qty;
      if (trade.takerBuy) forming.takerBuy += trade.qty;
    },
    /** Candles visible at atMs. The forming candle is a copy, so later trades cannot change it. */
    view(atMs: number): CausalCandle[] {
      seal(atMs);
      const visible = closed.filter((candle) => candle.time + 60_000 <= atMs);
      if (forming && forming.time <= atMs && forming.time + 60_000 > atMs) visible.push({ ...forming });
      return visible.slice(-180);
    },
    /** Every candle that has already closed. This is not limited to the 180-candle decision window. */
    completed(atMs: number): CausalCandle[] {
      seal(atMs);
      return closed.filter((candle) => candle.time + 60_000 <= atMs).map((candle) => ({ ...candle }));
    },
  };
}

/** Summed quantities below this gap are floating-point residue, not a reported market difference. */
export const QUANTITY_MATCH_EPSILON = 1e-8;

export function compareCompletedCandles(
  trades: CausalTrade[],
  official: CausalCandle[],
): {
  compared: number;
  matched: number;
  discrepancies: CandleDiscrepancy[];
  missingOfficial: number;
  extraReconstructed: number;
  quantityFloatResidue: number;
} {
  const builder = createCausalCandleBuilder([]);
  for (const trade of trades) builder.add(trade);
  const end = trades.reduce((max, trade) => Math.max(max, trade.exchangeMs), 0) + 60_000;
  const rebuilt = new Map<number, CausalCandle>();
  for (const candle of builder.completed(end)) rebuilt.set(candle.time, candle);
  const discrepancies: CandleDiscrepancy[] = [];
  let matched = 0;
  let missingOfficial = 0;
  let quantityFloatResidue = 0;
  const seen = new Set<number>();
  for (const row of official) {
    seen.add(row.time);
    const ours = rebuilt.get(row.time);
    if (!ours) {
      missingOfficial += 1;
      discrepancies.push({ time: row.time, field: "missing-reconstructed", reconstructed: null, official: row.close });
      continue;
    }
    const fields: Array<keyof CausalCandle> = ["open", "high", "low", "close", "volume", "takerBuy"];
    let same = true;
    for (const field of fields) {
      const left = ours[field];
      const right = row[field];
      const quantity = field === "volume" || field === "takerBuy";
      if (quantity && left !== right && Math.abs(left - right) < QUANTITY_MATCH_EPSILON) {
        quantityFloatResidue += 1;
        continue;
      }
      if (left !== right) {
        same = false;
        discrepancies.push({ time: row.time, field, reconstructed: left, official: right });
      }
    }
    if (same) matched += 1;
  }
  let extraReconstructed = 0;
  for (const time of rebuilt.keys()) {
    if (!seen.has(time)) {
      extraReconstructed += 1;
      discrepancies.push({ time, field: "missing-official", reconstructed: rebuilt.get(time)?.close ?? null, official: null });
    }
  }
  return { compared: official.length, matched, discrepancies, missingOfficial, extraReconstructed, quantityFloatResidue };
}

export function summarizeCandleDiscrepancies(discrepancies: CandleDiscrepancy[]): {
  openTick: number;
  highTick: number;
  lowTick: number;
  closeTick: number;
  otherPrice: number;
  volumeAdjacentPairs: number;
  volumeLeftover: number;
  takerAdjacentPairs: number;
  takerLeftover: number;
} {
  let openTick = 0;
  let highTick = 0;
  let lowTick = 0;
  let closeTick = 0;
  let otherPrice = 0;
  const volume = new Map<number, number>();
  const taker = new Map<number, number>();
  for (const row of discrepancies) {
    const delta = (row.reconstructed ?? 0) - (row.official ?? 0);
    if (row.field === "open" || row.field === "high" || row.field === "low" || row.field === "close") {
      const tick = Math.abs(Math.abs(delta) - 0.1) < 1e-8;
      if (!tick) otherPrice += 1;
      else if (row.field === "open") openTick += 1;
      else if (row.field === "high") highTick += 1;
      else if (row.field === "low") lowTick += 1;
      else closeTick += 1;
    } else if (row.field === "volume") volume.set(row.time, delta);
    else if (row.field === "takerBuy") taker.set(row.time, delta);
  }
  const pair = (deltas: Map<number, number>) => {
    const used = new Set<number>();
    let pairs = 0;
    for (const time of [...deltas.keys()].sort((left, right) => left - right)) {
      if (used.has(time)) continue;
      const next = time + 60_000;
      const left = deltas.get(time);
      const right = deltas.get(next);
      if (left == null || right == null) continue;
      if (Math.abs(left + right) < 1e-6) {
        pairs += 1;
        used.add(time);
        used.add(next);
      }
    }
    return { pairs, leftover: deltas.size - used.size };
  };
  const volumePairs = pair(volume);
  const takerPairs = pair(taker);
  return {
    openTick,
    highTick,
    lowTick,
    closeTick,
    otherPrice,
    volumeAdjacentPairs: volumePairs.pairs,
    volumeLeftover: volumePairs.leftover,
    takerAdjacentPairs: takerPairs.pairs,
    takerLeftover: takerPairs.leftover,
  };
}
