import type { AiProviderId } from "./providerTypes";

const MILLION = 1_000_000;

export interface ProviderUsagePriceSnapshot {
  pricingId: string;
  pricingAsOf: string;
  pricingSourceUrl: string;
  inputUsdPerMillionTokens: number;
  /** Optional because older snapshots and some model catalogs have no cache rate. */
  cachedInputUsdPerMillionTokens?: number;
  outputUsdPerMillionTokens: number;
  estimatedCostUsd: number | null;
}

interface PublishedStandardTextPrice {
  pricingId: string;
  inputUsdPerMillionTokens: number;
  cachedInputUsdPerMillionTokens?: number;
  outputUsdPerMillionTokens: number;
  pricingSourceUrl: string;
  pricingAsOf?: string;
  longContextThresholdTokens?: number;
  longContextInputUsdPerMillionTokens?: number;
  longContextCachedInputUsdPerMillionTokens?: number;
  longContextOutputUsdPerMillionTokens?: number;
}

const PRICING_AS_OF = "2026-10-15";
const PUBLISHED_STANDARD_TEXT_PRICES: Record<
  string,
  PublishedStandardTextPrice
> = {
  "openai:gpt-5-mini": {
    pricingId: "openai:gpt-5-mini:standard-text:2026-10-15",
    inputUsdPerMillionTokens: 0.25,
    cachedInputUsdPerMillionTokens: 0.025,
    outputUsdPerMillionTokens: 2,
    pricingSourceUrl: "https://developers.openai.com/api/docs/models/gpt-5-mini",
  },
  "openai:gpt-5-mini-2025-08-07": {
    pricingId: "openai:gpt-5-mini:standard-text:2026-10-15",
    inputUsdPerMillionTokens: 0.25,
    outputUsdPerMillionTokens: 2,
    pricingSourceUrl: "https://developers.openai.com/api/docs/models/gpt-5-mini",
  },
  "openai:gpt-5.6-terra": {
    pricingId: "openai:gpt-5.6-terra:standard-text:2026-10-28",
    inputUsdPerMillionTokens: 2,
    cachedInputUsdPerMillionTokens: 0.2,
    outputUsdPerMillionTokens: 12,
    pricingSourceUrl: "https://developers.openai.com/api/docs/models/gpt-5.6-terra",
    longContextThresholdTokens: 272_000,
    longContextInputUsdPerMillionTokens: 4,
    // The model page says >272K prompts are charged at 2x input for the full
    // request; apply that multiplier to cached input tokens as input tokens.
    longContextCachedInputUsdPerMillionTokens: 0.4,
    longContextOutputUsdPerMillionTokens: 18,
  },
  "gemini:gemini-2.5-flash": {
    pricingId: "gemini:gemini-2.5-flash:standard-text:2026-10-15",
    inputUsdPerMillionTokens: 0.3,
    cachedInputUsdPerMillionTokens: 0.03,
    outputUsdPerMillionTokens: 2.5,
    pricingSourceUrl: "https://ai.google.dev/gemini-api/docs/pricing",
  },
  "gemini:gemini-3.5-flash-lite": {
    pricingId: "gemini:gemini-3.5-flash-lite:standard-text:2026-10-24",
    pricingAsOf: "2026-10-24",
    inputUsdPerMillionTokens: 0.3,
    cachedInputUsdPerMillionTokens: 0.03,
    outputUsdPerMillionTokens: 2.5,
    pricingSourceUrl: "https://ai.google.dev/gemini-api/docs/pricing",
  },
};

function roundUsd(value: number): number {
  return Math.round((value + Number.EPSILON) * 100_000_000) / 100_000_000;
}

export function calculateEstimatedProviderUsageCost(input: {
  provider?: AiProviderId;
  inputTokens: number | null;
  outputTokens: number | null;
  /**
   * Provider-reported total. Gemini defines this as prompt + thoughts + response
   * candidates; its output price includes both thoughts and candidates.
   */
  totalTokens?: number | null;
  cachedInputTokens?: number | null;
  inputUsdPerMillionTokens: number;
  cachedInputUsdPerMillionTokens?: number;
  outputUsdPerMillionTokens: number;
}): number | null {
  if (input.inputTokens === null || input.outputTokens === null) return null;
  let billableOutputTokens = input.outputTokens;
  if (input.provider === "gemini") {
    // For observed usage, do not estimate Gemini thinking-model cost from only
    // candidatesTokenCount: thinking tokens are billed at the output rate too.
    // A missing total is unknown, not zero. Callers that omit totalTokens are
    // preflight reservations and pass a conservative maximum output budget.
    if (input.totalTokens === null) return null;
    if (input.totalTokens !== undefined) {
      if (!Number.isSafeInteger(input.totalTokens) || input.totalTokens < input.inputTokens) return null;
      billableOutputTokens = input.totalTokens - input.inputTokens;
    }
  }
  const cachedInputTokens = input.cachedInputTokens ?? 0;
  if (!Number.isSafeInteger(cachedInputTokens) || cachedInputTokens < 0 ||
    cachedInputTokens > input.inputTokens) return null;
  const cachedRate = input.cachedInputUsdPerMillionTokens;
  const uncachedInputTokens = cachedRate === undefined
    ? input.inputTokens
    : input.inputTokens - cachedInputTokens;
  const cachedTokensToPrice = cachedRate === undefined ? 0 : cachedInputTokens;
  return roundUsd(
    (uncachedInputTokens * input.inputUsdPerMillionTokens +
      cachedTokensToPrice * (cachedRate ?? 0) +
      billableOutputTokens * input.outputUsdPerMillionTokens) /
      MILLION,
  );
}

