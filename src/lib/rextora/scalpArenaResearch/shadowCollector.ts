import { randomUUID } from "node:crypto";
import { judgeSymbol } from "../scalpArena/judgment";
import { readArenaLiveMarkets, retainResearchMarketFeed, snapshotArenaMarketResearch, snapshotArenaMarkets } from "../scalpArena/marketHub";
import { extractCandidateDFeatures, fitRegularizedLogisticCandidateD, scoreMarketShadowCandidates, MARKET_SHADOW_FEATURE_VERSION } from "./marketShadowModels";
import {
  claimShadowRun,
  countShadowSnapshots,
  getShadowRun,
  legacyShadowJsonAvailable,
  listShadowRuns,
  readPendingShadowLabels,
  readPendingShadowOutcomes,
  readShadowTrainingLabels,
  shadowResearchStoreCapacity,
  shadowResearchGlobalMaxStorageBytes,
  saveShadowBatch,
  saveShadowRun,
  shadowResearchStoreByteCount,
  shadowResearchStoreLimits,
  type ShadowCollectorRun,
  type ShadowCostAssumptions,
  type ShadowMarketOutcomeRecord,
  type ShadowOutcomeRecord,
  type ShadowDirectionLabelRecord,
  type ShadowResearchSnapshotRow,
} from "./shadowResearchStore";

const ALLOWED_SYMBOLS = new Set(["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"]);
const MAX_RUN_MS = 15 * 60_000;
const MAX_FUNDING_DATA_AGE_MS = 5 * 60_000;
const MAX_OUTCOME_DELAY_FACTOR = 2;
const MAX_OUTCOME_GRACE_MS = 120_000;
const MIN_LEASE_DURATION_MS = 20_000;
const LEASE_SAFETY_MARGIN_MS = 10_000;

function leaseUntil(now: number, samplingIntervalMs: number): number {
  return now + Math.max(MIN_LEASE_DURATION_MS, samplingIntervalMs * 2 + LEASE_SAFETY_MARGIN_MS);
}

type CollectorConfig = {
  symbols: string[];
  samplingIntervalMs: number;
  maxSamples: number;
  retentionDays: number;
  costAssumptions: ShadowCostAssumptions;
  storageBudgetBytes: number;
  minimumFreeBytes: number;
  maxPendingEvaluations: number;
};

type ActiveCollector = {
  run: ShadowCollectorRun;
  releaseFeed: () => void;
  timer: ReturnType<typeof setTimeout> | null;
  ownerId: string;
  pendingBySymbol: Map<string, ShadowMarketOutcomeRecord[]>;
  pendingLabelsBySymbol: Map<string, ShadowDirectionLabelRecord[]>;
  newSnapshots: ShadowResearchSnapshotRow[];
  newOutcomes: ShadowMarketOutcomeRecord[];
  newLabels: ShadowDirectionLabelRecord[];
  updatedOutcomes: Map<string, ShadowMarketOutcomeRecord>;
  updatedLabels: Map<string, ShadowDirectionLabelRecord>;
  lastFlushAt: number;
  timerRunning: boolean;
};

let activeCollector: ActiveCollector | null = null;

function boundedCostAssumptions(value: unknown): ShadowCostAssumptions {
  if (!value || typeof value !== "object") throw new Error("명시적인 연구 비용 가정이 필요합니다.");
  const input = value as Record<string, unknown>;
  const numbers = [input.commissionBpsPerSide, input.additionalSlippageBpsPerSide, input.latencyCostBpsRoundTrip];
  if (numbers.some((item) => typeof item !== "number" || !Number.isFinite(item) || item < 0 || item > 100)) {
    throw new Error("수수료·추가 슬리피지·지연 비용은 각각 0~100bp의 명시적 연구 가정이어야 합니다.");
  }
  return {
    source: "explicit_research_assumption",
    commissionBpsPerSide: input.commissionBpsPerSide as number,
    additionalSlippageBpsPerSide: input.additionalSlippageBpsPerSide as number,
    latencyCostBpsRoundTrip: input.latencyCostBpsRoundTrip as number,
    fundingHandling: "observed_settlements_only",
  };
}

