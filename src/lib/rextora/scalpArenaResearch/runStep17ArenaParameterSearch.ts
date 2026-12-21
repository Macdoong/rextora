import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { CandleBar } from "../scalpArena/types";
import { ARENA_ASSUMED_TAKER_FEE } from "../scalpArena/constants";
import { computeParamsHash } from "../strategy/strategyHash";
import { createStrategySearchCandidateId, createStrategySearchJobId } from "../strategySearch/searchId";
import { createSeededRandom } from "../strategySearch/random";
import type { Step17ArenaHistoricalSample, Step17ArenaTradeInput } from "./step17ArenaCandidateAdapter";
import { buildStep17ArenaHistoricalSample, scoreStep17ArenaHistoricalCandidates } from "./step17ArenaCandidateAdapter";
import { step17Allows } from "./step17Hypotheses";
import {
  STEP17_ARENA_DAY,
  STEP17_ARENA_DAY_END_MS,
  STEP17_ARENA_DAY_START_MS,
  STEP17_ARENA_DECISION_CADENCE_MS,
  STEP17_ARENA_ENDPOINT_TOLERANCE_MS,
  STEP17_ARENA_FEATURE_LOOKBACK_MS,
  STEP17_ARENA_QUOTE_MAX_AGE_MS,
  STEP17_ARENA_WARMUP_MS,
  alignBooks,
  asCandleBar,
  freeBytes,
  hashFile,
  hashFileStreaming,
  loadAggTape,
  requireFile,
  upperBound,
  validQuote,
  verifyLocalSha256,
} from "./runStep17ArenaCandidates";
import { evaluateStep17ExternalCandidates, type Step17ExternalHorizonResult, type Step17ExternalSignalSet } from "./step17ForwardReturns";
import { reportDir } from "./paths";
import { holmAdjust } from "./step17Statistics";

export const STEP17_ARENA_SEARCH_SEED = 33_050_1;
export const STEP17_ARENA_SEARCH_BUDGET = 16;
export const STEP17_ARENA_SEARCH_VERSION = "arena-observation-param-search-v1";
const MIN_FREE_BYTES = 20 * 1024 ** 3;
const MAX_NEW_REPORT_BYTES = 50 * 1024 ** 2;
const WARMUP_MS = STEP17_ARENA_WARMUP_MS;
const FEATURE_LOOKBACK_MS = STEP17_ARENA_FEATURE_LOOKBACK_MS;
const ENDPOINT_TOLERANCE_MS = STEP17_ARENA_ENDPOINT_TOLERANCE_MS;
const QUOTE_MAX_AGE_MS = STEP17_ARENA_QUOTE_MAX_AGE_MS;
const HORIZONS = [5, 15, 30, 60, 120] as const;

export interface ArenaObservationParameters {
  weights: { book: number; flow: number; momentum: number; vwap: number; acceleration: number };
  momentumHorizonSeconds: 5 | 15 | 30 | 60 | 120;
  scales: { imbalance: number; momentumBps: number; vwapBps: number; acceleration: number };
  longThreshold: number;
  shortThreshold: number;
  abstainBelow: number;
  maxSpreadBps: number;
  maxVolatilityBps: number;
  minimumDepthNotional: number;
  minimumAgreement: number;
  smoothingWindow: number;
  persistenceWindow: number;
}

export interface ArenaSearchCandidate {
  candidateId: string;
  iteration: number;
  paramsHash: string;
  parameters: ArenaObservationParameters;
  formula: string;
}

export interface ExistingArenaSearchTrials {
  hashes: Set<string>;
  reportFiles: string[];
}

const RANGES = {
  weights: { each: [0.2, 1.6] as const, accelerationMayDisable: true },
  momentumHorizonSeconds: [5, 15, 30, 60, 120] as const,
  imbalanceScale: [0.2, 0.4, 0.7, 1] as const,
  momentumScaleBps: [2, 5, 10, 20, 35] as const,
  vwapScaleBps: [2, 5, 10, 20] as const,
  accelerationScale: [0.15, 0.3, 0.6, 1] as const,
  directionalThreshold: [0.15, 0.25, 0.35, 0.45, 0.6] as const,
  asymmetryDelta: [-0.15, 0, 0.15] as const,
  abstainBelow: [0.05, 0.1, 0.2, 0.3] as const,
  maxSpreadBps: [4, 8, 12, 20, 35] as const,
  maxVolatilityBps: [5, 10, 20, 40, 80] as const,
  minimumDepthNotional: [10_000, 50_000, 250_000] as const,
  minimumAgreement: [2, 3, 4] as const,
  smoothingWindow: [1, 2, 3] as const,
  persistenceWindow: [1, 2, 3] as const,
} as const;

function round(value: number, places = 3): number {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
}

function pick<T>(random: ReturnType<typeof createSeededRandom>, values: readonly T[]): T {
  return random.pick(values);
}

