import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readProviderUsageSummary, setOwnerMonthlyEstimatedSpendCapUsd } from "@/src/lib/rextora/agent/v2/providers/providerUsageLedger";

vi.mock("@/src/lib/rextora/agent/providerConfig", () => ({
  getProviderConfig: () => ({
    provider: "openai",
    openaiConfigured: true,
    geminiConfigured: true,
    openaiModel: "gpt-5-mini",
    geminiModel: "gemini-2.5-flash",
  }),
  getProviderKey: (provider: "openai" | "gemini") => `test-key-${provider}`,
}));

import { runProviderHealthChecks } from "@/src/lib/rextora/agent/agentLLM";

describe("legacy provider health checks spend guard", () => {
  let root = "";
  let previousRoot: string | undefined;
  let previousOperatorCap: string | undefined;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-health-guard-"));
    previousRoot = process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR;
    previousOperatorCap = process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
    process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = root;
    delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
    fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      return url.includes("generativelanguage.googleapis.com")
        ? new Response(JSON.stringify({
            candidates: [{ content: { parts: [{ text: "ok" }] } }],
            usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 4, totalTokenCount: 16 },
          }), { status: 200 })
        : new Response(JSON.stringify({
            choices: [{ message: { content: "ok" } }],
            usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 },
          }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (previousRoot === undefined) delete process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR;
    else process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = previousRoot;
    if (previousOperatorCap === undefined) delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
    else process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = previousOperatorCap;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("blocks both billable health checks when no authenticated owner is supplied", async () => {
    const results = await runProviderHealthChecks();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(results.filter((result) => result.configured)).toHaveLength(2);
    expect(results.filter((result) => result.ok)).toHaveLength(0);
  });

  it("blocks both billable health checks when the owner has no monthly cap", async () => {
    const results = await runProviderHealthChecks("health-guard-owner");

    expect(fetchMock).not.toHaveBeenCalled();
    expect(results.filter((result) => result.configured)).toHaveLength(2);
    expect(results.every((result) => result.errorKo?.includes("한도"))).toBe(true);
    expect(readProviderUsageSummary("health-guard-owner").requestCount).toBe(0);
  });

  it("reserves both configured health checks before provider requests", async () => {
    setOwnerMonthlyEstimatedSpendCapUsd("health-guard-owner", 1);

    const results = await runProviderHealthChecks("health-guard-owner");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(results.filter((result) => result.ok)).toHaveLength(2);
    expect(readProviderUsageSummary("health-guard-owner")).toMatchObject({
      requestCount: 2,
      usageReportedCount: 2,
      usageUnavailableCount: 0,
      inputTokens: 22,
      outputTokens: 7,
      totalTokens: 29,
    });
  });
});
