/**
 * Structured JSON reasoning provider — OpenAI / Gemini with local fallback signal.
 */

import { getProviderConfig, getProviderKey } from "../../providerConfig";
import { evaluateExternalSideEffectPolicy, recordActualOutboundTransportInvocation } from "../../../storage/externalSideEffectGuard";
import type { ProviderSpendBudgetEstimate } from "../../types";
import type { SessionProviderSelection } from "../providers/providerTypes";
import {
  openaiMaxOutputParam,
  openaiReasoningEffortParam,
  openaiTemperatureParam,
} from "../providers/openaiRequestParams";
import { buildGeminiGenerationConfig } from "../providers/geminiRequestConfig";
import {
  buildBoundedReasoningPrompt,
  type BoundedReasoningPrompt,
} from "./reasoningPrompt";
import type {
  ReasoningInput,
  ReasoningProviderErrorCategory,
  ReasoningProviderUsage,
} from "./reasoningTypes";
import {
  hasProviderSpendLimitConfigured,
  reserveProviderSpend,
} from "../providers/providerUsageLedger";
import { snapshotProviderUsagePrice } from "../providers/providerUsagePricing";
import { isModelInCatalog, listProviderModels } from "../providers/providerCatalog";
import {
  extractJsonFromText,
  parseReasoningJson,
  safeReasoningSchemaIssueCodes,
  type ReasoningSchemaIssueCode,
} from "./reasoningSchema";
import {
  openaiCompletionBudget,
  openaiReasoningEffort,
  providerTimeoutMs,
  type ReasoningTaskProfile,
} from "./reasoningTaskProfile";

const TIMEOUT_MS = 20_000;
const OPENAI_URL = "https://api.openai.com/v1/chat/completions";

function estimateUnconfiguredRequestSpend(input: {
  input: ReasoningInput;
  provider: "openai" | "gemini";
  model: string;
  profile: ReasoningTaskProfile;
}): ProviderSpendBudgetEstimate | null {
  const prompt = buildBoundedReasoningPrompt(input.input, input.profile);
  if (!prompt) return null;
  const price = snapshotProviderUsagePrice({
    provider: input.provider,
    model: input.model,
    inputTokens: prompt.utf8Bytes + 1_024,
    outputTokens: openaiCompletionBudget(input.profile, {
      historyTurns: input.input.history.length,
      model: input.model,
    }),
  });
  if (price?.estimatedCostUsd == null) return null;
  return {
    requestMaximumUsd: Math.ceil((price.estimatedCostUsd - Number.EPSILON) * 100_000_000) / 100_000_000,
    monthUtc: new Date().toISOString().slice(0, 7),
    configuredLimitUsd: null,
    monthlyEstimatedCommittedUsd: null,
    minimumLimitUsd: null,
  };
}

export interface ReasoningProviderResult {
  ok: boolean;
  raw: unknown | null;
  provider: string;
  model: string;
  errorKo: string | null;
  errorCategory?: ReasoningProviderErrorCategory | null;
  spendBudgetEstimate?: ProviderSpendBudgetEstimate | null;
  httpStatus?: number | null;
  latencyMs: number;
  usage?: ReasoningProviderUsage | null;
  /** Fixed allowlisted parser codes; provider text is never returned here. */
  schemaIssueCodes?: ReasoningSchemaIssueCode[];
}

function classifyProviderHttpFailure(input: {
  status: number;
  code?: unknown;
  type?: unknown;
}): ReasoningProviderErrorCategory {
  const knownProviderCode = [input.code, input.type]
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.toLowerCase())
    .filter((value) => /^[a-z0-9_.-]{1,80}$/.test(value))
    .join(" ");
  if (/insufficient_quota|billing_hard_limit|quota_exceeded|resource_exhausted|billing|quota/.test(knownProviderCode)) {
    return "provider_quota_or_billing";
  }
  if (input.status === 402) return "provider_quota_or_billing";
  if (input.status === 401 || input.status === 403 || /invalid_api_key|authentication_error/.test(knownProviderCode)) {
    return "provider_authentication_failed";
  }
  if (input.status === 429 || /rate_limit/.test(knownProviderCode)) {
    return "provider_rate_limited";
  }
  if (input.status >= 500) return "provider_server_error";
  if (input.status >= 400) return "provider_request_rejected";
  return "provider_http_error";
}