function validateConfig(input: unknown): CollectorConfig {
  if (!input || typeof input !== "object") throw new Error("수집 설정이 필요합니다.");
  const body = input as Record<string, unknown>;
  const symbols = Array.isArray(body.symbols) ? [...new Set(body.symbols.filter((item): item is string => typeof item === "string").map((item) => item.toUpperCase()))] : [];
  if (!symbols.length || symbols.some((symbol) => !ALLOWED_SYMBOLS.has(symbol))) throw new Error("지원 심볼은 BTCUSDT, ETHUSDT, SOLUSDT, BNBUSDT, XRPUSDT입니다.");
  const samplingIntervalMs = body.samplingIntervalMs ?? 1_000;
  const maxSamples = body.maxSamples;
  if (typeof samplingIntervalMs !== "number" || !Number.isSafeInteger(samplingIntervalMs) || samplingIntervalMs < 1_000 || samplingIntervalMs > 60_000) {
    throw new Error("수집 간격은 1,000~60,000ms 범위여야 합니다.");
  }
  if (typeof maxSamples !== "number" || !Number.isSafeInteger(maxSamples) || maxSamples < 1 || maxSamples > shadowResearchStoreLimits.MAX_SNAPSHOTS) {
    throw new Error(`최대 스냅샷 수는 1~${shadowResearchStoreLimits.MAX_SNAPSHOTS} 범위여야 합니다.`);
  }
  if (maxSamples < symbols.length) throw new Error("최대 스냅샷 수는 선택한 심볼 수 이상이어야 합니다.");
  const maxDuration = Math.ceil(maxSamples / symbols.length) * samplingIntervalMs;
  if (maxDuration > MAX_RUN_MS) throw new Error("한 번의 수집은 최대 15분으로 제한됩니다.");
  const retentionDays = body.retentionDays ?? 30;
  if (typeof retentionDays !== "number" || !Number.isSafeInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) {
    throw new Error("shadow 데이터 보존 기간은 1~365일로 지정해야 합니다.");
  }
  const storageBudgetBytes = body.storageBudgetBytes ?? shadowResearchStoreLimits.DEFAULT_RUN_STORAGE_BUDGET_BYTES;
  const globalStorageLimit = shadowResearchGlobalMaxStorageBytes();
  if (typeof storageBudgetBytes !== "number" || !Number.isSafeInteger(storageBudgetBytes) || storageBudgetBytes < 1_048_576 || storageBudgetBytes > globalStorageLimit) {
    throw new Error(`수집별 저장 예산은 1MiB~${Math.floor(globalStorageLimit / (1024 * 1024))}MiB 범위여야 합니다.`);
  }
  const minimumFreeBytes = body.minimumFreeBytes ?? shadowResearchStoreLimits.DEFAULT_MINIMUM_FREE_BYTES;
  if (typeof minimumFreeBytes !== "number" || !Number.isSafeInteger(minimumFreeBytes) || minimumFreeBytes < 1_048_576 || minimumFreeBytes > 100 * 1024 * 1024 * 1024) {
    throw new Error("최소 여유 공간은 1MiB~100GiB 범위여야 합니다.");
  }
  const maxPendingEvaluations = body.maxPendingEvaluations ?? shadowResearchStoreLimits.DEFAULT_MAX_PENDING_EVALUATIONS;
  if (typeof maxPendingEvaluations !== "number" || !Number.isSafeInteger(maxPendingEvaluations) || maxPendingEvaluations < 1 || maxPendingEvaluations > shadowResearchStoreLimits.MAX_PENDING_EVALUATIONS) {
    throw new Error(`대기 평가 한도는 1~${shadowResearchStoreLimits.MAX_PENDING_EVALUATIONS} 범위여야 합니다.`);
  }
  return { symbols, samplingIntervalMs, maxSamples, retentionDays, costAssumptions: boundedCostAssumptions(body.costAssumptions), storageBudgetBytes, minimumFreeBytes, maxPendingEvaluations };
}

function makeRun(config: CollectorConfig, prior?: ShadowCollectorRun, dModel: ShadowCollectorRun["candidateDModel"] = null): ShadowCollectorRun {
  const now = Date.now();
  const remaining = prior ? Math.max(0, prior.maxSamples - prior.sampleCount) : config.maxSamples;
  return {
    id: prior?.id ?? `shadow-${now}-${randomUUID().slice(0, 8)}`,
    schemaVersion: 2,
    state: "running",
    symbols: prior?.symbols ?? config.symbols,
    samplingIntervalMs: prior?.samplingIntervalMs ?? config.samplingIntervalMs,
    maxSamples: prior?.maxSamples ?? config.maxSamples,
    retentionDays: prior?.retentionDays ?? config.retentionDays,
    sampleCount: prior?.sampleCount ?? 0,
    startedAt: prior?.startedAt ?? now,
    updatedAt: now,
    stoppedAt: null,
    ownerId: randomUUID(),
    leaseUntil: leaseUntil(now, prior?.samplingIntervalMs ?? config.samplingIntervalMs),
    costAssumptions: prior?.costAssumptions ?? config.costAssumptions,
    statusReason: remaining <= 0 ? "sample_limit_reached" : null,
    candidateDModel: prior?.candidateDModel ?? dModel,
    storageBudgetBytes: prior?.storageBudgetBytes ?? config.storageBudgetBytes,
    minimumFreeBytes: prior?.minimumFreeBytes ?? config.minimumFreeBytes,
    maxPendingEvaluations: prior?.maxPendingEvaluations ?? config.maxPendingEvaluations,
  };
}

