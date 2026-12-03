/**
 * Input/output schemas for Agent V2 tools.
 */

import type { ToolJsonSchema } from "./toolTypes";

export const emptyObjectSchema: ToolJsonSchema = {
  type: "object",
  properties: {},
  additionalProperties: false,
};

export const jobIdInputSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    jobId: { type: "string", description: "Strategy search job id" },
  },
  required: ["jobId"],
  additionalProperties: false,
};

export const researchCompareJobsInputSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    leftJobId: { type: "string", description: "Selected left Strategy Search job id" },
    rightJobId: { type: "string", description: "Selected right Strategy Search job id" },
  },
  required: ["leftJobId", "rightJobId"],
  additionalProperties: false,
};

export const researchCompareCandidatesInputSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    jobId: { type: "string", description: "Selected completed Strategy Search job id" },
    candidateRankA: { type: "number", description: "First explicitly selected persisted result rank" },
    candidateRankB: { type: "number", description: "Second explicitly selected persisted result rank" },
  },
  required: ["jobId", "candidateRankA", "candidateRankB"],
  additionalProperties: false,
};

export const strategyIdInputSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    strategyId: { type: "string" },
  },
  required: ["strategyId"],
  additionalProperties: false,
};

export const runIdInputSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    runId: { type: "string" },
  },
  required: ["runId"],
  additionalProperties: false,
};

export const listLimitSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    limit: { type: "number" },
    offset: { type: "number" },
  },
  additionalProperties: false,
};

export const searchCreateInputSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    createBody: {
      type: "object",
      description: "Canonical createStrategySearchJobApi body",
      additionalProperties: true,
    },
    researchObjectiveKo: {
      type: "string",
      description: "Explicit bounded objective from the user's request",
    },
    researchHypotheses: {
      type: "array",
      description: "Optional untested proposals; map only to a verified Search family, otherwise preserve without family attribution",
      items: {
        type: "object",
        properties: {
          titleKo: { type: "string" },
          hypothesisKo: { type: "string" },
          rationaleKo: { type: "string" },
          testablePredictionKo: { type: "string" },
          falsificationCriteriaKo: { type: "string" },
          assumptionsKo: { type: "array", items: { type: "string" } },
          patternSpaceId: { type: "string" },
          origin: { type: "string", enum: ["provider_model", "local_fallback"] },
          status: { type: "string", enum: ["untested"] },
        },
        required: [
          "titleKo",
          "hypothesisKo",
          "rationaleKo",
          "testablePredictionKo",
          "falsificationCriteriaKo",
        ],
        additionalProperties: false,
      },
    },
    settingSourceSnapshot: {
      type: "array",
      description: "Server-approved source assertions for the canonical Search settings",
      items: {
        type: "object",
        properties: {
          key: { type: "string" },
          value: { type: "string" },
          reasonKo: { type: "string" },
          source: { type: "string", enum: ["automatic", "evidence", "schema", "context"] },
          identifiers: { type: "array", items: { type: "string" } },
        },
        required: ["key", "value", "reasonKo", "source"],
        additionalProperties: false,
      },
    },
  },
  required: ["createBody"],
  additionalProperties: false,
};

export const backtestRunInputSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    strategyId: { type: "string" },
    symbol: { type: "string" },
    timeframe: { type: "string" },
    /** Calendar date bounds (UTC, inclusive days) used by the shared validator. */
    startDate: { type: "string", description: "Start calendar date in UTC (YYYY-MM-DD)" },
    endDate: { type: "string", description: "End calendar date in UTC (YYYY-MM-DD)" },
    /** Canonical BacktestConfig open-time bounds, used by approved typed plans. */
    fromOpenTime: { type: "number", description: "Start candle open-time in Unix milliseconds" },
    toOpenTime: { type: "number", description: "End candle open-time in Unix milliseconds" },
    feeRate: { type: "number", description: "Approved fee rate as a non-negative decimal fraction" },
    slippageRate: { type: "number", description: "Approved slippage rate as a non-negative decimal fraction" },
    fundingRate: { type: "number", description: "Approved funding rate as a non-negative decimal fraction" },
    applyFunding: { type: "boolean", description: "Whether synthetic funding cost is applied" },
    applySpread: { type: "boolean", description: "Whether spread cost is applied" },
    spreadRate: { type: "number", description: "Approved spread rate as a non-negative decimal fraction" },
    costGuardK: { type: "number", description: "Approved cost guard multiplier; non-negative" },
    costStressMultipliers: {
      type: "array",
      items: { type: "number", description: "Positive stress multiplier; at most 8 values" },
      description: "Bounded cost stress multipliers for this simulation (maximum 8)",
    },
  },
  required: ["strategyId"],
  additionalProperties: true,
};

export const paperPrepareInputSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    strategyId: { type: "string" },
    strategyHash: { type: "string" },
    backtestRunId: { type: "string" },
    backtestResultId: { type: "string" },
    symbol: { type: "string" },
    timeframe: { type: "string" },
    sourceResearchJobId: { type: "string" },
    sourceTrialIteration: { type: "number" },
  },
  required: ["strategyId", "strategyHash"],
  additionalProperties: false,
};