function providerFailureMessageKo(
  category: ReasoningProviderErrorCategory,
  status?: number,
): string {
  switch (category) {
    case "provider_not_configured": return "구성된 AI 제공자가 없습니다.";
    case "provider_credential_missing": return "AI 제공자 인증 정보가 설정되지 않았습니다.";
    case "provider_timeout": return "AI 제공자 요청 시간 초과";
    case "provider_network_error": return "AI 제공자에 연결하지 못했습니다.";
    case "provider_response_parse_error": return "AI 제공자 응답을 읽지 못했습니다.";
    case "provider_authentication_failed": return "AI 제공자 인증에 실패했습니다.";
    case "provider_rate_limited": return "AI 제공자 요청 한도에 도달했습니다.";
    case "provider_quota_or_billing": return "AI 제공자 사용량 또는 결제 한도에 도달했습니다.";
    case "provider_request_rejected": return `AI 제공자가 요청을 거부했습니다${status ? ` (HTTP ${status})` : ""}.`;
    case "provider_server_error": return "AI 제공자 서버에서 오류가 발생했습니다.";
    case "provider_http_error": return `AI 제공자 요청이 실패했습니다${status ? ` (HTTP ${status})` : ""}.`;
    case "provider_structured_output_invalid": return "AI 제공자 응답을 구조화된 결과로 해석하지 못했습니다.";
    case "provider_response_not_json": return "AI 제공자가 유효한 JSON 응답을 반환하지 않았습니다.";
    case "provider_output_schema_invalid": return "AI 응답 JSON이 필요한 연구 계획 형식과 일치하지 않았습니다.";
    case "provider_output_incomplete": return "AI 응답이 출력 한도에 도달해 중단되었습니다. 완료된 계획으로 처리하지 않았습니다.";
    case "provider_model_not_supported": return "선택한 AI 모델을 현재 제공자 카탈로그에서 확인하지 못해 요청을 보내지 않았습니다.";
    case "provider_model_catalog_unavailable": return "AI 모델 목록을 확인할 수 없어 요청을 보내지 않았습니다. 잠시 후 다시 시도하세요.";
    case "reasoning_input_budget_exceeded": return "연구 컨텍스트가 제공자 입력 한도를 초과해 외부 모델을 호출하지 않았습니다. 범위를 줄인 뒤 다시 시도하세요.";
    case "provider_spend_budget_not_configured": return "외부 AI 요청 전에 월간 추정 사용 한도를 설정해야 합니다.";
    case "provider_spend_budget_blocked": return "AI 추정 비용 한도에 따라 요청을 차단했습니다.";
    case "provider_research_spend_budget_blocked": return "이번 연구 계획의 추정 AI 사용 한도에 따라 요청을 차단했습니다.";
    case "provider_usage_unavailable": return "사용량을 안전하게 확인할 수 없어 AI 요청을 차단했습니다.";
    case "provider_output_validation_failed": return "AI 응답을 검증하지 못해 안전한 로컬 응답으로 전환했습니다.";
    case "provider_unknown": return "AI 제공자 요청이 완료되지 않아 안전한 로컬 응답으로 전환했습니다.";
  }
}

function safeTokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