function sampleParameters(random: ReturnType<typeof createSeededRandom>): ArenaObservationParameters {
  const threshold = pick(random, RANGES.directionalThreshold);
  const asymmetry = pick(random, RANGES.asymmetryDelta);
  return {
    weights: {
      book: round(random.nextFloat(...RANGES.weights.each)),
      flow: round(random.nextFloat(...RANGES.weights.each)),
      momentum: round(random.nextFloat(...RANGES.weights.each)),
      vwap: round(random.nextFloat(0, 1.4)),
      acceleration: round(random.nextFloat(0, 1.4)),
    },
    momentumHorizonSeconds: pick(random, RANGES.momentumHorizonSeconds),
    scales: {
      imbalance: pick(random, RANGES.imbalanceScale),
      momentumBps: pick(random, RANGES.momentumScaleBps),
      vwapBps: pick(random, RANGES.vwapScaleBps),
      acceleration: pick(random, RANGES.accelerationScale),
    },
    longThreshold: round(Math.max(0.05, Math.min(0.9, threshold + Math.max(0, asymmetry)))),
    shortThreshold: round(Math.max(0.05, Math.min(0.9, threshold + Math.min(0, asymmetry) * -1))),
    abstainBelow: pick(random, RANGES.abstainBelow),
    maxSpreadBps: pick(random, RANGES.maxSpreadBps),
    maxVolatilityBps: pick(random, RANGES.maxVolatilityBps),
    minimumDepthNotional: pick(random, RANGES.minimumDepthNotional),
    minimumAgreement: pick(random, RANGES.minimumAgreement),
    smoothingWindow: pick(random, RANGES.smoothingWindow),
    persistenceWindow: pick(random, RANGES.persistenceWindow),
  };
}

export function generateArenaSearchCandidates(input: {
  count: number;
  seed: number;
  existingHashes?: ReadonlySet<string>;
  jobId?: string;
}): ArenaSearchCandidate[] {
  if (!Number.isSafeInteger(input.count) || input.count < 1 || input.count > 100) throw new Error("Arena search budget must be between 1 and 100 candidates");
  const random = createSeededRandom(input.seed);
  const jobId = input.jobId ?? createStrategySearchJobId();
  const hashes = new Set(input.existingHashes ?? []);
  const candidates: ArenaSearchCandidate[] = [];
  let attempts = 0;
  while (candidates.length < input.count && attempts < input.count * 1000) {
    attempts += 1;
    const parameters = sampleParameters(random);
    const paramsHash = computeParamsHash({ version: STEP17_ARENA_SEARCH_VERSION, ...parameters });
    if (hashes.has(paramsHash)) continue;
    hashes.add(paramsHash);
    const iteration = candidates.length + 1;
    candidates.push({
      candidateId: createStrategySearchCandidateId(jobId, iteration),
      iteration,
      paramsHash,
      parameters,
      formula: "가중치 합성: tanh(호가불균형/스케일), tanh(공격적 체결불균형/스케일), tanh(선택한 모멘텀 bps/스케일), 선택적 VWAP 편차와 체결흐름 가속도를 가중 평균. spread·실현변동성·가시 호가깊이 필터를 통과하고, 구성요소 일치·평활화·지속성·방향별 임계값을 충족하면 해당 방향, 아니면 0(관망). 필수 입력이 없거나 불완전하면 NaN(평가 불가).",
    });
  }
  if (candidates.length !== input.count) throw new Error("Unique Arena parameter candidates exhausted before budget was filled");
  return candidates;
}

/** Read version-matched trial identities from prior reports; corrupt history fails closed. */
export function readExistingArenaSearchTrials(reportsDirectory: string): ExistingArenaSearchTrials {
  if (!fs.existsSync(reportsDirectory)) return { hashes: new Set(), reportFiles: [] };
  const reportFiles = fs.readdirSync(reportsDirectory)
    .filter((name) => /^step17-arena-parameter-search-.*\.json$/.test(name))
    .sort()
    .map((name) => path.join(reportsDirectory, name));
  const hashes = new Set<string>();
  for (const file of reportFiles) {
    const report = JSON.parse(fs.readFileSync(file, "utf8")) as { search?: { version?: unknown; candidates?: unknown } };
    if (report.search?.version !== STEP17_ARENA_SEARCH_VERSION) continue;
    if (!Array.isArray(report.search.candidates)) throw new Error(`ARENA_SEARCH_HISTORY_INVALID:${path.basename(file)}`);
    for (const item of report.search.candidates) {
      if (!item || typeof item !== "object") throw new Error(`ARENA_SEARCH_HISTORY_INVALID:${path.basename(file)}`);
      const candidate = item as { paramsHash?: unknown; parameters?: unknown };
      if (typeof candidate.paramsHash !== "string" || !/^[a-f0-9]{12}$/i.test(candidate.paramsHash)
        || !candidate.parameters || typeof candidate.parameters !== "object" || Array.isArray(candidate.parameters)) {
        throw new Error(`ARENA_SEARCH_HISTORY_INVALID:${path.basename(file)}`);
      }
      const calculated = computeParamsHash({ version: STEP17_ARENA_SEARCH_VERSION, ...(candidate.parameters as Record<string, unknown>) });
      if (calculated !== candidate.paramsHash) throw new Error(`ARENA_SEARCH_HISTORY_HASH_MISMATCH:${path.basename(file)}`);
      hashes.add(candidate.paramsHash);
    }
  }
  return { hashes, reportFiles };
}

function finite(value: number | null | undefined): value is number { return value != null && Number.isFinite(value); }
function safeTanh(value: number): number { return Math.tanh(Math.max(-8, Math.min(8, value))); }

