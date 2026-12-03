import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentResponse } from "../src/lib/rextora/agent/types";
import { authedRequest, ensureTestUser } from "./helpers/authSession";
import { setOwnerMonthlyEstimatedSpendCapUsd } from "@/src/lib/rextora/agent/v2/providers/providerUsageLedger";

const mocks = vi.hoisted(() => ({
  executeTool: vi.fn(),
  fetchFactsForIntent: vi.fn(),
  providerModel: "gpt-5-mini",
}));

vi.mock("@/src/lib/rextora/agent/providerConfig", () => ({
  getProviderConfig: () => ({
    provider: "openai",
    openaiConfigured: true,
    geminiConfigured: false,
    openaiModel: mocks.providerModel,
    geminiModel: "gemini-2.5-flash",
  }),
  getProviderKey: () => "unit-test-provider-key",
}));
vi.mock("../src/lib/rextora/agent/v2/tools/toolExecutor", () => ({
  executeTool: mocks.executeTool,
}));
vi.mock("../src/lib/rextora/agent/agentDataFetcher", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/rextora/agent/agentDataFetcher")>();
  return { ...actual, fetchFactsForIntent: mocks.fetchFactsForIntent };
});

import { POST } from "../app/api/rextora/agent/route";

const environmentKeys = [
  "AGENT_V2_REASONING_ENABLED",
  "AGENT_V2_REASONING_EMERGENCY_DISABLE",
  "REXTORA_REASONING_AUDIT_DIR",
  "REXTORA_AGENT_PROVIDER_USAGE_DIR",
  "REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD",
  "REXTORA_DATA_DIR",
] as const;
const previousEnvironment = new Map<string, string | undefined>();
let auditRoot = "";
let isolatedProviderRoot = "";

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  mocks.providerModel = "gpt-5-mini";
  for (const key of environmentKeys) {
    const value = previousEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  previousEnvironment.clear();
  if (auditRoot) fs.rmSync(auditRoot, { recursive: true, force: true });
  auditRoot = "";
  if (isolatedProviderRoot) fs.rmSync(isolatedProviderRoot, { recursive: true, force: true });
  isolatedProviderRoot = "";
});