function legacyObservation(symbol: string, now: number, commissionBpsPerSide: number): ShadowResearchSnapshotRow["legacyObservation"] {
  const market = snapshotArenaMarkets([symbol], now)[0];
  if (!market) return { score: null, direction: null, status: "insufficient_inputs", reasons: ["실시간 호가가 없어 frozen baseline 입력을 만들 수 없습니다."] };
  const last = market.candles.at(-1);
  const required = market.bookValid && market.depthBidQty != null && market.depthAskQty != null
    && market.tradeBuyQty != null && market.tradeSellQty != null && market.previousTradeImbalance != null
    && market.indexPrice != null && market.candles.length >= 20 && !!last && last.volume > 0
    && market.candles.at(-2) != null && market.candles.at(-6) != null;
  if (!required) return { score: null, direction: null, status: "insufficient_inputs", reasons: ["frozen judgment.ts 기준의 호가·체결·20개 이상 캔들 입력이 완전하지 않습니다."] };
  const result = judgeSymbol(market, now, commissionBpsPerSide / 10_000);
  return { score: result.score, direction: result.direction, status: result.score == null ? "insufficient_inputs" : "available", reasons: [...result.reasonsMissing] };
}

function pendingOutcomes(row: ShadowResearchSnapshotRow, run: ShadowCollectorRun): ShadowMarketOutcomeRecord[] {
  const hasCandidateSignal = row.candidateScores.some((candidate) => candidate.status === "scored" && (candidate.direction === "long" || candidate.direction === "short"));
  const hasLegacySignal = row.legacyObservation.status === "available"
    && (row.legacyObservation.direction === "long" || row.legacyObservation.direction === "short");
  if (!hasCandidateSignal && !hasLegacySignal) return [];
  const fundingCoverageAvailableAtEntry = row.snapshot.funding.available
    && row.snapshot.funding.fetchedAt != null && row.observedAt - row.snapshot.funding.fetchedAt <= MAX_FUNDING_DATA_AGE_MS;
  const entrySettlements = row.snapshot.funding.settlements.map(({ fundingTime, fundingRate }) => ({ fundingTime, fundingRate }));
  const entryQuoteComplete = row.snapshot.integrity.quote === "complete" && row.snapshot.bid != null && row.snapshot.ask != null
    && row.snapshot.ask > row.snapshot.bid;
  return ([5, 15, 30, 60, 120] as const).map((horizonSeconds) => ({
    id: `${row.id}:market-outcome:${horizonSeconds}`,
    runId: run.id,
    snapshotId: row.id,
    symbol: row.symbol,
    horizonSeconds,
    entryAt: row.observedAt,
    targetAt: row.observedAt + horizonSeconds * 1_000,
    entryBid: row.snapshot.bid ?? 0,
    entryAsk: row.snapshot.ask ?? 0,
    commissionBpsPerSide: run.costAssumptions.commissionBpsPerSide,
    additionalSlippageBpsPerSide: run.costAssumptions.additionalSlippageBpsPerSide,
    latencyCostBpsRoundTrip: run.costAssumptions.latencyCostBpsRoundTrip,
    fundingCoverageAvailableAtEntry,
    fundingSettlementsAtEntry: entrySettlements,
    state: entryQuoteComplete ? "pending" : "unresolved",
    outcomeAt: entryQuoteComplete ? null : row.observedAt,
    exitBid: null,
    exitAsk: null,
    grossLongReturn: null,
    grossShortReturn: null,
    executionCostBps: null,
    fundingLongCostBps: null,
    fundingShortCostBps: null,
    netLongReturn: null,
    netShortReturn: null,
    integrity: "unresolved",
    reason: entryQuoteComplete ? null : "entry_executable_bid_ask_quote_incomplete",
  }));
}

function pendingDirectionLabels(row: ShadowResearchSnapshotRow, run: ShadowCollectorRun): ShadowDirectionLabelRecord[] {
  const featureVector = extractCandidateDFeatures(row.snapshot) ?? [];
  const quoteReady = row.snapshot.integrity.quote === "complete" && row.snapshot.bid != null && row.snapshot.ask != null
    && row.snapshot.ask > row.snapshot.bid;
  const fundingReady = row.snapshot.funding.available && row.snapshot.funding.fetchedAt != null
    && row.observedAt - row.snapshot.funding.fetchedAt <= MAX_FUNDING_DATA_AGE_MS;
  const ready = featureVector.length > 0 && quoteReady && fundingReady;
  return ([60] as const).map((horizonSeconds) => ({
    id: `${row.id}:direction-label:${horizonSeconds}`,
    runId: run.id,
    snapshotId: row.id,
    symbol: row.symbol,
    horizonSeconds,
    entryAt: row.observedAt,
    targetAt: row.observedAt + horizonSeconds * 1_000,
    entryBid: row.snapshot.bid ?? 0,
    entryAsk: row.snapshot.ask ?? 0,
    featureVector,
    costAssumptions: run.costAssumptions,
    fundingCoverageAvailableAtEntry: fundingReady,
    fundingSettlementsAtEntry: row.snapshot.funding.settlements.map(({ fundingTime, fundingRate }) => ({ fundingTime, fundingRate })),
    state: ready ? "pending" : "unresolved",
    outcomeAt: ready ? null : row.observedAt,
    longNetReturn: null,
    shortNetReturn: null,
    direction: null,
    integrity: "unresolved",
    reason: ready ? null : !featureVector.length ? "entry_features_incomplete" : !quoteReady ? "entry_quote_incomplete" : "entry_funding_coverage_unavailable",
  }));
}

