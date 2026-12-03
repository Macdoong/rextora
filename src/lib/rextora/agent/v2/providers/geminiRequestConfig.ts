export interface GeminiGenerationConfigInput {
  model: string;
  maxOutputTokens: number;
  temperature?: number;
  responseMimeType?: string;
}

/**
 * Build a GenerateContent config compatible with the selected model generation.
 * Gemini 3+ deprecates legacy sampling and thinking-budget fields; its model
 * defaults provide the minimal thinking level unless a modern level is set.
 */
export function buildGeminiGenerationConfig(
  input: GeminiGenerationConfigInput,
): Record<string, unknown> {
  const config: Record<string, unknown> = {
    maxOutputTokens: input.maxOutputTokens,
  };
  if (input.responseMimeType) {
    config.responseMimeType = input.responseMimeType;
  }

  const version = input.model.trim().match(/^gemini-(\d+)(?:[.-])/i);
  const majorVersion = version ? Number(version[1]) : 0;
  // Be conservative for catalog-provided or future aliases without an explicit
  // major version: do not send fields that newer Gemini APIs deprecate.
  if (version && majorVersion < 3) {
    if (input.temperature !== undefined) {
      config.temperature = input.temperature;
    }
    config.thinkingConfig = { thinkingBudget: 0 };
  }

  return config;
}
