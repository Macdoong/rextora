import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { ARENA_ASSUMED_TAKER_FEE } from "../scalpArena/constants";
import type { CandleBar } from "../scalpArena/types";
import { readBooks, loadCandles } from "./step15Day";
import type { HistoricalBook } from "./historicalAdapter";
import { parseAggPrint } from "./step16TradeFeatures";
import { STEP16_SAMPLE_START_MS } from "./step16Dataset";
import { buildStep17ArenaHistoricalSample, scoreStep17ArenaHistoricalCandidates } from "./step17ArenaCandidateAdapter";
import { reportDir } from "./paths";
import { MARKET_SHADOW_CANDIDATE_VERSIONS, MARKET_SHADOW_MODEL_DEFINITIONS } from "./marketShadowModels";
import { evaluateStep17ExternalCandidates, type Step17ExternalHorizonResult, type Step17ExternalSignalSet } from "./step17ForwardReturns";
import { holmAdjust } from "./step17Statistics";
import { step17Allows } from "./step17Hypotheses";

export const STEP17_ARENA_DAY = "2025-12-01";
export const STEP17_ARENA_DAY_START_MS = STEP16_SAMPLE_START_MS;
export const STEP17_ARENA_DAY_END_MS = STEP17_ARENA_DAY_START_MS + 86_400_000;
export const STEP17_ARENA_WARMUP_MS = 15 * 60_000;
export const STEP17_ARENA_DECISION_CADENCE_MS = 60_000;
export const STEP17_ARENA_FEATURE_LOOKBACK_MS = 121_000;
export const STEP17_ARENA_ENDPOINT_TOLERANCE_MS = 1_000;
export const STEP17_ARENA_QUOTE_MAX_AGE_MS = 1_000;
const MIN_FREE_BYTES = 20 * 1024 ** 3;
const MAX_NEW_STORAGE_BYTES = 10 * 1024 ** 3;
const ADAPTER_VERSION = "arena-step17-fixed-candidates-v2";

export const CANDIDATE_D_NOT_TRAINED_REASON =
  "이 고정 표본은 이미 STEP17 탐색에 노출된 개발 날짜이며, 독립적인 시간순 학습·검증·미사용 시험 구간을 구성할 수 없어 D를 학습하거나 성적을 선택하지 않았습니다.";

export interface AggTape {
  times: Float64Array;
  prices: Float64Array;
  quantities: Float64Array;
  buyerIsMaker: Uint8Array;
  count: number;
  rows: number;
  invalid: number;
  duplicateIds: number;
  outOfOrder: number;
  individualIdGaps: number;
  missingIndividualIds: number;
  individualIdOverlaps: number;
}

export interface BookQueries {
  atDecisions: Array<HistoricalBook | null>;
  atTargets: Map<number, Array<HistoricalBook | null>>;
  rows: number;
  valid: number;
  invalid: number;
  outOfOrder: number;
  equalTimestampRows: number;
}

interface PendingQuery { time: number; assign(book: HistoricalBook | null): void }

export function requireFile(file: string): void {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error(`필수 과거 입력 파일이 없습니다: ${file}`);
}

export function freeBytes(directory: string): number {
  const stats = fs.statfsSync(directory);
  return Number(stats.bavail) * Number(stats.bsize);
}

export async function hashFileStreaming(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const source = fs.createReadStream(file);
    source.on("data", (chunk: Buffer) => hash.update(chunk));
    source.on("error", reject);
    source.on("end", () => resolve(hash.digest("hex")));
  });
}

export async function hashFile(file: string): Promise<{ sha256: string; officialChecksum: boolean }> {
  const sha256 = await hashFileStreaming(file);
  const checksumPath = `${file}.CHECKSUM`;
  if (!fs.existsSync(checksumPath)) return { sha256, officialChecksum: false };
  const expected = fs.readFileSync(checksumPath, "utf8").match(/[a-f0-9]{64}/i)?.[0]?.toLowerCase() ?? null;
  return { sha256, officialChecksum: expected != null && expected === sha256.toLowerCase() };
}