export function resolveShadowOutcomes(pending: ShadowOutcomeRecord[], snapshot: ReturnType<typeof snapshotArenaMarketResearch>, run: ShadowCollectorRun): ShadowOutcomeRecord[] {
  const updated: ShadowOutcomeRecord[] = [];
  const maxDelay = run.samplingIntervalMs * MAX_OUTCOME_DELAY_FACTOR;
  for (const outcome of pending) {
    if (snapshot.observedAt < outcome.targetAt) continue;
    const resolve = (reason: string): ShadowOutcomeRecord => ({ ...outcome, state: "unresolved", integrity: "unresolved", outcomeAt: snapshot.observedAt, reason });
    if (snapshot.observedAt - outcome.targetAt > maxDelay) { updated.push(resolve("future_quote_not_observed_within_sampling_tolerance")); continue; }
    if (!outcome.fundingCoverageAvailableAtEntry || !snapshot.funding.available || snapshot.funding.fetchedAt == null
      || snapshot.observedAt - snapshot.funding.fetchedAt > MAX_FUNDING_DATA_AGE_MS) {
      updated.push(resolve("funding_history_coverage_unavailable")); continue;
    }
    if (snapshot.integrity.quote !== "complete" || snapshot.bid == null || snapshot.ask == null || !(snapshot.ask > snapshot.bid)
      || !(outcome.entryBid > 0) || !(outcome.entryAsk > outcome.entryBid)) {
      updated.push(resolve("executable_bid_ask_quote_incomplete")); continue;
    }
    const grossReturn = outcome.direction === "long"
      ? (snapshot.bid - outcome.entryAsk) / outcome.entryAsk
      : (outcome.entryBid - snapshot.ask) / outcome.entryBid;
    const entryFundingTimes = new Set(outcome.fundingSettlementsAtEntry.map((item) => item.fundingTime));
    const newlyObservedSettlements = snapshot.funding.settlements.filter((item) => item.fundingTime > outcome.entryAt
      && item.fundingTime <= snapshot.observedAt && !entryFundingTimes.has(item.fundingTime));
    const directionSign = outcome.direction === "long" ? 1 : -1;
    const fundingCostBps = newlyObservedSettlements.reduce((sum, item) => sum + directionSign * item.fundingRate * 10_000, 0);
    const executionCostBps = outcome.commissionBpsPerSide * 2 + outcome.additionalSlippageBpsPerSide * 2 + outcome.latencyCostBpsRoundTrip;
    const netReturn = grossReturn - executionCostBps / 10_000 - fundingCostBps / 10_000;
    updated.push({
      ...outcome,
      state: "resolved",
      integrity: "complete",
      outcomeAt: snapshot.observedAt,
      grossReturn,
      executionCostBps,
      fundingCostBps,
      netReturn,
      reason: "executable_bid_ask_includes_spread; only configured commission/slippage/latency costs and observed funding were deducted",
    });
  }
  return updated;
}

export function resolveSharedShadowOutcomes(pending: ShadowMarketOutcomeRecord[], snapshot: ReturnType<typeof snapshotArenaMarketResearch>, run: ShadowCollectorRun): ShadowMarketOutcomeRecord[] {
  const updated: ShadowMarketOutcomeRecord[] = [];
  const maxDelay = run.samplingIntervalMs * MAX_OUTCOME_DELAY_FACTOR;
  for (const outcome of pending) {
    if (snapshot.observedAt < outcome.targetAt) continue;
    const unresolved = (reason: string): ShadowMarketOutcomeRecord => ({ ...outcome, state: "unresolved", integrity: "unresolved", outcomeAt: snapshot.observedAt, reason });
    if (snapshot.observedAt - outcome.targetAt > maxDelay) { updated.push(unresolved("future_quote_not_observed_within_sampling_tolerance")); continue; }
    if (!outcome.fundingCoverageAvailableAtEntry || !snapshot.funding.available || snapshot.funding.fetchedAt == null
      || snapshot.observedAt - snapshot.funding.fetchedAt > MAX_FUNDING_DATA_AGE_MS) { updated.push(unresolved("funding_history_coverage_unavailable")); continue; }
    if (snapshot.integrity.quote !== "complete" || snapshot.bid == null || snapshot.ask == null || !(snapshot.ask > snapshot.bid)
      || !(outcome.entryBid > 0) || !(outcome.entryAsk > outcome.entryBid)) { updated.push(unresolved("executable_bid_ask_quote_incomplete")); continue; }
    const longGross = (snapshot.bid - outcome.entryAsk) / outcome.entryAsk;
    const shortGross = (outcome.entryBid - snapshot.ask) / outcome.entryBid;
    const entryFundingTimes = new Set(outcome.fundingSettlementsAtEntry.map((item) => item.fundingTime));
    const settlements = snapshot.funding.settlements.filter((item) => item.fundingTime > outcome.entryAt
      && item.fundingTime <= snapshot.observedAt && !entryFundingTimes.has(item.fundingTime));
    const fundingLongCostBps = settlements.reduce((sum, item) => sum + item.fundingRate * 10_000, 0);
    const fundingShortCostBps = settlements.reduce((sum, item) => sum - item.fundingRate * 10_000, 0);
    const executionCostBps = outcome.commissionBpsPerSide * 2 + outcome.additionalSlippageBpsPerSide * 2 + outcome.latencyCostBpsRoundTrip;
    updated.push({
      ...outcome,
      state: "resolved",
      integrity: "complete",
      outcomeAt: snapshot.observedAt,
      exitBid: snapshot.bid,
      exitAsk: snapshot.ask,
      grossLongReturn: longGross,
      grossShortReturn: shortGross,
      executionCostBps,
      fundingLongCostBps,
      fundingShortCostBps,
      netLongReturn: longGross - executionCostBps / 10_000 - fundingLongCostBps / 10_000,
      netShortReturn: shortGross - executionCostBps / 10_000 - fundingShortCostBps / 10_000,
      reason: "one_shared_future_bid_ask_outcome; spread included in executable quote; configured costs and observed funding applied by direction",
    });
  }
  return updated;
}