export function snapshotProviderUsagePrice(input: {
  provider: AiProviderId;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens?: number | null;
  cachedInputTokens?: number | null;
}): ProviderUsagePriceSnapshot | null {
  const price = PUBLISHED_STANDARD_TEXT_PRICES[
    `${input.provider}:${input.model.trim().toLowerCase()}`
  ];
  if (!price) return null;

  const longContext =
    price.longContextThresholdTokens !== undefined &&
    input.inputTokens !== null &&
    input.inputTokens > price.longContextThresholdTokens;
  const inputRate = longContext
    ? price.longContextInputUsdPerMillionTokens ?? price.inputUsdPerMillionTokens
    : price.inputUsdPerMillionTokens;
  const cachedInputRate = longContext
    ? price.longContextCachedInputUsdPerMillionTokens ?? price.cachedInputUsdPerMillionTokens
    : price.cachedInputUsdPerMillionTokens;
  const outputRate = longContext
    ? price.longContextOutputUsdPerMillionTokens ?? price.outputUsdPerMillionTokens
    : price.outputUsdPerMillionTokens;

  const estimatedCostUsd = calculateEstimatedProviderUsageCost({
    provider: input.provider,
    inputTokens: input.inputTokens,
    outputTokens: input.outputTokens,
    ...(Object.prototype.hasOwnProperty.call(input, "totalTokens")
      ? { totalTokens: input.totalTokens }
      : {}),
    cachedInputTokens: input.cachedInputTokens,
    inputUsdPerMillionTokens: inputRate,
    ...(cachedInputRate !== undefined
      ? { cachedInputUsdPerMillionTokens: cachedInputRate }
      : {}),
    outputUsdPerMillionTokens: outputRate,
  });

  return {
    pricingId: `${longContext ? `${price.pricingId}:long-context` : price.pricingId}${
      input.provider === "gemini" && input.totalTokens !== undefined
        ? ":gemini-total-output-v1"
        : ""
    }`,
    pricingAsOf: price.pricingAsOf ?? PRICING_AS_OF,
    pricingSourceUrl: price.pricingSourceUrl,
    inputUsdPerMillionTokens: inputRate,
    ...(cachedInputRate !== undefined
      ? { cachedInputUsdPerMillionTokens: cachedInputRate }
      : {}),
    outputUsdPerMillionTokens: outputRate,
    estimatedCostUsd,
  };
}

/**
 * Verify the immutable pricing identity carried by a persisted usage snapshot.
 * Historical snapshots with the published cache rate omitted remain valid:
 * the calculator then conservatively prices cached tokens at the full input
 * rate. A stored zero or arbitrary rate must never become a spend-budget fact.
 */
export function isAuthenticProviderUsagePriceSnapshot(input: {
  provider: unknown;
  model: unknown;
  inputTokens: unknown;
  snapshot: unknown;
}): boolean {
  if (
    (input.provider !== "openai" && input.provider !== "gemini") ||
    typeof input.model !== "string" ||
    !(input.inputTokens === null ||
      (Number.isSafeInteger(input.inputTokens) && (input.inputTokens as number) >= 0)) ||
    !input.snapshot || typeof input.snapshot !== "object" || Array.isArray(input.snapshot)
  ) return false;

  const snapshot = input.snapshot as Record<string, unknown>;
  const price = PUBLISHED_STANDARD_TEXT_PRICES[
    `${input.provider}:${input.model.trim().toLowerCase()}`
  ];
  if (!price) return false;

  let pricingId = typeof snapshot.pricingId === "string" ? snapshot.pricingId : "";
  const hasGeminiTotalOutputBasis = pricingId.endsWith(":gemini-total-output-v1");
  if (hasGeminiTotalOutputBasis) pricingId = pricingId.slice(0, -":gemini-total-output-v1".length);
  const longContext = pricingId.endsWith(":long-context");
  if (longContext) pricingId = pricingId.slice(0, -":long-context".length);
  if (
    pricingId !== price.pricingId ||
    (hasGeminiTotalOutputBasis && input.provider !== "gemini") ||
    (longContext && price.longContextThresholdTokens === undefined)
  ) return false;

  if (input.inputTokens !== null && price.longContextThresholdTokens !== undefined &&
      longContext !== ((input.inputTokens as number) > price.longContextThresholdTokens)) return false;
  if (input.inputTokens !== null && price.longContextThresholdTokens === undefined && longContext) return false;

  const expectedInputRate = longContext
    ? price.longContextInputUsdPerMillionTokens ?? price.inputUsdPerMillionTokens
    : price.inputUsdPerMillionTokens;
  const expectedCachedRate = longContext
    ? price.longContextCachedInputUsdPerMillionTokens ?? price.cachedInputUsdPerMillionTokens
    : price.cachedInputUsdPerMillionTokens;
  const expectedOutputRate = longContext
    ? price.longContextOutputUsdPerMillionTokens ?? price.outputUsdPerMillionTokens
    : price.outputUsdPerMillionTokens;
  const expectedAsOf = price.pricingAsOf ?? PRICING_AS_OF;

  return snapshot.pricingAsOf === expectedAsOf &&
    snapshot.pricingSourceUrl === price.pricingSourceUrl &&
    snapshot.inputUsdPerMillionTokens === expectedInputRate &&
    snapshot.outputUsdPerMillionTokens === expectedOutputRate &&
    (snapshot.cachedInputUsdPerMillionTokens === undefined ||
      snapshot.cachedInputUsdPerMillionTokens === expectedCachedRate);
}