export function verifyLocalSha256(file: string, actual: string): { path: string; expected: string | null; matches: boolean | null } {
  const sidecarPath = `${file}.sha256`;
  if (!fs.existsSync(sidecarPath)) return { path: sidecarPath, expected: null, matches: null };
  const expected = fs.readFileSync(sidecarPath, "utf8").trim().match(/[a-f0-9]{64}/i)?.[0]?.toLowerCase() ?? null;
  return { path: sidecarPath, expected, matches: expected == null ? false : expected === actual.toLowerCase() };
}

async function* unzipLines(file: string): AsyncGenerator<string> {
  const child = spawn("unzip", ["-p", file], { stdio: ["ignore", "pipe", "pipe"] });
  const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => { if (stderr.length < 4_096) stderr += chunk; });
  let closed = false;
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => { closed = true; resolve({ code, signal }); });
  });
  try {
    for await (const line of lines) yield line;
    const result = await exit;
    if (result.code !== 0) throw new Error(`unzip 실패 (${result.code ?? result.signal}): ${stderr.trim()}`);
  } finally {
    if (!closed) child.kill("SIGTERM");
  }
}

export async function loadAggTape(file: string, expectedRows: number): Promise<AggTape> {
  const tape: AggTape = {
    times: new Float64Array(expectedRows),
    prices: new Float64Array(expectedRows),
    quantities: new Float64Array(expectedRows),
    buyerIsMaker: new Uint8Array(expectedRows),
    count: 0, rows: 0, invalid: 0, duplicateIds: 0, outOfOrder: 0,
    individualIdGaps: 0, missingIndividualIds: 0, individualIdOverlaps: 0,
  };
  let previousAggId = Number.NEGATIVE_INFINITY;
  let previousExchangeMs = Number.NEGATIVE_INFINITY;
  let previousLastTradeId: number | null = null;
  for await (const line of unzipLines(file)) {
    if (!line.trim() || line.startsWith("agg_trade_id,")) continue;
    tape.rows += 1;
    const parsed = parseAggPrint(line);
    if (!parsed.print) { tape.invalid += 1; continue; }
    const print = parsed.print;
    if (print.id === previousAggId) tape.duplicateIds += 1;
    else if (print.id < previousAggId) tape.outOfOrder += 1;
    if (print.exchangeMs < previousExchangeMs) tape.outOfOrder += 1;
    if (previousLastTradeId != null) {
      if (print.firstTradeId > previousLastTradeId + 1) {
        tape.individualIdGaps += 1;
        tape.missingIndividualIds += print.firstTradeId - previousLastTradeId - 1;
      } else if (print.firstTradeId <= previousLastTradeId) tape.individualIdOverlaps += 1;
    }
    previousAggId = print.id;
    previousExchangeMs = print.exchangeMs;
    previousLastTradeId = print.lastTradeId;
    if (tape.count >= expectedRows) throw new Error("aggTrade 행 수가 Step16 무결성 기록보다 많습니다.");
    const slot = tape.count++;
    tape.times[slot] = print.exchangeMs;
    tape.prices[slot] = print.price;
    tape.quantities[slot] = print.qty;
    tape.buyerIsMaker[slot] = print.buyerIsMaker ? 1 : 0;
  }
  if (tape.rows !== expectedRows || tape.count !== expectedRows) throw new Error(`aggTrade 실제 ${tape.rows}/${tape.count}행, 무결성 기록 ${expectedRows}행`);
  return tape;
}