function resolveDirectionLabels(pending: ShadowDirectionLabelRecord[], snapshot: ReturnType<typeof snapshotArenaMarketResearch>, run: ShadowCollectorRun): ShadowDirectionLabelRecord[] {
  const updated: ShadowDirectionLabelRecord[] = [];
  const maxDelay = run.samplingIntervalMs * MAX_OUTCOME_DELAY_FACTOR;
  for (const label of pending) {
    if (snapshot.observedAt < label.targetAt) continue;
    const unresolved = (reason: string): ShadowDirectionLabelRecord => ({ ...label, state: "unresolved", integrity: "unresolved", outcomeAt: snapshot.observedAt, reason });
    if (snapshot.observedAt - label.targetAt > maxDelay) { updated.push(unresolved("future_quote_not_observed_within_sampling_tolerance")); continue; }
    if (!label.fundingCoverageAvailableAtEntry || !snapshot.funding.available || snapshot.funding.fetchedAt == null
      || snapshot.observedAt - snapshot.funding.fetchedAt > MAX_FUNDING_DATA_AGE_MS) { updated.push(unresolved("funding_history_coverage_unavailable")); continue; }
    if (label.featureVector.length === 0) { updated.push(unresolved("entry_features_incomplete")); continue; }
    if (snapshot.integrity.quote !== "complete" || snapshot.bid == null || snapshot.ask == null || !(snapshot.ask > snapshot.bid)
      || !(label.entryBid > 0) || !(label.entryAsk > label.entryBid)) { updated.push(unresolved("executable_bid_ask_quote_incomplete")); continue; }
    const longGross = (snapshot.bid - label.entryAsk) / label.entryAsk;
    const shortGross = (label.entryBid - snapshot.ask) / label.entryBid;
    const entryFundingTimes = new Set(label.fundingSettlementsAtEntry.map((item) => item.fundingTime));
    const settlements = snapshot.funding.settlements.filter((item) => item.fundingTime > label.entryAt
      && item.fundingTime <= snapshot.observedAt && !entryFundingTimes.has(item.fundingTime));
    const fundingLongBps = settlements.reduce((sum, item) => sum + item.fundingRate * 10_000, 0);
    const fundingShortBps = settlements.reduce((sum, item) => sum - item.fundingRate * 10_000, 0);
    const costs = label.costAssumptions.commissionBpsPerSide * 2 + label.costAssumptions.additionalSlippageBpsPerSide * 2 + label.costAssumptions.latencyCostBpsRoundTrip;
    const longNet = longGross - costs / 10_000 - fundingLongBps / 10_000;
    const shortNet = shortGross - costs / 10_000 - fundingShortBps / 10_000;
    const direction = longNet > 0 && longNet > shortNet ? "long" : shortNet > 0 && shortNet > longNet ? "short" : "wait";
    updated.push({ ...label, state: "resolved", integrity: "complete", outcomeAt: snapshot.observedAt, longNetReturn: longNet, shortNetReturn: shortNet, direction, reason: "실제 bid/ask에 스프레드 반영 · 명시적 수수료/슬리피지/지연 가정과 관측된 funding만 차감" });
  }
  return updated;
}

function activeStatus(active: ActiveCollector): Record<string, unknown> {
  const capacity = shadowResearchStoreCapacity();
  return {
    active: true,
    run: active.run,
    bufferedSnapshots: active.newSnapshots.length,
    bufferedOutcomes: active.newOutcomes.length + active.updatedOutcomes.size + active.newLabels.length + active.updatedLabels.size,
    storage: capacity,
    storageBytes: shadowResearchStoreByteCount(),
  };
}

