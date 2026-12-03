import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH as patchProviderUsage } from "@/app/api/rextora/agent/provider-usage/route";
import { authedRequest, ensureTestUser } from "./helpers/authSession";

vi.mock("@/src/lib/rextora/agent/providerConfig", () => ({
  getProviderConfig: (selection?: { provider?: "openai" | "gemini" | null }) => ({
    provider: selection?.provider ?? "openai",
    openaiConfigured: process.env.TEST_OPENAI_PROVIDER_CONFIGURED !== "false",
    geminiConfigured: selection?.provider === "gemini" && process.env.TEST_GEMINI_PROVIDER_CONFIGURED !== "false",
    openaiModel: "gpt-5-mini",
    geminiModel: "gemini-2.5-flash",
  }),
  getProviderKey: () => "unit-test-only-key",
}));

vi.mock("@/src/lib/rextora/agent/v2/providers/providerCatalog", () => ({
  listProviderModels: async (provider: "openai" | "gemini") => [{
    id: provider === "gemini" ? "gemini-2.5-flash" : "gpt-5-mini",
    labelKo: "테스트 모델",
    provider,
    supportsStructuredOutput: true,
    supportsGenerateContent: true,
    profile: "conversation",
  }],
  isModelInCatalog: (provider: string, modelId: string, models: Array<{ provider: string; id: string }>) =>
    models.some((model) => model.provider === provider && model.id === modelId),
}));

import { emptyEntityMemory } from "@/src/lib/rextora/agent/conversationContext";
import { buildReasoningInput, runReasoningEngine } from "@/src/lib/rextora/agent/v2/reasoning/reasoningEngine";
import { clearReasoningRequestCache } from "@/src/lib/rextora/agent/v2/reasoning/reasoningRequestRegistry";
import { buildResponseFromReasoning } from "@/src/lib/rextora/agent/v2/reasoning/reasoningResponseBuilder";
import {
  readProviderMonthlySpendBudgetStatus,
  readProviderUsageSummary,
  recordProviderUsage,
  setOwnerMonthlyEstimatedSpendCapUsd,
} from "@/src/lib/rextora/agent/v2/providers/providerUsageLedger";
import { runProviderConnectionTest } from "@/src/lib/rextora/agent/v2/providers/providerConnectionTest";