function formulaScore(sample: Step17ArenaHistoricalSample, parameters: ArenaObservationParameters): { raw: number; components: number[] } | null {
  const snapshot = sample.snapshot;
  const features = snapshot.features;
  const book = features.orderBookImbalance;
  const flow = features.tradeFlowImbalance3s;
  const momentum = features.logReturns[parameters.momentumHorizonSeconds];
  if (snapshot.integrity.orderBook !== "complete" || !finite(book)
    || snapshot.integrity.tradeFlow !== "complete" || !finite(flow)
    || snapshot.integrity.returns[parameters.momentumHorizonSeconds] !== "complete" || !finite(momentum)) return null;
  const spread = features.spreadBps;
  const volatility = features.realizedVolatility60s;
  const depth = features.visibleDepthNotional;
  if (snapshot.integrity.quote !== "complete" || !finite(spread) || !finite(volatility) || !finite(depth)) return null;
  if (spread > parameters.maxSpreadBps || volatility * 10_000 > parameters.maxVolatilityBps || depth < parameters.minimumDepthNotional) return { raw: 0, components: [] };

  const components: Array<{ value: number; weight: number }> = [
    { value: safeTanh(book / parameters.scales.imbalance), weight: parameters.weights.book },
    { value: safeTanh(flow / parameters.scales.imbalance), weight: parameters.weights.flow },
    { value: safeTanh(momentum * 10_000 / parameters.scales.momentumBps), weight: parameters.weights.momentum },
  ];
  if (parameters.weights.vwap > 0) {
    if (snapshot.integrity.vwap !== "complete" || !finite(features.vwapDeviation)) return null;
    components.push({ value: safeTanh(features.vwapDeviation * 10_000 / parameters.scales.vwapBps), weight: parameters.weights.vwap });
  }
  if (parameters.weights.acceleration > 0) {
    if (!finite(sample.flowAcceleration3s) || snapshot.integrity.tradeFlow !== "complete") return null;
    components.push({ value: safeTanh(sample.flowAcceleration3s / parameters.scales.acceleration), weight: parameters.weights.acceleration });
  }
  const totalWeight = components.reduce((sum, component) => sum + component.weight, 0);
  if (!(totalWeight > 0)) return null;
  return { raw: components.reduce((sum, component) => sum + component.value * component.weight, 0) / totalWeight, components: components.map((item) => item.value) };
}

export function scoreArenaSearchCandidate(rows: readonly Step17ArenaHistoricalSample[], parameters: ArenaObservationParameters): Float64Array {
  const raw = new Float64Array(rows.length); raw.fill(Number.NaN);
  const components: number[][] = new Array(rows.length);
  for (let index = 0; index < rows.length; index += 1) {
    const result = formulaScore(rows[index]!, parameters);
    if (result) { raw[index] = result.raw; components[index] = result.components; }
  }
  const prePersistence = new Int8Array(rows.length);
  for (let index = 0; index < rows.length; index += 1) {
    const current = raw[index] ?? Number.NaN;
    if (!Number.isFinite(current)) continue;
    let total = 0;
    let usable = true;
    for (let offset = 0; offset < parameters.smoothingWindow; offset += 1) {
      const prior = index - offset;
      if (prior < 0 || !Number.isFinite(raw[prior] ?? Number.NaN)) { usable = false; break; }
      total += raw[prior]!;
    }
    if (!usable) continue;
    const score = total / parameters.smoothingWindow;
    if (Math.abs(score) < parameters.abstainBelow) continue;
    const direction = score > 0 ? 1 : -1;
    const agreeCount = (components[index] ?? []).filter((value) => value * direction > 0).length;
    if (agreeCount < parameters.minimumAgreement) continue;
    if (direction > 0 ? score < parameters.longThreshold : -score < parameters.shortThreshold) continue;
    prePersistence[index] = direction;
  }
  const scores = new Float64Array(rows.length); scores.fill(Number.NaN);
  for (let index = 0; index < rows.length; index += 1) {
    if (!Number.isFinite(raw[index] ?? Number.NaN)) continue;
    const direction = prePersistence[index] ?? 0;
    if (direction === 0) { scores[index] = 0; continue; }
    let persists = true;
    for (let offset = 1; offset < parameters.persistenceWindow; offset += 1) {
      if (index - offset < 0 || prePersistence[index - offset] !== direction) { persists = false; break; }
    }
    scores[index] = persists ? direction : 0;
  }
  return scores;
}

function makeCandidateSets(rows: readonly Step17ArenaHistoricalSample[], candidates: readonly ArenaSearchCandidate[]): Step17ExternalSignalSet[] {
  return candidates.map((candidate) => ({
    id: `arena-search-${candidate.paramsHash}`,
    version: `${STEP17_ARENA_SEARCH_VERSION}:${candidate.paramsHash}`,
    family: "new-hypothesis",
    scores: scoreArenaSearchCandidate(rows, candidate.parameters),
  }));
}

function rangeIndices(start: number, end: number): number[] {
  const result: number[] = [];
  for (let index = Math.max(0, Math.ceil(start)); index < Math.min(end, Number.MAX_SAFE_INTEGER); index += 1) result.push(index);
  return result;
}