function flush(active: ActiveCollector): void {
  if (!active.newSnapshots.length && !active.newOutcomes.length && !active.newLabels.length && !active.updatedOutcomes.size && !active.updatedLabels.size) return;
  saveShadowBatch(active.newSnapshots, active.newOutcomes, active.newLabels, [...active.updatedOutcomes.values()], [...active.updatedLabels.values()]);
  active.newSnapshots = [];
  active.newOutcomes = [];
  active.newLabels = [];
  active.updatedOutcomes.clear();
  active.updatedLabels.clear();
  active.lastFlushAt = Date.now();
}

function releaseActive(state: ShadowCollectorRun["state"], reason: string): void {
  const active = activeCollector;
  if (!active) return;
  if (active.timer) clearTimeout(active.timer);
  active.timer = null;
  if (state === "stopped" || state === "failed" || state === "completed") {
    for (const [symbol, records] of active.pendingBySymbol) {
      for (const record of records) active.updatedOutcomes.set(record.id, { ...record, state: "unresolved", integrity: "unresolved", outcomeAt: Date.now(), reason: "collector_ended_before_future_horizon_observed" });
      active.pendingBySymbol.set(symbol, []);
    }
    for (const [symbol, records] of active.pendingLabelsBySymbol) {
      for (const record of records) active.updatedLabels.set(record.id, { ...record, state: "unresolved", integrity: "unresolved", outcomeAt: Date.now(), reason: "collector_ended_before_future_horizon_observed" });
      active.pendingLabelsBySymbol.set(symbol, []);
    }
  }
  try {
    flush(active);
    active.run = { ...active.run, state, updatedAt: Date.now(), stoppedAt: Date.now(), leaseUntil: null, ownerId: active.ownerId, statusReason: reason };
    saveShadowRun(active.run);
  } catch (error) {
    active.run = { ...active.run, state: "failed", updatedAt: Date.now(), stoppedAt: Date.now(), leaseUntil: null, ownerId: active.ownerId, statusReason: `저장 실패: ${error instanceof Error ? error.message : "unknown"}` };
  } finally {
    active.releaseFeed();
    activeCollector = null;
  }
}

function pauseForStorageLimit(active: ActiveCollector, error: unknown): void {
  if (active.timer) clearTimeout(active.timer);
  active.timer = null;
  const buffered = active.newSnapshots.length;
  const durableSampleCount = countShadowSnapshots(active.run.id);
  const detail = error instanceof Error ? error.message : "storage_capacity_limit";
  const run: ShadowCollectorRun = {
    ...active.run,
    state: "paused",
    sampleCount: durableSampleCount,
    updatedAt: Date.now(),
    stoppedAt: Date.now(),
    leaseUntil: null,
    ownerId: null,
    statusReason: detail + (buffered ? "; uncommitted_buffer_rows=" + buffered : ""),
  };
  try { saveShadowRun(run); } catch { /* lease expiry still prevents an unverified restart; status remains fail-closed */ }
  active.run = run;
  active.releaseFeed();
  activeCollector = null;
}

function schedule(active: ActiveCollector): void {
  if (activeCollector !== active || active.timer) return;
  active.timer = setTimeout(() => {
    active.timer = null;
    void sampleOnce(active);
  }, active.run.samplingIntervalMs);
  active.timer.unref?.();
}

