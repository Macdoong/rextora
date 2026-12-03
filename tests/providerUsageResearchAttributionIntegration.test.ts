import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/src/lib/rextora/agent/providerConfig", () => ({
  getProviderConfig: () => ({
    provider: "openai",
    openaiConfigured: true,
    geminiConfigured: false,
    openaiModel: "gpt-5-mini",
    geminiModel: "gemini-2.5-flash",
  }),
  getProviderKey: () => "isolated-test-key",
}));

vi.mock("@/src/lib/rextora/agent/v2/providers/providerCatalog", () => ({
  listProviderModels: async () => [],
  isModelInCatalog: () => true,
}));

import { emptyEntityMemory } from "@/src/lib/rextora/agent/conversationContext";
import { runReasoningEngine, buildReasoningInput } from "@/src/lib/rextora/agent/v2/reasoning/reasoningEngine";
import { persistReasoningProposal } from "@/src/lib/rextora/agent/v2/orchestration/reasoningTaskBridge";
import { readPlanLedger } from "@/src/lib/rextora/agent/v2/planner/planStore";
import type { ToolPlanItem } from "@/src/lib/rextora/agent/v2/reasoning/reasoningTypes";
import {
  associateProviderUsageWithPlan,
  associateProviderUsageWithResearchJob,
  reserveProviderSpend,
  readProviderUsageSummaryForResearchJob,
  readProviderUsageSummary,
  recordProviderUsage,
  setOwnerMonthlyEstimatedSpendCapUsd,
} from "@/src/lib/rextora/agent/v2/providers/providerUsageLedger";
import { snapshotProviderUsagePrice } from "@/src/lib/rextora/agent/v2/providers/providerUsagePricing";

const environmentKeys = [
  "REXTORA_AGENT_PROVIDER_USAGE_DIR",
  "REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD",
  "REXTORA_REASONING_AUDIT_DIR",
  "REXTORA_DATA_DIR",
] as const;
const previousEnvironment = new Map<string, string | undefined>();
let root = "";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-research-attribution-"));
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

