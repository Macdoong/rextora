import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const providerMocks = vi.hoisted(() => ({
  getProviderConfig: vi.fn(() => ({
    provider: "openai" as const,
    openaiConfigured: true,
    geminiConfigured: false,
    openaiModel: "gpt-5-mini",
    geminiModel: "gemini-2.5-flash",
  })),
  getProviderKey: vi.fn(() => "isolated-test-key"),
}));

vi.mock("@/src/lib/rextora/agent/providerConfig", () => providerMocks);

import { callLLM } from "@/src/lib/rextora/agent/agentLLM";
import { readProviderUsageSummary } from "@/src/lib/rextora/agent/v2/providers/providerUsageLedger";

let root = "";
const envKeys = [
  "REXTORA_AGENT_PROVIDER_USAGE_DIR",
  "REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD",
] as const;
const savedEnv = new Map<string, string | undefined>();

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-legacy-llm-spend-"));
  for (const key of envKeys) savedEnv.set(key, process.env[key]);
  process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = path.join(root, "usage");
  delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
  providerMocks.getProviderConfig.mockClear();
  providerMocks.getProviderKey.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const key of envKeys) {
    const value = savedEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedEnv.clear();
  fs.rmSync(root, { recursive: true, force: true });
});

const evidence = {
  intentType: "risk_summary" as const,
  query: "현재 위험 요약을 설명해 주세요",
  facts: [],
  history: [],
};

describe("legacy Agent LLM spend guard", () => {
  it("blocks external traffic when neither owner nor operator has configured a spend cap", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await callLLM(evidence, "local fallback", {
      ownerUserId: "legacy-owner-without-cap",
      turnId: "legacy-turn-without-cap",
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.source).toBe("local");
    expect(result.providerMeta?.errorKo).toContain("한도를 설정");
    expect(readProviderUsageSummary("legacy-owner-without-cap").requestCount).toBe(0);
  });

  it("reserves before external traffic and records returned provider usage", async () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.01";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: "현재 확인된 위험 요약을 안내합니다." } }],
      usage: { prompt_tokens: 240, completion_tokens: 60, total_tokens: 300 },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await callLLM(evidence, "local", {
      ownerUserId: "legacy-owner",
      turnId: "legacy-turn",
      sessionId: "agent_legacy_owner_session_0001",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.source).toBe("llm");
    expect(readProviderUsageSummary("legacy-owner")).toMatchObject({
      requestCount: 1,
      inputTokens: 240,
      outputTokens: 60,
      totalTokens: 300,
    });
    const ownerDigest = crypto.createHash("sha256").update("legacy-owner").digest("hex");
    const ledger = JSON.parse(fs.readFileSync(
      path.join(process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR!, `${ownerDigest}.json`),
      "utf8",
    )) as { records: Array<Record<string, unknown>> };
    expect(ledger.records[0]).toMatchObject({
      turnId: "legacy-turn",
      sessionId: "agent_legacy_owner_session_0001",
    });
  });

  it("blocks the legacy provider request before fetch when its spend reservation exceeds the cap", async () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await callLLM({ ...evidence, query: "한도 초과 시 현재 위험 요약" }, "local", {
      ownerUserId: "legacy-owner",
      turnId: "legacy-turn-blocked",
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.source).toBe("local");
    expect(result.providerMeta?.errorKo).toContain("비용 한도");
    expect(readProviderUsageSummary("legacy-owner").requestCount).toBe(0);
  });

  it("surfaces and preserves a failed usage write through a cached provider response", async () => {
    const usagePath = process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR!;
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.01";
    const fetchMock = vi.fn(async () => {
      // The preflight reservation has already persisted by the time provider
      // traffic begins. Break only the disposable ledger path before recording
      // actual usage to reproduce a post-response write failure.
      fs.rmSync(usagePath, { recursive: true, force: true });
      fs.writeFileSync(usagePath, "not-a-directory");
      return new Response(JSON.stringify({
        choices: [{ message: { content: "현재 확인된 위험 요약을 안내합니다." } }],
        usage: { prompt_tokens: 240, completion_tokens: 60, total_tokens: 300 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const isolatedEvidence = { ...evidence, query: "격리된 저장 실패 사용량 확인" };
    const first = await callLLM(isolatedEvidence, "local", {
      ownerUserId: "legacy-ledger-write-failure-owner",
      turnId: "legacy-ledger-write-failure-turn",
    });
    const cached = await callLLM(isolatedEvidence, "local", {
      ownerUserId: "legacy-ledger-write-failure-owner",
      turnId: "legacy-ledger-write-failure-turn-cached",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first.source).toBe("llm");
    expect(first.providerMeta?.usageRecordStatus).toBe("failed");
    expect(cached.source).toBe("llm");
    expect(cached.providerMeta?.usageRecordStatus).toBe("failed");
    expect(cached.providerMeta?.cached).toBe(true);
  });
});