export function upperBound(times: Float64Array, count: number, boundary: number): number {
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((times[middle] ?? Number.POSITIVE_INFINITY) <= boundary) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

export async function alignBooks(file: string, decisions: number[], horizons: readonly number[]): Promise<BookQueries> {
  const atDecisions = new Array<HistoricalBook | null>(decisions.length).fill(null);
  const atTargets = new Map<number, Array<HistoricalBook | null>>(
    horizons.map((horizon) => [horizon, new Array<HistoricalBook | null>(decisions.length).fill(null)]),
  );
  const queries: PendingQuery[] = [];
  decisions.forEach((time, index) => {
    queries.push({ time, assign: (book) => { atDecisions[index] = book; } });
    for (const horizon of horizons) {
      const target = atTargets.get(horizon)!;
      queries.push({ time: time + horizon * 1_000, assign: (book) => { target[index] = book; } });
    }
  });
  queries.sort((left, right) => left.time - right.time);
  let queryIndex = 0;
  let latest: HistoricalBook | null = null;
  const stats = { rows: 0, valid: 0, invalid: 0, outOfOrder: 0, equalTimestampRows: 0 };
  let previousTimestamp = Number.NEGATIVE_INFINITY;
  for await (const book of readBooks(file, "BTCUSDT")) {
    stats.rows += 1;
    if (!(book.exchangeMs > 0)) throw new Error("과거 호가 원본에 유효하지 않은 교환소 시각이 있습니다.");
    if (book.exchangeMs < previousTimestamp) stats.outOfOrder += 1;
    if (book.exchangeMs === previousTimestamp) stats.equalTimestampRows += 1;
    previousTimestamp = book.exchangeMs;
    if (book.valid) stats.valid += 1; else stats.invalid += 1;
    while (queryIndex < queries.length && queries[queryIndex]!.time < book.exchangeMs) queries[queryIndex++]!.assign(latest);
    latest = book;
    while (queryIndex < queries.length && queries[queryIndex]!.time === book.exchangeMs) queries[queryIndex++]!.assign(latest);
  }
  while (queryIndex < queries.length) queries[queryIndex++]!.assign(latest);
  if (stats.outOfOrder) throw new Error(`호가 시각 역순 행 ${stats.outOfOrder}개라 인과적 정렬 검증을 중단했습니다.`);
  return { atDecisions, atTargets, ...stats };
}

export function asCandleBar(candle: Awaited<ReturnType<typeof loadCandles>>[number]): CandleBar {
  return { time: candle.time, open: candle.open, high: candle.high, low: candle.low, close: candle.close, volume: candle.volume, takerBuy: candle.takerBuy };
}

export function validQuote(book: HistoricalBook | null, at: number): { bid: number; ask: number } | null {
  if (!book || !book.valid || at < book.exchangeMs || at - book.exchangeMs > STEP17_ARENA_QUOTE_MAX_AGE_MS) return null;
  const bid = book.bids[0]?.[0];
  const ask = book.asks[0]?.[0];
  return bid != null && ask != null && Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask > bid ? { bid, ask } : null;
}

function addHolmCorrection(rows: Step17ExternalHorizonResult[]): void {
  const refs: Array<{ set: (value: number | null) => void; p: number | null }> = [];
  for (const row of rows) for (const side of [row.overall, row.long, row.short]) {
    for (const cost of side.costSensitivity) refs.push({ p: cost.pValue, set: (value) => { cost.holmPValue = value; } });
    for (const cost of side.topOfBookMark?.costSensitivity ?? []) refs.push({ p: cost.pValue, set: (value) => { cost.holmPValue = value; } });
  }
  const adjusted = holmAdjust(refs.map((ref) => ref.p));
  refs.forEach((ref, index) => ref.set(adjusted[index] ?? null));
}

function markdownSummary(report: Record<string, unknown>): string {
  const integrity = report.dataIntegrity as Record<string, unknown>;
  const evaluation = report.evaluation as Record<string, unknown>;
  const candidates = evaluation.candidateSpecific as Step17ExternalHorizonResult[];
  const rows = candidates.filter((row) => row.horizonSeconds === 60).map((row) => {
    const net = row.overall.costSensitivity.find((cost) => cost.roundTripCostBps === 14)?.meanReturn;
    const quote = row.overall.topOfBookMark?.costSensitivity.find((cost) => cost.roundTripCostBps === 14)?.meanReturn;
    return `| ${row.candidateId} | ${row.overall.signalCount} | ${row.overall.directionalAccuracy == null ? "미산출" : (row.overall.directionalAccuracy * 100).toFixed(2) + "%"} | ${net == null ? "미산출" : (net * 100).toFixed(4) + "%"} | ${quote == null ? "미산출" : (quote * 100).toFixed(4) + "%"} |`;
  });
  return [
    `# Arena STEP 17 고정 후보 실험 (${String(report.experimentId)})`,
    "",
    `- 구간: BTCUSDT ${STEP17_ARENA_DAY}, 이미 STEP 17 탐색에 사용된 개발 날짜(독립 검증 아님).`,
    `- aggTrade: ${String((integrity.aggregateTrades as Record<string, unknown>).rows)} rows; 호가: ${String((integrity.orderBook as Record<string, unknown>).rows)} snapshots. 신규 다운로드 0 bytes.`,
    `- 결과는 예측성/호가 참고 계산이며 실거래 손익, 체결 보장 또는 검증된 우위가 아닙니다.`,
    "- 60초 수평선 요약; 비용은 왕복 민감도이고, top-of-book 경로에는 호가 교차가 이미 포함되어 스프레드를 다시 차감하지 않았습니다.",
    "",
    "| 후보 | 신호 수 | 방향 정확도 | 14bp 후 last-trade | 14bp 후 top-of-book 참고 |",
    "|---|---:|---:|---:|---:|",
    ...rows,
    "",
    "MODEL_ACCEPTANCE_RESULT=INSUFFICIENT_EVIDENCE",
    "PREDICTIVE_PERFORMANCE_VALIDATED=NO",
    "PRODUCTION_MODEL_CHANGED=NO",
    "",
  ].join("\n");
}

/** One fixed, local-only experiment through the existing Step 17 dependent-mean evaluator. */
export async function runStep17ArenaCandidateExperiment(input: { researchRoot: string; judgmentSha256: string }): Promise<Record<string, unknown>> {
  const root = path.resolve(input.researchRoot);
  const allowed = step17Allows(STEP17_ARENA_DAY, "discovery");
  if (!allowed.allowed) throw new Error(`STEP17_DISCOVERY_GATE:${allowed.reason}`);
  const freeBefore = freeBytes(root);
  if (freeBefore < MIN_FREE_BYTES) throw new Error("STEP17_ARENA_MINIMUM_20_GIB_FREE_SPACE_NOT_MET");

  const rawDir = path.join(root, "step15", "raw", "BTCUSDT", STEP17_ARENA_DAY);
  const aggFile = path.join(rawDir, `BTCUSDT-aggTrades-${STEP17_ARENA_DAY}.zip`);
  const bookFile = path.join(rawDir, "BTCUSDT.csv.gz");
  const currentKlineFile = path.join(rawDir, `BTCUSDT-1m-${STEP17_ARENA_DAY}.zip`);
  const priorKlineFile = path.join(rawDir, "BTCUSDT-1m-2025-11-30.zip");
  const integrityFile = path.join(root, "step16", "bars", `BTCUSDT-${STEP17_ARENA_DAY}.integrity.json`);
  for (const file of [aggFile, bookFile, currentKlineFile, priorKlineFile, integrityFile]) requireFile(file);
  const integrity = JSON.parse(fs.readFileSync(integrityFile, "utf8")) as { sourceSha256?: string; stats?: { rows?: number; invalid?: number; duplicateIds?: number; outOfOrder?: number; emptySeconds?: number } };
  const expectedRows = integrity.stats?.rows;
  if (!Number.isSafeInteger(expectedRows) || (expectedRows ?? 0) <= 0) throw new Error("STEP16 aggTrade 무결성 행 수가 올바르지 않습니다.");

  const aggregateSha256 = await hashFileStreaming(aggFile);
  const aggregateOfficialChecksum = await hashFile(aggFile);
  const aggregateChecksumPath = `${aggFile}.CHECKSUM`;
  const officialChecksumText = fs.existsSync(aggregateChecksumPath) ? fs.readFileSync(aggregateChecksumPath, "utf8") : "";
  const officialExpected = officialChecksumText.match(/[a-f0-9]{64}/i)?.[0]?.toLowerCase() ?? null;
  if (!officialExpected || officialExpected !== aggregateOfficialChecksum.sha256 || aggregateSha256 !== integrity.sourceSha256) {
    throw new Error("STEP17 aggTrade 파일 hash / 공식 checksum / 기존 Step16 원본 hash가 일치하지 않습니다.");
  }
  const aggregateLocalSidecar = verifyLocalSha256(aggFile, aggregateSha256);

  const bookSha256 = await hashFileStreaming(bookFile);
  const bookLocalSidecar = verifyLocalSha256(bookFile, bookSha256);
  if (bookLocalSidecar.matches !== true) throw new Error("Tardis 호가 원본의 로컬 SHA-256 sidecar가 일치하지 않습니다.");

  const currentKlineChecksum = await hashFile(currentKlineFile);
  const priorKlineChecksum = await hashFile(priorKlineFile);
  if (!currentKlineChecksum.officialChecksum || !priorKlineChecksum.officialChecksum) throw new Error("기존 1m Kline 공식 checksum 검증이 실패했습니다.");

  const start = STEP17_ARENA_DAY_START_MS + STEP17_ARENA_WARMUP_MS;
  const end = STEP17_ARENA_DAY_END_MS - 120_000;
  const decisionTimes: number[] = [];
  for (let time = start; time <= end; time += STEP17_ARENA_DECISION_CADENCE_MS) decisionTimes.push(time);
  const horizons = [5, 15, 30, 60, 120] as const;
  const [aggTape, books, previousCandles, currentCandles] = await Promise.all([
    loadAggTape(aggFile, expectedRows!),
    alignBooks(bookFile, decisionTimes, horizons),
    loadCandles(priorKlineFile),
    loadCandles(currentKlineFile),
  ]);
  if (aggTape.invalid !== integrity.stats?.invalid || aggTape.duplicateIds !== integrity.stats?.duplicateIds || aggTape.outOfOrder !== integrity.stats?.outOfOrder) {
    throw new Error("aggTrade 원본을 기존 Step16 행/무결성 카운트와 재검증했을 때 값이 다릅니다.");
  }
  const candles: CandleBar[] = [...previousCandles, ...currentCandles].map(asCandleBar).sort((a, b) => a.time - b.time);

  const samples = [];
  let tradeLeft = 0;
  for (let slot = 0; slot < decisionTimes.length; slot += 1) {
    const at = decisionTimes[slot]!;
    const right = upperBound(aggTape.times, aggTape.count, at);
    while (tradeLeft <= right && (aggTape.times[tradeLeft] ?? Number.POSITIVE_INFINITY) < at - STEP17_ARENA_FEATURE_LOOKBACK_MS) tradeLeft += 1;
    const recentTrades = [];
    for (let index = Math.max(0, tradeLeft); index <= right; index += 1) recentTrades.push({
      exchangeMs: aggTape.times[index]!,
      price: aggTape.prices[index]!,
      qty: aggTape.quantities[index]!,
      buyerIsMaker: aggTape.buyerIsMaker[index] === 1,
    });
    const sample = buildStep17ArenaHistoricalSample({
      at,
      trades: recentTrades,
      book: books.atDecisions[slot] ?? null,
      candles,
      flowAcceleration3s: null,
    });
    sample.flowAcceleration3s = sample.snapshot.features.tradeFlowImbalance3s != null
      && sample.snapshot.features.previousTradeFlowImbalance3s != null
      ? sample.snapshot.features.tradeFlowImbalance3s - sample.snapshot.features.previousTradeFlowImbalance3s : null;
    samples.push(sample);
  }

  const signalSet = scoreStep17ArenaHistoricalCandidates(samples, ARENA_ASSUMED_TAKER_FEE);
  const outcomesByHorizon: Record<number, Float64Array> = {};
  const topOfBookReturnsByHorizon: Record<number, { long: Float64Array; short: Float64Array }> = {};
  for (const horizon of horizons) {
    const outcomes = new Float64Array(decisionTimes.length); outcomes.fill(Number.NaN);
    const long = new Float64Array(decisionTimes.length); long.fill(Number.NaN);
    const short = new Float64Array(decisionTimes.length); short.fill(Number.NaN);
    const targetBooks = books.atTargets.get(horizon)!;
    for (let slot = 0; slot < decisionTimes.length; slot += 1) {
      const at = decisionTimes[slot]!;
      const entryIndex = upperBound(aggTape.times, aggTape.count, at);
      const targetAt = at + horizon * 1_000;
      const exitIndex = upperBound(aggTape.times, aggTape.count, targetAt);
      const entryTime = aggTape.times[entryIndex] ?? Number.NEGATIVE_INFINITY;
      const exitTime = aggTape.times[exitIndex] ?? Number.NEGATIVE_INFINITY;
      const entryPrice = aggTape.prices[entryIndex] ?? Number.NaN;
      const exitPrice = aggTape.prices[exitIndex] ?? Number.NaN;
      if (entryIndex >= 0 && exitIndex > entryIndex && at - entryTime <= STEP17_ARENA_ENDPOINT_TOLERANCE_MS && targetAt - exitTime <= STEP17_ARENA_ENDPOINT_TOLERANCE_MS
        && entryPrice > 0 && exitPrice > 0) outcomes[slot] = Math.log(exitPrice / entryPrice);

      const entryQuote = validQuote(books.atDecisions[slot] ?? null, at);
      const exitQuote = validQuote(targetBooks[slot] ?? null, targetAt);
      if (entryQuote && exitQuote) {
        long[slot] = (exitQuote.bid - entryQuote.ask) / entryQuote.ask;
        short[slot] = (entryQuote.bid - exitQuote.ask) / entryQuote.bid;
      }
    }
    outcomesByHorizon[horizon] = outcomes;
    topOfBookReturnsByHorizon[horizon] = { long, short };
  }
  const volatilityRegimeBySlot = new Uint8Array(samples.length);
  volatilityRegimeBySlot.fill(3);
  samples.forEach((sample, index) => {
    const volatility = sample.snapshot.features.realizedVolatility60s;
    if (sample.snapshot.integrity.tradeFlow !== "complete" || volatility == null || !Number.isFinite(volatility)) return;
    volatilityRegimeBySlot[index] = volatility < 0.0005 ? 2 : volatility < 0.0015 ? 0 : 1;
  });
  const baseInput = { candidates: signalSet.candidates, decisionTimesMs: decisionTimes, outcomesByHorizon, topOfBookReturnsByHorizon, volatilityRegimeBySlot };
  const candidateSpecific = evaluateStep17ExternalCandidates(baseInput);
  const commonScoreCandidates: Step17ExternalSignalSet[] = signalSet.candidates.map((candidate) => {
    const scores = new Float64Array(candidate.scores.length);
    scores.fill(Number.NaN);
    for (let slot = 0; slot < scores.length; slot += 1) {
      if (signalSet.candidates.every((other) => Number.isFinite(other.scores[slot] ?? Number.NaN))) scores[slot] = candidate.scores[slot]!;
    }
    return { ...candidate, scores };
  });
  const commonSample = evaluateStep17ExternalCandidates({ ...baseInput, candidates: commonScoreCandidates });
  addHolmCorrection([...candidateSpecific, ...commonSample]);

  const sourceFiles = [aggFile, bookFile, currentKlineFile, priorKlineFile];
  const sourceBytes = sourceFiles.reduce((sum, file) => sum + fs.statSync(file).size, 0);
  const sourceHash = createHash("sha256").update([ADAPTER_VERSION, aggregateSha256, bookSha256, currentKlineChecksum.sha256, priorKlineChecksum.sha256].join("\n")).digest("hex");
  const experimentId = `STEP17-ARENA-BTCUSDT-${STEP17_ARENA_DAY}-FIXED-${sourceHash.slice(0, 12)}`;
  const report: Record<string, unknown> = {
    schemaVersion: 1,
    experimentId,
    experimentType: "bounded-arena-observation-discovery",
    createdAt: new Date().toISOString(),
    dataset: { symbol: "BTCUSDT", dayUtc: STEP17_ARENA_DAY, segment: "development-already-seen", independentValidation: false, decisionCadenceSeconds: 60, warmupSeconds: 900, horizonsSeconds: horizons, outcomeToleranceMs: STEP17_ARENA_ENDPOINT_TOLERANCE_MS, quoteMaxAgeMs: STEP17_ARENA_QUOTE_MAX_AGE_MS },
    engine: { adapterVersion: ADAPTER_VERSION, featureLookbackMs: STEP17_ARENA_FEATURE_LOOKBACK_MS, existingResearchEngine: "STEP17 external fixed-signal evaluator", sourcePath: "src/lib/rextora/scalpArenaResearch/step17ForwardReturns.ts", inference: "existing dependent-mean block bootstrap; 400 repetitions per comparison", step17CostGridBps: [0, 4, 8, 12, 14, 20, 30], noIndependentSearchEngine: true },
    strategySearchCompatibility: { sourcePaths: ["src/lib/rextora/strategySearch/"], reusedForExecution: false, reason: "현재 Strategy Search/Backtest 전략 계약은 1m candle strategy이며 5–120초 aggregate-trade, order-book, quote-snapshot 입력을 받지 않습니다. 이 때문에 고정 Arena 후보는 Step17 연구 평가기로만 연결했고 기존 전략 검색 동작은 건드리지 않았습니다." },
    candidates: {
      countEvaluated: signalSet.candidates.length,
      definitions: MARKET_SHADOW_MODEL_DEFINITIONS,
      versions: MARKET_SHADOW_CANDIDATE_VERSIONS,
      modelAvailability: signalSet.modelAvailability,
      legacyDirectionCounts: signalSet.legacyDirectionCounts,
      newPredeclaredHypotheses: signalSet.candidates.filter((item) => item.family === "new-hypothesis").map(({ id, version }) => ({ id, version })),
      candidateD: { status: "INSUFFICIENT_EVIDENCE", evaluated: false, reason: CANDIDATE_D_NOT_TRAINED_REASON },
    },
    dataIntegrity: {
      aggregateTrades: { file: path.relative(root, aggFile), bytes: fs.statSync(aggFile).size, rows: aggTape.rows, parsed: aggTape.count, invalid: aggTape.invalid, duplicateAggIds: aggTape.duplicateIds, outOfOrder: aggTape.outOfOrder, individualIdGaps: aggTape.individualIdGaps, missingIndividualIds: aggTape.missingIndividualIds, individualIdOverlaps: aggTape.individualIdOverlaps, officialChecksum: { expected: officialExpected, actual: aggregateOfficialChecksum.sha256, matches: aggregateOfficialChecksum.sha256 === officialExpected }, originalStep16Sha256Matches: aggregateSha256 === integrity.sourceSha256, localSidecar: aggregateLocalSidecar, priorStep16Integrity: integrity.stats },
      orderBook: { file: path.relative(root, bookFile), bytes: fs.statSync(bookFile).size, rows: books.rows, validRows: books.valid, invalidRows: books.invalid, outOfOrderTimestampRows: books.outOfOrder, equalTimestampRows: books.equalTimestampRows, localSidecar: bookLocalSidecar, quoteOutcomeNote: "시각에 가장 가까운 유효한 과거 top-of-book 표시값입니다. 해당 크기의 체결/latency/depth를 보장하는 executable fill이 아닙니다." },
      klines: [{ file: path.relative(root, priorKlineFile), candles: previousCandles.length, checksumMatches: priorKlineChecksum.officialChecksum }, { file: path.relative(root, currentKlineFile), candles: currentCandles.length, checksumMatches: currentKlineChecksum.officialChecksum }],
      sampleCount: samples.length,
      sourceBytesRead: sourceBytes,
      newDataDownloadBytes: 0,
      marketDataQuality: { trades: "continuous parse plus Step16 integrity counts rechecked", sourceDatePreviouslyTouched: true, emptySeconds: integrity.stats?.emptySeconds ?? null, individualTradeIdGapCount: aggTape.individualIdGaps, noFabricatedInputs: true },
    },
    evaluation: { candidateSpecific, commonSample },
    assumptions: {
      directionalOutcome: "log(last aggregate trade at or before target / last aggregate trade at or before decision); unresolved if either endpoint is older than 1s; not executable PnL",
      topOfBookMark: "Long=(target bid-entry ask)/entry ask; Short=(entry bid-target ask)/entry bid; valid prior quote no older than 1s; top-of-book only, no queue, depth, latency or guaranteed fills",
      costSensitivity: "0/4/8/12/14/20/30 round-trip bps. For top-of-book mark the bid/ask cross already embeds spread, so only the additional cost grid is deducted; 14bp is a sensitivity assumption, not account-measured commission.",
      noParameterSearch: true,
      candidateDTraining: "deferred; no model weights or thresholds fit from this run",
      noTradesOrExecution: true,
    },
    validation: { chronology: "single previously viewed development date; no untouched test", purgeEmbargo: "not applicable to one-day discovery comparison; outcomes are non-overlapping per horizon by Step17 evaluator", effectiveSampleWarning: "60-second decision cadence limits N; 5–120 second horizons are directional forecasts, not sequential strategy trades", modelAcceptance: "INSUFFICIENT_EVIDENCE", predictivePerformanceValidated: false, productionModelChanged: false },
    storage: { freeBytesBefore: freeBefore, freeReserveRequiredBytes: MIN_FREE_BYTES, maxNewPersistentBytes: MAX_NEW_STORAGE_BYTES, sourceCopiesCreated: false, temporaryDatasetBytes: 0, peakTemporaryStorageBytes: 0, sourceBytesRead: sourceBytes, peakProcessRssBytes: process.resourceUsage().maxRSS * 1024 },
    baseline: { judgmentSha256: input.judgmentSha256, productionValidated: false, researchStatus: "STOPPED" },
  };
  const markdown = markdownSummary(report);
  let json = `${JSON.stringify(report, null, 2)}\n`;
  let newBytes = Buffer.byteLength(json) + Buffer.byteLength(markdown);
  for (let iteration = 0; iteration < 5; iteration += 1) {
    report.storage = { ...(report.storage as Record<string, unknown>), newPersistentStorageBytes: newBytes, outputBytes: newBytes, peakProcessRssBytes: process.resourceUsage().maxRSS * 1024 };
    json = `${JSON.stringify(report, null, 2)}\n`;
    const nextBytes = Buffer.byteLength(json) + Buffer.byteLength(markdown);
    if (nextBytes === newBytes) break;
    newBytes = nextBytes;
  }
  if (newBytes > MAX_NEW_STORAGE_BYTES || freeBytes(root) - newBytes < MIN_FREE_BYTES) throw new Error("STEP17_ARENA_OUTPUT_WOULD_EXCEED_STORAGE_BUDGET");
  const reports = reportDir(root);
  fs.mkdirSync(reports, { recursive: true });
  const stem = `step17-arena-observation-${sourceHash.slice(0, 12)}`;
  const jsonPath = path.join(reports, `${stem}.json`);
  const markdownPath = path.join(reports, `${stem}.md`);
  fs.writeFileSync(jsonPath, json, { flag: "wx" });
  try { fs.writeFileSync(markdownPath, markdown, { flag: "wx" }); }
  catch (error) { fs.unlinkSync(jsonPath); throw error; }
  return { ...report, reportJsonPath: jsonPath, reportMarkdownPath: markdownPath, outputBytes: newBytes };
}
