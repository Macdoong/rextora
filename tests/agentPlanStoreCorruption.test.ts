import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPlanV2 } from "../src/lib/rextora/agent/v2/planner/planService";
import { readPlanLedger, savePlanV2 } from "../src/lib/rextora/agent/v2/planner/planStore";

const sessionId = "agent_planledger0001";
let root = "";
let previousPlansRoot: string | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-plan-ledger-corruption-"));
  previousPlansRoot = process.env.REXTORA_AGENT_PLANS_DIR;
  process.env.REXTORA_AGENT_PLANS_DIR = root;
});

afterEach(() => {
  if (previousPlansRoot === undefined) delete process.env.REXTORA_AGENT_PLANS_DIR;
  else process.env.REXTORA_AGENT_PLANS_DIR = previousPlansRoot;
  fs.rmSync(root, { recursive: true, force: true });
});

function ledgerPath() {
  return path.join(root, `${sessionId}.json`);
}

describe("Agent V2 plan-ledger corruption safety", () => {
  it("does not interpret an existing malformed ledger as an empty plan history", () => {
    fs.writeFileSync(ledgerPath(), "{\"sessionId\":\"agent_planledger0001\",\"plans\":[", "utf8");

    expect(() => readPlanLedger(sessionId)).toThrow("AGENT_PLAN_LEDGER_CORRUPT");
  });

  it("refuses to overwrite a malformed ledger when saving another plan", () => {
    const malformed = "{truncated-existing-plan-ledger";
    fs.writeFileSync(ledgerPath(), malformed, "utf8");
    const plan = createPlanV2({ sessionId, goal: "New research plan", steps: [] });

    expect(() => savePlanV2(plan)).toThrow("AGENT_PLAN_LEDGER_CORRUPT");
    expect(fs.readFileSync(ledgerPath(), "utf8")).toBe(malformed);
    expect(fs.existsSync(`${ledgerPath()}.bak`)).toBe(false);
  });
});