export const resultsPromoteInputSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    jobId: { type: "string" },
    iteration: { type: "number" },
    candidateRank: { type: "number", description: "One-based rank in the owner-scoped persisted research report; used only with mode=single" },
    expectedIteration: { type: "number", description: "Server-bound candidate iteration captured when approval was prepared" },
    expectedParamsHash: { type: "string", description: "Server-bound candidate identity captured when approval was prepared" },
    requireQualified: { type: "boolean", description: "Require the current saved candidate to remain Search-gate qualified" },
    limit: { type: "number" },
    mode: {
      type: "string",
      enum: ["single", "top"],
      description: "single=registerTrialForBacktest, top=promoteTopResearchResults",
    },
    idempotencyKey: { type: "string" },
  },
  required: ["jobId", "idempotencyKey"],
  additionalProperties: false,
};

export const researchCandidateValidationInputSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    jobId: { type: "string", description: "Selected persisted Strategy Search job" },
    candidateRank: { type: "number", description: "One-based rank shown in the saved customer research report" },
    expectedIteration: { type: "number", description: "Server-bound candidate iteration captured when approval was prepared" },
    expectedParamsHash: { type: "string", description: "Server-bound candidate identity captured when approval was prepared" },
  },
  required: ["jobId", "candidateRank"],
  additionalProperties: false,
};

export const researchCandidateSetValidationInputSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    jobId: { type: "string", description: "Selected persisted Strategy Search job" },
    candidates: {
      type: "array",
      minItems: 2,
      maxItems: 10,
      items: {
        type: "object",
        properties: {
          candidateRank: { type: "number" },
          candidateId: { type: "string" },
          iteration: { type: "number" },
          paramsHash: { type: "string" },
        },
        required: ["candidateRank", "candidateId", "iteration", "paramsHash"],
        additionalProperties: false,
      },
    },
  },
  required: ["jobId", "candidates"],
  additionalProperties: false,
};

const walkForwardRangeSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    fromOpenTime: { type: "number" },
    toOpenTime: { type: "number" },
  },
  required: ["fromOpenTime", "toOpenTime"],
  additionalProperties: false,
};

export const walkForwardReservationInputSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    jobId: { type: "string" },
    protocolRequest: {
      type: "object",
      properties: {
        rankingCompatibilityGroup: {
          type: "string",
          enum: ["safe_execution_price_v1", "event_sequence_execution_price_v1"],
        },
        folds: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              training: walkForwardRangeSchema,
              test: walkForwardRangeSchema,
            },
            required: ["id", "training", "test"],
            additionalProperties: false,
          },
        },
        acceptance: {
          type: "object",
          properties: {
            minimumTradesPerSymbolPerFold: { type: "number" },
            maximumDrawdown: { type: "number" },
          },
          required: ["minimumTradesPerSymbolPerFold", "maximumDrawdown"],
          additionalProperties: false,
        },
        executionBudget: {
          type: "object",
          properties: {
            maxExperimentsPerFold: { type: "number" },
            maxRuntimeMsPerFold: { type: "number" },
          },
          required: ["maxExperimentsPerFold", "maxRuntimeMsPerFold"],
          additionalProperties: false,
        },
      },
      required: ["rankingCompatibilityGroup", "folds", "acceptance", "executionBudget"],
      additionalProperties: false,
    },
  },
  required: ["jobId", "protocolRequest"],
  additionalProperties: false,
};

export const sessionIdInputSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    sessionId: { type: "string" },
  },
  additionalProperties: false,
};

export const paperFollowUpInputSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    sessionId: { type: "string", description: "Persisted Paper session id" },
    notes: { type: "string", description: "Optional operator research note" },
  },
  required: ["sessionId"],
  additionalProperties: false,
};

export const paperControlInputSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    sessionId: { type: "string" },
    strategyId: { type: "string" },
    idempotencyKey: { type: "string" },
    stopReason: { type: "string" },
  },
  required: ["sessionId", "idempotencyKey"],
  additionalProperties: false,
};

export const strategyRenameInputSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    strategyId: { type: "string" },
    name: { type: "string" },
    idempotencyKey: { type: "string" },
  },
  required: ["strategyId", "name", "idempotencyKey"],
  additionalProperties: false,
};

export const strategyMutationInputSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    strategyId: { type: "string" },
    idempotencyKey: { type: "string" },
  },
  required: ["strategyId", "idempotencyKey"],
  additionalProperties: false,
};

export const strategyDeleteInputSchema: ToolJsonSchema = {
  type: "object",
  properties: {
    strategyId: { type: "string" },
    detachRefsFirst: { type: "boolean" },
    idempotencyKey: { type: "string" },
  },
  required: ["strategyId", "idempotencyKey"],
  additionalProperties: false,
};

export const genericOutputSchema: ToolJsonSchema = {
  type: "object",
  additionalProperties: true,
};
