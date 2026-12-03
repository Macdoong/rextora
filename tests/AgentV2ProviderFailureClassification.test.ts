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
  getProviderKey: () => "unit-test-provider-key",
}));

import { emptyEntityMemory } from "@/src/lib/rextora/agent/conversationContext";
import { buildReasoningInput, runReasoningEngine } from "@/src/lib/rextora/agent/v2/reasoning/reasoningEngine";
import { readReasoningLifecycleAudit } from "@/src/lib/rextora/agent/v2/reasoning/reasoningLifecycleAudit";

let auditRoot = "";
let isolatedProviderRoot = "";
const priorAuditRoot = process.env.REXTORA_REASONING_AUDIT_DIR;
const priorProviderUsageRoot = process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR;
const priorSpendCap = process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;

afterEach(() => {
  vi.unstubAllGlobals();
  if (isolatedProviderRoot) fs.rmSync(isolatedProviderRoot, { recursive: true, force: true });
  isolatedProviderRoot = "";
  if (priorAuditRoot === undefined) delete process.env.REXTORA_REASONING_AUDIT_DIR;
  else process.env.REXTORA_REASONING_AUDIT_DIR = priorAuditRoot;
  if (priorProviderUsageRoot === undefined) delete process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR;
  else process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = priorProviderUsageRoot;
  if (priorSpendCap === undefined) delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
  else process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = priorSpendCap;
  if (auditRoot) fs.rmSync(auditRoot, { recursive: true, force: true });
  auditRoot = "";
});

function input() {
  return buildReasoningInput({
    userId: "provider-failure-test-owner",
    query: "현재 모의매매 상태를 읽기 전용으로 요약해줘",
    sessionId: "agent_provider_failure_audit",
    intentType: "unknown",
    goal: null,
    facts: [],
    history: [],
    context: null,
    entities: emptyEntityMemory(),
    conversationMode: "DIRECT_ANSWER",
  });
}

function useIsolatedAudit() {
  isolatedProviderRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-failure-data-"));
  process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = path.join(isolatedProviderRoot, "usage");
  process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "1";
  auditRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-failure-audit-"));
  process.env.REXTORA_REASONING_AUDIT_DIR = auditRoot;
}

beforeEach(() => {
  useIsolatedAudit();
});

describe("provider failure classification and redaction", () => {
  it("records zero provider attempts when spend controls prevent the request", async () => {
    process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0";
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await runReasoningEngine(input());
    const audit = readReasoningLifecycleAudit();
    const started = audit.find((record) => record.phase === "started");
    const completed = audit.find((record) => record.phase === "completed");

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.providerAttempted).toBe(false);
    expect(started?.providerAttempt).toBe(0);
    expect(completed?.providerAttempt).toBe(0);
  });

  it("records quota/billing category and HTTP status without provider-supplied text", async () => {
    const responseBody = {
      error: {
        message: "secret-account-ref: customer billing details must not be exposed",
        code: "insufficient_quota",
        type: "insufficient_quota",
      },
    };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(responseBody), {
      status: 429,
      headers: { "Content-Type": "application/json" },
    })));

    const result = await runReasoningEngine(input());
    const audit = readReasoningLifecycleAudit();
    const completed = audit.find((record) => record.phase === "completed");

    expect(result).toMatchObject({
      providerAttempted: true,
      usedFallback: true,
      providerErrorCategory: "provider_quota_or_billing",
      providerHttpStatus: 429,
    });
    expect(result.providerErrorKo).toContain("사용량 또는 결제 한도");
    expect(result.providerErrorKo).not.toContain("secret-account-ref");
    expect(completed).toMatchObject({
      providerAttempt: 1,
      fallbackUsed: true,
      errorCategory: "provider_quota_or_billing",
      httpStatus: 429,
    });
    expect(JSON.stringify(audit)).not.toContain("customer billing details");
    expect(JSON.stringify(audit)).not.toContain("secret-account-ref");
  });

  it.each([
    [429, { code: "rate_limit_exceeded", type: "rate_limit_error" }, "provider_rate_limited"],
    [401, { code: "invalid_api_key", type: "authentication_error" }, "provider_authentication_failed"],
    [503, { code: "server_error", type: "server_error" }, "provider_server_error"],
  ] as const)("classifies HTTP %i with a bounded category", async (status, safeError, expectedCategory) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      error: { ...safeError, message: "private provider diagnostic text" },
    }), {
      status,
      headers: { "Content-Type": "application/json" },
    })));

    const result = await runReasoningEngine(input());
    expect(result.providerErrorCategory).toBe(expectedCategory);
    expect(result.providerHttpStatus).toBe(status);
    expect(result.providerErrorKo).not.toContain("private provider diagnostic text");
  });

  it("classifies malformed structured output without persisting its content", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: "private malformed output" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })));

    const result = await runReasoningEngine(input());
    expect(result.providerErrorCategory).toBe("provider_response_not_json");
    expect(result.providerErrorKo).not.toContain("private malformed output");
  });

  it("fails closed when OpenAI signals that output was cut off by the token limit", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{
        message: { content: JSON.stringify({
          goal: "read_and_answer",
          decision: "완료된 계획처럼 보이는 내용",
          decisionReason: "응답 끝이 잘렸습니다",
          recommendedAction: "다시 확인하세요",
        }) },
        finish_reason: "length",
      }],
      usage: { prompt_tokens: 100, completion_tokens: 8000, total_tokens: 8100 },
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })));

    const result = await runReasoningEngine(input());
    expect(result).toMatchObject({
      usedFallback: true,
      providerErrorCategory: "provider_output_incomplete",
    });
    expect(result.providerErrorKo).toContain("출력 한도");
    expect(result.providerErrorKo).not.toContain("완료된 계획처럼 보이는 내용");
  });

  it("preserves a known HTTP status when an error body is not JSON", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      "private gateway response body",
      { status: 429, headers: { "Content-Type": "text/plain" } },
    )));

    const result = await runReasoningEngine(input());
    expect(result).toMatchObject({
      providerErrorCategory: "provider_rate_limited",
      providerHttpStatus: 429,
    });
    expect(result.providerErrorKo).not.toContain("private gateway response body");
  });
});
