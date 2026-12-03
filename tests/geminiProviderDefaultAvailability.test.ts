import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GEMINI_FALLBACK_STABLE } from "@/src/lib/rextora/agent/agentModelDefaults";
import { snapshotProviderUsagePrice } from "@/src/lib/rextora/agent/v2/providers/providerUsagePricing";
import { buildGeminiGenerationConfig } from "@/src/lib/rextora/agent/v2/providers/geminiRequestConfig";
import { runProviderConnectionTest } from "@/src/lib/rextora/agent/v2/providers/providerConnectionTest";
import { emptyEntityMemory } from "@/src/lib/rextora/agent/conversationContext";
import { buildReasoningInput, runReasoningEngine } from "@/src/lib/rextora/agent/v2/reasoning/reasoningEngine";
import { loadAiProviderSettings, saveAiProviderSettings } from "@/src/lib/rextora/agent/v2/providers/providerSettingsStore";
import { invalidateJsonStoreCache } from "@/src/lib/rextora/storage/jsonStore";
import {
  SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
  SEARCH_FAMILY_LABELS_KO,
  searchFamilyGatePassClaim,
  searchFamilyGatePassPrediction,
} from "@/src/lib/rextora/agent/v2/research/hypothesisOutcomeEvaluation";

let dataRoot = "";
let previousDataRoot: string | undefined;
let previousUsageRoot: string | undefined;
let previousSpendCap: string | undefined;
let previousPreferredProvider: string | undefined;
let previousGeminiKey: string | undefined;

beforeEach(() => {
  previousDataRoot = process.env.REXTORA_DATA_DIR;
  previousUsageRoot = process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR;
  previousSpendCap = process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
  previousPreferredProvider = process.env.AI_AGENT_PROVIDER;
  previousGeminiKey = process.env.GEMINI_API_KEY;
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-gemini-default-"));
  process.env.REXTORA_DATA_DIR = dataRoot;
  process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = path.join(dataRoot, "usage");
  process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "1";
  invalidateJsonStoreCache();
});

