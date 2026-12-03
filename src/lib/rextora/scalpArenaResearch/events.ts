export const RESEARCH_SCHEMA_VERSION = 1 as const;

export type ResearchDatasetKind = "live-public" | "historical-official" | "synthetic";
export type TimestampUnit = "ms" | "us" | "s";

export interface ResearchEvent {
  schemaVersion: typeof RESEARCH_SCHEMA_VERSION;
  dataset: ResearchDatasetKind;
  symbol: string | null;
  stream: string;
  exchangeTimestamp: number | null;
  timestampUnit: TimestampUnit | null;
  receivedTimestamp: number | null;
  ingestSequence: number;
  exchangeUpdateId: number | null;
  tradeId: number | null;
  rawPayload: string;
  issues: string[];
}

export interface ParsedMarketFields {
  bid: number | null;
  ask: number | null;
  bidQty: number | null;
  askQty: number | null;
  tradePrice: number | null;
  tradeQty: number | null;
  buyerIsMaker: boolean | null;
  candle: {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    takerBuy: number;
  } | null;
  markPrice: number | null;
  indexPrice: number | null;
  fundingRate: number | null;
  depthBids: Array<[number, number]>;
  depthAsks: Array<[number, number]>;
  partialDepth: boolean;
}

export function timestampUnit(value: number): TimestampUnit | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const digits = Math.floor(Math.log10(value)) + 1;
  if (digits >= 16) return "us";
  if (digits >= 13) return "ms";
  if (digits >= 10) return "s";
  return null;
}

/** Sort key only. The stored exchange timestamp stays the original number. */
export function exchangeMillis(value: number | null, unit: TimestampUnit | null): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  if (unit === "us") return Math.floor(value / 1000);
  if (unit === "s") return Math.floor(value * 1000);
  if (unit === "ms") return Math.floor(value);
  return null;
}

function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function levels(value: unknown): Array<[number, number]> {
  if (!Array.isArray(value)) return [];
  const rows: Array<[number, number]> = [];
  for (const row of value) {
    if (!Array.isArray(row) || row.length < 2) continue;
    const price = num(row[0]);
    const qty = num(row[1]);
    if (price == null || qty == null) continue;
    rows.push([price, qty]);
  }
  return rows;
}

export function emptyParsed(): ParsedMarketFields {
  return {
    bid: null,
    ask: null,
    bidQty: null,
    askQty: null,
    tradePrice: null,
    tradeQty: null,
    buyerIsMaker: null,
    candle: null,
    markPrice: null,
    indexPrice: null,
    fundingRate: null,
    depthBids: [],
    depthAsks: [],
    partialDepth: false,
  };
}

function streamName(wrapper: string, eventName: string): string {
  const name = wrapper.toLowerCase();
  if (name.includes("bookticker") || eventName === "bookTicker") return "bookTicker";
  if (name.includes("depth") || eventName === "depthUpdate") return "depth10";
  if (name.includes("aggtrade") || eventName === "aggTrade") return "aggTrade";
  if (name.includes("kline") || eventName === "kline") return "kline_1m";
  if (name.includes("markprice") || eventName === "markPriceUpdate") return "markPrice";
  return eventName || "unknown";
}

export function parseWirePayload(raw: string): { body: Record<string, unknown>; stream: string; issues: string[] } {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const nested = parsed.data && typeof parsed.data === "object" ? parsed.data as Record<string, unknown> : parsed;
    const stream = typeof parsed.stream === "string" ? parsed.stream : "";
    return { body: nested, stream, issues: [] };
  } catch {
    return { body: {}, stream: "", issues: ["malformed-json"] };
  }
}

export function parseResearchPayload(raw: string): { stream: string; symbol: string | null; fields: ParsedMarketFields; exchangeTimestamp: number | null; timestampUnit: TimestampUnit | null; exchangeUpdateId: number | null; tradeId: number | null; issues: string[] } {
  const wire = parseWirePayload(raw);
  const body = wire.body;
  const eventName = typeof body.e === "string" ? body.e : "";
  const stream = wire.issues.length ? "unknown" : streamName(wire.stream, eventName);
  const symbol = typeof body.s === "string" ? body.s.toUpperCase() : symbolFromStream(wire.stream);
  const fields = emptyParsed();
  const issues = [...wire.issues];
  if (!wire.issues.length && stream === "unknown") issues.push("unsupported-schema");

  const eventTime = num(body.E);
  const tradeTime = num(body.T);
  const chosen = stream === "aggTrade" ? (tradeTime ?? eventTime) : (eventTime ?? tradeTime);
  const unit = chosen == null ? null : timestampUnit(chosen);

  if (stream === "bookTicker") {
    fields.bid = num(body.b);
    fields.ask = num(body.a);
    fields.bidQty = num(body.B);
    fields.askQty = num(body.A);
    checkPrices(issues, [fields.bid, fields.ask]);
    checkQty(issues, [fields.bidQty, fields.askQty]);
    if (fields.bid != null && fields.ask != null && fields.bid >= fields.ask) issues.push("crossed-book");
  } else if (stream === "depth10") {
    fields.depthBids = levels(body.b ?? body.bids);
    fields.depthAsks = levels(body.a ?? body.asks);
    fields.partialDepth = true;
    checkQty(issues, [...fields.depthBids.map((row) => row[1]), ...fields.depthAsks.map((row) => row[1])]);
    checkPrices(issues, [...fields.depthBids.map((row) => row[0]), ...fields.depthAsks.map((row) => row[0])]);
    const bestBid = fields.depthBids[0]?.[0];
    const bestAsk = fields.depthAsks[0]?.[0];
    if (bestBid != null && bestAsk != null && bestBid >= bestAsk) issues.push("crossed-book");
  } else if (stream === "aggTrade") {
    fields.tradePrice = num(body.p);
    fields.tradeQty = num(body.q);
    fields.buyerIsMaker = typeof body.m === "boolean" ? body.m : null;
    checkPrices(issues, [fields.tradePrice]);
    checkQty(issues, [fields.tradeQty]);
  } else if (stream === "kline_1m" || stream === "rest-kline" || stream === "historical-kline") {
    const kline = body.k && typeof body.k === "object" ? body.k as Record<string, unknown> : body;
    const time = num(kline.t) ?? num(kline.time);
    const open = num(kline.o) ?? num(kline.open);
    const high = num(kline.h) ?? num(kline.high);
    const low = num(kline.l) ?? num(kline.low);
    const close = num(kline.c) ?? num(kline.close);
    const volume = num(kline.v) ?? num(kline.volume);
    const takerBuy = num(kline.V) ?? num(kline.takerBuy);
    if (time != null && open != null && high != null && low != null && close != null && volume != null && takerBuy != null) {
      fields.candle = { time, open, high, low, close, volume, takerBuy };
    } else issues.push("missing-candle-fields");
    checkPrices(issues, [open, high, low, close]);
    checkQty(issues, [volume, takerBuy]);
  } else if (stream === "markPrice") {
    fields.markPrice = num(body.p);
    fields.indexPrice = num(body.i);
    fields.fundingRate = num(body.r);
    checkPrices(issues, [fields.markPrice, fields.indexPrice]);
  }

  return {
    stream,
    symbol,
    fields,
    exchangeTimestamp: chosen,
    timestampUnit: unit,
    exchangeUpdateId: num(body.u),
    tradeId: stream === "aggTrade" ? num(body.a) : null,
    issues,
  };
}

