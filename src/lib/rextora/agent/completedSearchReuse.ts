import type {
  StrategySearchCreateJobBody,
  StrategySearchOperatorPlan,
} from "@/components/rextora/strategySearch/types";
import { validateCreateSearchJobBody } from "../strategySearch/jobApiValidation";
import {
  getSearchJob,
  type StrategySearchStoreOptions,
} from "../strategySearch/jobStore";
import { getSearchPlan } from "../strategySearch/searchPlan";
import { getJobExecutionProfile } from "../strategySearch/jobExecutionProfile";

/**
 * Reconstruct a same-settings follow-up only from a completed job owned by
 * the authenticated user. Every executable value comes from persisted job,
 * plan, or execution-profile records; results are never used as configuration.
 * Legacy/incomplete records deliberately return null rather than defaulting.
 */
export function getReusableCompletedSearch(input: {
  jobId: string | null | undefined;
  ownerUserId: string;
  store?: StrategySearchStoreOptions;
}): { body: StrategySearchCreateJobBody; objectiveKo: string } | null {
  if (!input.jobId || !input.ownerUserId) return null;
  const job = getSearchJob(input.jobId, input.store);
  if (
    !job ||
    job.status !== "completed" ||
    job.ownerUserId !== input.ownerUserId
  ) return null;

  const plan = getSearchPlan(job.id, input.store);
  const profile = getJobExecutionProfile(job.id, input.store);
  const objectiveKo = plan?.researchObjectiveKo?.trim();
  if (
    !plan ||
    !profile ||
    !objectiveKo ||
    profile.dataRef.source !== "binance_historical" ||
    !job.config.symbols.length ||
    !job.config.evaluationWindows.length ||
    !plan.spaces.length ||
    (plan.patternSelectionMode !== "automatic" && plan.patternSelectionMode !== "manual")
  ) return null;

  const reservation = profile.heldOutValidationReservation;
  const validationWindows = reservation?.windows?.length
    ? reservation.windows
    : reservation
      ? [reservation.window]
      : [];
  const body: StrategySearchCreateJobBody = {
    searchVersion: job.config.searchVersion,
    strategyTemplateId: job.config.strategyTemplateId,
    symbols: [...job.config.symbols],
    timeframe: job.config.timeframe,
    dataVersion: job.config.dataVersion,
    seed: job.config.seed,
    generatorType: job.config.generatorType,
    maxIterations: job.config.maxIterations,
    parameterRanges: job.config.parameterRanges.map((range) => ({ ...range })),
    evaluationWindows: job.config.evaluationWindows.map((window) => ({ ...window })),
    ...(validationWindows.length > 1
      ? {
          heldOutValidationWindows: validationWindows.map(({ fromOpenTime, toOpenTime }) => ({ fromOpenTime, toOpenTime })),
        }
      : validationWindows.length === 1
        ? {
            heldOutValidationWindow: {
              fromOpenTime: validationWindows[0]!.fromOpenTime,
              toOpenTime: validationWindows[0]!.toOpenTime,
            },
          }
        : {}),
    balance: profile.balance,
    baseCostConfig: { ...profile.baseCostConfig },
    passPolicy: { thresholds: { ...profile.passPolicy.thresholds } },
    scoreWeights: { ...profile.scoreWeights },
    costStressScenarios: profile.costStressScenarios.map((scenario) => ({ ...scenario })),
    jitterConfig: {
      ...profile.jitterConfig,
      parameterRanges: profile.jitterConfig.parameterRanges.map((range) => ({ ...range })),
    },
    dataRef: {
      source: "binance_historical",
      availableFrom: profile.dataRef.availableFrom,
      availableTo: profile.dataRef.availableTo,
    },
    operatorPlan: {
      depthProfile: plan.depthProfile,
      qualificationProfile: plan.qualificationProfile,
      qualifiedTarget: plan.qualifiedTarget,
      stopWhenQualifiedTarget: plan.stopWhenQualifiedTarget,
      maxExperiments: plan.maxExperiments,
      candidateBudget: plan.initialCandidateBudget ?? plan.candidateBudget,
      stageBatchSize: plan.stageBatchSize,
      maxRuntimeMs: plan.maxRuntimeMs,
      minScore: plan.minScore,
      searchName: plan.searchName,
      errorWarningRate: plan.errorWarningRate,
      errorAutoPauseRate: plan.errorAutoPauseRate,
      repeatedSignatureThreshold: plan.repeatedSignatureThreshold,
      selectedSpaceIds: plan.patternSelectionMode === "manual"
        ? (plan.patternCombinationFamilies?.length
            ? [...plan.patternCombinationFamilies]
            : plan.patternCombinationSpec?.blocks.length
              ? [...new Set(plan.patternCombinationSpec.blocks.map((block) => block.family))]
              : plan.spaces.map((space) => space.id))
        : null,
      patternSelectionMode: plan.patternSelectionMode,
      leverageMode: plan.leverageMode,
      leverageFixed: plan.leverageFixed,
      leverageMin: plan.leverageMin,
      leverageMax: plan.leverageMax,
      adaptiveLeverageEnabled: plan.adaptiveLeverageEnabled,
      patternConfigLevel: plan.patternConfigLevel,
      patternDirection: plan.patternDirection,
      patternRetestMode: plan.patternRetestMode,
      patternConfirmStrength: plan.patternConfirmStrength,
      patternConfirmClose: plan.patternConfirmClose,
      patternConfirmationMode: plan.patternConfirmationMode,
      patternConfirmationCandleCount: plan.patternConfirmationCandleCount,
      patternConfirmationWindow: plan.patternConfirmationWindow,
      patternExpiryBars: plan.patternExpiryBars,
      patternRiskStyle: plan.patternRiskStyle,
      patternStrength: plan.patternStrength,
      patternSrSensitivity: plan.patternSrSensitivity,
      patternCombinationTemplate: plan.patternCombinationTemplate as StrategySearchOperatorPlan["patternCombinationTemplate"],
      patternCombinationOperator: plan.patternCombinationOperator,
      patternCombinationInvalidationMode: plan.patternCombinationInvalidationMode,
      patternCombinationFailurePolicy: plan.patternCombinationFailurePolicy,
      patternCombinationWeightedThreshold: plan.patternCombinationWeightedThreshold,
      patternCombinationFamilies: plan.patternCombinationFamilies
        ? [...plan.patternCombinationFamilies]
        : null,
      patternCombinationSpec: plan.patternCombinationSpec ?? null,
    },
    ...(plan.symbolSelection?.mode ? { marketMode: plan.symbolSelection.mode } : {}),
  };

  try {
    validateCreateSearchJobBody(body);
  } catch {
    return null;
  }
  return { body, objectiveKo };
}