function evaluateIndices(input: {
  candidates: Step17ExternalSignalSet[];
  indices: number[];
  times: number[];
  outcomes: Record<number, Float64Array>;
  quoteReturns: Record<number, { long: Float64Array; short: Float64Array }>;
  regimes: Uint8Array;
}): Step17ExternalHorizonResult[] {
  const indexes = input.indices;
  const candidates = input.candidates.map((candidate) => ({ ...candidate, scores: Float64Array.from(indexes, (index) => candidate.scores[index] ?? Number.NaN) }));
  return evaluateStep17ExternalCandidates({
    candidates,
    decisionTimesMs: Float64Array.from(indexes, (index) => input.times[index] ?? Number.NaN),
    outcomesByHorizon: Object.fromEntries(HORIZONS.map((horizon) => [horizon, Float64Array.from(indexes, (index) => input.outcomes[horizon]![index] ?? Number.NaN)])),
    topOfBookReturnsByHorizon: Object.fromEntries(HORIZONS.map((horizon) => [horizon, {
      long: Float64Array.from(indexes, (index) => input.quoteReturns[horizon]!.long[index] ?? Number.NaN),
      short: Float64Array.from(indexes, (index) => input.quoteReturns[horizon]!.short[index] ?? Number.NaN),
    }])),
    volatilityRegimeBySlot: Uint8Array.from(indexes, (index) => input.regimes[index] ?? 3),
  });
}

function primaryRow(rows: Step17ExternalHorizonResult[], id: string): Step17ExternalHorizonResult | undefined {
  return rows.find((row) => row.candidateId === id && row.horizonSeconds === 60);
}

function costRow(row: Step17ExternalHorizonResult | undefined, bps: number) {
  return row?.overall.costSensitivity.find((item) => item.roundTripCostBps === bps) ?? null;
}

function formulaRows(rows: Step17ExternalHorizonResult[], candidates: ArenaSearchCandidate[]) {
  return candidates.map((candidate) => {
    const row = primaryRow(rows, `arena-search-${candidate.paramsHash}`);
    return {
      candidateId: candidate.candidateId,
      paramsHash: candidate.paramsHash,
      iteration: candidate.iteration,
      signalCount: row?.overall.signalCount ?? 0,
      coverage: row?.signalCoverage ?? null,
      directionalAccuracy: row?.overall.directionalAccuracy ?? null,
      longAccuracy: row?.long.directionalAccuracy ?? null,
      shortAccuracy: row?.short.directionalAccuracy ?? null,
      falseSignalRate: row?.overall.falseSignalRate ?? null,
      grossDirectionalReturn: row?.overall.grossMeanReturn ?? null,
      costAdjustedMean14Bps: costRow(row, 14)?.meanReturn ?? null,
      primaryRawPValue: costRow(row, 14)?.pValue ?? null,
      primaryHolmPValue: null as number | null,
      costSensitivity: row?.overall.costSensitivity ?? [],
      topOfBookReference: row?.overall.topOfBookMark ?? null,
      parameters: candidate.parameters,
      formula: candidate.formula,
    };
  });
}

function adjustSearchCandidatePValues<T extends { primaryRawPValue: number | null; primaryHolmPValue: number | null }>(rows: T[]): T[] {
  const adjusted = holmAdjust(rows.map((row) => row.primaryRawPValue));
  return rows.map((row, index) => ({ ...row, primaryHolmPValue: adjusted[index] ?? null }));
}

function parseAggTradeInput(tape: Awaited<ReturnType<typeof loadAggTape>>, left: number, right: number): Step17ArenaTradeInput[] {
  const rows: Step17ArenaTradeInput[] = [];
  for (let index = Math.max(0, left); index <= right; index += 1) rows.push({
    exchangeMs: tape.times[index]!, price: tape.prices[index]!, qty: tape.quantities[index]!, buyerIsMaker: tape.buyerIsMaker[index] === 1,
  });
  return rows;
}

function toMarkdown(report: Record<string, unknown>): string {
  const discovery = report.discovery as Record<string, unknown>;
  const rows = discovery.validationResults as Array<Record<string, unknown>>;
  const body = rows.map((row) => `| ${String(row.candidateId)} | ${String(row.signalCount)} | ${row.coverage == null ? "미산출" : `${(Number(row.coverage) * 100).toFixed(2)}%`} | ${row.directionalAccuracy == null ? "미산출" : `${(Number(row.directionalAccuracy) * 100).toFixed(2)}%`} | ${row.costAdjustedMean14Bps == null ? "미산출" : `${(Number(row.costAdjustedMean14Bps) * 100).toFixed(4)}%`} |`).join("\n");
  return [
    `# Arena observation formula parameter search (${String(report.experimentId)})`,
    "",
    "- 실제 bounded search: 탐색 후보는 고정 후보 재실행이 아니라 고유 파라미터 구성을 가진 deterministic random search 결과입니다.",
    `- 평가 구간: BTCUSDT ${STEP17_ARENA_DAY}, 이미 이전 STEP17 개발 실험에서 전체가 노출된 날짜입니다. 외부 독립 시험이 아닙니다.`,
    "- 선택 규칙(사전 명시): 학습 구간 60초 14bp 비용 민감도 평균수익률을 기준으로 정렬, 신호 12개 이상·커버리지 5% 이상만 검증 후보로 전달. 검증 구간은 상위 최대 3개만 평가합니다.",
    "- 왕복 14bp는 계정별 실측 비용이 아니라 시나리오입니다. Top-of-book 참고 값에는 호가 교차가 이미 반영되어 별도 스프레드를 재차 차감하지 않습니다.",
    "- 수익률은 방향성 last-trade price 연구 지표이며 체결 PnL이 아닙니다. 체결 latency, 실제 수수료, funding, 주문 깊이/체결 보장은 여기서 검증되지 않습니다.",
    "",
    "| 후보 | 검증 신호 | 커버리지 | 방향 정확도 | 14bp 조정 평균(방향성 참고) |",
    "|---|---:|---:|---:|---:|",
    body || "| 검증 후보 없음 | 0 | 미산출 | 미산출 | 미산출 |",
    "",
    "## 시간순 검증 베이스라인",
    "",
    "| 기준식 | 신호 수 | 커버리지 | 방향 정확도 | 14bp 조정 평균 |",
    "|---|---:|---:|---:|---:|",
    ...(discovery.validationBaselines as Array<Record<string, unknown>>).map((row) => `| ${String(row.candidateId)} | ${String(row.signalCount)} | ${row.coverage == null ? "미산출" : `${(Number(row.coverage) * 100).toFixed(2)}%`} | ${row.directionalAccuracy == null ? "미산출" : `${(Number(row.directionalAccuracy) * 100).toFixed(2)}%`} | ${row.costAdjustedMean14Bps == null ? "미산출" : `${(Number(row.costAdjustedMean14Bps) * 100).toFixed(4)}%`} |`),
    "",
    "",
    "INDEPENDENT_TEST_DATA_AVAILABLE=NO",
    "PREDICTIVE_PERFORMANCE_VALIDATED=NO",
    "PRODUCTION_MODEL_CHANGED=NO",
    "RESEARCH_STATUS=STOPPED",
    "",
  ].join("\n");
}