function symbolFromStream(stream: string): string | null {
  const name = stream.split("@")[0]?.toUpperCase() ?? "";
  return name.endsWith("USDT") ? name : null;
}

function checkPrices(issues: string[], values: Array<number | null>): void {
  for (const value of values) {
    if (value == null) continue;
    if (!(value > 0)) issues.push("invalid-price");
  }
}

function checkQty(issues: string[], values: Array<number | null>): void {
  for (const value of values) {
    if (value == null) continue;
    if (value < 0) issues.push("negative-quantity");
  }
}

export function eventFromWire(input: {
  raw: string;
  dataset: ResearchDatasetKind;
  receivedTimestamp: number | null;
  ingestSequence: number;
}): ResearchEvent {
  const parsed = parseResearchPayload(input.raw);
  return {
    schemaVersion: RESEARCH_SCHEMA_VERSION,
    dataset: input.dataset,
    symbol: parsed.symbol,
    stream: parsed.stream,
    exchangeTimestamp: parsed.exchangeTimestamp,
    timestampUnit: parsed.timestampUnit,
    receivedTimestamp: input.receivedTimestamp,
    ingestSequence: input.ingestSequence,
    exchangeUpdateId: parsed.exchangeUpdateId,
    tradeId: parsed.tradeId,
    rawPayload: input.raw,
    issues: [...new Set(parsed.issues)],
  };
}

export function parseKlineCsv(line: string): { raw: string; issues: string[]; candle: ParsedMarketFields["candle"]; exchangeTimestamp: number | null; timestampUnit: TimestampUnit | null } {
  const cells = line.split(",");
  if (cells.length < 11 || Number.isNaN(Number(cells[0]))) {
    return { raw: line, issues: ["malformed-kline"], candle: null, exchangeTimestamp: null, timestampUnit: null };
  }
  const openTime = Number(cells[0]);
  const unit = timestampUnit(openTime);
  const candle = {
    time: unit === "us" ? Math.floor(openTime / 1000) : openTime,
    open: Number(cells[1]),
    high: Number(cells[2]),
    low: Number(cells[3]),
    close: Number(cells[4]),
    volume: Number(cells[5]),
    takerBuy: Number(cells[9]),
  };
  const issues: string[] = [];
  if (![candle.open, candle.high, candle.low, candle.close].every((value) => value > 0)) issues.push("invalid-price");
  if (candle.volume < 0 || candle.takerBuy < 0) issues.push("negative-quantity");
  if (unit == null) issues.push("unsupported-timestamp");
  return { raw: line, issues, candle, exchangeTimestamp: openTime, timestampUnit: unit };
}

export function parseAggTradeCsv(line: string): { raw: string; issues: string[]; tradeId: number | null; price: number | null; qty: number | null; buyerIsMaker: boolean | null; exchangeTimestamp: number | null; timestampUnit: TimestampUnit | null } {
  const cells = line.split(",");
  if (cells.length < 7 || Number.isNaN(Number(cells[0]))) {
    return { raw: line, issues: ["malformed-agg-trade"], tradeId: null, price: null, qty: null, buyerIsMaker: null, exchangeTimestamp: null, timestampUnit: null };
  }
  const stamp = Number(cells[5]);
  const price = Number(cells[1]);
  const qty = Number(cells[2]);
  const issues: string[] = [];
  if (!(price > 0)) issues.push("invalid-price");
  if (qty < 0) issues.push("negative-quantity");
  const unit = timestampUnit(stamp);
  if (unit == null) issues.push("unsupported-timestamp");
  const flag = cells[6]?.trim().toLowerCase();
  return {
    raw: line,
    issues,
    tradeId: Number(cells[0]),
    price,
    qty,
    buyerIsMaker: flag === "true" ? true : flag === "false" ? false : null,
    exchangeTimestamp: stamp,
    timestampUnit: unit,
  };
}
