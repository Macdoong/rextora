/**
 * Structured read-only connection canary for Settings — SERVER-SIDE ONLY.
 * Zero write tools. Never logs credentials.
 */

import type { AiProviderId } from "./providerTypes";
import { evaluateExternalSideEffectPolicy, recordActualOutboundTransportInvocation } from "../../../storage/externalSideEffectGuard";
import crypto from "node:crypto";
import { recordProviderUsage, reserveProviderSpend } from "./providerUsageLedger";
import {
  openaiMaxOutputParam,
  openaiTemperatureParam,
  openaiUsesMaxCompletionTokens,
} from "./openaiRequestParams";
import { buildGeminiGenerationConfig } from "./geminiRequestConfig";

export interface ProviderConnectionTestResult {
  ok: boolean;
  provider: AiProviderId;
  model: string;
  latencyMs: number;
  structuredOutputValid: boolean;
  writeToolAuditCount: number;
  errorKo: string | null;
  responseFingerprint: string | null;
  usage?: {
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
    cachedInputTokens?: number | null;
  } | null;
}

function safeTokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

function openAiUsage(body: {
  usage?: {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    total_tokens?: unknown;
    prompt_tokens_details?: { cached_tokens?: unknown };
  };
}): ProviderConnectionTestResult["usage"] {
  if (!body.usage) return null;
  const cachedInputTokens = safeTokenCount(body.usage.prompt_tokens_details?.cached_tokens);
  return {
    inputTokens: safeTokenCount(body.usage.prompt_tokens),
    outputTokens: safeTokenCount(body.usage.completion_tokens),
    totalTokens: safeTokenCount(body.usage.total_tokens),
    ...(cachedInputTokens !== null ? { cachedInputTokens } : {}),
  };
}

function geminiUsage(body: {
  usageMetadata?: {
    promptTokenCount?: unknown;
    candidatesTokenCount?: unknown;
    totalTokenCount?: unknown;
    cachedContentTokenCount?: unknown;
  };
}): ProviderConnectionTestResult["usage"] {
  if (!body.usageMetadata) return null;
  const cachedInputTokens = safeTokenCount(body.usageMetadata.cachedContentTokenCount);
  return {
    inputTokens: safeTokenCount(body.usageMetadata.promptTokenCount),
    outputTokens: safeTokenCount(body.usageMetadata.candidatesTokenCount),
    totalTokens: safeTokenCount(body.usageMetadata.totalTokenCount),
    ...(cachedInputTokens !== null ? { cachedInputTokens } : {}),
  };
}

async function testOpenAi(
  apiKey: string,
  model: string,
): Promise<ProviderConnectionTestResult> {
  const policy = evaluateExternalSideEffectPolicy("ai_provider", {
    mockTransport: globalThis.fetch,
  });
  if (!policy.allowed) {
    return { ok: false, provider: "openai", model, summaryKo: policy.messageKo, errorKo: policy.messageKo, errorCategory: "network", httpStatus: 403, latencyMs: 0, usage: null } as unknown as ProviderConnectionTestResult;
  }
  const start = Date.now();
  try {
    if (!policy.mocked) recordActualOutboundTransportInvocation("ai_provider");
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: "system",
            content:
              'Return JSON only: {"ok":true,"summary":"read-only canary"}',
          },
          {
            role: "user",
            content: "Confirm readiness with the required JSON. No tools.",
          },
        ],
        // gpt-5 family spends completion budget on reasoning_tokens first.
        ...openaiMaxOutputParam(
          model,
          openaiUsesMaxCompletionTokens(model) ? 400 : 80,
        ),
        ...openaiTemperatureParam(model, 0),
        response_format: { type: "json_object" },
      }),
      signal: AbortSignal.timeout(
        openaiUsesMaxCompletionTokens(model) ? 45_000 : 20_000,
      ),
    });
    const latencyMs = Date.now() - start;
    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      error?: { message?: string };
      id?: string;
      usage?: {
        prompt_tokens?: unknown;
        completion_tokens?: unknown;
        total_tokens?: unknown;
        prompt_tokens_details?: { cached_tokens?: unknown };
      };
    };
    if (!response.ok) {
      return {
        ok: false,
        provider: "openai",
        model,
        latencyMs,
        structuredOutputValid: false,
        writeToolAuditCount: 0,
        errorKo: body.error?.message ?? `OpenAI 오류 (${response.status})`,
        responseFingerprint: null,
        usage: openAiUsage(body),
      };
    }
    const text = body.choices?.[0]?.message?.content ?? "";
    let structured = false;
    try {
      const parsed = JSON.parse(text) as { ok?: boolean };
      structured = parsed.ok === true;
    } catch {
      structured = false;
    }
    return {
      ok: structured,
      provider: "openai",
      model,
      latencyMs,
      structuredOutputValid: structured,
      writeToolAuditCount: 0,
      errorKo: structured ? null : "구조화 응답 검증 실패",
      responseFingerprint: body.id ? `openai:${body.id}` : null,
      usage: openAiUsage(body),
    };
  } catch (err) {
    return {
      ok: false,
      provider: "openai",
      model,
      latencyMs: Date.now() - start,
      structuredOutputValid: false,
      writeToolAuditCount: 0,
      errorKo:
        err instanceof Error && err.name === "TimeoutError"
          ? "연결 시간 초과"
          : "OpenAI 서버 연결 실패",
      responseFingerprint: null,
    };
  }
}

