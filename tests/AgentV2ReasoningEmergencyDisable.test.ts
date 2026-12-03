import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getAiProvidersPublic } from "../src/lib/rextora/agent/v2/providers/providerSettingsService";
import { saveAiProviderSettings } from "../src/lib/rextora/agent/v2/providers/providerSettingsStore";
import {
  getReasoningConfig,
  isReasoningPrimary,
} from "../src/lib/rextora/agent/v2/reasoning/reasoningConfig";

const flagNames = [
  "AGENT_V2_REASONING_EMERGENCY_DISABLE",
  "AGENT_V2_REASONING_ENABLED",
  "AGENT_V2_REASONING_SHADOW",
] as const;
const previousFlags = new Map(flagNames.map((name) => [name, process.env[name]]));

beforeEach(() => {
  for (const name of flagNames) delete process.env[name];
});

afterEach(() => {
  for (const name of flagNames) {
    const previous = previousFlags.get(name);
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  }
});

describe("reasoning emergency disable", () => {
  it("takes precedence over force-enable and shadow flags", () => {
    process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE = "true";
    process.env.AGENT_V2_REASONING_ENABLED = "1";
    process.env.AGENT_V2_REASONING_SHADOW = "1";

    expect(getReasoningConfig().mode).toBe("disabled");
    expect(isReasoningPrimary()).toBe(false);
    expect(getAiProvidersPublic().toolPlanExecutionAvailable).toBe(false);
  });

  it("takes precedence when emergency disable is persisted in settings", () => {
    saveAiProviderSettings({ emergencyDisabled: true });
    process.env.AGENT_V2_REASONING_ENABLED = "1";

    expect(getReasoningConfig().mode).toBe("disabled");
    expect(isReasoningPrimary()).toBe(false);
    expect(getAiProvidersPublic().toolPlanExecutionAvailable).toBe(false);
  });
});
