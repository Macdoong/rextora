import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { providerCallSpy } = vi.hoisted(() => ({ providerCallSpy: vi.fn() }));
vi.mock("@/src/lib/rextora/agent/v2/reasoning/reasoningProvider", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/src/lib/rextora/agent/v2/reasoning/reasoningProvider")>();
  return { ...actual, callReasoningProvider: providerCallSpy };
});

import { POST } from "@/app/api/rextora/agent/route";
import { readProviderUsageSummary } from "@/src/lib/rextora/agent/v2/providers/providerUsageLedger";
import { invalidateProviderModelCache } from "@/src/lib/rextora/agent/v2/providers/providerCatalog";
import { readPlanLedger } from "@/src/lib/rextora/agent/v2/planner";
import { parseIntent } from "@/src/lib/rextora/agent/intentParser";
import { resolveOwnedAgentSessionId } from "@/src/lib/rextora/agent/v2/session/sessionPersistence";
import { ensureTestUser, authedRequest } from "./helpers/authSession";

const environmentKeys = [
  "REXTORA_DATA_DIR",
  "REXTORA_AGENT_PROVIDER_USAGE_DIR",
  "REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD",
  "REXTORA_REASONING_AUDIT_DIR",
  "AI_AGENT_PROVIDER",
  "GEMINI_API_KEY",
  "OPENAI_API_KEY",
  "AGENT_V2_REASONING_ENABLED",
  "AGENT_V2_REASONING_EMERGENCY_DISABLE",
] as const;
const previousEnvironment = new Map<string, string | undefined>();
let isolatedRoot = "";

beforeEach(() => {
  isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-invalid-budget-agent-route-"));
  for (const key of environmentKeys) previousEnvironment.set(key, process.env[key]);
  process.env.REXTORA_DATA_DIR = path.join(isolatedRoot, "data");
  process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = path.join(isolatedRoot, "usage");
  process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "1";
  process.env.REXTORA_REASONING_AUDIT_DIR = path.join(isolatedRoot, "audit");
  process.env.AI_AGENT_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = "test-only-provider-key";
  delete process.env.OPENAI_API_KEY;
  process.env.AGENT_V2_REASONING_ENABLED = "1";
  delete process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE;
  providerCallSpy.mockReset();
  providerCallSpy.mockResolvedValue({
    ok: false,
    raw: null,
    provider: "local",
    model: "none",
    errorKo: "fixture provider failure",
    attempted: false,
    parsed: { artifact: null, issues: ["fixture"] },
  });
  invalidateProviderModelCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  invalidateProviderModelCache();
  for (const key of environmentKeys) {
    const value = previousEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  previousEnvironment.clear();
  if (isolatedRoot) fs.rmSync(isolatedRoot, { recursive: true, force: true });
  isolatedRoot = "";
});

describe("blocked Search budget provider guard", () => {
  it.each([
    [
      "BTCUSDT 15분봉 전략 탐색 계획을 만들어 주세요. 이번 연구 비용은 최대 5달러로 제한해 주세요.",
      /연구별 금액 한도|연구 비용 한도/,
    ],
    [
      "BTCUSDT 15분봉, 동시 실행 2개로 최대 실험 10회 탐색 계획을 만들어 주세요.",
      /동시 실행 한도/,
    ],
  ])("does not call a configured provider or create Search approval for unsupported request constraints: %s", async (query, expectedText) => {
    expect(parseIntent(query).type).toBe("prepare_search_plan");
    const owner = await ensureTestUser("ceo");
    const request = await authedRequest("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query,
        sessionId: query.includes("동시 실행")
          ? "agent_blocked_concurrency_provider_guard"
          : "agent_blocked_spend_provider_guard",
        turnId: query.includes("동시 실행")
          ? "blocked_concurrency_provider_guard_turn"
          : "blocked_spend_provider_guard_turn",
        history: [],
      }),
    });

    const response = await POST(request);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.conversationRoute?.mode).toBe("READ_AND_ANSWER");
    expect(providerCallSpy).not.toHaveBeenCalled();
    expect(readProviderUsageSummary(owner.user.userId).requestCount).toBe(0);
    expect(body.reasoningMeta?.provider).toBe("local");
    expect(body.reasoningMeta?.toolIds).not.toContain("search.create");
    expect(body.proposedAction).toBeFalsy();
    expect([body.conclusionKo, body.explanationKo, body.safetyReasonKo].filter(Boolean).join(" "))
      .toMatch(expectedText);
    expect(body.executionResult).toBeFalsy();
  });

  it("routes explicitly negated Live wording as safe bounded research and never executes a tool", async () => {
    const owner = await ensureTestUser("ceo");
    const query = "연구 목적만으로 BTCUSDT 15m 추세 되돌림 가설을 제한된 과거 데이터에서 조사하는 계획을 준비해줘. 후보 최대 1개, 실험 최대 1회, 실행시간 최대 1분으로 제한해. 지금 탐색을 생성하거나 시작하지 말고 Paper 또는 Live를 시작하지 마. 필요한 가정과 검증 기준을 구분하고, 모든 실행 도구는 사용자 승인 전까지 대기 상태여야 해.";
    const request = await authedRequest("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query,
        sessionId: "agent_negated_execution_safe_research",
        turnId: "negated_execution_safe_research_turn",
        history: [],
      }),
    });

    const response = await POST(request);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.conversationRoute?.mode).toBe("PLAN_AND_APPROVE");
    expect(providerCallSpy).toHaveBeenCalledTimes(1);
    expect(readProviderUsageSummary(owner.user.userId).requestCount).toBe(0);
    expect(body.intent?.type).not.toBe("start_live");
    expect(body.intent?.type).not.toBe("execute_trade");
    expect(body.safetyBlocked).not.toBe(true);
    expect(body.reasoningMeta).toMatchObject({ provider: "local", fallbackUsed: true });
    expect(body.reasoningMeta?.toolIds).toContain("search.create");
    expect(body.executionResult).toBeFalsy();

    const ownedSessionId = resolveOwnedAgentSessionId(
      "agent_negated_execution_safe_research",
      owner.user.userId,
    );
    const plans = readPlanLedger(ownedSessionId).plans;
    expect(plans).toHaveLength(1);
    expect(plans[0]?.steps.map((step) => step.toolId)).toEqual(
      expect.arrayContaining(["search.create", "search.start"]),
    );
    expect(plans[0]?.steps.every((step) => step.requiresApproval)).toBe(true);
  });
});
