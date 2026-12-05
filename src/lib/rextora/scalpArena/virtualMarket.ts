import { assessBook } from "./book";
import type { ArenaTradeEvent } from "./arenaCandleAggregation";
import type { ArenaSyntheticScenario, CandleBar, SymbolMarket } from "./types";

const BASES: Record<string, number> = {
  BTCUSDT: 60_000,
  ETHUSDT: 3_000,
  SOLUSDT: 150,
  BNBUSDT: 600,
  XRPUSDT: 0.6,
};

function hash(text: string): number {
  let value = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    value ^= text.charCodeAt(i);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

function baseOf(symbol: string): number {
  return BASES[symbol] ?? 10 + (hash(symbol) % 5000) / 10;
}

/**
 * Original deterministic tape, retained for existing sessions without scenario
 * metadata so an open virtual position cannot jump to a different price path.
 */
export function buildVirtualMarkets(symbols: string[], now: number, seed: number): SymbolMarket[] {
  const step = Math.floor(now / 1000);
  return symbols.map((symbol) => {
    const base = baseOf(symbol);
    const phase = (hash(`${seed}:${symbol}`) % 628) / 100;
    const wave = Math.sin(step / 17 + phase) * 0.00025;
    const last = base * (1 + wave);
    const spread = last * 0.0002;
    const bid = last - spread / 2;
    const ask = last + spread / 2;
    const bids: Array<[number, number]> = [[bid, 40], [bid * 0.999, 20]];
    const asks: Array<[number, number]> = [[ask, 40], [ask * 1.001, 20]];
    const book = assessBook(bids, asks);
    const candles: CandleBar[] = [];
    for (let i = 29; i >= 0; i -= 1) {
      const t = step - i;
      const close = base * (1 + Math.sin(t / 17 + phase) * 0.00025);
      const open = base * (1 + Math.sin((t - 1) / 17 + phase) * 0.00025);
      candles.push({
        time: (Math.floor(now / 60_000) * 60_000) - i * 60_000,
        open,
        high: Math.max(open, close) * 1.0001,
        low: Math.min(open, close) * 0.9999,
        close,
        volume: 50,
        takerBuy: 25,
      });
    }
    return {
      symbol,
      bid,
      ask,
      bidQty: 40,
      askQty: 40,
      last,
      candles,
      fundingRate: null,
      markPrice: last,
      indexPrice: last,
      openInterest: null,
      bookValid: book.ok,
      bookIssue: book.issue,
      receivedAt: now,
      source: "virtual",
      depthBidQty: 60,
      depthAskQty: 60,
      tradeBuyQty: 25,
      tradeSellQty: 25,
      previousTradeImbalance: 0,
      eventAgeMs: 0,
    };
  });
}

type Regime = "uptrend" | "downtrend" | "range" | "expansion";
const REGIME_SECONDS = 180;
export const ARENA_SYNTHETIC_EVENT_INTERVAL_MS = 200;
// Basis points per second plus volatility and liquidity parameters.
const REGIMES: Record<Regime, { drift: number; noise: number; arrivals: number }> = {
  uptrend: { drift: .44, noise: 1.3, arrivals: 14 },
  downtrend: { drift: -.44, noise: 1.3, arrivals: 14 },
  range: { drift: 0, noise: .8, arrivals: 8 },
  expansion: { drift: 0, noise: 5.4, arrivals: 26 },
};
const SEQUENCES: Record<ArenaSyntheticScenario, readonly Regime[]> = {
  uptrend: ["uptrend"], downtrend: ["downtrend"], range: ["range"],
  expansion: ["expansion"], reversal: ["uptrend", "downtrend"],
  mixed: ["uptrend", "range", "downtrend", "expansion", "range", "uptrend"],
};

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const wrap = (value: number, size: number) => ((value % size) + size) % size;
const blend = (a: number, b: number, w: number) => a + (b - a) * w;
function randomAt(key: number, t: number, channel: number): number {
  let n = key ^ Math.imul(t ^ channel, 0x9e3779b1);
  n = Math.imul(n ^ (n >>> 16), 0x21f0aaad);
  n = Math.imul(n ^ (n >>> 15), 0x735a2d97);
  return ((n ^ (n >>> 15)) >>> 0) / 0x1_0000_0000;
}

function noiseAt(key: number, second: number, scale: number, channel: number): number {
  const block = Math.floor(second / scale);
  const fraction = (second - block * scale) / scale;
  return 2 * blend(randomAt(key, block, channel), randomAt(key, block + 1, channel),
    fraction * fraction * (3 - 2 * fraction)) - 1;
}

export function arenaSyntheticRegime(scenario: ArenaSyntheticScenario, elapsedSeconds: number): Regime {
  const sequence = SEQUENCES[scenario];
  return sequence[wrap(Math.floor(elapsedSeconds / REGIME_SECONDS), sequence.length)]!;
}

function scenarioPriceAt(symbol: string, eventTime: number, seed: number, scenario: ArenaSyntheticScenario, startedAt: number): number {
  const key = hash(`${seed}:${symbol}`);
  const base = baseOf(symbol);
  const relative = eventTime / 1000 - Math.floor(startedAt / 1000);
  const sequence = SEQUENCES[scenario];
  const driftSum = sequence.reduce((sum, regime) => sum + REGIMES[regime].drift, 0);
  const block = Math.floor(relative / REGIME_SECONDS);
  const index = wrap(block, sequence.length);
  let elapsedDrift = Math.floor(block / sequence.length) * driftSum * REGIME_SECONDS;
  for (let i = 0; i < index; i += 1) elapsedDrift += REGIMES[sequence[i]!].drift * REGIME_SECONDS;
  elapsedDrift += REGIMES[sequence[index]!].drift * wrap(relative, REGIME_SECONDS);
  const current = REGIMES[arenaSyntheticRegime(scenario, relative)];
  const previous = REGIMES[arenaSyntheticRegime(scenario, relative - REGIME_SECONDS)];
  const weight = clamp(wrap(relative, REGIME_SECONDS) / 24, 0, 1);
  const volatility = blend(previous.noise, current.noise, weight);
  const logMove = 0.62 * Math.tanh(elapsedDrift / 6200)
    + (volatility * (2.5 * noiseAt(key, eventTime / 1000, 22, 19) + noiseAt(key, eventTime / 1000, 3, 173))
      + noiseAt(key, eventTime / 1000, 90, 357) * 6) / 10_000;
  return base * Math.exp(logMove);
}

/** One deterministic, time-normalized virtual tape event on the shared 200ms market clock. */
export function buildScenarioTradeEvent(
  symbol: string,
  now: number,
  seed: number,
  scenario: ArenaSyntheticScenario,
  startedAt: number,
): ArenaTradeEvent {
  const eventTime = Math.floor(now / ARENA_SYNTHETIC_EVENT_INTERVAL_MS) * ARENA_SYNTHETIC_EVENT_INTERVAL_MS;
  const ordinal = Math.floor(eventTime / ARENA_SYNTHETIC_EVENT_INTERVAL_MS);
  const price = scenarioPriceAt(symbol, eventTime, seed, scenario, startedAt);
  const previous = scenarioPriceAt(symbol, eventTime - ARENA_SYNTHETIC_EVENT_INTERVAL_MS, seed, scenario, startedAt);
  const moveBps = (price / previous - 1) * 10_000;
  const regime = REGIMES[arenaSyntheticRegime(scenario, eventTime / 1000 - Math.floor(startedAt / 1000))];
  const key = hash(`${seed}:${symbol}`);
  const quantity = (1_000 / baseOf(symbol)) * (regime.arrivals * (ARENA_SYNTHETIC_EVENT_INTERVAL_MS / 1000)
    * (0.45 + randomAt(key, ordinal, 793)) + Math.abs(moveBps) * 0.4);
  const buyShare = clamp(0.5 + 0.31 * Math.tanh(moveBps / 1.1)
    + 0.09 * noiseAt(key, eventTime / 1000, 31, 123) + 0.06 * (randomAt(key, ordinal, 297) - 0.5), 0.06, 0.94);
  const generation = arenaSyntheticGeneration(seed, scenario, startedAt, 2);
  return {
    id: `${generation}:${symbol}:${eventTime}`,
    symbol,
    eventTime,
    receivedAt: now,
    price,
    quantity,
    aggressor: buyShare >= 0.5 ? "buy" : "sell",
    source: "virtual",
    generation,
  };
}

const finishedCandles = new Map<string, CandleBar>();

export function arenaSyntheticGeneration(seed: number, scenario: ArenaSyntheticScenario, startedAt: number, version: 1 | 2 = 2): string {
  return `scenario-v${version}:${seed}:${scenario}:${startedAt}`;
}

/**
 * A time-indexed simulated tape: every bucket is independent of user activity.
 * Price integrates regime drift continuously; completed candles cache only
 * observed buckets. Each second's volume and aggressor share are shared by the
 * candle and the order-flow window. The current candle stops at now's bucket.
 */
export function buildScenarioMarkets(
  symbols: string[], now: number, seed: number, scenario: ArenaSyntheticScenario, startedAt: number, version: 1 | 2 = 2,
): SymbolMarket[] {
  const lastSecond = Math.floor(now / 1000);
  const origin = Math.floor(startedAt / 1000);
  const sequence = SEQUENCES[scenario];
  const driftSum = sequence.reduce((sum, regime) => sum + REGIMES[regime].drift, 0);
  return symbols.map((symbol) => {
    const key = hash(`${seed}:${symbol}`);
    const base = baseOf(symbol);
    const gets = (s: number) => {
      const relative = s - origin;
      const current = REGIMES[arenaSyntheticRegime(scenario, relative)];
      const previous = REGIMES[arenaSyntheticRegime(scenario, relative - REGIME_SECONDS)];
      const weight = clamp(wrap(relative, REGIME_SECONDS) / 24, 0, 1);
      return { noise: blend(previous.noise, current.noise, weight), arrivals: blend(previous.arrivals, current.arrivals, weight) };
    };
    const price = (s: number) => {
      const relative = s - origin;
      const block = Math.floor(relative / REGIME_SECONDS);
      const index = wrap(block, sequence.length);
      let elapsedDrift = Math.floor(block / sequence.length) * driftSum * REGIME_SECONDS;
      for (let i = 0; i < index; i++) elapsedDrift += REGIMES[sequence[i]!].drift * REGIME_SECONDS;
      elapsedDrift += REGIMES[sequence[index]!].drift * wrap(relative, REGIME_SECONDS);
      const vol = gets(s).noise;
      const logMove = 0.62 * Math.tanh(elapsedDrift / 6200)
        + (vol * (2.5 * noiseAt(key, s, 22, 19) + noiseAt(key, s, 3, 173)) + noiseAt(key, s, 90, 357) * 6) / 10_000;
      return base * Math.exp(logMove);
    };
    const volumeUnit = 1_000 / base;
    const trades = (s: number, mid: number, previous: number) => {
      const moveBps = (mid / previous - 1) * 10_000;
      const arrivals = gets(s).arrivals;
      const volume = volumeUnit * (arrivals * (.45 + randomAt(key, s, 793)) + Math.abs(moveBps) * 2);
      const buyShare = clamp(.5 + .31 * Math.tanh(moveBps / 1.1)
        + .09 * noiseAt(key, s, 31, 123) + .06 * (randomAt(key, s, 297) - .5), .06, .94);
      return { volume, buy: volume * buyShare };
    };
    const currentMinute = Math.floor(lastSecond / 60) * 60;
    const candles: CandleBar[] = [];
    for (let minute = currentMinute - 29 * 60; minute <= currentMinute; minute += 60) {
      const end = Math.min(minute + 59, lastSecond);
      const cacheKey = `${seed}:${symbol}:${scenario}:${origin}:${minute}`;
      let candle = end === minute + 59 ? finishedCandles.get(cacheKey) : undefined;
      if (!candle) {
        const open = price(minute - 1);
        candle = { time: minute * 1000, open, high: open, low: open, close: open, volume: 0, takerBuy: 0 };
        for (let s = minute; s <= end; s++) {
          const close = price(s);
          const trade = trades(s, close, candle.close);
          candle.high = Math.max(candle.high, close);
          candle.low = Math.min(candle.low, close);
          candle.close = close;
          candle.volume += trade.volume;
          candle.takerBuy += trade.buy;
        }
        if (end === minute + 59) {
          if (finishedCandles.size >= 4096) finishedCandles.delete(finishedCandles.keys().next().value!);
          finishedCandles.set(cacheKey, candle);
        }
      }
      candles.push({ ...candle });
    }
    const flow = (end: number) => {
      let total = 0;
      let buy = 0;
      for (let s = end - 2; s <= end; s++) {
        const trade = trades(s, price(s), price(s - 1));
        total += trade.volume;
        buy += trade.buy;
      }
      return { buy, sell: total - buy, imbalance: 2 * buy / total - 1 };
    };
    const last = candles.at(-1)!.close;
    const current = flow(lastSecond);
    const recent = candles.at(-1)!;
    const driftPressure = .52 * current.imbalance + .45 * (2 * recent.takerBuy / recent.volume - 1);
    const depthSkew = clamp(driftPressure + .17 * noiseAt(key, lastSecond, 7, 67), -.8, .8);
    const depth = volumeUnit * (35 + gets(lastSecond).arrivals * 3);
    const depthBidQty = depth * (1 + depthSkew);
    const depthAskQty = depth * (1 - depthSkew);
    const spreadBps = .55 + gets(lastSecond).noise * .72
      + Math.abs(last / price(lastSecond - 1) - 1) * 2100 + randomAt(key, lastSecond, 883) * .6;
    const bid = last * (1 - spreadBps / 20_000);
    const ask = last * (1 + spreadBps / 20_000);
    const bidQty = depthBidQty * .64;
    const askQty = depthAskQty * .64;
    const book = assessBook([[bid, bidQty], [bid * .999, depthBidQty - bidQty]],
      [[ask, askQty], [ask * 1.001, depthAskQty - askQty]]);
    return {
      symbol, last, bid, ask, bidQty, askQty, candles, bookValid: book.ok, bookIssue: book.issue,
      syntheticGeneration: arenaSyntheticGeneration(seed, scenario, startedAt, version),
      receivedAt: now, eventAgeMs: 0, source: "virtual", markPrice: last,
      indexPrice: null, openInterest: null, fundingRate: null, depthBidQty, depthAskQty,
      tradeBuyQty: current.buy, tradeSellQty: current.sell, previousTradeImbalance: flow(lastSecond - 3).imbalance,
    };
  });
}