async function callOpenAiReasoning(
  input: ReasoningInput,
  model: string,
  signal: AbortSignal,
  profile: ReasoningTaskProfile,
  prompt: BoundedReasoningPrompt,
): Promise<ReasoningProviderResult> {
  const key = getProviderKey("openai");
  if (!key) {
    return {
      ok: false,
      raw: null,
      provider: "openai",
      model,
      errorKo: providerFailureMessageKo("provider_credential_missing"),
      errorCategory: "provider_credential_missing",
      latencyMs: 0,
    };
  }

  const start = Date.now();
  const completionBudget = openaiCompletionBudget(profile, {
    historyTurns: input.history.length,
    model,
  });
  let response: Response;
  try {
    const policy = evaluateExternalSideEffectPolicy("ai_provider", {
      mockTransport: globalThis.fetch,
    });
    if (!policy.allowed) {
      return { ok: false, raw: null, provider: "openai", model, errorKo: policy.messageKo, httpStatus: 403, latencyMs: 0 };
    }
    if (!policy.mocked) recordActualOutboundTransportInvocation("ai_provider");
    response = await fetch(OPENAI_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: prompt.system },
          { role: "user", content: prompt.user },
        ],
        ...openaiMaxOutputParam(model, completionBudget),
        ...openaiTemperatureParam(model, 0.2),
        ...openaiReasoningEffortParam(model, openaiReasoningEffort(profile)),
        response_format: { type: "json_object" },
      }),
      signal,
    });
  } catch (err) {
    const latencyMs = Date.now() - start;
    if (err instanceof Error && err.name === "AbortError") {
      return {
        ok: false,
        raw: null,
        provider: "openai",
        model,
        errorKo: providerFailureMessageKo("provider_timeout"),
        errorCategory: "provider_timeout",
        latencyMs,
      };
    }
    return {
      ok: false,
      raw: null,
      provider: "openai",
      model,
      errorKo: providerFailureMessageKo("provider_network_error"),
      errorCategory: "provider_network_error",
      latencyMs,
    };
  }

  const latencyMs = Date.now() - start;
  let body: {
    choices?: Array<{
      message?: { content?: string };
      finish_reason?: string;
    }>;
    error?: { message?: string; code?: string; type?: string };
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
      prompt_tokens_details?: { cached_tokens?: number };
      completion_tokens_details?: { reasoning_tokens?: number };
    };
  };
  try {
    body = (await response.json()) as typeof body;
  } catch (err) {
    const errorCategory = err instanceof Error && err.name === "AbortError"
      ? "provider_timeout"
      : !response.ok
        ? classifyProviderHttpFailure({ status: response.status })
        : "provider_response_parse_error";
    return {
      ok: false,
      raw: null,
      provider: "openai",
      model,
      errorKo: providerFailureMessageKo(errorCategory, !response.ok ? response.status : undefined),
      errorCategory,
      httpStatus: response.status,
      latencyMs: Date.now() - start,
    };
  }

  const usage = body.usage
    ? {
        inputTokens: safeTokenCount(body.usage.prompt_tokens),
        outputTokens: safeTokenCount(body.usage.completion_tokens),
        totalTokens: safeTokenCount(body.usage.total_tokens),
        ...(safeTokenCount(body.usage.prompt_tokens_details?.cached_tokens) !== null
          ? { cachedInputTokens: safeTokenCount(body.usage.prompt_tokens_details?.cached_tokens) }
          : {}),
      }
    : null;

  if (!response.ok) {
    const errorCategory = classifyProviderHttpFailure({
      status: response.status,
      code: body.error?.code,
      type: body.error?.type,
    });
    return {
      ok: false,
      raw: null,
      provider: "openai",
      model,
      errorKo: providerFailureMessageKo(errorCategory, response.status),
      errorCategory,
      httpStatus: response.status,
      latencyMs,
      usage,
    };
  }

  const choice = body.choices?.[0];
  if (choice?.finish_reason === "length") {
    return {
      ok: false,
      raw: null,
      provider: "openai",
      model,
      errorKo: providerFailureMessageKo("provider_output_incomplete"),
      errorCategory: "provider_output_incomplete",
      latencyMs,
      usage,
    };
  }

  const text = choice?.message?.content ?? "";
  const parsed = extractJsonFromText(text);
  if (!parsed) {
    return {
      ok: false,
      raw: null,
      provider: "openai",
      model,
      errorKo: providerFailureMessageKo("provider_response_not_json"),
      errorCategory: "provider_response_not_json",
      latencyMs,
      usage,
    };
  }

  return { ok: true, raw: parsed, provider: "openai", model, errorKo: null, latencyMs, usage };
}

