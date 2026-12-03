import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  readProviderUsageSummary,
  reserveProviderSpend,
} from "../src/lib/rextora/agent/v2/providers/providerUsageLedger";

const roots: string[] = [];

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("provider usage reservation input validation", () => {
  it("rejects identifiers that would make the persisted ledger unreadable", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-usage-validation-"));
    roots.push(root);
    const previousUsageDir = process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR;
    const previousSpendCap = process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
    process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = path.join(root, "usage");
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.10";

    try {
      expect(() => reserveProviderSpend({
        ownerUserId: "isolated-owner",
        reasoningRequestId: "valid-request-id",
        turnId: "t".repeat(201),
        sessionId: "valid-session",
        provider: "openai",
        model: "gpt-5-mini",
        maximumInputTokens: 20_000,
        maximumOutputTokens: 1_000,
        now: new Date("2026-10-22T00:00:00.000Z"),
      })).toThrow("INVALID_PROVIDER_SPEND_RESERVATION");

      expect(() => reserveProviderSpend({
        ownerUserId: "isolated-owner",
        reasoningRequestId: "valid-request-id-2",
        turnId: "valid-turn",
        sessionId: "s".repeat(201),
        provider: "openai",
        model: "gpt-5-mini",
        maximumInputTokens: 20_000,
        maximumOutputTokens: 1_000,
        now: new Date("2026-10-22T00:00:00.000Z"),
      })).toThrow("INVALID_PROVIDER_SPEND_RESERVATION");
      expect(readProviderUsageSummary("isolated-owner").requestCount).toBe(0);
    } finally {
      if (previousUsageDir === undefined) delete process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR;
      else process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = previousUsageDir;
      if (previousSpendCap === undefined) delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
      else process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = previousSpendCap;
    }
  });
});
