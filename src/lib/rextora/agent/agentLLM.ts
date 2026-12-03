/**
 * Agent LLM orchestration — selects provider, calls adapter,
 * handles timeouts, validates output, manages in-process cache.
 *
 * SERVER-SIDE ONLY. Never imports client components.
 */

import crypto from "node:crypto";
import { getProviderConfig } from "./providerConfig";
import { OpenAIAdapter } from "./providers/openaiAdapter";
import { GeminiAdapter } from "./providers/geminiAdapter";
import type { EvidencePackage, LLMInterpretation, LLMResult } from "./llmTypes";
import { LOCAL_ONLY_INTENTS } from "./llmTypes";
import type { AgentIntentType } from "./types";
import { buildInterpretationPrompt } from "./providers/promptBuilder";
import {
  recordProviderUsage,
  reserveProviderSpend,
} from "./v2/providers/providerUsageLedger";

const CALL_TIMEOUT_MS = 12_000;

// ─── In-process response cache ───────────────────────────────────────────────
// Keyed on hash of intentType + query + fact values. Max 60-second TTL.
// Never includes secret values in key.

interface CacheEntry {
  result: LLMInterpretation;
  usageRecordStatus: "not_applicable" | "recorded" | "failed";
  expiresAt: number;
}

const responseCache = new Map<string, CacheEntry>();

function buildCacheKey(evidence: EvidencePackage): string {
  const factStr = evidence.facts.map((f) => `${f.labelKo}:${f.value}`).join("|");
  return `${evidence.intentType}::${evidence.query}::${factStr}`;
}

function getCached(key: string): CacheEntry | null {
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    responseCache.delete(key);
    return null;
  }
  return { ...entry, result: { ...entry.result, cached: true } };
}

function setCached(
  key: string,
  result: LLMInterpretation,
  usageRecordStatus: CacheEntry["usageRecordStatus"],
): void {
  responseCache.set(key, {
    result,
    usageRecordStatus,
    expiresAt: Date.now() + 60_000, // 60-second TTL
  });
  // Prevent unbounded growth — keep max 100 entries
  if (responseCache.size > 100) {
    const firstKey = responseCache.keys().next().value;
    if (firstKey !== undefined) responseCache.delete(firstKey);
  }
}

// ─── Provider selection ───────────────────────────────────────────────────────

function selectAdapter() {
  const config = getProviderConfig();
  if (config.provider === "openai" && config.openaiConfigured) {
    return new OpenAIAdapter(config.openaiModel);
  }
  if (config.provider === "gemini" && config.geminiConfigured) {
    return new GeminiAdapter(config.geminiModel);
  }
  return null; // local fallback
}

// ─── LLM response schema validation ──────────────────────────────────────────
// The LLM must return Korean text. Validate it isn't garbage.

function validateLLMText(text: string): boolean {
  if (!text || typeof text !== "string") return false;
  if (text.length < 10 || text.length > 800) return false;
  // Must contain at least some Korean characters
  const koreanRegex = /[\uAC00-\uD7AF]/;
  return koreanRegex.test(text);
}

// ─── Main LLM call ────────────────────────────────────────────────────────────

export interface LLMCallResult {
  interpretationKo: string;
  source: "llm" | "local";
  providerMeta?: {
    provider: string;
    model: string;
    latencyMs: number;
    tokens?: { input: number; output: number; total: number };
    cached?: boolean;
    usageRecordStatus?: "not_applicable" | "recorded" | "failed";
    errorKo?: string;
  };
}

/**
 * Calls the configured LLM provider with the evidence package.
 * Returns the LLM interpretation if successful, or signals local fallback.
 * Never throws — all errors are normalised into the result.
 */
