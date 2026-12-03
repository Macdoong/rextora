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
  getProviderKey: () => "isolated-test-key-never-sent",
}));

vi.mock("@/src/lib/rextora/agent/v2/providers/providerCatalog", () => ({
  listProviderModels: async () => [{
    id: "gpt-5-mini",
    labelKo: "격리 테스트 모델",
    provider: "openai",
    supportsStructuredOutput: true,
    supportsGenerateContent: true,
    profile: "conversation",
  }],
  isModelInCatalog: (_provider: string, modelId: string) => modelId === "gpt-5-mini",
}));

import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";
import { readProviderMonthlySpendBudgetStatus } from "../src/lib/rextora/agent/v2/providers/providerUsageLedger";
import { buildReasoningInput, runReasoningEngine } from "../src/lib/rextora/agent/v2/reasoning/reasoningEngine";

const keys = [
  "REXTORA_AGENT_PROVIDER_USAGE_DIR",
  "REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD",
  "REXTORA_REASONING_AUDIT_DIR",
  "REXTORA_DATA_DIR",
] as const;
const previous = new Map<string, string | undefined>();
let root = "";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-budget-recovery-"));
  for (const key of keys) previous.set(key, process.env[key]);
  process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = path.join(root, "usage");
  process.env.REXTORA_REASONING_AUDIT_DIR = path.join(root, "audit");
  process.env.REXTORA_DATA_DIR = path.join(root, "data");
  process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "1";
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const key of keys) {
    const value = previous.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  previous.clear();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("provider budget recovery acceptance", () => {
  it("settles a pre-dispatch reserve from provider usage and releases the hold", async () => {
    const ownerUserId = "isolated-budget-settlement-owner";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 25, total_tokens: 125 },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await runReasoningEngine(buildReasoningInput({
      userId: ownerUserId,
      query: "격리된 provider 정산 경계 확인",
      sessionId: "isolated-budget-settlement-session",
      intentType: "unknown",
      goal: null,
      facts: [],
      history: [],
      context: null,
      entities: emptyEntityMemory(),
      conversationMode: "DIRECT_ANSWER",
    }), { turnId: "isolated-budget-settlement-turn" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      providerAttempted: true,
      providerUsage: { inputTokens: 100, outputTokens: 25, totalTokens: 125 },
      usageRecordStatus: "recorded",
    });

    const ownerHash = crypto.createHash("sha256").update(ownerUserId).digest("hex");
    const ledgerPath = path.join(process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR!, `${ownerHash}.json`);
    const ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as {
      records: Array<{
        reasoningRequestId: string;
        reservationState?: string;
        reservedUsd?: number | null;
        inputTokens: number | null;
        outputTokens: number | null;
        priceSnapshot?: { estimatedCostUsd: number | null } | null;
      }>;
    };
    expect(ledger.records).toHaveLength(1);
    expect(ledger.records[0]).toMatchObject({
      reasoningRequestId: result.artifact.reasoningId,
      reservationState: "settled",
      inputTokens: 100,
      outputTokens: 25,
    });
    expect(ledger.records[0]?.reservedUsd).toBeGreaterThan(0);
    expect(ledger.records[0]?.priceSnapshot?.estimatedCostUsd).toBeGreaterThan(0);

    const status = readProviderMonthlySpendBudgetStatus(ownerUserId);
    expect(status.reservedUsd).toBe(0);
    expect(status.estimatedUsedUsd).toBe(ledger.records[0]?.priceSnapshot?.estimatedCostUsd);
  });
});
