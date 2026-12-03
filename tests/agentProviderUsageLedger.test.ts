import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  associateProviderUsageWithPlan,
  associateProviderUsageWithResearchJob,
  readProviderUsageSummaryForResearchJob,
  readProviderUsageSummary,
  readProviderMonthlySpendBudgetStatus,
  hasProviderSpendLimitConfigured,
  recordProviderUsage,
  reserveProviderSpend,
  setOwnerMonthlyEstimatedSpendCapUsd,
  unavailableProviderUsageResearchJobSummary,
} from "@/src/lib/rextora/agent/v2/providers/providerUsageLedger";
import { snapshotProviderUsagePrice } from "@/src/lib/rextora/agent/v2/providers/providerUsagePricing";

let root = "";
let previousRoot: string | undefined;
let previousSpendCap: string | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-usage-"));
  previousRoot = process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR;
  previousSpendCap = process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
  process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = root;
});

afterEach(() => {
  if (previousRoot === undefined) delete process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR;
  else process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = previousRoot;
  if (previousSpendCap === undefined) delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
  else process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = previousSpendCap;
  fs.rmSync(root, { recursive: true, force: true });
});

describe("owner-scoped provider usage ledger", () => {
  it("uses the published standard rate snapshot for the current Terra model", () => {
    expect(snapshotProviderUsagePrice({
      provider: "openai",
      model: "gpt-5.6-terra",
      inputTokens: 1_000,
      outputTokens: 100,
    })).toMatchObject({
      pricingId: "openai:gpt-5.6-terra:standard-text:2026-10-28",
      inputUsdPerMillionTokens: 2,
      cachedInputUsdPerMillionTokens: 0.2,
      outputUsdPerMillionTokens: 12,
      estimatedCostUsd: 0.0032,
      pricingSourceUrl: "https://developers.openai.com/api/docs/models/gpt-5.6-terra",
    });
  });

  it("prices Gemini reported total output, including thinking tokens, without treating missing totals as zero", () => {
    expect(snapshotProviderUsagePrice({
      provider: "gemini",
      model: "gemini-2.5-flash",
      inputTokens: 1_000,
      outputTokens: 100,
      totalTokens: 1_200,
    })).toMatchObject({
      pricingId: "gemini:gemini-2.5-flash:standard-text:2026-10-15:gemini-total-output-v1",
      estimatedCostUsd: 0.0008,
    });

    expect(snapshotProviderUsagePrice({
      provider: "gemini",
      model: "gemini-2.5-flash",
      inputTokens: 1_000,
      outputTokens: 100,
      totalTokens: null,
    })?.estimatedCostUsd).toBeNull();

    expect(recordProviderUsage({
      ownerUserId: "gemini-thinking-usage-owner",
      reasoningRequestId: "gemini-thinking-usage-request",
      turnId: null,
      provider: "gemini",
      model: "gemini-2.5-flash",
      inputTokens: 1_000,
      outputTokens: 100,
      totalTokens: 1_200,
    })).toBe(true);
    expect(readProviderUsageSummary("gemini-thinking-usage-owner")).toMatchObject({
      inputTokens: 1_000,
      outputTokens: 100,
      totalTokens: 1_200,
      estimatedCostUsd: 0.0008,
      estimatedCostStatus: "complete",
    });
  });

  it("uses Terra's published long-context tier when input exceeds 272k tokens", () => {
    expect(snapshotProviderUsagePrice({
      provider: "openai",
      model: "gpt-5.6-terra",
      inputTokens: 300_000,
      outputTokens: 1_000,
    })).toMatchObject({
      pricingId: "openai:gpt-5.6-terra:standard-text:2026-10-28:long-context",
      inputUsdPerMillionTokens: 4,
      outputUsdPerMillionTokens: 18,
      estimatedCostUsd: 1.218,
    });
  });

  it("prices Terra cached tokens at its published long-context cached-input tier", () => {
    expect(snapshotProviderUsagePrice({
      provider: "openai",
      model: "gpt-5.6-terra",
      inputTokens: 300_000,
      cachedInputTokens: 200_000,
      outputTokens: 1_000,
    })).toMatchObject({
      pricingId: "openai:gpt-5.6-terra:standard-text:2026-10-28:long-context",
      inputUsdPerMillionTokens: 4,
      cachedInputUsdPerMillionTokens: 0.4,
      outputUsdPerMillionTokens: 18,
      estimatedCostUsd: 0.498,
    });
  });

  it("persists actual token counts once per reasoning request without inventing dollar cost", () => {
    const input = {
      ownerUserId: "usage-owner-a",
      reasoningRequestId: "reasoning-usage-one",
      turnId: "turn-usage-one",
      sessionId: "session-usage-one",
      provider: "openai" as const,
      model: "gpt-5-mini",
      inputTokens: 1_240,
      outputTokens: 192,
      totalTokens: 1_432,
      observedAt: "2026-10-15T00:00:00.000Z",
    };

    expect(recordProviderUsage(input)).toBe(true);
    expect(recordProviderUsage(input)).toBe(false);
    expect(readProviderUsageSummary("usage-owner-a")).toMatchObject({
      requestCount: 1,
      usageReportedCount: 1,
      usageUnavailableCount: 0,
      inputTokens: 1_240,
      outputTokens: 192,
      totalTokens: 1_432,
      actualCostUsd: null,
      costStatus: "not_priced",
      estimatedCostUsd: 0.000694,
      estimatedCostStatus: "complete",
      estimatedCostRequestCount: 1,
      estimateUnavailableRequestCount: 0,
    });
    const ownerHash = crypto.createHash("sha256").update("usage-owner-a").digest("hex");
    const persisted = JSON.parse(
      fs.readFileSync(path.join(root, `${ownerHash}.json`), "utf8"),
    ) as { records: Array<{ sessionId?: string }> };
    expect(persisted.records[0]?.sessionId).toBe("session-usage-one");
    expect(readProviderUsageSummary("usage-owner-a")).not.toHaveProperty("sessionId");
  });

  it("fails closed when a persisted reasoning request appears more than once", () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "1";
    const ownerUserId = "duplicate-request-usage-owner";
    recordProviderUsage({
      ownerUserId,
      reasoningRequestId: "duplicate-provider-request",
      turnId: "duplicate-provider-turn",
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: 1_000,
      outputTokens: 100,
      totalTokens: 1_100,
      observedAt: "2026-10-15T00:00:00.000Z",
    });
    const digest = crypto.createHash("sha256").update(ownerUserId).digest("hex");
    const file = path.join(root, `${digest}.json`);
    const ledger = JSON.parse(fs.readFileSync(file, "utf8")) as {
      records: Array<Record<string, unknown>>;
    };
    ledger.records.push({ ...ledger.records[0] });
    fs.writeFileSync(file, JSON.stringify(ledger), "utf8");

    expect(() => readProviderUsageSummary(ownerUserId)).toThrow("PROVIDER_USAGE_LEDGER_CORRUPT");
    expect(() => readProviderMonthlySpendBudgetStatus(
      ownerUserId,
      new Date("2026-10-15T00:00:00.000Z"),
    )).toThrow("PROVIDER_USAGE_LEDGER_CORRUPT");
  });

  it("retains provider-reported cached input counts and applies the versioned published cache rate", () => {
    recordProviderUsage({
      ownerUserId: "usage-cache-owner",
      reasoningRequestId: "reasoning-cache-usage",
      turnId: "turn-cache-usage",
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: 1_000,
      outputTokens: 100,
      totalTokens: 1_100,
      cachedInputTokens: 750,
    });

    expect(readProviderUsageSummary("usage-cache-owner")).toMatchObject({
      inputTokens: 1_000,
      outputTokens: 100,
      cachedInputTokens: 750,
      cachedInputTokenReportedCount: 1,
      estimatedCostUsd: 0.00028125,
      actualCostUsd: null,
    });
  });

  it("keeps an unreadable ledger distinct from no linked usage", () => {
    expect(unavailableProviderUsageResearchJobSummary()).toMatchObject({
      attributionStatus: "unavailable",
      estimatedCostUsd: null,
      actualCostUsd: null,
      estimatedCostStatus: "no_usage",
    });
  });

  it("associates usage only through the matching owner session and persisted plan, idempotently", () => {
    recordProviderUsage({
      ownerUserId: "usage-owner-a",
      reasoningRequestId: "reasoning-for-search-plan",
      turnId: "turn-for-search-plan",
      sessionId: "agent_owner_session_000000000000000000000001",
      provider: "openai",
      model: "gpt-5.6-terra",
      inputTokens: 1_000,
      outputTokens: 100,
      totalTokens: 1_100,
    });

    expect(associateProviderUsageWithPlan({
      ownerUserId: "usage-owner-a",
      reasoningRequestId: "reasoning-for-search-plan",
      sessionId: "agent_owner_session_000000000000000000000001",
      planId: "plan-research-001",
    })).toBe("linked");
    expect(associateProviderUsageWithPlan({
      ownerUserId: "usage-owner-a",
      reasoningRequestId: "reasoning-for-search-plan",
      sessionId: "agent_owner_session_000000000000000000000001",
      planId: "plan-research-001",
    })).toBe("already_linked");

    expect(associateProviderUsageWithResearchJob({
      ownerUserId: "usage-owner-a",
      sessionId: "agent_owner_session_000000000000000000000002",
      planId: "plan-research-001",
      jobId: "search-job-owned-001",
    })).toBe("not_found");
    expect(associateProviderUsageWithResearchJob({
      ownerUserId: "usage-owner-a",
      sessionId: "agent_owner_session_000000000000000000000001",
      planId: "plan-research-001",
      jobId: "search-job-owned-001",
    })).toBe("linked");
    expect(associateProviderUsageWithResearchJob({
      ownerUserId: "usage-owner-a",
      sessionId: "agent_owner_session_000000000000000000000001",
      planId: "plan-research-001",
      jobId: "search-job-owned-001",
    })).toBe("already_linked");
    expect(readProviderUsageSummaryForResearchJob("usage-owner-a", "search-job-owned-001"))
      .toMatchObject({
        attributionStatus: "linked",
        requestCount: 1,
        inputTokens: 1_000,
        outputTokens: 100,
        estimatedCostUsd: 0.0032,
        actualCostUsd: null,
      });
    expect(readProviderUsageSummaryForResearchJob("usage-owner-b", "search-job-owned-001"))
      .toMatchObject({ attributionStatus: "no_linked_requests", requestCount: 0 });
  });

  it("records unavailable usage as unknown rather than zero and isolates owners", () => {
    recordProviderUsage({
      ownerUserId: "usage-owner-a",
      reasoningRequestId: "reasoning-usage-known",
      turnId: "turn-usage-known",
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: 1_240,
      outputTokens: 192,
      totalTokens: 1_432,
      observedAt: "2026-10-15T00:00:00.000Z",
    });
    recordProviderUsage({
      ownerUserId: "usage-owner-a",
      reasoningRequestId: "reasoning-usage-unknown",
      turnId: null,
      provider: "gemini",
      model: "gemini-2.5-flash",
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      observedAt: "2026-10-15T00:01:00.000Z",
    });

    expect(readProviderUsageSummary("usage-owner-a")).toMatchObject({
      requestCount: 2,
      usageReportedCount: 1,
      usageUnavailableCount: 1,
      inputTokenReportedCount: 1,
      outputTokenReportedCount: 1,
      inputTokens: 1_240,
      outputTokens: 192,
      totalTokens: 1_432,
      estimatedCostUsd: 0.000694,
      estimatedCostStatus: "partial",
      estimatedCostRequestCount: 1,
      estimateUnavailableRequestCount: 1,
    });
    expect(readProviderUsageSummary("usage-owner-b")).toMatchObject({
      requestCount: 0,
      usageReportedCount: 0,
      usageUnavailableCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      actualCostUsd: null,
      estimatedCostUsd: null,
      estimatedCostStatus: "no_usage",
      estimatedCostRequestCount: 0,
      estimateUnavailableRequestCount: 0,
    });
  });

  it("tracks input and output token coverage independently", () => {
    recordProviderUsage({
      ownerUserId: "usage-owner-a",
      reasoningRequestId: "reasoning-input-only",
      turnId: "turn-input-only",
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: 240,
      outputTokens: null,
      totalTokens: null,
      observedAt: "2026-10-15T00:00:00.000Z",
    });

    expect(readProviderUsageSummary("usage-owner-a")).toMatchObject({
      requestCount: 1,
      usageReportedCount: 1,
      usageUnavailableCount: 0,
      inputTokenReportedCount: 1,
      outputTokenReportedCount: 0,
      inputTokens: 240,
      outputTokens: 0,
      estimatedCostUsd: null,
      estimatedCostStatus: "unavailable",
    });
  });

  it("does not estimate unsupported models or requests missing either token count", () => {
    recordProviderUsage({
      ownerUserId: "usage-owner-a",
      reasoningRequestId: "unknown-model",
      turnId: null,
      provider: "openai",
      model: "future-model-unpriced",
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
    });
    recordProviderUsage({
      ownerUserId: "usage-owner-a",
      reasoningRequestId: "partial-token-count",
      turnId: null,
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: 100,
      outputTokens: null,
      totalTokens: null,
    });
    recordProviderUsage({
      ownerUserId: "usage-owner-a",
      reasoningRequestId: "gemini-priced-model",
      turnId: null,
      provider: "gemini",
      model: "gemini-2.5-flash",
      inputTokens: 880,
      outputTokens: 128,
      totalTokens: 1_008,
    });

    expect(readProviderUsageSummary("usage-owner-a")).toMatchObject({
      estimatedCostUsd: 0.000584,
      estimatedCostStatus: "partial",
      estimatedCostRequestCount: 1,
      estimateUnavailableRequestCount: 2,
      actualCostUsd: null,
      costStatus: "not_priced",
    });
  });

  it("rejects invalid token counts and conflicting reuse of a request identity", () => {
    const base = {
      ownerUserId: "usage-owner-a",
      reasoningRequestId: "reasoning-usage-conflict",
      turnId: null,
      provider: "openai" as const,
      model: "gpt-5-mini",
      inputTokens: 10,
      outputTokens: 3,
      totalTokens: 13,
      observedAt: "2026-10-15T00:02:00.000Z",
    };
    expect(() => recordProviderUsage({ ...base, inputTokens: -1 })).toThrow("INVALID_PROVIDER_USAGE");
    expect(() => recordProviderUsage({ ...base, sessionId: "s".repeat(201) }))
      .toThrow("INVALID_PROVIDER_USAGE");
    recordProviderUsage(base);
    const ownerHash = crypto.createHash("sha256").update(base.ownerUserId).digest("hex");
    const ledgerPath = path.join(root, `${ownerHash}.json`);
    const legacyLedger = JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as {
      records: Array<Record<string, unknown>>;
    };
    delete legacyLedger.records[0]?.sessionId;
    fs.writeFileSync(ledgerPath, JSON.stringify(legacyLedger), "utf8");
    expect(recordProviderUsage(base)).toBe(false);
    expect(() => recordProviderUsage({ ...base, outputTokens: 4, totalTokens: 14 }))
      .toThrow("PROVIDER_USAGE_IDEMPOTENCY_CONFLICT");
  });

  it("atomically reserves the maximum estimated monthly spend and settles it from provider usage", () => {
    const previousCap = process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.01";
    const now = new Date("2026-10-16T10:00:00.000Z");
    const reservation = reserveProviderSpend({
      ownerUserId: "capped-owner",
      reasoningRequestId: "capped-request",
      turnId: "capped-turn",
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 10_000,
      maximumOutputTokens: 1_000,
      now,
    });
    expect(reservation).toMatchObject({ allowed: true, month: "2026-10" });
    if (reservation?.allowed !== true) throw new Error("expected reservation");

    expect(reserveProviderSpend({
      ownerUserId: "capped-owner",
      reasoningRequestId: "capped-request-two",
      turnId: null,
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 48_000,
      maximumOutputTokens: 6_500,
      now,
    })).toMatchObject({
      allowed: false,
      reason: "budget_exceeded",
      budgetEstimate: {
        requestMaximumUsd: 0.025,
        monthlyEstimatedCommittedUsd: 0.0045,
        configuredLimitUsd: 0.01,
        minimumLimitUsd: 0.0295,
        monthUtc: "2026-10",
      },
    });

    recordProviderUsage({
      ownerUserId: "capped-owner",
      reasoningRequestId: "capped-request",
      turnId: "capped-turn",
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: 2_000,
      outputTokens: 300,
      totalTokens: 2_300,
      observedAt: now.toISOString(),
    });
    expect(readProviderUsageSummary("capped-owner")).toMatchObject({
      requestCount: 1,
      estimatedCostUsd: 0.0011,
      estimatedCostStatus: "complete",
    });
    expect(reserveProviderSpend({
      ownerUserId: "capped-owner",
      reasoningRequestId: "capped-request",
      turnId: "capped-turn",
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 1,
      maximumOutputTokens: 1,
      now,
    })).toMatchObject({ allowed: false, reason: "usage_unavailable" });
    if (previousCap === undefined) delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
    else process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = previousCap;
  });

  it("does not admit more spend after a settled request has no price estimate", () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "1";
    const now = new Date("2026-10-15T00:00:00.000Z");
    const ownerUserId = "unpriced-settled-owner";
    recordProviderUsage({
      ownerUserId,
      reasoningRequestId: "unpriced-settled-request",
      turnId: "unpriced-settled-turn",
      provider: "openai",
      model: "future-model-unpriced",
      inputTokens: 100,
      outputTokens: 10,
      totalTokens: 110,
      observedAt: now.toISOString(),
    });

    expect(readProviderMonthlySpendBudgetStatus(ownerUserId, now).status).toBe("usage_unavailable");
    expect(reserveProviderSpend({
      ownerUserId,
      reasoningRequestId: "unpriced-settled-next",
      turnId: "unpriced-settled-next-turn",
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 1,
      maximumOutputTokens: 1,
      now,
    })).toMatchObject({ allowed: false, reason: "usage_unavailable" });
  });

  it("attributes a reservation settled across a UTC month boundary only to its reserved month", () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.04";
    const reservation = reserveProviderSpend({
      ownerUserId: "month-boundary-owner",
      reasoningRequestId: "month-boundary-request",
      turnId: "month-boundary-turn",
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 10_000,
      maximumOutputTokens: 8_000,
      now: new Date("2026-10-31T23:59:59.000Z"),
    });
    expect(reservation).toMatchObject({ allowed: true, month: "2026-10" });

    recordProviderUsage({
      ownerUserId: "month-boundary-owner",
      reasoningRequestId: "month-boundary-request",
      turnId: "month-boundary-turn",
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: 10_000,
      outputTokens: 8_000,
      totalTokens: 18_000,
      observedAt: "2026-11-01T00:00:01.000Z",
    });

    expect(readProviderMonthlySpendBudgetStatus(
      "month-boundary-owner",
      new Date("2026-10-31T23:59:59.000Z"),
    )).toMatchObject({ monthUtc: "2026-10", estimatedUsedUsd: 0.0185, reservedUsd: 0 });
    expect(readProviderMonthlySpendBudgetStatus(
      "month-boundary-owner",
      new Date("2026-11-01T00:00:01.000Z"),
    )).toMatchObject({ monthUtc: "2026-11", estimatedUsedUsd: 0, reservedUsd: 0 });
    expect(reserveProviderSpend({
      ownerUserId: "month-boundary-owner",
      reasoningRequestId: "month-boundary-next-month-request",
      turnId: null,
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 48_000,
      maximumOutputTokens: 6_500,
      now: new Date("2026-11-01T00:00:02.000Z"),
    })).toMatchObject({ allowed: true, month: "2026-11", reservedUsd: 0.025 });
  });

  it("returns a conservative request quote and required cap when a request is blocked", () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.01";
    const result = reserveProviderSpend({
      ownerUserId: "quoted-owner",
      reasoningRequestId: "quoted-request",
      turnId: "quoted-turn",
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 10_000,
      maximumOutputTokens: 8_000,
      now: new Date("2026-10-16T10:00:00.000Z"),
    });

    expect(result).toMatchObject({
      allowed: false,
      reason: "budget_exceeded",
      budgetEstimate: {
        requestMaximumUsd: 0.0185,
        monthlyEstimatedCommittedUsd: 0,
        configuredLimitUsd: 0.01,
        minimumLimitUsd: 0.0185,
        monthUtc: "2026-10",
      },
    });
    expect(fs.readdirSync(root)).toEqual([]);
  });

  it("keeps the preflight reservation held when provider token usage is unavailable", () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.01";
    const now = new Date("2026-10-16T10:00:00.000Z");
    const reservation = reserveProviderSpend({
      ownerUserId: "usage-unknown-reserved-owner",
      reasoningRequestId: "unknown-usage-request",
      turnId: "unknown-usage-turn",
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 10_000,
      maximumOutputTokens: 1_000,
      now,
    });
    expect(reservation).toMatchObject({ allowed: true, month: "2026-10" });
    if (reservation?.allowed !== true) throw new Error("expected reservation");

    recordProviderUsage({
      ownerUserId: "usage-unknown-reserved-owner",
      reasoningRequestId: "unknown-usage-request",
      turnId: "unknown-usage-turn",
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      observedAt: now.toISOString(),
    });

    expect(readProviderUsageSummary("usage-unknown-reserved-owner")).toMatchObject({
      requestCount: 1,
      usageReportedCount: 0,
      usageUnavailableCount: 1,
      estimatedCostUsd: null,
      estimateUnavailableRequestCount: 1,
    });
    expect(readProviderMonthlySpendBudgetStatus("usage-unknown-reserved-owner", now))
      .toMatchObject({
        limitUsd: 0.01,
        estimatedUsedUsd: 0,
        reservedUsd: 0.0045,
        estimatedRemainingUsd: 0.0055,
      });
    expect(reserveProviderSpend({
      ownerUserId: "usage-unknown-reserved-owner",
      reasoningRequestId: "request-after-unknown-usage",
      turnId: null,
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 20_000,
      maximumOutputTokens: 1_000,
      now,
    })).toMatchObject({ allowed: false, reason: "budget_exceeded" });
  });

  it("keeps a Gemini reservation unknown when total billed output is missing", () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.01";
    const now = new Date("2026-10-16T10:00:00.000Z");
    const ownerUserId = "gemini-missing-total-reservation-owner";
    const reservation = reserveProviderSpend({
      ownerUserId,
      reasoningRequestId: "gemini-missing-total-request",
      turnId: "gemini-missing-total-turn",
      provider: "gemini",
      model: "gemini-2.5-flash",
      maximumInputTokens: 10_000,
      maximumOutputTokens: 1_000,
      now,
    });
    expect(reservation).toMatchObject({ allowed: true, month: "2026-10" });
    if (reservation?.allowed !== true) throw new Error("expected Gemini reservation");

    recordProviderUsage({
      ownerUserId,
      reasoningRequestId: "gemini-missing-total-request",
      turnId: "gemini-missing-total-turn",
      provider: "gemini",
      model: "gemini-2.5-flash",
      inputTokens: 6_000,
      outputTokens: 700,
      totalTokens: null,
      observedAt: now.toISOString(),
    });

    const ledgerFile = path.join(
      root,
      `${crypto.createHash("sha256").update(ownerUserId).digest("hex")}.json`,
    );
    const persisted = JSON.parse(fs.readFileSync(ledgerFile, "utf8")) as {
      records: Array<{ reservationState?: string; reservedUsd?: number | null }>;
    };
    expect(persisted.records[0]).toMatchObject({
      reservationState: "usage_unknown",
      reservedUsd: reservation.reservedUsd,
    });
    expect(readProviderMonthlySpendBudgetStatus(ownerUserId, now)).toMatchObject({
      status: "available",
      reservedUsd: reservation.reservedUsd,
      estimatedRemainingUsd: 0.0045,
    });
    expect(reserveProviderSpend({
      ownerUserId,
      reasoningRequestId: "gemini-request-after-unknown-total",
      turnId: "gemini-missing-total-followup",
      provider: "gemini",
      model: "gemini-2.5-flash",
      maximumInputTokens: 10_000,
      maximumOutputTokens: 1_000,
      now,
    })).toMatchObject({ allowed: false, reason: "budget_exceeded" });
  });

  it("fails closed for unknown prices and unpriced usage when a cap is configured", () => {
    const previousCap = process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "5";
    expect(reserveProviderSpend({
      ownerUserId: "unknown-price-owner",
      reasoningRequestId: "unknown-price-request",
      turnId: null,
      provider: "openai",
      model: "unpriced-future-model",
      maximumInputTokens: 2_000,
      maximumOutputTokens: 300,
      now: new Date("2026-10-16T10:00:00.000Z"),
    })).toMatchObject({ allowed: false, reason: "pricing_unavailable" });
    recordProviderUsage({
      ownerUserId: "unknown-price-owner",
      reasoningRequestId: "historical-unpriced",
      turnId: null,
      provider: "openai",
      model: "unpriced-future-model",
      inputTokens: 100,
      outputTokens: 10,
      totalTokens: 110,
      observedAt: "2026-10-01T00:00:00.000Z",
    });
    expect(reserveProviderSpend({
      ownerUserId: "unknown-price-owner",
      reasoningRequestId: "new-priced-request",
      turnId: null,
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 1_000,
      maximumOutputTokens: 100,
      now: new Date("2026-10-16T10:00:00.000Z"),
    })).toMatchObject({ allowed: false, reason: "usage_unavailable" });
    if (previousCap === undefined) delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
    else process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = previousCap;
  });

  it("serializes concurrent spend reservations for one owner", async () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.01";
    const base = {
      ownerUserId: "concurrent-cap-owner",
      turnId: null,
      provider: "openai" as const,
      model: "gpt-5-mini",
      maximumInputTokens: 20_000,
      maximumOutputTokens: 1_000,
      now: new Date("2026-10-16T10:00:00.000Z"),
    };
    const results = await Promise.all([
      Promise.resolve().then(() => reserveProviderSpend({ ...base, reasoningRequestId: "concurrent-cap-a" })),
      Promise.resolve().then(() => reserveProviderSpend({ ...base, reasoningRequestId: "concurrent-cap-b" })),
    ]);
    expect(results.filter((result) => result?.allowed)).toHaveLength(1);
    expect(results.filter((result) => result && !result.allowed)).toHaveLength(1);
  });

  it("applies an owner cap below the operator ceiling and isolates two owners", () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.10";
    setOwnerMonthlyEstimatedSpendCapUsd("owner-budget-a", 0.01);
    const status = readProviderMonthlySpendBudgetStatus(
      "owner-budget-a",
      new Date("2026-10-16T10:00:00.000Z"),
    );
    expect(status).toMatchObject({
      ownerLimitUsd: 0.01,
      operatorLimitUsd: 0.1,
      limitUsd: 0.01,
      status: "available",
    });
    expect(readProviderMonthlySpendBudgetStatus(
      "owner-budget-b",
      new Date("2026-10-16T10:00:00.000Z"),
    )).toMatchObject({ ownerLimitUsd: null, operatorLimitUsd: 0.1, limitUsd: 0.1 });
    expect(reserveProviderSpend({
      ownerUserId: "owner-budget-a",
      reasoningRequestId: "owner-cap-request-a",
      turnId: null,
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 48_000,
      maximumOutputTokens: 6_500,
      now: new Date("2026-10-16T10:00:00.000Z"),
    })).toMatchObject({ allowed: false, reason: "budget_exceeded" });
  });

  it("allows an owner to set their own lower cap when no operator cap is configured", () => {
    delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
    setOwnerMonthlyEstimatedSpendCapUsd("owner-budget-self", 0.02);
    expect(readProviderMonthlySpendBudgetStatus(
      "owner-budget-self",
      new Date("2026-10-16T10:00:00.000Z"),
    )).toMatchObject({ ownerLimitUsd: 0.02, operatorLimitUsd: null, limitUsd: 0.02 });
    expect(reserveProviderSpend({
      ownerUserId: "owner-budget-self",
      reasoningRequestId: "owner-budget-self-request",
      turnId: null,
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 10_000,
      maximumOutputTokens: 1_000,
      now: new Date("2026-10-16T10:00:00.000Z"),
    })).toMatchObject({ allowed: true, month: "2026-10" });
  });

  it("enforces and freezes the per-research-run cap across plan-linked provider requests", () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.10";
    setOwnerMonthlyEstimatedSpendCapUsd("research-cap-owner", 0.10, 0.01);
    const now = new Date("2026-10-16T10:00:00.000Z");
    const first = reserveProviderSpend({
      ownerUserId: "research-cap-owner",
      reasoningRequestId: "research-cap-initial-request",
      turnId: "research-cap-turn-1",
      sessionId: "research-cap-session-001",
      researchSpendScopeId: "research-cap-initial-request",
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 10_000,
      maximumOutputTokens: 1_000,
      now,
    });
    expect(first).toMatchObject({ allowed: true, reservedUsd: 0.0045 });
    expect(associateProviderUsageWithPlan({
      ownerUserId: "research-cap-owner",
      sessionId: "research-cap-session-001",
      reasoningRequestId: "research-cap-initial-request",
      planId: "research-cap-plan-001",
    })).toBe("linked");

    // A later Settings change cannot retroactively raise the current plan cap.
    setOwnerMonthlyEstimatedSpendCapUsd("research-cap-owner", 0.10, 0.05);
    expect(reserveProviderSpend({
      ownerUserId: "research-cap-owner",
      reasoningRequestId: "research-cap-revision-request",
      turnId: "research-cap-turn-2",
      sessionId: "research-cap-session-001",
      researchSpendScopeId: "research-cap-initial-request",
      researchPlanId: "research-cap-plan-001",
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 10_000,
      maximumOutputTokens: 1_000,
      now,
    })).toMatchObject({ allowed: true, reservedUsd: 0.0045 });

    expect(reserveProviderSpend({
      ownerUserId: "research-cap-owner",
      reasoningRequestId: "research-cap-over-limit-request",
      turnId: "research-cap-turn-3",
      sessionId: "research-cap-session-001",
      researchSpendScopeId: "research-cap-initial-request",
      researchPlanId: "research-cap-plan-001",
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 10_000,
      maximumOutputTokens: 1_000,
      now,
    })).toMatchObject({
      allowed: false,
      reason: "research_budget_exceeded",
      budgetEstimate: {
        researchRunLimitUsd: 0.01,
        researchRunCommittedUsd: 0.009,
        researchRunMinimumLimitUsd: 0.0135,
      },
    });
    expect(readProviderMonthlySpendBudgetStatus("research-cap-owner", now))
      .toMatchObject({ perResearchRunLimitUsd: 0.05, limitUsd: 0.10 });
  });

  it("keeps unknown usage reservations charged to the research-run scope", () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.10";
    setOwnerMonthlyEstimatedSpendCapUsd("research-unknown-owner", 0.10, 0.01);
    const now = new Date("2026-10-16T10:00:00.000Z");
    reserveProviderSpend({
      ownerUserId: "research-unknown-owner",
      reasoningRequestId: "research-unknown-request",
      turnId: null,
      researchSpendScopeId: "research-unknown-plan",
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 10_000,
      maximumOutputTokens: 1_000,
      now,
    });
    recordProviderUsage({
      ownerUserId: "research-unknown-owner",
      reasoningRequestId: "research-unknown-request",
      turnId: null,
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
      observedAt: now.toISOString(),
    });
    expect(reserveProviderSpend({
      ownerUserId: "research-unknown-owner",
      reasoningRequestId: "research-unknown-followup",
      turnId: null,
      researchSpendScopeId: "research-unknown-plan",
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 16_000,
      maximumOutputTokens: 1_000,
      now,
    })).toMatchObject({ allowed: false, reason: "research_budget_exceeded" });
  });

  it("continues to expose the configured research cap when monthly usage is unavailable", () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.10";
    setOwnerMonthlyEstimatedSpendCapUsd("research-cap-status-owner", 0.10, 0.03);
    recordProviderUsage({
      ownerUserId: "research-cap-status-owner",
      reasoningRequestId: "research-cap-status-unpriced",
      turnId: null,
      provider: "openai",
      model: "unpriced-future-model",
      inputTokens: 10,
      outputTokens: 1,
      totalTokens: 11,
      observedAt: "2026-10-16T10:00:00.000Z",
    });

    expect(readProviderMonthlySpendBudgetStatus(
      "research-cap-status-owner",
      new Date("2026-10-16T10:00:00.000Z"),
    )).toMatchObject({
      status: "usage_unavailable",
      limitUsd: 0.10,
      perResearchRunLimitUsd: 0.03,
      estimatedUsedUsd: null,
    });
  });

  it("denies an external-spend reservation when no owner or operator cap is configured", () => {
    delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
    expect(reserveProviderSpend({
      ownerUserId: "uncapped-owner",
      reasoningRequestId: "uncapped-request",
      turnId: null,
      provider: "openai",
      model: "gpt-5-mini",
      maximumInputTokens: 1_000,
      maximumOutputTokens: 100,
      now: new Date("2026-10-16T10:00:00.000Z"),
    })).toMatchObject({ allowed: false, reason: "budget_not_configured" });
  });

  it("rejects a per-research cap without any effective monthly ceiling", () => {
    delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
    expect(() => setOwnerMonthlyEstimatedSpendCapUsd(
      "research-cap-without-monthly-owner",
      null,
      0.05,
    )).toThrow("PROVIDER_MONTHLY_SPEND_CAP_REQUIRED_FOR_RESEARCH_CAP");
    expect(hasProviderSpendLimitConfigured("research-cap-without-monthly-owner")).toBe(false);
    expect(readProviderMonthlySpendBudgetStatus("research-cap-without-monthly-owner"))
      .toMatchObject({ status: "disabled", limitUsd: null, perResearchRunLimitUsd: null });
  });

  it("rejects malformed, overprecision, and above-operator owner limits", () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.10";
    expect(() => setOwnerMonthlyEstimatedSpendCapUsd("owner-invalid", -1))
      .toThrow("INVALID_PROVIDER_SPEND_CAP");
    expect(() => setOwnerMonthlyEstimatedSpendCapUsd("owner-invalid", 0.001))
      .toThrow("INVALID_PROVIDER_SPEND_CAP");
    expect(() => setOwnerMonthlyEstimatedSpendCapUsd("owner-invalid", 0.11))
      .toThrow("PROVIDER_SPEND_CAP_EXCEEDS_OPERATOR_LIMIT");
    expect(readProviderMonthlySpendBudgetStatus("owner-invalid").ownerLimitUsd).toBeNull();
  });

  it("rejects a per-research-run cap above the effective monthly cap", () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.10";
    expect(() => setOwnerMonthlyEstimatedSpendCapUsd("owner-invalid-research-cap", 0.02, 0.03))
      .toThrow("PROVIDER_RESEARCH_SPEND_CAP_EXCEEDS_MONTHLY_LIMIT");
    expect(() => setOwnerMonthlyEstimatedSpendCapUsd("owner-invalid-research-cap", 0.10, 0.001))
      .toThrow("INVALID_PROVIDER_RESEARCH_SPEND_CAP");
    expect(readProviderMonthlySpendBudgetStatus("owner-invalid-research-cap"))
      .toMatchObject({ ownerLimitUsd: null, perResearchRunLimitUsd: null });
  });
});