describe("Agent API provider failure presentation", () => {
  it("keeps a read-only Paper answer and exposes only safe provider failure metadata", async () => {
    for (const key of environmentKeys) previousEnvironment.set(key, process.env[key]);
    process.env.AGENT_V2_REASONING_ENABLED = "1";
    process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE = "0";
    isolatedProviderRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-provider-route-usage-"));
    process.env.REXTORA_DATA_DIR = path.join(isolatedProviderRoot, "data");
    process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = path.join(isolatedProviderRoot, "usage");
    auditRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-provider-route-audit-"));
    process.env.REXTORA_REASONING_AUDIT_DIR = auditRoot;

    mocks.fetchFactsForIntent.mockResolvedValue([]);
    const owner = await ensureTestUser("operator");
    setOwnerMonthlyEstimatedSpendCapUsd(owner.user.userId, 1);
    mocks.executeTool.mockResolvedValue({
      ok: true,
      data: {
        activeSessionId: null,
        activeStatus: null,
        exchangeCalled: false,
        monitoring: null,
        sessionCount: 0,
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      error: {
        message: "private-account-provider-response diagnostic must not leak",
        code: "insufficient_quota",
        type: "insufficient_quota",
      },
    }), {
      status: 429,
      headers: { "Content-Type": "application/json" },
    })));

    const request = await authedRequest("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "현재 모의매매 상태 알려줘" }),
    }, "operator");
    const response = await POST(request);
    const body = await response.json() as AgentResponse;

    expect(response.status).toBe(200);
    expect(body.conversationRoute?.requestedReadTools).toEqual(["paper.status"]);
    expect(body.conversationRoute?.requestedWriteTools).toEqual([]);
    expect(body.providerMeta).toMatchObject({
      provider: "local",
      errorCategory: "provider_quota_or_billing",
      httpStatus: 429,
    });
    expect(body.providerMeta?.errorKo).toContain("사용량 또는 결제 한도");
    expect(JSON.stringify(body)).not.toContain("private-account-provider-response");
    expect(mocks.executeTool).toHaveBeenCalledWith(expect.objectContaining({
      toolId: "paper.status",
      context: expect.objectContaining({ approved: false }),
    }));
    expect(mocks.executeTool.mock.calls.every(([call]) =>
      !String(call?.toolId ?? "").startsWith("paper.start") &&
      !String(call?.toolId ?? "").startsWith("live.") &&
      !String(call?.toolId ?? "").includes("order"),
    )).toBe(true);
  }, 30_000);

  it("blocks an exhausted provider budget before route-level provider traffic", async () => {
    for (const key of environmentKeys) previousEnvironment.set(key, process.env[key]);
    process.env.AGENT_V2_REASONING_ENABLED = "1";
    process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE = "0";
    auditRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-provider-budget-route-"));
    process.env.REXTORA_REASONING_AUDIT_DIR = path.join(auditRoot, "audit");
    process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = path.join(auditRoot, "usage");
    process.env.REXTORA_DATA_DIR = path.join(auditRoot, "data");
    const { user } = await ensureTestUser("operator");
    setOwnerMonthlyEstimatedSpendCapUsd(user.userId, 0);

    mocks.fetchFactsForIntent.mockResolvedValue([]);
    mocks.executeTool.mockResolvedValue({
      ok: true,
      data: {
        activeSessionId: null,
        activeStatus: null,
        exchangeCalled: false,
        monitoring: null,
        sessionCount: 0,
      },
    });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const request = await authedRequest("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "현재 모의매매 상태 알려줘" }),
    }, "operator");
    const response = await POST(request);
    const body = await response.json() as AgentResponse;

    expect(response.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(body.conversationRoute?.requestedReadTools).toEqual(["paper.status"]);
    expect(body.conversationRoute?.requestedWriteTools).toEqual([]);
    expect(body.providerMeta).toMatchObject({
      provider: "local",
      errorCategory: "provider_spend_budget_blocked",
      usageRecordStatus: "not_applicable",
      spendBudgetEstimate: {
        configuredLimitUsd: 0,
        monthUtc: expect.any(String),
      },
    });
    expect(body.providerMeta?.errorKo).toContain("추정 비용 한도");
    expect(body.providerMeta?.spendBudgetEstimate?.requestMaximumUsd).toBeGreaterThan(0);
    expect(mocks.executeTool).toHaveBeenCalledWith(expect.objectContaining({
      toolId: "paper.status",
      context: expect.objectContaining({ approved: false }),
    }));
  }, 30_000);

  it("blocks route-level provider traffic when a configured cap cannot be priced", async () => {
    for (const key of environmentKeys) previousEnvironment.set(key, process.env[key]);
    process.env.AGENT_V2_REASONING_ENABLED = "1";
    process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE = "0";
    auditRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-provider-pricing-route-"));
    process.env.REXTORA_REASONING_AUDIT_DIR = path.join(auditRoot, "audit");
    process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = path.join(auditRoot, "usage");
    process.env.REXTORA_DATA_DIR = path.join(auditRoot, "data");
    mocks.providerModel = "unpriced-test-model";
    const { user } = await ensureTestUser("operator");
    setOwnerMonthlyEstimatedSpendCapUsd(user.userId, 5);

    mocks.fetchFactsForIntent.mockResolvedValue([]);
    mocks.executeTool.mockResolvedValue({
      ok: true,
      data: {
        activeSessionId: null,
        activeStatus: null,
        exchangeCalled: false,
        monitoring: null,
        sessionCount: 0,
      },
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const request = await authedRequest("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "현재 모의매매 상태 알려줘" }),
    }, "operator");
    const response = await POST(request);
    const body = await response.json() as AgentResponse;

    expect(response.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(body.providerMeta).toMatchObject({
      provider: "local",
      errorCategory: "provider_usage_unavailable",
      usageRecordStatus: "not_applicable",
    });
    expect(body.providerMeta?.errorKo).toContain("사용량을 안전하게 확인할 수 없어");
  }, 30_000);

  it("passes the authenticated owner budget into legacy interpretation", async () => {
    for (const key of environmentKeys) previousEnvironment.set(key, process.env[key]);
    process.env.AGENT_V2_REASONING_ENABLED = "0";
    process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE = "1";
    auditRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-legacy-budget-route-"));
    process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = path.join(auditRoot, "usage");
    process.env.REXTORA_DATA_DIR = path.join(auditRoot, "data");
    const { user } = await ensureTestUser("operator");
    setOwnerMonthlyEstimatedSpendCapUsd(user.userId, 0);

    mocks.fetchFactsForIntent.mockResolvedValue([]);
    mocks.executeTool.mockResolvedValue({ ok: true, data: {} });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const request = await authedRequest("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "최근 계획과 설정이 어떻게 달라?" }),
    }, "operator");
    const response = await POST(request);
    const body = await response.json() as AgentResponse;

    expect(response.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(body.providerMeta?.provider).toBe("openai");
    expect(body.providerMeta?.errorKo).toContain("추정 비용 한도에 도달");
    expect(body.interpretationSource).toBe("local");
    expect(body.conversationRoute?.requestedWriteTools).toEqual([]);
  }, 30_000);

  it("surfaces legacy usage-record failure in the route response after provider traffic", async () => {
    for (const key of environmentKeys) previousEnvironment.set(key, process.env[key]);
    process.env.AGENT_V2_REASONING_ENABLED = "0";
    process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE = "1";
    auditRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-legacy-write-failure-route-"));
    const usageRoot = path.join(auditRoot, "usage");
    process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = usageRoot;
    process.env.REXTORA_DATA_DIR = path.join(auditRoot, "data");
    const { user } = await ensureTestUser("operator");
    setOwnerMonthlyEstimatedSpendCapUsd(user.userId, 5);

    mocks.fetchFactsForIntent.mockResolvedValue([]);
    mocks.executeTool.mockResolvedValue({ ok: true, data: {} });
    const fetchMock = vi.fn(async () => {
      fs.rmSync(usageRoot, { recursive: true, force: true });
      fs.writeFileSync(usageRoot, "ledger-write-failure-fixture");
      return new Response(JSON.stringify({
        choices: [{
          message: { content: "실제 근거를 확인한 뒤 사용자가 결과를 검토하도록 안내합니다." },
          finish_reason: "stop",
        }],
        usage: { prompt_tokens: 64, completion_tokens: 24, total_tokens: 88 },
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const request = await authedRequest("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "최근 계획과 설정이 어떻게 달라?" }),
    }, "operator");
    const response = await POST(request);
    const body = await response.json() as AgentResponse;

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body.providerMeta).toMatchObject({
      provider: "openai",
      usageRecordStatus: "failed",
    });
    expect(JSON.stringify(body)).not.toContain("unit-test-provider-key");
    expect(body.conversationRoute?.requestedWriteTools).toEqual([]);
  }, 30_000);

});