async function callGeminiReasoning(
  input: ReasoningInput,
  model: string,
  signal: AbortSignal,
  profile: ReasoningTaskProfile,
  prompt: BoundedReasoningPrompt,
): Promise<ReasoningProviderResult> {
  const key = getProviderKey("gemini");
  if (!key) {
    return {
      ok: false,
      raw: null,
      provider: "gemini",
      model,
      errorKo: providerFailureMessageKo("provider_credential_missing"),
      errorCategory: "provider_credential_missing",
      latencyMs: 0,
    };
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
  const start = Date.now();
  let response: Response;
  try {
    const policy = evaluateExternalSideEffectPolicy("ai_provider", {
      mockTransport: globalThis.fetch,
    });
    if (!policy.allowed) {
      return { ok: false, raw: null, provider: "gemini", model, errorKo: policy.messageKo, httpStatus: 403, latencyMs: 0 };
    }
    if (!policy.mocked) recordActualOutboundTransportInvocation("ai_provider");
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              {
                text: `${prompt.system}\n\n${prompt.user}`,
              },
            ],
          },
        ],
        generationConfig: buildGeminiGenerationConfig({
          model,
          temperature: 0.2,
          maxOutputTokens: openaiCompletionBudget(profile, {
            historyTurns: input.history.length,
            model,
          }),
          responseMimeType: "application/json",
        }),
      }),
      signal,
    });
  } catch (err) {
    const latencyMs = Date.now() - start;
    if (err instanceof Error && err.name === "AbortError") {
      return {
        ok: false,
        raw: null,
        provider: "gemini",
        model,
        errorKo: providerFailureMessageKo("provider_timeout"),
        errorCategory: "provider_timeout",
        latencyMs,
      };
    }
    return {
      ok: false,
      raw: null,
      provider: "gemini",
      model,
      errorKo: providerFailureMessageKo("provider_network_error"),
      errorCategory: "provider_network_error",
      latencyMs,
    };
  }

  const latencyMs = Date.now() - start;
  let body: {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      finishReason?: string;
    }>;
    error?: { message?: string; code?: string; status?: string };
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
      cachedContentTokenCount?: number;
    };
  };
  try {
    body = (await response.json()) as typeof body;
  } catch (err) {
    const errorCategory = err instanceof Error && err.name === "AbortError"
      ? "provider_timeout"
      : !response.ok
        ? classifyProviderHttpFailure({ status: response.status })
        : "provider_response_parse_error";
    return {
      ok: false,
      raw: null,
      provider: "gemini",
      model,
      errorKo: providerFailureMessageKo(errorCategory, !response.ok ? response.status : undefined),
      errorCategory,
      httpStatus: response.status,
      latencyMs: Date.now() - start,
    };
  }

  const usageMetadata = body.usageMetadata;
  const usage = usageMetadata
    ? {
        inputTokens: safeTokenCount(usageMetadata.promptTokenCount),
        outputTokens: safeTokenCount(usageMetadata.candidatesTokenCount),
        totalTokens: safeTokenCount(usageMetadata.totalTokenCount),
        ...(safeTokenCount(usageMetadata.cachedContentTokenCount) !== null
          ? { cachedInputTokens: safeTokenCount(usageMetadata.cachedContentTokenCount) }
          : {}),
      }
    : null;

  if (!response.ok) {
    const errorCategory = classifyProviderHttpFailure({
      status: response.status,
      code: body.error?.code,
      type: body.error?.status,
    });
    return {
      ok: false,
      raw: null,
      provider: "gemini",
      model,
      errorKo: providerFailureMessageKo(errorCategory, response.status),
      errorCategory,
      httpStatus: response.status,
      latencyMs,
      usage,
    };
  }

  const candidate = body.candidates?.[0];
  if (candidate?.finishReason === "MAX_TOKENS") {
    return {
      ok: false,
      raw: null,
      provider: "gemini",
      model,
      errorKo: providerFailureMessageKo("provider_output_incomplete"),
      errorCategory: "provider_output_incomplete",
      latencyMs,
      usage,
    };
  }

  const text =
    candidate?.content?.parts?.find(
      (part) => part.thought !== true && typeof part.text === "string",
    )?.text ?? "";
  const parsed = extractJsonFromText(text);
  if (!parsed) {
    return {
      ok: false,
      raw: null,
      provider: "gemini",
      model,
      errorKo: providerFailureMessageKo("provider_response_not_json"),
      errorCategory: "provider_response_not_json",
      latencyMs,
      usage,
    };
  }

  return { ok: true, raw: parsed, provider: "gemini", model, errorKo: null, latencyMs, usage };
}

