/**
 * Complete single-candidate evaluation orchestration (Phase 4).
 * Order: base → pass → score → cost stress → jitter. No persistence.
 */

import type { OhlcvCandle } from "../data/ohlcvTypes";
import {
  StrategySearchAdapterError,
  evaluateCandidateAcrossWindows,
} from "./backtestAdapter";
import {
  evaluateCostStress,
  validateCostStressScenarios,
} from "./costStress";
import {
  StrategySearchEvaluationPolicyError,
  assertHasRequiredEvaluationWindows,
  calculateCandidateScore,
  evaluateCandidatePass,
  validatePassPolicy,
  validateScoreWeights,
} from "./evaluationPolicy";
import {
  StrategySearchJitterError,
  evaluateCandidateJitter,
  validateJitterConfig,
} from "./jitterEvaluator";
import type {
  StrategySearchBacktestCostConfig,
  StrategySearchCandidate,
  StrategySearchCompleteCandidateEvaluation,
  StrategySearchCostStressScenario,
  StrategySearchEvaluationWindowPlan,
  StrategySearchJitterConfig,
  StrategySearchPassPolicy,
  StrategySearchScoreWeights,
} from "./types";
import type { StrategySearchRankingObjective } from "./rankingObjective";
import type { EventSequenceCostModel } from "../strategy/eventSequenceCostModel";
import {
  isEvaluationCancelledError,
  isEvaluationPausedError,
  throwIfEvaluationInterrupted,
  type StrategySearchShouldCancel,
} from "./evaluationCancellation";
import type { StrategySearchEvaluationControl } from "./searchEvaluationControl";

export class StrategySearchCompleteEvaluationError extends Error {
  readonly code:
    | "COMPLETE_EVALUATION_FAILED"
    | "PROTECTED_HASH_COLLISION"
    | "INVALID_PASS_POLICY"
    | "INVALID_SCORE_WEIGHTS"
    | "INVALID_STRESS_SCENARIO"
    | "INVALID_JITTER_CONFIG";
  readonly candidateId: string | null;
  readonly cause: unknown;

  constructor(
    code: StrategySearchCompleteEvaluationError["code"],
    message: string,
    context?: { candidateId?: string | null; cause?: unknown },
  ) {
    super(message);
    this.name = "StrategySearchCompleteEvaluationError";
    this.code = code;
    this.candidateId = context?.candidateId ?? null;
    this.cause = context?.cause;
  }
}

export interface EvaluateCompleteCandidateInput {
  onResearchOperation?: (operation: import("./researchOperations").ResearchOperation) => void;
  candidate: StrategySearchCandidate;
  symbols: string[];
  timeframe: string;
  windows: readonly StrategySearchEvaluationWindowPlan[];
  balance: number;
  baseCostConfig: StrategySearchBacktestCostConfig;
  passPolicy: StrategySearchPassPolicy;
  scoreWeights: StrategySearchScoreWeights;
  rankingObjective?: StrategySearchRankingObjective;
  costStressScenarios: StrategySearchCostStressScenario[];
  jitterConfig: StrategySearchJitterConfig;
  preloadedCandlesByKey?: Record<string, OhlcvCandle[]>;
  preloadedRegimeContextCandlesByKey?: Record<string, OhlcvCandle[]>;
  regimeContextEvidenceByKey?: Record<
    string,
    import("./jobDataEvidence").JobDataRegimeContextEvidence
  >;
  eventSequenceCostModel?: EventSequenceCostModel | null;
  shouldCancel?: StrategySearchShouldCancel;
  shouldPause?: StrategySearchShouldCancel;
  evaluationControl?: StrategySearchEvaluationControl;
}

function assertCandidateIdentity(candidate: StrategySearchCandidate): void {
  if (!candidate || typeof candidate !== "object") {
    throw new StrategySearchCompleteEvaluationError(
      "COMPLETE_EVALUATION_FAILED",
      "candidate must be an object",
    );
  }
}

/**
 * Deterministic complete evaluation gate order:
 * 1) validate candidate and inputs
 * 2) base multi-window backtest
 * 3) verify at least one required window exists
 * 4) base PASS
 * 5) base score
 * 6) cost stress scenarios
 * 7) jitter (when enabled)
 * 8) final decision
 *
 * Zero required windows → INVALID_PASS_POLICY before score/stress/jitter.
 * finalPassed = basePass && costStressPassed && (jitter disabled || jitterPassed)
 * Date.now is used only for operational timestamps / durationMs.
 */
