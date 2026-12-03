import { describe, expect, it } from "vitest";
import { evaluateCscv } from "../src/lib/rextora/strategySearch/cscv";

describe("CSCV over aligned net-return partitions", () => {
  const partitions = [
    { id: "p1", fromOpenTime: 10, toOpenTime: 19 },
    { id: "p2", fromOpenTime: 20, toOpenTime: 29 },
    { id: "p3", fromOpenTime: 30, toOpenTime: 39 },
    { id: "p4", fromOpenTime: 40, toOpenTime: 49 },
  ];

  it("computes a deterministic PBO over all directed half/half splits", () => {
    const result = evaluateCscv({
      candidateIds: ["stable", "overfit"],
      partitions,
      netReturns: [
        [0.03, 0.02, 0.025, 0.02],
        [0.2, 0.18, -0.08, -0.1],
      ],
    });

    expect(result).toEqual({
      available: true,
      method: "cscv_compounded_net_return_v2",
      candidateCount: 2,
      partitionCount: 4,
      splitCount: 6,
      belowMedianSplitWeight: 2,
      pbo: 2 / 6,
    });
  });

  it("computes the below-median probability across equally likely tied in-sample winners", () => {
    const result = evaluateCscv({
      candidateIds: ["a", "b"],
      partitions,
      netReturns: [
        [0, 0, 0.5, 0],
        [0, 0, 0, 0],
      ],
    });

    expect(result).toMatchObject({
      available: true,
      method: "cscv_compounded_net_return_v2",
      splitCount: 6,
      belowMedianSplitWeight: 1.5,
      pbo: 0.25,
    });
  });

  it("returns unavailable instead of fabricating a statistic for too few partitions", () => {
    expect(
      evaluateCscv({
        candidateIds: ["a", "b"],
        partitions: partitions.slice(0, 2),
        netReturns: [[0.1, 0.1], [0.2, 0.2]],
      }),
    ).toEqual({ available: false, reason: "insufficient_partitions" });
  });

  it("bounds the number of combinatorial splits", () => {
    expect(
      evaluateCscv({
        candidateIds: ["a", "b"],
        partitions: Array.from({ length: 20 }, (_, index) => ({
          id: `p${index}`,
          fromOpenTime: index * 10 + 1,
          toOpenTime: index * 10 + 9,
        })),
        netReturns: [Array(20).fill(0.01), Array(20).fill(0.02)],
      }),
    ).toEqual({ available: false, reason: "split_budget_exceeded" });
  });

  it("bounds candidate-by-split ranking work before allocating combinations", () => {
    const widePartitions = Array.from({ length: 18 }, (_, index) => ({
      id: `p${index}`,
      fromOpenTime: index * 10 + 1,
      toOpenTime: index * 10 + 9,
    }));
    const candidateIds = Array.from({ length: 100 }, (_, index) => `c${index}`);
    expect(
      evaluateCscv({
        candidateIds,
        partitions: widePartitions,
        netReturns: candidateIds.map(() => Array(18).fill(0.01)),
      }),
    ).toEqual({ available: false, reason: "evaluation_budget_exceeded" });
  });

  it("rejects missing candidate/partition evidence and invalid returns", () => {
    expect(
      evaluateCscv({
        candidateIds: ["a", "b"],
        partitions,
        netReturns: [[0.1, 0.1, 0.1, 0.1], [0.2, 0.2, 0.2]],
      }),
    ).toEqual({ available: false, reason: "misaligned_matrix" });
    expect(
      evaluateCscv({
        candidateIds: ["a", "b"],
        partitions,
        netReturns: [[0.1, 0.1, 0.1, 0.1], [0.2, Number.NaN, 0.2, 0.2]],
      }),
    ).toEqual({ available: false, reason: "invalid_return" });
  });

  it("uses average ranks for equal out-of-sample returns", () => {
    const result = evaluateCscv({
      candidateIds: ["a", "b"],
      partitions,
      netReturns: [
        [0.1, 0.1, 0.1, 0.1],
        [0.1, 0.1, 0.1, 0.1],
      ],
    });
    expect(result).toMatchObject({ available: true, pbo: 0, splitCount: 6 });
  });

  it("refuses overlapping, out-of-order, or invalid-date partitions", () => {
    const invalidSets = [
      [partitions[0], { ...partitions[1], fromOpenTime: 19 }, ...partitions.slice(2)],
      [partitions[1], partitions[0], ...partitions.slice(2)],
      [partitions[0], { ...partitions[1], fromOpenTime: 29, toOpenTime: 29 }, ...partitions.slice(2)],
    ];
    for (const invalid of invalidSets) {
      expect(
        evaluateCscv({
          candidateIds: ["a", "b"],
          partitions: invalid,
          netReturns: [[0.01, 0.02, 0.03, 0.04], [0.04, 0.03, 0.02, 0.01]],
        }),
      ).toEqual({ available: false, reason: "invalid_partitions" });
    }
  });
});