export async function callLLM(
  evidence: EvidencePackage,
  localFallback: string,
  options?: {
    ownerUserId?: string;
    turnId?: string | null;
    /** Server-resolved session used only for later durable research attribution. */
    sessionId?: string | null;
    /** Caller-generated so the route can link usage only after receipt verification. */
    reasoningRequestId?: string;
  },
): Promise<LLMCallResult> {
  // 1. Skip LLM for local-only intents
  if (LOCAL_ONLY_INTENTS.includes(evidence.intentType as AgentIntentType)) {
    return { interpretationKo: localFallback, source: "local" };
  }

  // 2. Select adapter — null means no provider configured
  const adapter = selectAdapter();
  if (!adapter) {
    return { interpretationKo: localFallback, source: "local" };
  }

  // 3. Check cache
  const cacheKey = buildCacheKey(evidence);
  const cached = getCached(cacheKey);
  if (cached) {
    return {
      interpretationKo: cached.result.text,
      source: "llm",
      providerMeta: {
        provider: cached.result.provider,
        model: cached.result.model,
        latencyMs: cached.result.latencyMs,
        tokens: cached.result.tokens,
        cached: cached.result.cached,
        usageRecordStatus: cached.usageRecordStatus,
      },
    };
  }

  const reasoningRequestId = options?.reasoningRequestId?.trim() || `legacy-agent-${crypto.randomUUID()}`;
  if (!options?.ownerUserId) {
    return {
      interpretationKo: localFallback,
      source: "local",
      providerMeta: {
        provider: adapter.name,
        model: adapter.model,
        latencyMs: 0,
        errorKo: "AI 제공자 요청 전에 인증 사용자와 월간 추정 사용 한도를 설정해야 합니다.",
      },
    };
  }
  let reservation;
  try {
    const promptMessages = buildInterpretationPrompt(evidence);
    reservation = reserveProviderSpend({
      ownerUserId: options.ownerUserId,
      reasoningRequestId,
      turnId: options.turnId ?? null,
      sessionId: options.sessionId ?? null,
      provider: adapter.name,
      model: adapter.model,
      maximumInputTokens:
        promptMessages.reduce(
          (total, message) => total + Buffer.byteLength(message.content, "utf8"),
          0,
        ) + 1_024,
      maximumOutputTokens: 250,
    });
  } catch {
    reservation = { allowed: false as const, reason: "usage_unavailable" as const };
  }
  if (!reservation.allowed) {
    return {
      interpretationKo: localFallback,
      source: "local",
      providerMeta: {
        provider: adapter.name,
        model: adapter.model,
        latencyMs: 0,
        errorKo: reservation.reason === "budget_not_configured"
          ? "AI 제공자 요청 전에 월간 추정 사용 한도를 설정해야 합니다."
          : reservation.reason === "pricing_unavailable"
            ? "선택한 모델의 공개 단가를 확인할 수 없어 추정 비용 한도를 안전하게 적용하지 못했습니다."
            : reservation.reason === "budget_exceeded"
              ? "이번 달 AI 추정 비용 한도에 도달했습니다. 다음 UTC 월 또는 한도 설정을 확인하세요."
              : "이번 달 사용량을 안전하게 추정할 수 없어 AI 요청을 차단했습니다.",
      },
    };
  }

  // 4. Call provider with timeout
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS);

  let result: LLMResult;
  try {
    result = await adapter.call(evidence, controller.signal);
  } catch {
    clearTimeout(timer);
    let usageRecordStatus: CacheEntry["usageRecordStatus"] = "not_applicable";
    if (options?.ownerUserId) {
      try {
        recordProviderUsage({
          ownerUserId: options.ownerUserId,
          reasoningRequestId,
          turnId: options.turnId ?? null,
          sessionId: options.sessionId ?? null,
          provider: adapter.name,
          model: adapter.model,
          inputTokens: null,
          outputTokens: null,
          totalTokens: null,
        });
        usageRecordStatus = "recorded";
      } catch { usageRecordStatus = "failed"; }
    }
    return {
      interpretationKo: localFallback,
      source: "local",
      providerMeta: {
        provider: adapter.name,
        model: adapter.model,
        latencyMs: 0,
        usageRecordStatus,
        errorKo: "예기치 않은 오류",
      },
    };
  }
  clearTimeout(timer);

  let usageRecordStatus: CacheEntry["usageRecordStatus"] = "not_applicable";
  if (options?.ownerUserId) {
    const usage = result.ok
      ? result.interpretation.tokens
        ? {
            inputTokens: result.interpretation.tokens.input,
            outputTokens: result.interpretation.tokens.output,
            totalTokens: result.interpretation.tokens.total,
          }
        : null
      : result.usage
        ? {
            inputTokens: result.usage.input,
            outputTokens: result.usage.output,
            totalTokens: result.usage.total,
          }
        : null;
    try {
      recordProviderUsage({
        ownerUserId: options.ownerUserId,
        reasoningRequestId,
        turnId: options.turnId ?? null,
        sessionId: options.sessionId ?? null,
        provider: adapter.name,
        model: adapter.model,
        inputTokens: usage?.inputTokens ?? null,
        outputTokens: usage?.outputTokens ?? null,
        totalTokens: usage?.totalTokens ?? null,
      });
      usageRecordStatus = "recorded";
    } catch { usageRecordStatus = "failed"; }
  }

  // 5. Handle failure — always fall back to local, never crash
  if (!result.ok) {
    return {
      interpretationKo: localFallback,
      source: "local",
      providerMeta: {
        provider: result.provider,
        model: adapter.model,
        latencyMs: 0,
        usageRecordStatus,
        errorKo: result.errorKo,
      },
    };
  }

  // 6. Validate LLM output
  if (!validateLLMText(result.interpretation.text)) {
    return {
      interpretationKo: localFallback,
      source: "local",
      providerMeta: {
        provider: adapter.name,
        model: adapter.model,
        latencyMs: result.interpretation.latencyMs,
        usageRecordStatus,
        errorKo: "LLM 응답 형식 오류",
      },
    };
  }

  // 7. Cache and return
  setCached(cacheKey, result.interpretation, usageRecordStatus);
  return {
    interpretationKo: result.interpretation.text,
    source: "llm",
    providerMeta: {
      provider: result.interpretation.provider,
      model: result.interpretation.model,
      latencyMs: result.interpretation.latencyMs,
      tokens: result.interpretation.tokens,
      usageRecordStatus,
    },
  };
}