describe("provider usage to research-job attribution", () => {
  it("prices provider-reported cached input at the published cache rate and keeps actual billing unknown", () => {
    const ownerUserId = "usage-attribution-cached-owner";
    const sessionId = "agent_usage_cached_session_0001";
    const reasoningRequestId = "usage-cached-request-1";
    expect(recordProviderUsage({
      ownerUserId,
      reasoningRequestId,
      turnId: "usage-cached-turn-1",
      sessionId,
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: 1_000_000,
      cachedInputTokens: 400_000,
      outputTokens: 100_000,
      totalTokens: 1_100_000,
    })).toBe(true);
    expect(associateProviderUsageWithPlan({
      ownerUserId,
      sessionId,
      reasoningRequestId,
      planId: "usage-cached-plan-1",
    })).toBe("linked");
    expect(associateProviderUsageWithResearchJob({
      ownerUserId,
      sessionId,
      planId: "usage-cached-plan-1",
      jobId: "usage-cached-job-1",
    })).toBe("linked");

    const summary = readProviderUsageSummaryForResearchJob(ownerUserId, "usage-cached-job-1");
    expect(summary).toMatchObject({
      attributionStatus: "linked",
      cachedInputTokens: 400_000,
      cachedInputTokenReportedCount: 1,
      estimatedCostUsd: 0.36,
      estimatedCostStatus: "complete",
      actualCostUsd: null,
      costStatus: "not_priced",
    });
  });

  it("keeps old price snapshots valid and fails closed on impossible cache-token counts", () => {
    const legacyOwner = "usage-attribution-legacy-cache-owner";
    const digest = crypto.createHash("sha256").update(legacyOwner).digest("hex");
    const legacyCost = 0.45;
    fs.mkdirSync(path.join(root, "usage"), { recursive: true });
    fs.writeFileSync(path.join(root, "usage", `${digest}.json`), JSON.stringify({
      schemaVersion: 1,
      records: [{
        reasoningRequestId: "legacy-cached-request",
        turnId: null,
        sessionId: "legacy-cached-session",
        planId: "legacy-cached-plan",
        researchJobId: "legacy-cached-job",
        provider: "openai",
        model: "gpt-5-mini",
        inputTokens: 1_000_000,
        cachedInputTokens: 400_000,
        outputTokens: 100_000,
        totalTokens: 1_100_000,
        observedAt: "2026-10-24T00:00:00.000Z",
        priceSnapshot: {
          pricingId: "openai:gpt-5-mini:standard-text:2026-10-15",
          pricingAsOf: "2026-10-15",
          pricingSourceUrl: "https://developers.openai.com/api/docs/models/gpt-5-mini",
          inputUsdPerMillionTokens: 0.25,
          outputUsdPerMillionTokens: 2,
          estimatedCostUsd: legacyCost,
        },
      }],
    }));
    expect(readProviderUsageSummaryForResearchJob(legacyOwner, "legacy-cached-job").estimatedCostUsd)
      .toBe(legacyCost);

    expect(snapshotProviderUsagePrice({
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: 10,
      cachedInputTokens: 11,
      outputTokens: 1,
    })?.estimatedCostUsd).toBeNull();
    expect(snapshotProviderUsagePrice({
      provider: "gemini",
      model: "gemini-2.5-flash",
      inputTokens: 1_000_000,
      cachedInputTokens: 400_000,
      outputTokens: 100_000,
    })?.estimatedCostUsd).toBe(0.442);
  });

  it("rejects provider cached-input counts greater than total input tokens before persistence", () => {
    const ownerUserId = "usage-attribution-impossible-cache-owner";
    expect(() => recordProviderUsage({
      ownerUserId,
      reasoningRequestId: "impossible-cached-input-request",
      turnId: "impossible-cached-input-turn",
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: 10,
      cachedInputTokens: 11,
      outputTokens: 2,
      totalTokens: 12,
    })).toThrow("INVALID_PROVIDER_USAGE");
    expect(readProviderUsageSummary(ownerUserId).requestCount).toBe(0);
  });

  it("records a mocked provider response, links it through the approved plan, and reports only estimated cost", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1_240, completion_tokens: 192, total_tokens: 1_432 },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const ownerUserId = "usage-attribution-owner";
    const sessionId = "agent_usage_attribution_session_0001";
    setOwnerMonthlyEstimatedSpendCapUsd(ownerUserId, 1, 0.5);
    const reasoning = await runReasoningEngine(buildReasoningInput({
      userId: ownerUserId,
      query: "이 연구 요청을 검토해줘",
      sessionId,
      intentType: "unknown",
      goal: null,
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      conversationMode: "PLAN_AND_APPROVE",
      allowedToolIds: ["search.create"],
      researchBudgetScopeEligible: true,
    }), { turnId: "usage-attribution-turn" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(reasoning.providerAttempted).toBe(true);
    expect(reasoning.usageRecordStatus).toBe("recorded");
    expect(reasoning.artifact.reasoningId).toBeTruthy();
    const ownerLedgerPath = path.join(
      root,
      "usage",
      `${crypto.createHash("sha256").update(ownerUserId).digest("hex")}.json`,
    );
    const initialUsageRecords = JSON.parse(fs.readFileSync(ownerLedgerPath, "utf8")).records as Array<{
      reasoningRequestId: string;
      researchSpendScopeId?: string | null;
    }>;
    expect(initialUsageRecords).toContainEqual(expect.objectContaining({
      reasoningRequestId: reasoning.artifact.reasoningId,
      researchSpendScopeId: reasoning.artifact.reasoningId,
    }));

    const researchSpendScopeId = reasoning.artifact.reasoningId!;
    const searchStep: ToolPlanItem = {
      stepId: "usage-attribution-search-create",
      toolId: "search.create",
      arguments: {},
      dependsOn: [],
      purpose: "Create an isolated research job for attribution verification.",
      expectedResult: "A persisted Search job identity.",
      requiresApproval: true,
      executionOrder: 0,
      onFailure: "abort",
      status: "pending",
    };
    const firstProposal = {
      ...reasoning.artifact,
      requiresApproval: true,
      toolPlan: [searchStep],
    };
    persistReasoningProposal(sessionId, firstProposal, null, researchSpendScopeId);
    const planId = firstProposal.planId!;
    expect(readPlanLedger(sessionId).plans.find((plan) => plan.planId === planId)?.parameters)
      .toMatchObject({ researchSpendScopeId });
    const jobId = "usage-attribution-search-job";
    expect(associateProviderUsageWithPlan({
      ownerUserId,
      sessionId,
      reasoningRequestId: reasoning.artifact.reasoningId!,
      planId,
    })).toBe("linked");
    // The initial request id is persisted as a stable scope on the plan. A
    // later Settings change cannot raise or erase that frozen cap, and the
    // scope survives a revised plan id through to the Search-job projection.
    setOwnerMonthlyEstimatedSpendCapUsd(ownerUserId, 1, 0);
    expect(reserveProviderSpend({
      ownerUserId,
      reasoningRequestId: "usage-attribution-plan-followup",
      turnId: "usage-attribution-plan-followup-turn",
      sessionId,
      researchSpendScopeId,
      researchPlanId: planId,
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 10_000,
      maximumOutputTokens: 1_000,
    })).toMatchObject({ allowed: true });
    const revisedProposal = {
      ...firstProposal,
      reasoningId: "usage-attribution-plan-followup",
      planId: null,
      approvalId: null,
    };
    persistReasoningProposal(sessionId, revisedProposal, null, researchSpendScopeId);
    const revisedPlanId = revisedProposal.planId!;
    expect(readPlanLedger(sessionId).plans.find((plan) => plan.planId === revisedPlanId)?.parameters)
      .toMatchObject({ researchSpendScopeId });
    expect(associateProviderUsageWithPlan({
      ownerUserId,
      sessionId,
      reasoningRequestId: "usage-attribution-plan-followup",
      planId: revisedPlanId,
    })).toBe("linked");
    expect(associateProviderUsageWithResearchJob({
      ownerUserId,
      sessionId,
      planId: revisedPlanId,
      jobId,
      researchSpendScopeId,
    })).toBe("linked");

    expect(readProviderUsageSummaryForResearchJob(ownerUserId, jobId)).toMatchObject({
      attributionStatus: "linked",
      requestCount: 2,
      usageReportedCount: 1,
      inputTokens: 1_240,
      outputTokens: 192,
      totalTokens: 1_432,
      usageUnavailableCount: 1,
      actualCostUsd: null,
      costStatus: "not_priced",
      estimatedCostStatus: "partial",
    });
    expect(readProviderUsageSummaryForResearchJob("another-owner", jobId)).toMatchObject({
      attributionStatus: "no_linked_requests",
      requestCount: 0,
      estimatedCostUsd: null,
      actualCostUsd: null,
    });
  });

  it("does not attribute usage when the plan/session binding is wrong", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const ownerUserId = "usage-attribution-isolation-owner";
    const sessionId = "agent_usage_attribution_session_0002";
    const reasoning = await runReasoningEngine(buildReasoningInput({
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
    }), { turnId: "usage-attribution-isolation-turn" });
    const reasoningRequestId = reasoning.artifact.reasoningId!;

    expect(associateProviderUsageWithPlan({
      ownerUserId,
      sessionId: "different-session",
      reasoningRequestId,
      planId: "foreign-plan",
    })).toBe("not_found");
    expect(associateProviderUsageWithResearchJob({
      ownerUserId,
      sessionId,
      planId: "foreign-plan",
      jobId: "foreign-job",
    })).toBe("not_found");
    expect(readProviderUsageSummaryForResearchJob(ownerUserId, "foreign-job")).toMatchObject({
      attributionStatus: "no_linked_requests",
      requestCount: 0,
      estimatedCostUsd: null,
    });
  });
});