/** Bounded exploratory search: existing causal feature adapter + existing STEP17 evaluator. */
export async function runStep17ArenaParameterSearch(input: {
  researchRoot: string;
  repoRoot: string;
  expectedJudgmentSha256: string;
  budget?: number;
}): Promise<Record<string, unknown>> {
  const root = path.resolve(input.researchRoot);
  const repoRoot = path.resolve(input.repoRoot);
  const judgmentPath = path.join(repoRoot, "src/lib/rextora/scalpArena/judgment.ts");
  const judgmentSha256 = createHash("sha256").update(fs.readFileSync(judgmentPath)).digest("hex");
  if (judgmentSha256 !== input.expectedJudgmentSha256) throw new Error("ARENA_JUDGMENT_HASH_CHANGED");
  const requestedBudget = input.budget ?? STEP17_ARENA_SEARCH_BUDGET;
  if (!Number.isSafeInteger(requestedBudget) || requestedBudget < 1 || requestedBudget > 100) throw new Error("STEP17_ARENA_SEARCH_BUDGET_OUT_OF_RANGE");
  const allow = step17Allows(STEP17_ARENA_DAY, "discovery");
  if (!allow.allowed) throw new Error(`STEP17_DISCOVERY_GATE:${allow.reason}`);
  const freeBefore = freeBytes(root);
  if (freeBefore < MIN_FREE_BYTES) throw new Error("STEP17_ARENA_MINIMUM_20_GIB_FREE_SPACE_NOT_MET");

  const reports = reportDir(root);
  const previousTrials = readExistingArenaSearchTrials(reports);
  if (previousTrials.hashes.size >= 100) throw new Error("STEP17_ARENA_CUMULATIVE_100_CANDIDATE_BUDGET_EXHAUSTED");
  const budget = Math.min(requestedBudget, 100 - previousTrials.hashes.size);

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
  const [aggHash, aggChecksum, bookHash, currentChecksum, priorChecksum] = await Promise.all([
    hashFileStreaming(aggFile), hashFile(aggFile), hashFileStreaming(bookFile), hashFile(currentKlineFile), hashFile(priorKlineFile),
  ]);
  const officialText = fs.existsSync(`${aggFile}.CHECKSUM`) ? fs.readFileSync(`${aggFile}.CHECKSUM`, "utf8") : "";
  const officialExpected = officialText.match(/[a-f0-9]{64}/i)?.[0]?.toLowerCase() ?? null;
  if (!officialExpected || officialExpected !== aggChecksum.sha256 || aggHash !== integrity.sourceSha256) throw new Error("STEP17 aggTrade hash/checksum/Step16 source hash mismatch");
  const bookSidecar = verifyLocalSha256(bookFile, bookHash);
  if (bookSidecar.matches !== true) throw new Error("Tardis order-book local SHA-256 sidecar mismatch");
  if (!currentChecksum.officialChecksum || !priorChecksum.officialChecksum) throw new Error("Existing 1m Kline checksum verification failed");

  const end = STEP17_ARENA_DAY_END_MS - 120_000;
  const start = STEP17_ARENA_DAY_START_MS + WARMUP_MS;
  const decisionTimes: number[] = [];
  for (let at = start; at <= end; at += STEP17_ARENA_DECISION_CADENCE_MS) decisionTimes.push(at);
  const [tape, books, priorCandles, currentCandles] = await Promise.all([
    loadAggTape(aggFile, expectedRows!),
    alignBooks(bookFile, decisionTimes, HORIZONS),
    import("./step15Day").then(({ loadCandles }) => loadCandles(priorKlineFile)),
    import("./step15Day").then(({ loadCandles }) => loadCandles(currentKlineFile)),
  ]);
  if (tape.invalid !== integrity.stats?.invalid || tape.duplicateIds !== integrity.stats?.duplicateIds || tape.outOfOrder !== integrity.stats?.outOfOrder) throw new Error("Replayed aggTrade integrity counters differ from Step16");
  const candles: CandleBar[] = [...priorCandles, ...currentCandles].map(asCandleBar).sort((a, b) => a.time - b.time);
  const samples: Step17ArenaHistoricalSample[] = [];
  let tradeLeft = 0;
  for (let slot = 0; slot < decisionTimes.length; slot += 1) {
    const at = decisionTimes[slot]!;
    const right = upperBound(tape.times, tape.count, at);
    while (tradeLeft <= right && (tape.times[tradeLeft] ?? Number.POSITIVE_INFINITY) < at - FEATURE_LOOKBACK_MS) tradeLeft += 1;
    const sample = buildStep17ArenaHistoricalSample({ at, trades: parseAggTradeInput(tape, tradeLeft, right), book: books.atDecisions[slot] ?? null, candles, flowAcceleration3s: null });
    sample.flowAcceleration3s = sample.snapshot.features.tradeFlowImbalance3s != null && sample.snapshot.features.previousTradeFlowImbalance3s != null
      ? sample.snapshot.features.tradeFlowImbalance3s - sample.snapshot.features.previousTradeFlowImbalance3s : null;
    samples.push(sample);
  }

  const outcomes: Record<number, Float64Array> = {};
  const quoteReturns: Record<number, { long: Float64Array; short: Float64Array }> = {};
  for (const horizon of HORIZONS) {
    const priceReturns = new Float64Array(decisionTimes.length); priceReturns.fill(Number.NaN);
    const long = new Float64Array(decisionTimes.length); long.fill(Number.NaN);
    const short = new Float64Array(decisionTimes.length); short.fill(Number.NaN);
    const targetBooks = books.atTargets.get(horizon)!;
    for (let slot = 0; slot < decisionTimes.length; slot += 1) {
      const at = decisionTimes[slot]!;
      const entry = upperBound(tape.times, tape.count, at);
      const targetAt = at + horizon * 1_000;
      const exit = upperBound(tape.times, tape.count, targetAt);
      const entryAt = tape.times[entry] ?? Number.NEGATIVE_INFINITY;
      const exitAt = tape.times[exit] ?? Number.NEGATIVE_INFINITY;
      const entryPrice = tape.prices[entry] ?? Number.NaN;
      const exitPrice = tape.prices[exit] ?? Number.NaN;
      if (entry >= 0 && exit > entry && at - entryAt <= ENDPOINT_TOLERANCE_MS && targetAt - exitAt <= ENDPOINT_TOLERANCE_MS && entryPrice > 0 && exitPrice > 0) priceReturns[slot] = Math.log(exitPrice / entryPrice);
      const entryQuote = validQuote(books.atDecisions[slot] ?? null, at);
      const exitQuote = validQuote(targetBooks[slot] ?? null, targetAt);
      if (entryQuote && exitQuote) {
        long[slot] = (exitQuote.bid - entryQuote.ask) / entryQuote.ask;
        short[slot] = (entryQuote.bid - exitQuote.ask) / entryQuote.bid;
      }
    }
    outcomes[horizon] = priceReturns;
    quoteReturns[horizon] = { long, short };
  }
  const regimes = new Uint8Array(samples.length); regimes.fill(3);
  samples.forEach((sample, index) => {
    const vol = sample.snapshot.features.realizedVolatility60s;
    if (sample.snapshot.integrity.tradeFlow !== "complete" || !finite(vol)) return;
    regimes[index] = vol < 0.0005 ? 2 : vol < 0.0015 ? 0 : 1;
  });

  const existingHashes = new Set(previousTrials.hashes);
  const jobId = createStrategySearchJobId();
  const candidates = generateArenaSearchCandidates({ count: budget, seed: STEP17_ARENA_SEARCH_SEED, existingHashes, jobId });
  const generatedSets = makeCandidateSets(samples, candidates);
  const uniqueHashes = new Set(candidates.map((candidate) => candidate.paramsHash));
  if (uniqueHashes.size !== candidates.length || candidates.some((candidate) => candidate.paramsHash === computeParamsHash({ legacy: "judgment.ts", version: 1 }))) throw new Error("Arena candidate deduplication failed");

  const splitTrain = Math.floor(decisionTimes.length * 0.6);
  const splitValidation = Math.floor(decisionTimes.length * 0.8);
  const embargoSlots = Math.ceil(120_000 / STEP17_ARENA_DECISION_CADENCE_MS);
  const trainIndices = rangeIndices(0, splitTrain - embargoSlots);
  const validationIndices = rangeIndices(splitTrain + embargoSlots, splitValidation - embargoSlots);
  const trainingResults = evaluateIndices({ candidates: generatedSets, indices: trainIndices, times: decisionTimes, outcomes, quoteReturns, regimes });
  const trainingMetrics = formulaRows(trainingResults, candidates);
  const trainingSearchRows = adjustSearchCandidatePValues(trainingMetrics);
  const eligibleForValidation = trainingSearchRows
    .filter((row) => Number(row.signalCount) >= 12 && Number(row.coverage) >= 0.05 && row.costAdjustedMean14Bps != null)
    .sort((left, right) => Number(right.costAdjustedMean14Bps) - Number(left.costAdjustedMean14Bps) || left.paramsHash.localeCompare(right.paramsHash))
    .slice(0, 3);
  const selected = candidates.filter((candidate) => eligibleForValidation.some((row) => row.paramsHash === candidate.paramsHash));
  const validationSets = makeCandidateSets(samples, selected);
  const fixedBaseline = scoreStep17ArenaHistoricalCandidates(samples, ARENA_ASSUMED_TAKER_FEE);
  const validationBaseline = fixedBaseline.candidates.filter((candidate) => [
    "legacy-judgment-v1",
    "baseline-log-return-60s-v1",
    "baseline-trade-flow-3s-v1",
    "candidate-a-orderflow-v1",
    "candidate-b-momentum-v1",
    "candidate-c-normalized-composite-v1",
  ].includes(candidate.id));
  const validationResults = evaluateIndices({ candidates: [...validationSets, ...validationBaseline], indices: validationIndices, times: decisionTimes, outcomes, quoteReturns, regimes });
  const validationSearchRows = adjustSearchCandidatePValues(formulaRows(validationResults, selected));
  const validationBaselineRows = validationBaseline.map((candidate) => {
    const row = primaryRow(validationResults, candidate.id);
    return { candidateId: candidate.id, version: candidate.version, signalCount: row?.overall.signalCount ?? 0, coverage: row?.signalCoverage ?? null, directionalAccuracy: row?.overall.directionalAccuracy ?? null, longAccuracy: row?.long.directionalAccuracy ?? null, shortAccuracy: row?.short.directionalAccuracy ?? null, costAdjustedMean14Bps: costRow(row, 14)?.meanReturn ?? null, costSensitivity: row?.overall.costSensitivity ?? [], topOfBookReference: row?.overall.topOfBookMark ?? null };
  });
  const best = validationSearchRows.filter((row) => Number(row.signalCount) >= 12 && Number(row.coverage) >= 0.05 && row.costAdjustedMean14Bps != null)
    .sort((left, right) => Number(right.costAdjustedMean14Bps) - Number(left.costAdjustedMean14Bps))[0] ?? null;

  const sourceFiles = [aggFile, bookFile, currentKlineFile, priorKlineFile];
  const sourceBytes = sourceFiles.reduce((sum, file) => sum + fs.statSync(file).size, 0);
  const sourceHash = createHash("sha256").update([STEP17_ARENA_SEARCH_VERSION, aggHash, bookHash, currentChecksum.sha256, priorChecksum.sha256].join("\n")).digest("hex");
  const searchHash = computeParamsHash(Object.fromEntries(candidates.map((candidate) => [candidate.paramsHash, candidate.parameters])));
  const experimentId = `STEP17-ARENA-BTCUSDT-${STEP17_ARENA_DAY}-SEARCH-${sourceHash.slice(0, 10)}-${searchHash}`;
  const jsonPath = path.join(reports, `step17-arena-parameter-search-${searchHash}.json`);
  const markdownPath = path.join(reports, `step17-arena-parameter-search-${searchHash}.md`);
  if (fs.existsSync(jsonPath) || fs.existsSync(markdownPath)) throw new Error("동일한 데이터·seed·후보 설정의 검색 보고서가 이미 있습니다. 기존 실험 결과를 덮어쓰지 않았습니다.");
  const report: Record<string, unknown> = {
    schemaVersion: 1,
    experimentId,
    experimentType: "bounded-arena-observation-parameter-search",
    createdAt: new Date().toISOString(),
    ownerApprovalScope: "STEP33-E exploratory only; no production model activation or trading action",
    search: {
      version: STEP17_ARENA_SEARCH_VERSION,
      seed: STEP17_ARENA_SEARCH_SEED,
      budget,
      requestedBudget,
      cumulativeUniqueCandidateCap: 100,
      previousUniqueCandidateCount: previousTrials.hashes.size,
      previousSearchReports: previousTrials.reportFiles.map((file) => path.relative(root, file)),
      uniqueCandidateCount: candidates.length,
      successfulCandidateCount: candidates.length,
      failedCandidateCount: 0,
      candidateIdentity: "StrategySearch createStrategySearchJobId/createStrategySearchCandidateId plus computeParamsHash; no SafeV44 parameter contract",
      jobId,
      candidates: candidates.map(({ candidateId, iteration, paramsHash, parameters, formula }) => ({ candidateId, iteration, paramsHash, parameters, formula })),
      parameterRanges: RANGES,
      deduplicatedByParamsHash: true,
      candidateDefinitionsComparedOnValidation: validationBaseline.map(({ id, version }) => ({ id, version })),
      candidateD: { included: false, reason: "이 일자 1,424 슬롯의 시간순 60% 학습 구간은 1,000행 최소 기준보다 작아, purge/embargo 뒤 Candidate D의 사전 학습 요건을 충족하지 않습니다." },
      previousFixedDefinitionsHaveNoParameterHashes: true,
      candidateDefinitionsPreviouslyExcluded: ["legacy-judgment-v1", "candidate-a-orderflow-v1", "candidate-b-momentum-v1", "candidate-c-normalized-composite-v1", "candidate-d-regularized-logistic-v1 (INSUFFICIENT_EVIDENCE)", "fixed STEP33-D hypotheses"],
    },
    dataset: { symbol: "BTCUSDT", dayUtc: STEP17_ARENA_DAY, observations: decisionTimes.length, cadenceSeconds: 60, horizonsSeconds: HORIZONS, sourceDatePreviouslySeen: true, developmentDataOnly: true, sourceHash, sourceFiles: sourceFiles.map((file) => path.relative(root, file)), sourceBytesRead: sourceBytes, newDataDownloadBytes: 0 },
    evaluator: { reused: "evaluateStep17ExternalCandidates", sourcePath: "src/lib/rextora/scalpArenaResearch/step17ForwardReturns.ts", bootstrap: "STEP17 dependent block bootstrap, 400 repetitions", costsBpsRoundTrip: [0, 4, 8, 12, 14, 20, 30], quoteCrossIncludesSpread: true },
    strategySearchReuse: { reusedFunctions: ["createSeededRandom", "createStrategySearchJobId", "createStrategySearchCandidateId", "computeParamsHash"], notReused: ["candidateGenerator.ts SafeV44-specific normalized parameter ranges", "jobRunner.ts OHLCV strategy evaluation", "searchOrchestrator.ts SafeV44 execution contract"], reason: "Arena research uses 5–120s aggTrade/order-book/quote inputs rather than canonical OHLCV strategy candidates; only compatible deterministic sampling, trial identity and parameter hashing were reused." },
    chronologicalProtocol: {
      training: { fromIndex: 0, toIndexExclusive: splitTrain - embargoSlots, observations: trainIndices.length },
      validation: { fromIndex: splitTrain + embargoSlots, toIndexExclusive: splitValidation - embargoSlots, observations: validationIndices.length },
      embargo: { maxHorizonSeconds: 120, excludedSlotsAtEachBoundary: embargoSlots },
      finalTest: { status: "NOT_RUN_PREVIOUSLY_EXPOSED_DATA", lastSegmentIndex: splitValidation, observations: decisionTimes.length - splitValidation, independent: false },
      selectionRule: "60-second 14bp assumed-cost mean on training; minimum 12 training signals and 5% coverage; deterministic paramsHash tie-break; carry top 3 only to chronological validation. No candidate is promoted.",
      validationIsIndependent: false,
    },
    discovery: { trainingResults: trainingSearchRows, validationResults: validationSearchRows, validationBaselines: validationBaselineRows, bestExploratoryCandidate: best },
    metricsDefinition: { directionAccuracy: "direction of candidate times log(last trade at or before horizon / decision)", coverage: "signals / resolved non-overlap decision outcomes", costAdjustedMean: "signed last-trade return minus assumed round-trip bps; not executable PnL", topOfBook: "crossed entry/exit best bid/ask reference only; no depth/latency/fill guarantee" },
    assumptions: { commission: "account-specific commission not included; scenario costs are not verified user fees", slippage: "not independently modelled beyond quote cross reference", latency: "not measured or simulated in outcome series", funding: "not represented for these short horizons", unavailableInputs: "NaN, never fabricated", feeDoubleCount: "14bp additional cost not subtracted twice from quote-cross path" },
    validation: { independentTestDataAvailable: false, outOfSampleResult: "chronological validation only within already-seen development date; not independent", modelAcceptance: best && Number(best.costAdjustedMean14Bps) > 0 ? "EXPLORATORY_SIGNAL_ONLY" : "NO_RECOMMENDATION", predictivePerformanceValidated: false, productionModelChanged: false, researchStatus: "STOPPED", profitabilityClaim: false },
    integrity: { aggTrades: { rows: tape.rows, parsed: tape.count, invalid: tape.invalid, duplicateAggIds: tape.duplicateIds, outOfOrder: tape.outOfOrder, individualIdGaps: tape.individualIdGaps, missingIndividualIds: tape.missingIndividualIds, sha256: aggHash, officialChecksumMatches: aggChecksum.officialChecksum, step16HashMatches: aggHash === integrity.sourceSha256 }, orderBook: { rows: books.rows, validRows: books.valid, invalidRows: books.invalid, outOfOrder: books.outOfOrder, localSidecar: bookSidecar }, candles: { previous: priorCandles.length, current: currentCandles.length, previousOfficialChecksum: priorChecksum.officialChecksum, currentOfficialChecksum: currentChecksum.officialChecksum }, noFabricatedInputs: true },
    storage: { newDatasetBytes: 0, sourceCopiesCreated: false, temporaryDataCopies: false, outputBytes: null, freeBytesBefore: freeBefore, minimumReserveBytes: MIN_FREE_BYTES, productionResearchCollection: false },
    productionProtection: { judgmentSha256: judgmentSha256, expectedJudgmentSha256: input.expectedJudgmentSha256, legacyProductionFormulaChanged: false, productionModelChanged: false, validated: false, researchStatus: "STOPPED" },
  };
  const markdown = toMarkdown(report);
  report.storage = {
    ...(report.storage as Record<string, unknown>),
    peakProcessRssBytes: process.resourceUsage().maxRSS * 1024,
  };
  let outputBytes = 0;
  let finalJson = "";
  for (let pass = 0; pass < 8; pass += 1) {
    report.storage = { ...(report.storage as Record<string, unknown>), outputBytes, newResearchStorageBytes: outputBytes };
    finalJson = `${JSON.stringify(report, null, 2)}\n`;
    const measured = Buffer.byteLength(finalJson) + Buffer.byteLength(markdown);
    if (measured === outputBytes) break;
    outputBytes = measured;
  }
  if (outputBytes !== Buffer.byteLength(finalJson) + Buffer.byteLength(markdown)) {
    throw new Error("STEP17_ARENA_REPORT_SIZE_DID_NOT_STABILIZE");
  }
  if (outputBytes > MAX_NEW_REPORT_BYTES || freeBytes(root) - outputBytes < MIN_FREE_BYTES) throw new Error("STEP17_ARENA_REPORT_STORAGE_BUDGET_EXCEEDED");
  fs.mkdirSync(reports, { recursive: true });
  fs.writeFileSync(jsonPath, finalJson, { flag: "wx", mode: 0o600 });
  try { fs.writeFileSync(markdownPath, markdown, { flag: "wx", mode: 0o600 }); }
  catch (error) { fs.unlinkSync(jsonPath); throw error; }
  return { ...report, reportJsonPath: jsonPath, reportMarkdownPath: markdownPath, outputBytes: Buffer.byteLength(finalJson) + Buffer.byteLength(markdown) };
}