// ─── Health check ─────────────────────────────────────────────────────────────

export async function runProviderHealthChecks(ownerUserId?: string) {
  const config = getProviderConfig();
  const results: Array<{
    provider: string;
    model: string;
    configured: boolean;
    ok?: boolean;
    latencyMs?: number;
    errorKo?: string;
  }> = [];

  const checks = [
    {
      provider: "openai" as const,
      configured: config.openaiConfigured,
      model: config.openaiModel,
      maximumOutputTokens: 16,
      run: () => new OpenAIAdapter(config.openaiModel).healthCheck(),
    },
    {
      provider: "gemini" as const,
      configured: config.geminiConfigured,
      model: config.geminiModel,
      maximumOutputTokens: 16,
      run: () => new GeminiAdapter(config.geminiModel).healthCheck(),
    },
  ];

  for (const check of checks) {
    if (!check.configured) {
      results.push({ provider: check.provider, model: check.model, configured: false });
      continue;
    }
    if (!ownerUserId?.trim()) {
      results.push({
        provider: check.provider,
        model: check.model,
        configured: true,
        ok: false,
        latencyMs: 0,
        errorKo: "인증 사용자와 월간 추정 사용 한도를 확인할 수 없어 AI 제공자 요청을 차단했습니다.",
      });
      continue;
    }

    const reasoningRequestId = `legacy-health-${crypto.randomUUID()}`;
    let reservation;
    try {
      reservation = reserveProviderSpend({
        ownerUserId,
        reasoningRequestId,
        turnId: null,
        provider: check.provider,
        model: check.model,
        maximumInputTokens: 1_024,
        maximumOutputTokens: check.maximumOutputTokens,
      });
    } catch {
      reservation = { allowed: false as const, reason: "usage_unavailable" as const };
    }
    if (!reservation.allowed) {
      const errorKo = reservation.reason === "budget_not_configured"
        ? "AI 제공자 상태 확인 전에 월간 추정 사용 한도를 설정해야 합니다."
        : reservation.reason === "pricing_unavailable"
          ? "선택한 모델의 공개 단가를 확인할 수 없어 AI 제공자 상태 확인을 차단했습니다."
          : reservation.reason === "budget_exceeded"
            ? "이번 달 AI 추정 비용 한도에 도달해 제공자 상태 확인을 차단했습니다."
            : "이번 달 사용량을 안전하게 추정할 수 없어 제공자 상태 확인을 차단했습니다.";
      results.push({
        provider: check.provider,
        model: check.model,
        configured: true,
        ok: false,
        latencyMs: 0,
        errorKo,
      });
      continue;
    }

    let result: Awaited<ReturnType<typeof check.run>>;
    try {
      result = await check.run();
    } catch {
      result = {
        ok: false,
        provider: check.provider,
        model: check.model,
        latencyMs: 0,
        errorKo: "제공자 상태 확인 요청을 완료하지 못했습니다.",
      };
    }
    // These legacy health-check adapters do not expose token usage. Keep the
    // preflight reservation conservatively held rather than claiming zero cost.
    try {
      recordProviderUsage({
        ownerUserId,
        reasoningRequestId,
        turnId: null,
        provider: check.provider,
        model: check.model,
        inputTokens: result.usage?.input ?? null,
        outputTokens: result.usage?.output ?? null,
        totalTokens: result.usage?.total ?? null,
      });
    } catch {
      // A failed settlement leaves the durable reservation in place.
    }
    results.push({ ...result, configured: true });
  }

  return results;
}