export async function evaluateCompleteCandidate(
  input: EvaluateCompleteCandidateInput,
): Promise<StrategySearchCompleteCandidateEvaluation> {
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();

  try {
    // 1. Validate
    assertCandidateIdentity(input.candidate);
    validatePassPolicy(input.passPolicy);
    validateScoreWeights(input.scoreWeights);
    validateCostStressScenarios(input.costStressScenarios);
    validateJitterConfig(input.jitterConfig);
    await throwIfEvaluationInterrupted(
      input.shouldCancel,
      input.shouldPause,
    );

    // 2. Base evaluation
    input.onResearchOperation?.("backtesting");
    const baseEvaluation = await evaluateCandidateAcrossWindows({
      candidate: input.candidate,
      symbols: input.symbols,
      timeframe: input.timeframe,
      windows: input.windows,
      balance: input.balance,
      costConfig: input.baseCostConfig,
      preloadedCandlesByKey: input.preloadedCandlesByKey,
      preloadedRegimeContextCandlesByKey: input.preloadedRegimeContextCandlesByKey,
      regimeContextEvidenceByKey: input.regimeContextEvidenceByKey,
      eventSequenceCostModel: input.eventSequenceCostModel,
      captureMarketRegimeEvidence: true,
      shouldCancel: input.shouldCancel,
      shouldPause: input.shouldPause,
      evaluationControl: input.evaluationControl,
    });

    // 3. Required-window gate (short-circuits score / stress / jitter)
    assertHasRequiredEvaluationWindows(baseEvaluation);

    // 4. Base PASS
    input.onResearchOperation?.("checking_financial_conditions");
    const basePass = evaluateCandidatePass({
      evaluation: baseEvaluation,
      policy: input.passPolicy,
    });

    // 5. Base score
    const baseScore = calculateCandidateScore({
      evaluation: baseEvaluation,
      weights: input.scoreWeights,
    });

    await throwIfEvaluationInterrupted(
      input.shouldCancel,
      input.shouldPause,
    );

    // 6. Cost stress
    if (input.costStressScenarios.length > 0) input.onResearchOperation?.("checking_costs");
    const costStressResults = await evaluateCostStress({
      candidate: input.candidate,
      symbols: input.symbols,
      timeframe: input.timeframe,
      windows: input.windows,
      balance: input.balance,
      baseCostConfig: input.baseCostConfig,
      scenarios: input.costStressScenarios,
      passPolicy: input.passPolicy,
      scoreWeights: input.scoreWeights,
      preloadedCandlesByKey: input.preloadedCandlesByKey,
      eventSequenceCostModel: input.eventSequenceCostModel,
      shouldCancel: input.shouldCancel,
      shouldPause: input.shouldPause,
      evaluationControl: input.evaluationControl,
    });

    const costStressPassed = costStressResults.every(
      (r) => !r.scenario.requiredForPass || r.passed,
    );

    await throwIfEvaluationInterrupted(
      input.shouldCancel,
      input.shouldPause,
    );

    // 7. Jitter (optional)
    if (input.jitterConfig.enabled) input.onResearchOperation?.("checking_robustness");
    const jitterResult = await evaluateCandidateJitter({
      parentCandidate: input.candidate,
      baseEvaluation,
      baseScore,
      symbols: input.symbols,
      timeframe: input.timeframe,
      windows: input.windows,
      balance: input.balance,
      baseCostConfig: input.baseCostConfig,
      passPolicy: input.passPolicy,
      scoreWeights: input.scoreWeights,
      rankingObjective: input.rankingObjective,
      config: input.jitterConfig,
      preloadedCandlesByKey: input.preloadedCandlesByKey,
      eventSequenceCostModel: input.eventSequenceCostModel,
      shouldCancel: input.shouldCancel,
      shouldPause: input.shouldPause,
      evaluationControl: input.evaluationControl,
    });

    // 8. Final decision
    const finalPassed =
      basePass.passed &&
      costStressPassed &&
      (!jitterResult.enabled || jitterResult.jitterPassed);

    const completedAtMs = Date.now();
    return {
      candidateId: input.candidate.candidateId,
      paramsHash: input.candidate.paramsHash,
      baseEvaluation,
      basePass,
      baseScore,
      costStressResults,
      costStressPassed,
      jitterResult,
      finalPassed,
      startedAt,
      completedAt: new Date(completedAtMs).toISOString(),
      durationMs: completedAtMs - startedAtMs,
    };
  } catch (err) {
    if (isEvaluationCancelledError(err)) throw err;
    if (isEvaluationPausedError(err)) throw err;
    if (err instanceof StrategySearchCompleteEvaluationError) throw err;
    if (err instanceof StrategySearchAdapterError) throw err;
    if (err instanceof StrategySearchEvaluationPolicyError) throw err;
    if (err instanceof StrategySearchJitterError) throw err;

    throw new StrategySearchCompleteEvaluationError(
      "COMPLETE_EVALUATION_FAILED",
      err instanceof Error ? err.message : "complete evaluation failed",
      {
        candidateId: input.candidate?.candidateId ?? null,
        cause: err,
      },
    );
  }
}