export async function callReasoningProvider(
  input: ReasoningInput,
  options?: {
    sessionSelection?: SessionProviderSelection | null;
    reasoningRequestId?: string;
    turnId?: string | null;
    researchSpendScopeId?: string | null;
    researchPlanId?: string | null;
  },
): Promise<ReasoningProviderResult & {
  parsed: ReturnType<typeof parseReasoningJson>;
  attempted: boolean;
}> {
  const config = getProviderConfig(options?.sessionSelection ?? null);
  const profile = input.taskProfile ?? "DIRECT_ANSWER";
  const activeProvider =
    config.provider === "openai" || config.provider === "gemini"
      ? config.provider
      : "local";
  const activeModel =
    activeProvider === "openai"
      ? config.openaiModel
      : activeProvider === "gemini"
        ? config.geminiModel
        : "none";
  const activeProviderConfigured = activeProvider === "openai"
    ? config.openaiConfigured
    : activeProvider === "gemini"
      ? config.geminiConfigured
      : true;
  let successfulSpendBudgetEstimate: ProviderSpendBudgetEstimate | null = null;
  if (activeProvider !== "local" && !activeProviderConfigured) {
    return {
      ok: false,
      raw: null,
      provider: "local",
      model: "none",
      errorKo: providerFailureMessageKo("provider_not_configured"),
      errorCategory: "provider_not_configured",
      latencyMs: 0,
      usage: null,
      attempted: false,
      parsed: { artifact: null, issues: ["no_provider"] },
    };
  }
  if (activeProvider !== "local") {
    if (!input.userId) {
      return {
        ok: false,
        raw: null,
        provider: "local",
        model: "none",
        errorKo: providerFailureMessageKo("provider_usage_unavailable"),
        errorCategory: "provider_usage_unavailable",
        latencyMs: 0,
        usage: null,
        attempted: false,
        parsed: { artifact: null, issues: ["provider_spend_owner_unavailable"] },
      };
    }
    let spendLimitConfigured = false;
    try {
      spendLimitConfigured = hasProviderSpendLimitConfigured(input.userId);
    } catch {
      return {
        ok: false,
        raw: null,
        provider: "local",
        model: "none",
        errorKo: providerFailureMessageKo("provider_usage_unavailable"),
        errorCategory: "provider_usage_unavailable",
        latencyMs: 0,
        usage: null,
        attempted: false,
        parsed: { artifact: null, issues: ["provider_spend_cap_state_unavailable"] },
      };
    }
    if (!spendLimitConfigured) {
      return {
        ok: false,
        raw: null,
        provider: "local",
        model: "none",
        errorKo: providerFailureMessageKo("provider_spend_budget_not_configured"),
        errorCategory: "provider_spend_budget_not_configured",
        spendBudgetEstimate: estimateUnconfiguredRequestSpend({
          input,
          provider: activeProvider,
          model: activeModel,
          profile,
        }),
        latencyMs: 0,
        usage: null,
        attempted: false,
        parsed: { artifact: null, issues: ["provider_spend_budget_not_configured"] },
      };
    }
  }
  const sessionOverrideIsActive = Boolean(
    options?.sessionSelection?.provider === config.provider &&
    options.sessionSelection.model === activeModel,
  );
  if (sessionOverrideIsActive && options?.sessionSelection?.provider) {
    let models;
    try {
      models = await listProviderModels(options.sessionSelection.provider);
    } catch {
      return {
        ok: false,
        raw: null,
        provider: "local",
        model: "none",
        errorKo: providerFailureMessageKo("provider_model_catalog_unavailable"),
        errorCategory: "provider_model_catalog_unavailable",
        latencyMs: 0,
        usage: null,
        attempted: false,
        parsed: { artifact: null, issues: ["provider_model_catalog_unavailable"] },
      };
    }
    const selectedModel = models.find((model) =>
      model.id === activeModel &&
      model.provider === options.sessionSelection!.provider &&
      model.supportsStructuredOutput &&
      model.supportsGenerateContent,
    );
    if (!selectedModel || !isModelInCatalog(options.sessionSelection.provider, activeModel, models)) {
      return {
        ok: false,
        raw: null,
        provider: "local",
        model: "none",
        errorKo: providerFailureMessageKo("provider_model_not_supported"),
        errorCategory: "provider_model_not_supported",
        latencyMs: 0,
        usage: null,
        attempted: false,
        parsed: { artifact: null, issues: ["provider_model_not_supported"] },
      };
    }
  }
  const prompt = buildBoundedReasoningPrompt(input, profile);
  if (!prompt) {
    return {
      ok: false,
      raw: null,
      provider: "local",
      model: "none",
      errorKo: providerFailureMessageKo("reasoning_input_budget_exceeded"),
      errorCategory: "reasoning_input_budget_exceeded",
      latencyMs: 0,
      usage: null,
      attempted: false,
      parsed: { artifact: null, issues: ["reasoning_input_budget_exceeded"] },
    };
  }
  if (activeProvider !== "local") {
    if (!input.userId || !options?.reasoningRequestId) {
      return {
        ok: false,
        raw: null,
        provider: "local",
        model: "none",
        errorKo: providerFailureMessageKo("provider_usage_unavailable"),
        errorCategory: "provider_usage_unavailable",
        latencyMs: 0,
        usage: null,
        attempted: false,
        parsed: { artifact: null, issues: ["provider_spend_owner_unavailable"] },
      };
    }
    let reservation;
    try {
      reservation = reserveProviderSpend({
        ownerUserId: input.userId,
        reasoningRequestId: options.reasoningRequestId,
        turnId: options.turnId ?? null,
        sessionId: input.sessionId,
        researchSpendScopeId: options.researchSpendScopeId,
        researchPlanId: options.researchPlanId,
        provider: activeProvider as "openai" | "gemini",
        model: activeModel,
        // UTF-8 bytes bound tokenizer output; extra allowance covers provider
        // message framing and JSON serialization omitted from the prompt strings.
        maximumInputTokens: prompt.utf8Bytes + 1_024,
        maximumOutputTokens: openaiCompletionBudget(profile, {
          historyTurns: input.history.length,
          model: activeModel,
        }),
      });
    } catch {
      reservation = { allowed: false as const, reason: "usage_unavailable" as const };
    }
    if (!reservation.allowed) {
      const errorCategory = reservation.reason === "budget_not_configured"
        ? "provider_spend_budget_not_configured" as const
        : reservation.reason === "research_budget_exceeded"
          ? "provider_research_spend_budget_blocked" as const
          : reservation.reason === "budget_exceeded"
          ? "provider_spend_budget_blocked" as const
          : "provider_usage_unavailable" as const;
      return {
        ok: false,
        raw: null,
        provider: "local",
        model: "none",
        errorKo: providerFailureMessageKo(errorCategory),
        errorCategory,
        spendBudgetEstimate: reservation.budgetEstimate ?? null,
        latencyMs: 0,
        usage: null,
        attempted: false,
        parsed: { artifact: null, issues: [reservation.reason] },
      };
    }
    successfulSpendBudgetEstimate = reservation.budgetEstimate;
  }
  const timeoutMs = providerTimeoutMs(profile, activeProvider, activeModel);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let result: ReasoningProviderResult | null = null;
  try {
    if (config.provider === "openai" && config.openaiConfigured) {
      result = await callOpenAiReasoning(
        input,
        config.openaiModel,
        controller.signal,
        profile,
        prompt,
      );
    } else if (config.provider === "gemini" && config.geminiConfigured) {
      result = await callGeminiReasoning(
        input,
        config.geminiModel,
        controller.signal,
        profile,
        prompt,
      );
    }
  } finally {
    clearTimeout(timer);
  }

  if (!result) {
    return {
      ok: false,
      raw: null,
      provider: "local",
      model: "none",
      errorKo: providerFailureMessageKo("provider_not_configured"),
      errorCategory: "provider_not_configured",
      latencyMs: 0,
      usage: null,
      attempted: false,
      parsed: { artifact: null, issues: ["no_provider"] },
    };
  }

  const parsedResult = result.ok
    ? parseReasoningJson(result.raw, {
        sessionId: input.sessionId,
        userIntent: input.query,
        provider: result.provider,
        model: result.model,
        fallbackUsed: false,
      })
    : { artifact: null, issues: [result.errorKo ?? "provider_failed"] };
  const structuredOutputValid = Boolean(parsedResult.artifact) && parsedResult.issues.length === 0;
  const parsed = structuredOutputValid
    ? parsedResult
    : { ...parsedResult, artifact: null };
  const errorCategory = result.ok
    ? structuredOutputValid
      ? null
      : "provider_output_schema_invalid"
    : result.errorCategory ?? "provider_unknown";

  return {
    ...result,
    errorCategory,
    errorKo: errorCategory
      ? providerFailureMessageKo(errorCategory, result.httpStatus ?? undefined)
      : null,
    usage: result.usage ?? null,
    ...(successfulSpendBudgetEstimate
      ? { spendBudgetEstimate: successfulSpendBudgetEstimate }
      : {}),
    ...(structuredOutputValid
      ? {}
      : { schemaIssueCodes: safeReasoningSchemaIssueCodes(parsedResult.issues) }),
    parsed,
    attempted: true,
  };
}
