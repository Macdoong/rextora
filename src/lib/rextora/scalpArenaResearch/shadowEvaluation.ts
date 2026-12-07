import type { ShadowOutcomeRecord, ShadowResearchSnapshotRow } from "./shadowResearchStore";

export const SHADOW_ACCEPTANCE_GATE = Object.freeze({
  minTrainResolved: 2_000,
  minValidationResolved: 500,
  minUntouchedTestResolved: 500,
  minIndependentTestBlocks: 100,
  minIndependentTestPerDirection: 25,
  maxUnresolvedRate: 0.05,
  minAccuracyWilsonLowerBound: 0.5,
  minMeanNetReturn: 0,
  purgeEmbargoSeconds: 120,
  plannedFamilyComparisons: 100,
});

const FAMILY_WISE_WILSON_Z = 3.2905; // one-sided 95% Bonferroni bound for 100 predeclared comparisons

export type ShadowEvaluationGroup = {
  candidateId: ShadowOutcomeRecord["candidateId"];
  symbol: string;
  horizonSeconds: ShadowOutcomeRecord["horizonSeconds"];
  eligibleSnapshots: number;
  signalCount: number;
  resolvedCount: number;
  unresolvedCount: number;
  abstentionCount: number;
  longSignals: number;
  shortSignals: number;
  directionalAccuracy: number | null;
  untouchedTestDirectionalAccuracy: number | null;
  independentTestBlockCount: number;
  independentTestDirectionalAccuracy: number | null;
  independentTestMeanNetReturn: number | null;
  precisionLong: number | null;
  precisionShort: number | null;
  falseSignalRate: number | null;
  signalCoverage: number | null;
  meanNetReturn: number | null;
  medianNetReturn: number | null;
  untouchedTestMeanNetReturn: number | null;
  costAdjustedExpectancy: number | null;
  accuracyWilson95: { low: number; high: number } | null;
  familyWiseAdjustedAccuracyLowerBound: number | null;
  costSensitivity: Array<{ costMultiplier: number; independentTestMeanNetReturn: number | null }>;
  volatilityRegimes: {
    method: "training_tertiles_realized_volatility_60s";
    trainingCuts: { lowToMiddle: number; middleToHigh: number };
    independentTest: Array<{ regime: "low" | "middle" | "high"; count: number; meanNetReturn: number | null }>;
    missingFeatureCount: number;
  } | null;
  partitions: { train: number; validation: number; untouchedTest: number; purgedEmbargoed: number };
  gate: "INSUFFICIENT_EVIDENCE" | "NOT_ACCEPTED" | "PREDECLARED_GATE_MET";
  gateFailures: string[];
};

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function wilson95(successes: number, count: number, z = 1.959963984540054): { low: number; high: number } | null {
  if (!count) return null;
  const p = successes / count;
  const denominator = 1 + z * z / count;
  const center = (p + z * z / (2 * count)) / denominator;
  const half = z * Math.sqrt((p * (1 - p) + z * z / (4 * count)) / count) / denominator;
  return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

function nonOverlappingOutcomes(rows: ShadowOutcomeRecord[], horizonSeconds: number): ShadowOutcomeRecord[] {
  const spacing = horizonSeconds * 1_000;
  const ordered = [...rows].sort((a, b) => a.entryAt - b.entryAt || a.targetAt - b.targetAt);
  const selected: ShadowOutcomeRecord[] = [];
  let lastEntryAt = Number.NEGATIVE_INFINITY;
  for (const row of ordered) {
    if (row.entryAt - lastEntryAt < spacing) continue;
    selected.push(row);
    lastEntryAt = row.entryAt;
  }
  return selected;
}

function volatilityRegimeBreakdown(
  training: ShadowOutcomeRecord[],
  untouchedTest: ShadowOutcomeRecord[],
  snapshotsById: Map<string, ShadowResearchSnapshotRow>,
): ShadowEvaluationGroup["volatilityRegimes"] {
  const volatilityFor = (row: ShadowOutcomeRecord): number | null => {
    const snapshot = snapshotsById.get(row.snapshotId)?.snapshot;
    const value = snapshot?.features.realizedVolatility60s;
    return value != null && Number.isFinite(value) && snapshot?.integrity.tradeFlow === "complete" ? value : null;
  };
  const trainingValues = training.map(volatilityFor).filter((value): value is number => value != null).sort((a, b) => a - b);
  if (trainingValues.length < 3) return null;
  const lowToMiddle = trainingValues[Math.floor((trainingValues.length - 1) / 3)]!;
  const middleToHigh = trainingValues[Math.floor(((trainingValues.length - 1) * 2) / 3)]!;
  const bins = new Map<"low" | "middle" | "high", ShadowOutcomeRecord[]>([["low", []], ["middle", []], ["high", []]]);
  let missingFeatureCount = 0;
  for (const row of untouchedTest) {
    const value = volatilityFor(row);
    if (value == null) { missingFeatureCount += 1; continue; }
    const regime = value <= lowToMiddle ? "low" : value <= middleToHigh ? "middle" : "high";
    bins.get(regime)!.push(row);
  }
  return {
    method: "training_tertiles_realized_volatility_60s",
    trainingCuts: { lowToMiddle, middleToHigh },
    independentTest: (["low", "middle", "high"] as const).map((regime) => {
      const rows = nonOverlappingOutcomes(bins.get(regime)!, untouchedTest[0]?.horizonSeconds ?? 5);
      return { regime, count: rows.length, meanNetReturn: rows.length ? rows.reduce((sum, row) => sum + row.netReturn!, 0) / rows.length : null };
    }),
    missingFeatureCount,
  };
}

function partition(rows: ShadowOutcomeRecord[]): {
  counts: ShadowEvaluationGroup["partitions"];
  train: ShadowOutcomeRecord[];
  validation: ShadowOutcomeRecord[];
  untouchedTest: ShadowOutcomeRecord[];
} {
  const ordered = [...rows].sort((a, b) => a.entryAt - b.entryAt || a.targetAt - b.targetAt);
  const timestamps = [...new Set(ordered.map((row) => row.entryAt))];
  if (timestamps.length < 3) return {
    counts: { train: 0, validation: 0, untouchedTest: 0, purgedEmbargoed: ordered.length },
    train: [], validation: [], untouchedTest: [],
  };
  const boundaryOne = timestamps[Math.floor(timestamps.length * 0.6)]!;
  const boundaryTwo = timestamps[Math.floor(timestamps.length * 0.8)]!;
  const embargo = SHADOW_ACCEPTANCE_GATE.purgeEmbargoSeconds * 1_000;
  const train = ordered.filter((row) => row.entryAt < boundaryOne - embargo && row.targetAt < boundaryOne);
  const validation = ordered.filter((row) => row.entryAt >= boundaryOne + embargo
    && row.entryAt < boundaryTwo - embargo && row.targetAt < boundaryTwo);
  const untouchedTest = ordered.filter((row) => row.entryAt >= boundaryTwo + embargo);
  return {
    counts: { train: train.length, validation: validation.length, untouchedTest: untouchedTest.length,
      purgedEmbargoed: ordered.length - train.length - validation.length - untouchedTest.length },
    train, validation, untouchedTest,
  };
}

export function evaluateShadowResearch(input: { snapshots: ShadowResearchSnapshotRow[]; outcomes: ShadowOutcomeRecord[] }): ShadowEvaluationGroup[] {
  const snapshotsById = new Map(input.snapshots.map((row) => [row.id, row]));
  const groups = new Map<string, { candidateId: ShadowOutcomeRecord["candidateId"]; symbol: string; horizonSeconds: ShadowOutcomeRecord["horizonSeconds"]; signals: ShadowOutcomeRecord[]; eligible: number; abstain: number; long: number; short: number }>();
  for (const snapshot of input.snapshots) for (const candidate of snapshot.candidateScores) {
    if (candidate.status !== "scored") continue;
    const horizonList = [5, 15, 30, 60, 120] as const;
    for (const horizonSeconds of horizonList) {
      const key = `${candidate.candidateId}:${snapshot.symbol}:${horizonSeconds}`;
      const group = groups.get(key) ?? { candidateId: candidate.candidateId, symbol: snapshot.symbol, horizonSeconds, signals: [], eligible: 0, abstain: 0, long: 0, short: 0 };
      group.eligible += 1;
      if (candidate.direction === "wait") group.abstain += 1;
      else if (candidate.direction === "long") group.long += 1;
      else group.short += 1;
      groups.set(key, group);
    }
  }
  // The frozen judgment baseline is stored separately from experimental
  // candidateScores. Seed its actual eligibility/direction counts from the
  // immutable prediction captured with the snapshot so the projected shared
  // outcomes do not appear as results for a candidate with zero signals.
  for (const snapshot of input.snapshots) {
    const baseline = snapshot.legacyObservation;
    if (baseline.status !== "available" || baseline.score == null || !Number.isFinite(baseline.score)
      || (baseline.direction !== "long" && baseline.direction !== "short" && baseline.direction !== "wait")) continue;
    for (const horizonSeconds of [5, 15, 30, 60, 120] as const) {
      const key = `legacy-frozen:${snapshot.symbol}:${horizonSeconds}`;
      const group = groups.get(key) ?? { candidateId: "legacy-frozen" as const, symbol: snapshot.symbol, horizonSeconds, signals: [], eligible: 0, abstain: 0, long: 0, short: 0 };
      group.eligible += 1;
      if (baseline.direction === "wait") group.abstain += 1;
      else if (baseline.direction === "long") group.long += 1;
      else group.short += 1;
      groups.set(key, group);
    }
  }
  for (const outcome of input.outcomes) {
    const key = `${outcome.candidateId}:${outcome.symbol}:${outcome.horizonSeconds}`;
    const group = groups.get(key) ?? { candidateId: outcome.candidateId, symbol: outcome.symbol, horizonSeconds: outcome.horizonSeconds, signals: [], eligible: 0, abstain: 0, long: 0, short: 0 };
    group.signals.push(outcome);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => {
    const resolved = group.signals.filter((row) => row.state === "resolved" && row.grossReturn != null && row.netReturn != null);
    const correct = resolved.filter((row) => row.grossReturn! > 0).length;
    const longRows = resolved.filter((row) => row.direction === "long");
    const shortRows = resolved.filter((row) => row.direction === "short");
    const longCorrect = longRows.filter((row) => row.grossReturn! > 0).length;
    const shortCorrect = shortRows.filter((row) => row.grossReturn! > 0).length;
    const netReturns = resolved.map((row) => row.netReturn!);
    const accuracy = resolved.length ? correct / resolved.length : null;
    const meanNetReturn = netReturns.length ? netReturns.reduce((sum, value) => sum + value, 0) / netReturns.length : null;
    const split = partition(resolved);
    const testRows = split.untouchedTest.filter((row) => row.grossReturn != null && row.netReturn != null);
    const independentTestBlocks = nonOverlappingOutcomes(testRows, group.horizonSeconds);
    const independentCorrect = independentTestBlocks.filter((row) => row.grossReturn! > 0).length;
    const adjustedInterval = wilson95(independentCorrect, independentTestBlocks.length, FAMILY_WISE_WILSON_Z);
    const testCorrect = testRows.filter((row) => row.grossReturn! > 0).length;
    const testMeanNetReturn = testRows.length ? testRows.reduce((sum, row) => sum + row.netReturn!, 0) / testRows.length : null;
    const independentTestMeanNetReturn = independentTestBlocks.length
      ? independentTestBlocks.reduce((sum, row) => sum + row.netReturn!, 0) / independentTestBlocks.length : null;
    const costSensitivity = [1, 1.5, 2].map((costMultiplier) => ({
      costMultiplier,
      independentTestMeanNetReturn: independentTestBlocks.length && independentTestBlocks.every((row) => row.executionCostBps != null && row.fundingCostBps != null)
        ? independentTestBlocks.reduce((sum, row) => sum + row.grossReturn! - row.fundingCostBps! / 10_000 - row.executionCostBps! * costMultiplier / 10_000, 0) / independentTestBlocks.length
        : null,
    }));
    const regimes = volatilityRegimeBreakdown(split.train, testRows, snapshotsById);
    const unresolvedCount = group.signals.filter((row) => row.state !== "resolved").length;
    const unresolvedRate = group.signals.length ? unresolvedCount / group.signals.length : 1;
    const failures: string[] = [];
    if (split.counts.train < SHADOW_ACCEPTANCE_GATE.minTrainResolved) failures.push("학습 표본 수 부족");
    if (split.counts.validation < SHADOW_ACCEPTANCE_GATE.minValidationResolved) failures.push("검증 표본 수 부족");
    if (testRows.length < SHADOW_ACCEPTANCE_GATE.minUntouchedTestResolved) failures.push("미접촉 최종 시험 표본 수 부족");
    if (independentTestBlocks.length < SHADOW_ACCEPTANCE_GATE.minIndependentTestBlocks) failures.push("비중첩 미접촉 시험 블록 수 부족");
    if (independentTestBlocks.filter((row) => row.direction === "long").length < SHADOW_ACCEPTANCE_GATE.minIndependentTestPerDirection
      || independentTestBlocks.filter((row) => row.direction === "short").length < SHADOW_ACCEPTANCE_GATE.minIndependentTestPerDirection) failures.push("비중첩 최종 시험 방향별 표본 수 부족");
    if (unresolvedRate > SHADOW_ACCEPTANCE_GATE.maxUnresolvedRate) failures.push("미해결 결과 비율 초과");
    if ((adjustedInterval?.low ?? 0) <= SHADOW_ACCEPTANCE_GATE.minAccuracyWilsonLowerBound) failures.push("비중첩·다중비교 보정 정확도 하한 기준 미달");
    if ((independentTestMeanNetReturn ?? Number.NEGATIVE_INFINITY) <= SHADOW_ACCEPTANCE_GATE.minMeanNetReturn) failures.push("비중첩 미접촉 시험 비용 차감 기대수익 기준 미달");
    const enough = split.counts.train >= SHADOW_ACCEPTANCE_GATE.minTrainResolved && split.counts.validation >= SHADOW_ACCEPTANCE_GATE.minValidationResolved
      && testRows.length >= SHADOW_ACCEPTANCE_GATE.minUntouchedTestResolved && independentTestBlocks.length >= SHADOW_ACCEPTANCE_GATE.minIndependentTestBlocks;
    const gate: ShadowEvaluationGroup["gate"] = !enough ? "INSUFFICIENT_EVIDENCE" : failures.length ? "NOT_ACCEPTED" : "PREDECLARED_GATE_MET";
    return {
      candidateId: group.candidateId,
      symbol: group.symbol,
      horizonSeconds: group.horizonSeconds,
      eligibleSnapshots: group.eligible,
      signalCount: group.long + group.short,
      resolvedCount: resolved.length,
      unresolvedCount,
      abstentionCount: group.abstain,
      longSignals: group.long,
      shortSignals: group.short,
      directionalAccuracy: accuracy,
      untouchedTestDirectionalAccuracy: testRows.length ? testCorrect / testRows.length : null,
      independentTestBlockCount: independentTestBlocks.length,
      independentTestDirectionalAccuracy: independentTestBlocks.length ? independentCorrect / independentTestBlocks.length : null,
      independentTestMeanNetReturn,
      precisionLong: longRows.length ? longCorrect / longRows.length : null,
      precisionShort: shortRows.length ? shortCorrect / shortRows.length : null,
      falseSignalRate: resolved.length ? (resolved.length - correct) / resolved.length : null,
      signalCoverage: group.eligible ? (group.long + group.short) / group.eligible : null,
      meanNetReturn,
      medianNetReturn: median(netReturns),
      untouchedTestMeanNetReturn: testMeanNetReturn,
      costAdjustedExpectancy: independentTestMeanNetReturn,
      accuracyWilson95: wilson95(correct, resolved.length),
      familyWiseAdjustedAccuracyLowerBound: adjustedInterval?.low ?? null,
      costSensitivity,
      volatilityRegimes: regimes,
      partitions: split.counts,
      gate,
      gateFailures: failures,
    };
  }).sort((a, b) => a.candidateId.localeCompare(b.candidateId) || a.symbol.localeCompare(b.symbol) || a.horizonSeconds - b.horizonSeconds);
}