afterEach(() => {
  if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
  else process.env.REXTORA_DATA_DIR = previousDataRoot;
  if (previousUsageRoot === undefined) delete process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR;
  else process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = previousUsageRoot;
  if (previousSpendCap === undefined) delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
  else process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = previousSpendCap;
  if (previousPreferredProvider === undefined) delete process.env.AI_AGENT_PROVIDER;
  else process.env.AI_AGENT_PROVIDER = previousPreferredProvider;
  if (previousGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = previousGeminiKey;
  invalidateJsonStoreCache();
  vi.unstubAllGlobals();
  fs.rmSync(dataRoot, { recursive: true, force: true });
});

describe("new Gemini provider defaults", () => {
  it("uses the current generally available model recommended for new projects", () => {
    expect(GEMINI_FALLBACK_STABLE).toBe("gemini-3.5-flash-lite");
  });

  it("uses the new default for fresh settings and preserves an existing user selection", () => {
    expect(loadAiProviderSettings().gemini.selectedModel).toBe("gemini-3.5-flash-lite");

    saveAiProviderSettings({ gemini: { selectedModel: "gemini-2.5-flash" } });
    expect(loadAiProviderSettings().gemini.selectedModel).toBe("gemini-2.5-flash");
    expect(fs.existsSync(path.join(dataRoot, "ai-provider-settings.json"))).toBe(true);
  });

  it("has a published standard-text price snapshot for the default model", () => {
    expect(snapshotProviderUsagePrice({
      provider: "gemini",
      model: GEMINI_FALLBACK_STABLE,
      inputTokens: 1_000,
      outputTokens: 100,
    })).toMatchObject({
      pricingId: "gemini:gemini-3.5-flash-lite:standard-text:2026-10-24",
      pricingAsOf: "2026-10-24",
      inputUsdPerMillionTokens: 0.3,
      outputUsdPerMillionTokens: 2.5,
      estimatedCostUsd: 0.00055,
      pricingSourceUrl: "https://ai.google.dev/gemini-api/docs/pricing",
    });
  });

  it("omits deprecated sampling and thinking-budget fields for Gemini 3+ requests", () => {
    expect(buildGeminiGenerationConfig({
      model: GEMINI_FALLBACK_STABLE,
      maxOutputTokens: 500,
      temperature: 0.2,
      responseMimeType: "application/json",
    })).toEqual({
      maxOutputTokens: 500,
      responseMimeType: "application/json",
    });
  });

  it("retains the legacy generation settings for Gemini 2.5 selections", () => {
    expect(buildGeminiGenerationConfig({
      model: "gemini-2.5-flash",
      maxOutputTokens: 80,
      temperature: 0,
    })).toEqual({
      maxOutputTokens: 80,
      temperature: 0,
      thinkingConfig: { thinkingBudget: 0 },
    });
  });

  it("omits deprecated fields for unversioned catalog model aliases", () => {
    expect(buildGeminiGenerationConfig({
      model: "gemini-flash-latest",
      maxOutputTokens: 120,
      temperature: 0.1,
    })).toEqual({ maxOutputTokens: 120 });
  });

  it("sends the new Gemini settings canary using only compatible structured-output fields", async () => {
    let requestBody: { generationConfig?: Record<string, unknown> } | null = null;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body)) as { generationConfig?: Record<string, unknown> };
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: '{"ok":true,"summary":"read-only canary"}' }] } }],
        usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 8, totalTokenCount: 48 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await runProviderConnectionTest({
      provider: "gemini",
      apiKey: "unit-test-only-key",
      model: GEMINI_FALLBACK_STABLE,
      ownerUserId: "gemini-default-canary-owner",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: true, structuredOutputValid: true, writeToolAuditCount: 0 });
    expect(requestBody?.generationConfig).toEqual({
      maxOutputTokens: 80,
      responseMimeType: "application/json",
    });
  });

  it("uses the new default in the bounded AI reasoning request without legacy fields", async () => {
    process.env.AI_AGENT_PROVIDER = "gemini";
    process.env.GEMINI_API_KEY = "unit-test-only-key";
    let requestUrl = "";
    let requestBody: { model?: string; generationConfig?: Record<string, unknown> } | null = null;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      requestUrl = url;
      requestBody = JSON.parse(String(init?.body)) as {
        model?: string;
        generationConfig?: Record<string, unknown>;
      };
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({
          goal: "prepare_search_plan",
          decision: "BTCUSDT 15분봉 연구 계획을 준비합니다.",
          decisionReason: "가설은 실행 전 검토가 필요합니다.",
          recommendedAction: "실험 범위와 검증 한계를 확인하세요.",
          confidence: 0.9,
          researchHypotheses: ["order_block", "fvg"].map((patternSpaceId) => ({
            titleKo: `${patternSpaceId} 가설`,
            hypothesisKo: searchFamilyGatePassClaim(SEARCH_FAMILY_LABELS_KO[patternSpaceId]!),
            rationaleKo: "검증 전 가정입니다.",
            testablePredictionKo: searchFamilyGatePassPrediction(SEARCH_FAMILY_LABELS_KO[patternSpaceId]!),
            falsificationCriteriaKo: SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
            assumptionsKo: [],
            patternSpaceId,
          })),
        }) }] } }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 80, totalTokenCount: 180 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await runReasoningEngine(buildReasoningInput({
      userId: "gemini-default-reasoning-owner",
      query: "BTCUSDT 15분봉 연구 계획을 준비해",
      sessionId: null,
      intentType: "prepare_search_plan",
      goal: "plan_search",
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
    }), { turnId: "gemini-default-reasoning-turn" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(requestUrl).toContain(`/models/${GEMINI_FALLBACK_STABLE}:generateContent`);
    expect(requestBody?.generationConfig).toEqual({
      maxOutputTokens: expect.any(Number),
      responseMimeType: "application/json",
    });
    expect(result.providerAttempted).toBe(true);
    expect(result.usedFallback, JSON.stringify({
      errorCategory: result.providerErrorCategory,
      schemaIssues: result.providerSchemaIssueCodes,
    })).toBe(false);
    expect(result.artifact.provider).toBe("gemini");
  });
});
