/**
 * Combinatorially symmetric cross-validation over an explicitly supplied
 * candidate × chronological-partition matrix of net returns.
 *
 * This module deliberately does not load Search trials or choose/aggregate
 * symbols. Callers must provide aligned partitions with a documented portfolio
 * construction. The statistic is PBO for compounded net return, not Sharpe PBO.
 */

export interface CscvInput {
  candidateIds: readonly string[];
  /** Chronological, non-overlapping inclusive open-time ranges, oldest first. */
  partitions: readonly {
    id: string;
    fromOpenTime: number;
    toOpenTime: number;
  }[];
  /** Decimal net returns, indexed [candidate][partition]. */
  netReturns: readonly (readonly number[])[];
}

export interface CscvResult {
  available: true;
  method: "cscv_compounded_net_return_v2";
  candidateCount: number;
  partitionCount: number;
  splitCount: number;
  /** Expected number of below-median selected-winner outcomes across splits. */
  belowMedianSplitWeight: number;
  pbo: number;
}

export interface CscvUnavailable {
  available: false;
  reason:
    | "insufficient_candidates"
    | "insufficient_partitions"
    | "split_budget_exceeded"
    | "evaluation_budget_exceeded"
    | "invalid_identity"
  | "invalid_partitions"
    | "misaligned_matrix"
    | "invalid_return"
    | "job_not_completed"
    | "unsupported_search_protocol"
    | "multi_symbol_job"
    | "missing_data_evidence"
    | "unverified_data_coverage"
    | "incomplete_trial_evidence";
}

export type CscvEvaluation = CscvResult | CscvUnavailable;

function unavailable(reason: CscvUnavailable["reason"]): CscvUnavailable {
  return { available: false, reason };
}

function combinationsOfHalf(size: number): number[][] {
  const target = size / 2;
  const result: number[][] = [];
  const current: number[] = [];

  function visit(next: number): void {
    if (current.length === target) {
      result.push([...current]);
      return;
    }
    const remaining = target - current.length;
    for (let index = next; index <= size - remaining; index += 1) {
      current.push(index);
      visit(index + 1);
      current.pop();
    }
  }

  visit(0);
  return result;
}

function compoundedReturn(
  candidateReturns: readonly number[],
  partitions: readonly number[],
): number {
  let growth = 1;
  for (const partition of partitions) {
    growth *= 1 + (candidateReturns[partition] as number);
  }
  return growth - 1;
}

function belowMedianWinnerProbability(
  inSampleWinners: readonly number[],
  outOfSampleReturns: readonly number[],
): number {
  const ranked = outOfSampleReturns
    .map((value, index) => ({ value, index }))
    .sort((left, right) => left.value - right.value);
  const percentiles = new Array<number>(outOfSampleReturns.length);
  for (let start = 0; start < ranked.length;) {
    let end = start + 1;
    while (end < ranked.length && ranked[end]?.value === ranked[start]?.value) {
      end += 1;
    }
    const averageRank = (start + 1 + end) / 2;
    const percentile = averageRank / (outOfSampleReturns.length + 1);
    for (let cursor = start; cursor < end; cursor += 1) {
      percentiles[ranked[cursor]!.index] = percentile;
    }
    start = end;
  }
  // Treat equally optimal in-sample candidates as an equally likely selected
  // winner, then compute the probability that the selected winner's OOS rank
  // is below the median. Averaging ranks first and thresholding that average
  // is not the same probability when tied winners straddle the median.
  return inSampleWinners.reduce(
    (belowMedian, candidate) =>
      belowMedian + ((percentiles[candidate] as number) < 0.5 ? 1 : 0),
    0,
  ) / inSampleWinners.length;
}

function splitCount(size: number): number {
  const choose = Math.floor(size / 2);
  let count = 1;
  for (let index = 1; index <= choose; index += 1) {
    count = (count * (size - choose + index)) / index;
  }
  return Math.round(count);
}

/**
 * Evaluate CSCV only when every candidate has a finite return for every
 * partition. Uses all directed half/half splits (IS and OOS roles are distinct).
 */
export function evaluateCscv(input: CscvInput): CscvEvaluation {
  const { candidateIds, partitions, netReturns } = input;
  if (candidateIds.length < 2) return unavailable("insufficient_candidates");
  if (partitions.length < 4 || partitions.length % 2 !== 0) {
    return unavailable("insufficient_partitions");
  }
  // C(18, 9) is 48,620 directed splits; larger inputs exceed this utility's
  // bounded synchronous budget and should be partitioned upstream explicitly.
  if (partitions.length > 18) return unavailable("split_budget_exceeded");
  if (
    candidateIds.some((id) => !id.trim()) ||
    new Set(candidateIds).size !== candidateIds.length ||
    partitions.some((partition) => !partition.id.trim()) ||
    new Set(partitions.map((partition) => partition.id)).size !== partitions.length
  ) {
    return unavailable("invalid_identity");
  }
  if (
    partitions.some(
      (partition, index) =>
        !Number.isSafeInteger(partition.fromOpenTime) ||
        !Number.isSafeInteger(partition.toOpenTime) ||
        partition.fromOpenTime >= partition.toOpenTime ||
        (index > 0 &&
          (partitions[index - 1] as (typeof partitions)[number]).toOpenTime >=
            partition.fromOpenTime),
    )
  ) {
    return unavailable("invalid_partitions");
  }
  if (
    netReturns.length !== candidateIds.length ||
    netReturns.some((row) => row.length !== partitions.length)
  ) {
    return unavailable("misaligned_matrix");
  }
  if (
    netReturns.some((row) =>
      row.some((value) => !Number.isFinite(value) || value < -1),
    )
  ) {
    return unavailable("invalid_return");
  }

  const expectedSplitCount = splitCount(partitions.length);
  const boundedSortWork =
    expectedSplitCount * candidateIds.length * Math.ceil(Math.log2(candidateIds.length + 1));
  if (boundedSortWork > 5_000_000) {
    return unavailable("evaluation_budget_exceeded");
  }

  const inSampleSplits = combinationsOfHalf(partitions.length);
  let belowMedianSplitWeight = 0;

  for (const inSamplePartitions of inSampleSplits) {
    const inSampleSet = new Set(inSamplePartitions);
    const outSamplePartitions = partitions
      .map((_, index) => index)
      .filter((index) => !inSampleSet.has(index));
    const inSampleReturns = netReturns.map((row) =>
      compoundedReturn(row, inSamplePartitions),
    );
    const bestInSample = inSampleReturns.reduce(
      (best, value) => Math.max(best, value),
      Number.NEGATIVE_INFINITY,
    );
    const inSampleWinners = inSampleReturns
      .map((value, index) => (value === bestInSample ? index : -1))
      .filter((index) => index >= 0);
    const outSampleReturns = netReturns.map((row) =>
      compoundedReturn(row, outSamplePartitions),
    );
    if (
      inSampleReturns.some((value) => !Number.isFinite(value)) ||
      outSampleReturns.some((value) => !Number.isFinite(value))
    ) {
      return unavailable("invalid_return");
    }
    // Each directed split contributes the probability that a uniformly
    // tie-selected IS winner ranks below the OOS median.
    belowMedianSplitWeight += belowMedianWinnerProbability(inSampleWinners, outSampleReturns);
  }

  return {
    available: true,
    method: "cscv_compounded_net_return_v2",
    candidateCount: candidateIds.length,
    partitionCount: partitions.length,
    splitCount: inSampleSplits.length,
    belowMedianSplitWeight,
    pbo: belowMedianSplitWeight / inSampleSplits.length,
  };
}
