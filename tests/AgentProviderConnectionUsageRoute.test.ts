import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/rextora/settings/ai-providers/test/route";
import { GET as getAgentHealth } from "@/app/api/rextora/agent/health/route";
import { readProviderUsageSummary } from "@/src/lib/rextora/agent/v2/providers/providerUsageLedger";
import { authedRequest, ensureTestUser } from "./helpers/authSession";

let root = "";
const envKeys = [
  "REXTORA_DATA_DIR",
  "REXTORA_AGENT_PROVIDER_USAGE_DIR",
  "REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD",
] as const;
const savedEnv = new Map<string, string | undefined>();

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-canary-route-"));
  for (const key of envKeys) savedEnv.set(key, process.env[key]);
  process.env.REXTORA_DATA_DIR = path.join(root, "data");
  process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = path.join(root, "usage");
  process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.01";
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

describe("provider connection canary spend accounting", () => {
  it("uses the authenticated owner's cap and records only provider-reported usage", async () => {
    const owner = await ensureTestUser("operator");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      id: "canary-test-response",
      choices: [{ message: { content: '{"ok":true}' } }],
      usage: { prompt_tokens: 35, completion_tokens: 9, total_tokens: 44 },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const request = await authedRequest(
      "http://localhost/api/rextora/settings/ai-providers/test",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", host: "localhost:3000" },
        body: JSON.stringify({
          provider: "openai",
          apiKey: "isolated-test-key",
          model: "gpt-5-mini",
          saveOnSuccess: false,
        }),
      },
      "operator",
    );
    const response = await POST(request);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(body)).not.toContain("isolated-test-key");
    expect(readProviderUsageSummary(owner.user.userId)).toMatchObject({
      requestCount: 1,
      inputTokens: 35,
      outputTokens: 9,
      totalTokens: 44,
      actualCostUsd: null,
    });
  });

  it("keeps the Agent health GET non-billable and reports only saved test status", async () => {
    await ensureTestUser("operator");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await getAgentHealth(await authedRequest(
      "http://localhost/api/rextora/agent/health",
      {},
      "operator",
    ));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.checkMode).toBe("saved_configuration_and_last_explicit_test");
    expect(body.checks.every((check: { networkProbed: boolean }) => check.networkProbed === false)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