async function testGemini(
  apiKey: string,
  model: string,
): Promise<ProviderConnectionTestResult> {
  const policy = evaluateExternalSideEffectPolicy("ai_provider", {
    mockTransport: globalThis.fetch,
  });
  if (!policy.allowed) {
    return { ok: false, provider: "gemini", model, summaryKo: policy.messageKo, errorKo: policy.messageKo, errorCategory: "network", httpStatus: 403, latencyMs: 0, usage: null } as unknown as ProviderConnectionTestResult;
  }
  const start = Date.now();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  try {
    if (!policy.mocked) recordActualOutboundTransportInvocation("ai_provider");
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [
              {
                text: 'Return JSON only: {"ok":true,"summary":"read-only canary"}',
              },
            ],
          },
        ],
        generationConfig: buildGeminiGenerationConfig({
          model,
          temperature: 0,
          maxOutputTokens: 80,
          responseMimeType: "application/json",
        }),
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const latencyMs = Date.now() - start;
    const body = (await response.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      }>;
      error?: { message?: string };
      usageMetadata?: {
        promptTokenCount?: unknown;
        candidatesTokenCount?: unknown;
        totalTokenCount?: unknown;
        cachedContentTokenCount?: unknown;
      };
    };
    if (!response.ok) {
      return {
        ok: false,
        provider: "gemini",
        model,
        latencyMs,
        structuredOutputValid: false,
        writeToolAuditCount: 0,
        errorKo: body.error?.message ?? `Gemini 오류 (${response.status})`,
        responseFingerprint: null,
        usage: geminiUsage(body),
      };
    }
    const text =
      body.candidates?.[0]?.content?.parts?.find(
        (part) => part.thought !== true && typeof part.text === "string",
      )?.text ?? "";
    let structured = false;
    try {
      const parsed = JSON.parse(text) as { ok?: boolean };
      structured = parsed.ok === true;
    } catch {
      structured = false;
    }
    return {
      ok: structured,
      provider: "gemini",
      model,
      latencyMs,
      structuredOutputValid: structured,
      writeToolAuditCount: 0,
      errorKo: structured ? null : "구조화 응답 검증 실패",
      responseFingerprint: structured ? `gemini:${model}:${latencyMs}` : null,
      usage: geminiUsage(body),
    };
  } catch (err) {
    return {
      ok: false,
      provider: "gemini",
      model,
      latencyMs: Date.now() - start,
      structuredOutputValid: false,
      writeToolAuditCount: 0,
      errorKo:
        err instanceof Error && err.name === "TimeoutError"
          ? "연결 시간 초과"
          : "Gemini 서버 연결 실패",
      responseFingerprint: null,
    };
  }
}

export async function runProviderConnectionTest(input: {
  provider: AiProviderId;
  apiKey: string;
  model: string;
  ownerUserId?: string;
}): Promise<ProviderConnectionTestResult> {
  const apiKey = input.apiKey.trim();
  const model = input.model.trim();
  if (!apiKey || !model) {
    return {
      ok: false,
      provider: input.provider,
      model,
      latencyMs: 0,
      structuredOutputValid: false,
      writeToolAuditCount: 0,
      errorKo: "API 키와 모델이 필요합니다.",
      responseFingerprint: null,
    };
  }
  const requestId = `provider-canary-${crypto.randomUUID()}`;
  if (!input.ownerUserId) {
    return {
      ok: false,
      provider: input.provider,
      model,
      latencyMs: 0,
      structuredOutputValid: false,
      writeToolAuditCount: 0,
      errorKo: "연결 테스트 전에 인증 사용자와 월간 추정 사용 한도를 확인해야 합니다.",
      responseFingerprint: null,
    };
  }
  let reservation: ReturnType<typeof reserveProviderSpend>;
  try {
    reservation = reserveProviderSpend({
      ownerUserId: input.ownerUserId,
      reasoningRequestId: requestId,
      turnId: null,
      provider: input.provider,
      model,
      maximumInputTokens: Buffer.byteLength(
        'Return JSON only: {"ok":true,"summary":"read-only canary"} Confirm readiness with the required JSON. No tools.',
        "utf8",
      ) + 1_024,
      maximumOutputTokens:
        input.provider === "openai" && openaiUsesMaxCompletionTokens(model)
          ? 400
          : 80,
    });
  } catch {
    reservation = { allowed: false, reason: "usage_unavailable" };
  }
  if (!reservation.allowed) {
    return {
      ok: false,
      provider: input.provider,
      model,
      latencyMs: 0,
      structuredOutputValid: false,
      writeToolAuditCount: 0,
      errorKo: reservation.reason === "budget_not_configured"
        ? "연결 테스트 전에 월간 추정 사용 한도를 설정해야 합니다."
        : reservation.reason === "pricing_unavailable"
          ? "선택한 모델의 공개 단가를 확인할 수 없어 추정 비용 한도를 안전하게 적용하지 못했습니다."
          : reservation.reason === "budget_exceeded"
            ? "이번 달 AI 추정 비용 한도에 도달했습니다. 다음 UTC 월 또는 한도 설정을 확인하세요."
            : "이번 달 사용량을 안전하게 추정할 수 없어 연결 테스트를 차단했습니다.",
      responseFingerprint: null,
    };
  }

  const result = input.provider === "openai"
    ? await testOpenAi(apiKey, model)
    : await testGemini(apiKey, model);
  if (input.ownerUserId) {
    try {
      recordProviderUsage({
        ownerUserId: input.ownerUserId,
        reasoningRequestId: requestId,
        turnId: null,
        provider: input.provider,
        model,
        inputTokens: result.usage?.inputTokens ?? null,
        outputTokens: result.usage?.outputTokens ?? null,
        totalTokens: result.usage?.totalTokens ?? null,
        cachedInputTokens: result.usage?.cachedInputTokens,
      });
    } catch {
      // A reserved request remains conservatively held if settlement cannot persist.
    }
  }
  return result;
}