let root = "";
const previousEnvironment = new Map<string, string | undefined>();
const environmentKeys = [
  "REXTORA_AGENT_PROVIDER_USAGE_DIR",
  "REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD",
  "REXTORA_REASONING_AUDIT_DIR",
  "REXTORA_DATA_DIR",
  "TEST_OPENAI_PROVIDER_CONFIGURED",
  "TEST_GEMINI_PROVIDER_CONFIGURED",
] as const;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-accounting-"));
  for (const key of environmentKeys) previousEnvironment.set(key, process.env[key]);
  process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = path.join(root, "usage");
  process.env.REXTORA_REASONING_AUDIT_DIR = path.join(root, "audit");
  process.env.REXTORA_DATA_DIR = path.join(root, "data");
  process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "1";
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const key of environmentKeys) {
    const value = previousEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  previousEnvironment.clear();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("Agent V2 provider token accounting", () => {
  it.each([
    { provider: "openai" as const, model: "gpt-5-mini", envKey: "TEST_OPENAI_PROVIDER_CONFIGURED" },
    { provider: "gemini" as const, model: "gemini-2.5-flash", envKey: "TEST_GEMINI_PROVIDER_CONFIGURED" },
  ])("does not reserve spend when $provider is not configured", async ({ provider, model, envKey }) => {
    process.env[envKey] = "false";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await runReasoningEngine(buildReasoningInput({
      userId: "provider-unconfigured-owner",
      query: "이 연구 요청을 검토해줘",
      sessionId: null,
      intentType: "unknown",
      goal: null,
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      conversationMode: "DIRECT_ANSWER",
    }), {
      turnId: `provider-unconfigured-${provider}-turn`,
      sessionSelection: { provider, model },
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.providerAttempted).toBe(false);
    expect(result.providerErrorCategory).toBe("provider_not_configured");
    expect(readProviderUsageSummary("provider-unconfigured-owner").requestCount).toBe(0);
  });

  it("blocks a settings canary before external traffic when no spend cap is configured", async () => {
    delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await runProviderConnectionTest({
      provider: "openai",
      apiKey: "isolated-test-key",
      model: "gpt-5-mini",
      ownerUserId: "canary-owner-without-cap",
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.ok).toBe(false);
    expect(result.errorKo).toContain("한도를 설정");
    expect(readProviderUsageSummary("canary-owner-without-cap").requestCount).toBe(0);
  });

  it("blocks a research-plan provider request before external traffic when its frozen run cap is exhausted", async () => {
    setOwnerMonthlyEstimatedSpendCapUsd("research-cap-provider-owner", 1, 0);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await runReasoningEngine(buildReasoningInput({
      userId: "research-cap-provider-owner",
      query: "이 연구 계획을 세워줘",
      sessionId: "research-cap-provider-session",
      intentType: "unknown",
      goal: null,
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      conversationMode: "PLAN_AND_APPROVE",
      allowedToolIds: ["search.create"],
      researchBudgetScopeEligible: true,
    }), {
      turnId: "research-cap-provider-turn",
      sessionSelection: { provider: "openai", model: "gpt-5-mini" },
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.providerAttempted).toBe(false);
    expect(result.providerErrorCategory).toBe("provider_research_spend_budget_blocked");
    expect(result.providerSpendBudgetEstimate).toMatchObject({
      researchRunLimitUsd: 0,
      researchRunCommittedUsd: 0,
    });
    expect(readProviderUsageSummary("research-cap-provider-owner").requestCount).toBe(0);
  });

  it("records provider-reported usage under the authenticated owner after a real provider response", async () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "1";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
      usage: {
        prompt_tokens: 1_240,
        completion_tokens: 192,
        total_tokens: 1_432,
        prompt_tokens_details: { cached_tokens: 900 },
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await runReasoningEngine(buildReasoningInput({
      userId: "provider-usage-owner",
      query: "이 연구 요청을 검토해줘",
      sessionId: null,
      intentType: "unknown",
      goal: null,
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      conversationMode: "DIRECT_ANSWER",
    }), { turnId: "provider-usage-turn" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.providerAttempted).toBe(true);
    expect(result.providerUsed).toBe("openai");
    expect(result.providerUsage).toEqual({
      inputTokens: 1_240,
      outputTokens: 192,
      totalTokens: 1_432,
      cachedInputTokens: 900,
    });
    expect(result.usageRecordStatus).toBe("recorded");
    expect(readProviderUsageSummary("provider-usage-owner")).toMatchObject({
      requestCount: 1,
      usageReportedCount: 1,
      inputTokens: 1_240,
      outputTokens: 192,
      totalTokens: 1_432,
      cachedInputTokens: 900,
      cachedInputTokenReportedCount: 1,
      actualCostUsd: null,
      costStatus: "not_priced",
    });
  });

  it("does not repeat a provider request when the same owner session turn is retried after process loss", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 48, completion_tokens: 16, total_tokens: 64 },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const ownerUserId = "provider-retry-process-loss-owner";
    const sessionId = "provider-retry-process-loss-session";
    const turnId = "provider-retry-process-loss-turn";
    const makeInput = () => buildReasoningInput({
      userId: ownerUserId,
      query: "이 연구 요청을 검토해줘",
      sessionId,
      intentType: "unknown",
      goal: null,
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      conversationMode: "DIRECT_ANSWER",
    });

    const first = await runReasoningEngine(makeInput(), {
      turnId,
      requestAttemptId: "provider-retry-process-loss-attempt-1",
    });
    expect(first.providerAttempted).toBe(true);
    // Simulate a restarted Node process losing its in-memory turn cache while
    // keeping the durable, isolated provider-usage ledger intact.
    clearReasoningRequestCache();
    const retry = await runReasoningEngine(makeInput(), {
      turnId,
      requestAttemptId: "provider-retry-process-loss-attempt-2",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(retry.providerAttempted).toBe(false);
    expect(readProviderUsageSummary(ownerUserId).requestCount).toBe(1);
  });

  it("keeps concurrent retry attempts on one stable conversation turn within one provider reservation", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 32, completion_tokens: 12, total_tokens: 44 },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const ownerUserId = "provider-concurrent-retry-owner";
    const sessionId = "provider-concurrent-retry-session";
    const turnId = "provider-concurrent-retry-turn";
    const makeInput = () => buildReasoningInput({
      userId: ownerUserId,
      query: "이 연구 요청을 검토해줘",
      sessionId,
      intentType: "unknown",
      goal: null,
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      conversationMode: "DIRECT_ANSWER",
    });

    const results = await Promise.all([
      runReasoningEngine(makeInput(), { turnId, requestAttemptId: "provider-concurrent-attempt-1" }),
      runReasoningEngine(makeInput(), { turnId, requestAttemptId: "provider-concurrent-attempt-2" }),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(results.filter((result) => result.providerAttempted)).toHaveLength(1);
    expect(readProviderUsageSummary(ownerUserId).requestCount).toBe(1);
  });

  it("deduplicates a scoped owner turn even when no persisted session exists", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 48, completion_tokens: 16, total_tokens: 64 },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const ownerUserId = "provider-retry-no-session-owner";
    const turnId = "provider-retry-no-session-turn";
    const makeInput = () => buildReasoningInput({
      userId: ownerUserId,
      query: "이 연구 요청을 검토해줘",
      sessionId: null,
      intentType: "unknown",
      goal: null,
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      conversationMode: "DIRECT_ANSWER",
    });

    const first = await runReasoningEngine(makeInput(), { turnId });
    expect(first.providerAttempted).toBe(true);
    clearReasoningRequestCache();
    const retry = await runReasoningEngine(makeInput(), { turnId });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(retry.providerAttempted).toBe(false);
    expect(readProviderUsageSummary(ownerUserId).requestCount).toBe(1);
  });

  it("does not reuse a cached reasoning result across owner sessions that reuse a turn id", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 48, completion_tokens: 16, total_tokens: 64 },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const turnId = "reused-client-turn-id";
    const makeInput = (userId: string, sessionId: string) => buildReasoningInput({
      userId,
      query: "이 연구 요청을 검토해줘",
      sessionId,
      intentType: "unknown",
      goal: null,
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      conversationMode: "DIRECT_ANSWER",
    });

    const ownerA = await runReasoningEngine(makeInput("reuse-owner-a", "reuse-session-a"), { turnId });
    const ownerB = await runReasoningEngine(makeInput("reuse-owner-b", "reuse-session-b"), { turnId });
    const otherSession = await runReasoningEngine(makeInput("reuse-owner-a", "reuse-session-a-2"), { turnId });

    expect(ownerA.artifact.reasoningId).not.toBe(ownerB.artifact.reasoningId);
    expect(ownerB.artifact.reasoningId).not.toBe(otherSession.artifact.reasoningId);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(readProviderUsageSummary("reuse-owner-a").requestCount).toBe(2);
    expect(readProviderUsageSummary("reuse-owner-b").requestCount).toBe(1);
  });

  it("keeps the preflight reservation charged when provider timeout leaves usage unknown", async () => {
    const fetchMock = vi.fn(async () => {
      const error = new Error("simulated provider timeout");
      error.name = "AbortError";
      throw error;
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await runReasoningEngine(buildReasoningInput({
      userId: "provider-timeout-usage-owner",
      query: "이 연구 요청을 검토해줘",
      sessionId: "provider-timeout-usage-session",
      intentType: "unknown",
      goal: null,
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      conversationMode: "DIRECT_ANSWER",
    }), { turnId: "provider-timeout-usage-turn" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      providerAttempted: true,
      providerErrorCategory: "provider_timeout",
      usedFallback: true,
      providerUsage: null,
      usageRecordStatus: "recorded",
    });
    expect(readProviderUsageSummary("provider-timeout-usage-owner")).toMatchObject({
      requestCount: 1,
      usageReportedCount: 0,
      usageUnavailableCount: 1,
      estimatedCostUsd: null,
      actualCostUsd: null,
    });
    expect(readProviderMonthlySpendBudgetStatus("provider-timeout-usage-owner").reservedUsd)
      .toBeGreaterThan(0);
  });

  it("reports a failed durable usage write after an external response instead of treating it as recorded", async () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "1";
    const usagePath = process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR!;
    const fetchMock = vi.fn(async () => {
      // The preflight reservation has persisted before traffic; break the
      // disposable ledger only after the simulated provider response starts.
      fs.rmSync(usagePath, { recursive: true, force: true });
      fs.writeFileSync(usagePath, "not-a-directory");
      return new Response(JSON.stringify({
        choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 48, completion_tokens: 16, total_tokens: 64 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await runReasoningEngine(buildReasoningInput({
      userId: "provider-usage-write-failure-owner",
      query: "이 연구 요청을 검토해줘",
      sessionId: null,
      intentType: "unknown",
      goal: null,
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      conversationMode: "DIRECT_ANSWER",
    }), { turnId: "provider-usage-write-failure-turn" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.providerAttempted).toBe(true);
    expect(result.providerUsage).toEqual({ inputTokens: 48, outputTokens: 16, totalTokens: 64 });
    expect(result.usageRecordStatus).toBe("failed");
    const response = buildResponseFromReasoning({
      intentType: "unknown",
      facts: [],
      artifact: result.artifact,
      context: null,
      entities: emptyEntityMemory(),
      usageRecordStatus: result.usageRecordStatus,
    });
    expect(response.providerMeta?.usageRecordStatus).toBe("failed");
  });

  it("preserves Gemini provider-reported usage from usageMetadata", async () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "1";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: "{}" }] } }],
      usageMetadata: {
        promptTokenCount: 880,
        candidatesTokenCount: 128,
        // 80 thinking tokens are billed at the output rate in addition to candidates.
        totalTokenCount: 1_088,
        cachedContentTokenCount: 600,
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await runReasoningEngine(buildReasoningInput({
      userId: "provider-usage-owner",
      query: "이 연구 요청을 검토해줘",
      sessionId: null,
      intentType: "unknown",
      goal: null,
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      conversationMode: "DIRECT_ANSWER",
    }), {
      turnId: "provider-usage-gemini-turn",
      sessionSelection: { provider: "gemini", model: "gemini-2.5-flash" },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.providerUsed).toBe("gemini");
    expect(result.providerUsage).toEqual({
      inputTokens: 880,
      outputTokens: 128,
      totalTokens: 1_088,
      cachedInputTokens: 600,
    });
    expect(readProviderUsageSummary("provider-usage-owner")).toMatchObject({
      requestCount: 1,
      usageReportedCount: 1,
      inputTokens: 880,
      outputTokens: 128,
      totalTokens: 1_088,
      cachedInputTokens: 600,
      cachedInputTokenReportedCount: 1,
      estimatedCostUsd: 0.000622,
      actualCostUsd: null,
    });
  });

  it("blocks provider traffic before fetch when the monthly estimate cap is exhausted", async () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await runReasoningEngine(buildReasoningInput({
      userId: "provider-usage-owner",
      query: "이 연구 요청을 검토해줘",
      sessionId: null,
      intentType: "unknown",
      goal: null,
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      conversationMode: "DIRECT_ANSWER",
    }), { turnId: "provider-usage-budget-blocked" });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.providerAttempted).toBe(false);
    expect(result.providerErrorKo).toContain("추정 비용 한도");
    expect(result.providerSpendBudgetEstimate).toMatchObject({
      configuredLimitUsd: 0,
      monthUtc: expect.any(String),
    });
    expect(result.providerSpendBudgetEstimate?.requestMaximumUsd).toBeGreaterThan(0);
    expect(result.providerSpendBudgetEstimate?.minimumLimitUsd).toBe(
      result.providerSpendBudgetEstimate?.requestMaximumUsd,
    );
    expect(readProviderUsageSummary("provider-usage-owner").requestCount).toBe(0);

    const response = buildResponseFromReasoning({
      intentType: "unknown",
      facts: [],
      artifact: result.artifact,
      context: null,
      entities: emptyEntityMemory(),
      providerErrorCategory: result.providerErrorCategory,
      providerSpendBudgetEstimate: result.providerSpendBudgetEstimate,
    });
    expect(response.providerMeta?.spendBudgetEstimate).toEqual(result.providerSpendBudgetEstimate);
  });

  it("applies an authenticated owner cap PATCH to the next reasoning request before provider dispatch", async () => {
    const owner = await ensureTestUser("operator");
    const capResponse = await patchProviderUsage(await authedRequest(
      "http://localhost/api/rextora/agent/provider-usage",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ monthlyLimitUsd: 0 }),
      },
      "operator",
    ));

    expect(capResponse.status).toBe(200);
    expect(await capResponse.json()).toMatchObject({
      ok: true,
      monthlySpendBudget: { ownerLimitUsd: 0, limitUsd: 0 },
    });

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await runReasoningEngine(buildReasoningInput({
      userId: owner.user.userId,
      query: "이 연구 요청을 검토해줘",
      sessionId: null,
      intentType: "unknown",
      goal: null,
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      conversationMode: "DIRECT_ANSWER",
    }), {
      turnId: "provider-usage-owner-route-cap-blocked",
      sessionSelection: { provider: "openai", model: "gpt-5-mini" },
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.providerAttempted).toBe(false);
    expect(result.providerErrorCategory).toBe("provider_spend_budget_blocked");
    expect(readProviderUsageSummary(owner.user.userId).requestCount).toBe(0);
    expect(readProviderMonthlySpendBudgetStatus(owner.user.userId).ownerLimitUsd).toBe(0);
  });

  it("blocks provider traffic when persisted spend evidence is corrupt", async () => {
    const ownerUserId = "provider-usage-corrupt-ledger-owner";
    const observedAt = new Date().toISOString();
    recordProviderUsage({
      ownerUserId,
      reasoningRequestId: "previous-priced-request",
      turnId: "previous-turn",
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: 10_000,
      outputTokens: 1_000,
      totalTokens: 11_000,
      observedAt,
    });
    const usageRoot = process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR!;
    const ownerHash = crypto.createHash("sha256").update(ownerUserId).digest("hex");
    const ledgerPath = path.join(usageRoot, `${ownerHash}.json`);
    const ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as {
      records: Array<{ priceSnapshot?: { estimatedCostUsd?: number | null } | null }>;
    };
    ledger.records[0]!.priceSnapshot!.estimatedCostUsd = -1;
    fs.writeFileSync(ledgerPath, JSON.stringify(ledger), "utf8");

    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await runReasoningEngine(buildReasoningInput({
      userId: ownerUserId,
      query: "이 연구 요청을 검토해줘",
      sessionId: null,
      intentType: "unknown",
      goal: null,
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      conversationMode: "DIRECT_ANSWER",
    }), { turnId: "request-against-corrupt-ledger" });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.providerAttempted).toBe(false);
    expect(result.providerErrorCategory).toBe("provider_usage_unavailable");
    const unchangedLedger = JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as { records: unknown[] };
    expect(unchangedLedger.records).toHaveLength(1);
  });

  it("enforces an owner-only cap even when no operator cap is configured", async () => {
    delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
    setOwnerMonthlyEstimatedSpendCapUsd("provider-usage-owner", 0);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await runReasoningEngine(buildReasoningInput({
      userId: "provider-usage-owner",
      query: "이 연구 요청을 검토해줘",
      sessionId: null,
      intentType: "unknown",
      goal: null,
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      conversationMode: "DIRECT_ANSWER",
    }), { turnId: "provider-usage-owner-cap-only" });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.providerAttempted).toBe(false);
    expect(result.providerErrorKo).toContain("추정 비용 한도");
    expect(readProviderUsageSummary("provider-usage-owner").requestCount).toBe(0);
  });

  it("reserves and accounts a settings connection canary under the authenticated owner", async () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.01";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      id: "mock-canary",
      choices: [{ message: { content: '{"ok":true}' } }],
      usage: {
        prompt_tokens: 40,
        completion_tokens: 8,
        total_tokens: 48,
        prompt_tokens_details: { cached_tokens: 20 },
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await runProviderConnectionTest({
      provider: "openai",
      apiKey: "isolated-test-key",
      model: "gpt-5-mini",
      ownerUserId: "provider-usage-owner",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    expect(result.usage?.cachedInputTokens).toBe(20);
    expect(readProviderUsageSummary("provider-usage-owner")).toMatchObject({
      requestCount: 1,
      inputTokens: 40,
      outputTokens: 8,
      totalTokens: 48,
      cachedInputTokens: 20,
      cachedInputTokenReportedCount: 1,
    });
  });
});