async function sampleOnce(active: ActiveCollector): Promise<void> {
  if (activeCollector !== active || active.timerRunning) return;
  active.timerRunning = true;
  try {
    if (Date.now() - active.run.startedAt >= MAX_RUN_MS + MAX_OUTCOME_GRACE_MS) {
      releaseActive("completed", "bounded_collection_and_outcome_grace_expired");
      return;
    }
    const now = Date.now();
    const collecting = active.run.sampleCount < active.run.maxSamples;
    const remainingSamples = active.run.maxSamples - active.run.sampleCount;
    const activeSymbols = collecting ? active.run.symbols.slice(0, remainingSamples) : active.run.symbols;
    const sampled = activeSymbols.map((symbol, index) => {
      const snapshot = snapshotArenaMarketResearch(symbol, now);
      if (!collecting) return { snapshot, row: null };
      const row: ShadowResearchSnapshotRow = {
        id: `${active.run.id}:${active.run.sampleCount + index}:${symbol}`,
        runId: active.run.id,
        symbol,
        observedAt: now,
        featureVersion: MARKET_SHADOW_FEATURE_VERSION,
        candidateScores: scoreMarketShadowCandidates(snapshot, active.run.candidateDModel),
        legacyObservation: legacyObservation(symbol, now, active.run.costAssumptions.commissionBpsPerSide),
        snapshot,
      };
      return { snapshot, row };
    });
    for (const { snapshot, row } of sampled) {
      const symbol = row?.symbol ?? snapshot.symbol;
      const pending = active.pendingBySymbol.get(symbol) ?? [];
      const resolved = resolveSharedShadowOutcomes(pending, snapshot, active.run);
      const resolvedIds = new Set(resolved.map((item) => item.id));
      if (resolved.length) {
        active.updatedOutcomes = new Map([...active.updatedOutcomes, ...resolved.map((item) => [item.id, item] as const)]);
        active.pendingBySymbol.set(symbol, pending.filter((item) => !resolvedIds.has(item.id)));
      }
      const pendingLabels = active.pendingLabelsBySymbol.get(symbol) ?? [];
      const resolvedLabels = resolveDirectionLabels(pendingLabels, snapshot, active.run);
      const resolvedLabelIds = new Set(resolvedLabels.map((item) => item.id));
      if (resolvedLabels.length) {
        active.updatedLabels = new Map([...active.updatedLabels, ...resolvedLabels.map((item) => [item.id, item] as const)]);
        active.pendingLabelsBySymbol.set(symbol, pendingLabels.filter((item) => !resolvedLabelIds.has(item.id)));
      }
      if (row) {
        active.newSnapshots.push(row);
        const created = pendingOutcomes(row, active.run);
        active.newOutcomes.push(...created);
        if (created.length) active.pendingBySymbol.set(row.symbol, [...(active.pendingBySymbol.get(row.symbol) ?? []), ...created.filter((item) => item.state === "pending")]);
        const createdLabels = pendingDirectionLabels(row, active.run);
        active.newLabels.push(...createdLabels);
        const pendingCreatedLabels = createdLabels.filter((item) => item.state === "pending");
        if (pendingCreatedLabels.length) active.pendingLabelsBySymbol.set(row.symbol, [...(active.pendingLabelsBySymbol.get(row.symbol) ?? []), ...pendingCreatedLabels]);
      }
    }
    active.run = { ...active.run, sampleCount: active.run.sampleCount + sampled.filter((item) => item.row != null).length, updatedAt: now, leaseUntil: leaseUntil(now, active.run.samplingIntervalMs) };
    saveShadowRun(active.run);
    if (active.newSnapshots.length >= 5 || now - active.lastFlushAt >= 5_000) flush(active);
    if (active.run.sampleCount >= active.run.maxSamples) {
      const pendingRemaining = [...active.pendingBySymbol.values(), ...active.pendingLabelsBySymbol.values()].some((items) => items.length > 0);
      if (!pendingRemaining) {
        releaseActive("completed", "bounded_collection_and_all_horizons_resolved");
        return;
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "shadow_collector_failed";
    if (/ARENA_SHADOW_(STORAGE_BUDGET_REACHED|GLOBAL_STORAGE_BUDGET_REACHED|MINIMUM_FREE_SPACE_REACHED|PENDING_EVALUATION_LIMIT_REACHED)|SQLITE_FULL/.test(message)) {
      pauseForStorageLimit(active, error);
    } else releaseActive("failed", message);
    return;
  } finally {
    if (activeCollector === active) active.timerRunning = false;
  }
  schedule(active);
}

export async function startShadowResearchCollector(input: unknown): Promise<Record<string, unknown>> {
  if (activeCollector) throw new Error("이미 이 런타임에서 shadow 수집기가 실행 중입니다.");
  const config = validateConfig(input);
  const capacity = shadowResearchStoreCapacity();
  if (capacity.availableBytes != null && capacity.availableBytes < config.minimumFreeBytes) throw new Error("ARENA_SHADOW_MINIMUM_FREE_SPACE_REACHED");
  if (capacity.storageBytes >= capacity.maxStorageBytes) throw new Error("ARENA_SHADOW_GLOBAL_STORAGE_BUDGET_REACHED");
  const latest = listShadowRuns().at(-1);
  if (latest?.state === "running" && (latest.leaseUntil ?? 0) > Date.now()) throw new Error("다른 런타임 인스턴스가 shadow 수집기 lease를 보유 중입니다.");
  if (latest?.state === "running") saveShadowRun({ ...latest, state: "interrupted", ownerId: null, leaseUntil: null, updatedAt: Date.now(), statusReason: "expired_lease_before_new_opt_in_run" });
  const dFit = fitRegularizedLogisticCandidateD(readShadowTrainingLabels());
  const run = makeRun(config, undefined, dFit.status === "TRAINED_FOR_SHADOW_ONLY" ? dFit.model : null);
  if (!claimShadowRun(run)) throw new Error("다른 런타임 인스턴스가 shadow 수집을 시작했습니다.");
  const releaseFeed = retainResearchMarketFeed(run.symbols);
  const active: ActiveCollector = {
    run,
    releaseFeed,
    timer: null,
    ownerId: run.ownerId!,
    pendingBySymbol: new Map(),
    pendingLabelsBySymbol: new Map(),
    newSnapshots: [],
    newOutcomes: [],
    newLabels: [],
    updatedOutcomes: new Map(),
    updatedLabels: new Map(),
    lastFlushAt: Date.now(),
    timerRunning: false,
  };
  activeCollector = active;
  // Reuse the shared sockets and existing public bootstrap, never a duplicate client.
  void readArenaLiveMarkets(run.symbols, { claimProduction: false }).catch(() => undefined);
  schedule(active);
  return activeStatus(active);
}

export function resumeShadowResearchCollector(runId: string, storageLimits: { storageBudgetBytes?: number; minimumFreeBytes?: number } = {}): Record<string, unknown> {
  if (activeCollector) throw new Error("이미 이 런타임에서 shadow 수집기가 실행 중입니다.");
  const prior = getShadowRun(runId);
  const expiredLease = prior?.state === "running" && (prior.leaseUntil ?? 0) <= Date.now();
  if (!prior || (!expiredLease && !["interrupted", "paused"].includes(prior.state))) throw new Error("재개 가능한 중단 또는 용량 일시정지 run이 없습니다.");
  if (Date.now() - prior.startedAt >= MAX_RUN_MS + MAX_OUTCOME_GRACE_MS) throw new Error("수집 최대 실행 시간이 지나 재개할 수 없습니다.");
  const recoveredCount = countShadowSnapshots(prior.id);
  if (recoveredCount >= prior.maxSamples) throw new Error("저장된 표본 한도에 도달하여 재개할 수 없습니다.");
  const now = Date.now();
  const storageBudgetBytes = storageLimits.storageBudgetBytes ?? prior.storageBudgetBytes ?? shadowResearchStoreLimits.DEFAULT_RUN_STORAGE_BUDGET_BYTES;
  const minimumFreeBytes = storageLimits.minimumFreeBytes ?? prior.minimumFreeBytes ?? shadowResearchStoreLimits.DEFAULT_MINIMUM_FREE_BYTES;
  if (!Number.isSafeInteger(storageBudgetBytes) || storageBudgetBytes < 1_048_576 || storageBudgetBytes > shadowResearchStoreLimits.MAX_STATE_BYTES) throw new Error("수집별 저장 예산이 허용 범위를 벗어났습니다.");
  if (!Number.isSafeInteger(minimumFreeBytes) || minimumFreeBytes < 1_048_576 || minimumFreeBytes > 100 * 1024 * 1024 * 1024) throw new Error("최소 여유 공간 설정이 허용 범위를 벗어났습니다.");
  const run: ShadowCollectorRun = { ...prior, schemaVersion: 2, storageBudgetBytes, minimumFreeBytes, state: "running", sampleCount: recoveredCount, ownerId: randomUUID(), leaseUntil: leaseUntil(now, prior.samplingIntervalMs), updatedAt: now, stoppedAt: null, statusReason: null };
  if (!claimShadowRun(run)) throw new Error("다른 런타임 인스턴스가 shadow 수집을 보유 중입니다.");
  const active: ActiveCollector = {
    run,
    releaseFeed: retainResearchMarketFeed(run.symbols),
    timer: null,
    ownerId: run.ownerId!,
    pendingBySymbol: new Map(),
    pendingLabelsBySymbol: new Map(),
    newSnapshots: [],
    newOutcomes: [],
    newLabels: [],
    updatedOutcomes: new Map(),
    updatedLabels: new Map(),
    lastFlushAt: Date.now(),
    timerRunning: false,
  };
  for (const item of readPendingShadowOutcomes(run.id)) active.pendingBySymbol.set(item.symbol, [...(active.pendingBySymbol.get(item.symbol) ?? []), item]);
  for (const item of readPendingShadowLabels(run.id)) active.pendingLabelsBySymbol.set(item.symbol, [...(active.pendingLabelsBySymbol.get(item.symbol) ?? []), item]);
  activeCollector = active;
  void readArenaLiveMarkets(run.symbols, { claimProduction: false }).catch(() => undefined);
  schedule(active);
  return activeStatus(active);
}

export function stopShadowResearchCollector(): Record<string, unknown> {
  if (!activeCollector) throw new Error("현재 런타임에서 실행 중인 shadow 수집기가 없습니다.");
  const runId = activeCollector.run.id;
  releaseActive("stopped", "explicitly_stopped_by_authorized_operator");
  return { active: false, runId, storageBytes: shadowResearchStoreByteCount() };
}

export function shadowResearchCollectorStatus(): Record<string, unknown> {
  if (activeCollector) return activeStatus(activeCollector);
  const capacity = shadowResearchStoreCapacity();
  const run = listShadowRuns().at(-1) ?? null;
  if (run?.state === "running" && (run.leaseUntil ?? 0) <= Date.now()) {
    const interrupted = { ...run, state: "interrupted" as const, ownerId: null, leaseUntil: null, updatedAt: Date.now(), statusReason: "process_or_lease_interrupted_resume_is_explicit" };
    return { active: false, run: interrupted, pendingOutcomes: readPendingShadowOutcomes(run.id).length, storage: capacity, storageBytes: shadowResearchStoreByteCount(), legacyImportAvailable: legacyShadowJsonAvailable() };
  }
  const ownedByOtherRuntime = run?.state === "running" && (run.leaseUntil ?? 0) > Date.now();
  return { active: !!ownedByOtherRuntime, ownedByOtherRuntime, run, pendingOutcomes: run ? readPendingShadowOutcomes(run.id).length : 0, storage: capacity, storageBytes: shadowResearchStoreByteCount(), legacyImportAvailable: legacyShadowJsonAvailable() };
}
