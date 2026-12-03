import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET, PATCH } from "@/app/api/rextora/agent/provider-usage/route";
import { authedRequest, ensureTestUser } from "./helpers/authSession";

let root = "";
const envKeys = [
  "REXTORA_DATA_DIR",
  "REXTORA_AGENT_PROVIDER_USAGE_DIR",
  "REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD",
] as const;
const previousEnv = new Map<string, string | undefined>();

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-spend-budget-route-"));
  for (const key of envKeys) previousEnv.set(key, process.env[key]);
  process.env.REXTORA_DATA_DIR = path.join(root, "data");
  process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = path.join(root, "usage");
  process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.10";
});

afterEach(() => {
  for (const key of envKeys) {
    const value = previousEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  previousEnv.clear();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("owner provider spend budget API", () => {
  it("lets an authorized owner set only their own cap beneath the operator ceiling", async () => {
    const owner = await ensureTestUser("operator");
    const patch = await PATCH(await authedRequest(
      "http://localhost/api/rextora/agent/provider-usage",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ monthlyLimitUsd: 0.05, perResearchRunLimitUsd: 0.03 }),
      },
      "operator",
    ));
    const patchBody = await patch.json();
    expect(patch.status).toBe(200);
    expect(patchBody.monthlySpendBudget).toMatchObject({
      ownerLimitUsd: 0.05,
      perResearchRunLimitUsd: 0.03,
      operatorLimitUsd: 0.1,
      limitUsd: 0.05,
    });

    const read = await GET(await authedRequest(
      "http://localhost/api/rextora/agent/provider-usage",
      {},
      "operator",
    ));
    const readBody = await read.json();
    expect(readBody.monthlySpendBudget.ownerLimitUsd).toBe(0.05);
    expect(readBody.monthlySpendBudget.limitUsd).toBe(0.05);
    expect(readBody.monthlySpendBudget.perResearchRunLimitUsd).toBe(0.03);
    expect(owner.user.userId).toBeTruthy();
  });

  it("rejects a customer cap above the operator ceiling and unauthorized writes", async () => {
    await ensureTestUser("operator");
    const aboveCeiling = await PATCH(await authedRequest(
      "http://localhost/api/rextora/agent/provider-usage",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ monthlyLimitUsd: 0.11 }),
      },
      "operator",
    ));
    expect(aboveCeiling.status).toBe(400);

    await ensureTestUser("viewer");
    const unauthorized = await PATCH(await authedRequest(
      "http://localhost/api/rextora/agent/provider-usage",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ monthlyLimitUsd: 0.01 }),
      },
      "viewer",
    ));
    expect(unauthorized.status).toBe(403);
  });

  it("rejects a per-research-run cap above the effective monthly cap", async () => {
    await ensureTestUser("operator");
    const response = await PATCH(await authedRequest(
      "http://localhost/api/rextora/agent/provider-usage",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ monthlyLimitUsd: 0.02, perResearchRunLimitUsd: 0.03 }),
      },
      "operator",
    ));
    expect(response.status).toBe(400);
  });

  it("rejects a research-run cap when there is no owner or operator monthly ceiling", async () => {
    delete process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD;
    await ensureTestUser("operator");
    const response = await PATCH(await authedRequest(
      "http://localhost/api/rextora/agent/provider-usage",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ monthlyLimitUsd: null, perResearchRunLimitUsd: 0.05 }),
      },
      "operator",
    ));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: "PROVIDER_MONTHLY_SPEND_CAP_REQUIRED_FOR_RESEARCH_CAP",
    });
  });

  it("rejects missing, invalid, and non-cent values", async () => {
    await ensureTestUser("ceo");
    for (const body of [
      {},
      { monthlyLimitUsd: -1 },
      { monthlyLimitUsd: 0.001 },
      { monthlyLimitUsd: "0.02" },
      { monthlyLimitUsd: 0.10, perResearchRunLimitUsd: 0.001 },
      { monthlyLimitUsd: 0.10, perResearchRunLimitUsd: "0.02" },
    ]) {
      const response = await PATCH(await authedRequest(
        "http://localhost/api/rextora/agent/provider-usage",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
        "ceo",
      ));
      expect(response.status).toBe(400);
    }
  });
});
