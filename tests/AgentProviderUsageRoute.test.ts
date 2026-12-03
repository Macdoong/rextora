import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET } from "@/app/api/rextora/agent/provider-usage/route";
import { recordProviderUsage } from "@/src/lib/rextora/agent/v2/providers/providerUsageLedger";
import { authedRequest, ensureTestUser } from "./helpers/authSession";

let root = "";
let previousRoot: string | undefined;
let previousCap: string | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-usage-route-"));
  previousRoot = process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR;
  previousCap = process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
  process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = root;
  process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "10";
});

afterEach(() => {
  if (previousRoot === undefined) delete process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR;
  else process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = previousRoot;
  if (previousCap === undefined) delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
  else process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = previousCap;
  fs.rmSync(root, { recursive: true, force: true });
});

describe("authenticated provider usage summary route", () => {
  it("requires an authenticated session", async () => {
    const response = GET(new Request("http://localhost/api/rextora/agent/provider-usage"));
    expect(response.status).toBe(401);
  });

  it("returns only the caller's own usage and never converts tokens into spend", async () => {
    const owner = await ensureTestUser("operator");
    const other = await ensureTestUser("viewer");
    recordProviderUsage({
      ownerUserId: owner.user.userId,
      reasoningRequestId: "owner-provider-request",
      turnId: "owner-provider-turn",
      provider: "openai",
      model: "gpt-5-mini",
      inputTokens: 240,
      outputTokens: 60,
      totalTokens: 300,
    });

    const ownerResponse = GET(await authedRequest(
      "http://localhost/api/rextora/agent/provider-usage",
      {},
      "operator",
    ));
    const ownerBody = await ownerResponse.json();
    expect(ownerResponse.status).toBe(200);
    expect(ownerBody.data).toMatchObject({
      requestCount: 1,
      usageReportedCount: 1,
      usageUnavailableCount: 0,
      inputTokens: 240,
      outputTokens: 60,
      totalTokens: 300,
      actualCostUsd: null,
      costStatus: "not_priced",
      estimatedCostUsd: 0.00018,
      estimatedCostStatus: "complete",
      estimatedCostRequestCount: 1,
      estimateUnavailableRequestCount: 0,
      estimatedPricingAsOf: "2026-10-15",
      estimatedPricingSources: [
        "https://developers.openai.com/api/docs/models/gpt-5-mini",
      ],
    });
    expect(ownerBody.monthlySpendBudget).toMatchObject({
      limitUsd: 10,
      estimatedUsedUsd: 0.00018,
      reservedUsd: 0,
      estimatedRemainingUsd: 9.99982,
      status: "available",
    });
    expect(JSON.stringify(ownerBody)).not.toMatch(/apiKey|ciphertext|secret/i);

    const otherResponse = GET(await authedRequest(
      "http://localhost/api/rextora/agent/provider-usage",
      {},
      "viewer",
    ));
    const otherBody = await otherResponse.json();
    expect(otherResponse.status).toBe(200);
    expect(otherBody.data).toMatchObject({
      requestCount: 0,
      usageReportedCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      actualCostUsd: null,
      costStatus: "not_priced",
      estimatedCostUsd: null,
      estimatedCostStatus: "no_usage",
      estimatedCostRequestCount: 0,
      estimateUnavailableRequestCount: 0,
      estimatedPricingAsOf: null,
      estimatedPricingSources: [],
    });
    expect(otherBody.monthlySpendBudget).toMatchObject({
      limitUsd: 10,
      estimatedUsedUsd: 0,
      reservedUsd: 0,
      estimatedRemainingUsd: 10,
      status: "available",
    });
    expect(other.user.userId).not.toBe(owner.user.userId);
  });
});
