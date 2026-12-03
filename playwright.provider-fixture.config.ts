import path from "node:path";
import { defineConfig } from "@playwright/test";
import baseConfig from "./playwright.config";

const baseWebServer = baseConfig.webServer;
if (!baseWebServer || Array.isArray(baseWebServer)) {
  throw new Error("Provider fixture config does not support the external Backtest worker mode.");
}

const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
if (!dataRoot) throw new Error("The base Playwright config must provide an owned E2E data root.");

const fixtureLog = path.join(dataRoot, "provider-fixture-requests.jsonl");
const shimPath = path.resolve("tests/e2e/openai-provider-fixture.cjs");
const existingNodeOptions = baseWebServer.env?.NODE_OPTIONS?.trim();
process.env.REXTORA_PROVIDER_FIXTURE = "1";

export default defineConfig({
  ...baseConfig,
  testMatch: ["agent-openai-fixture-research.spec.ts"],
  webServer: {
    ...baseWebServer,
    env: {
      ...baseWebServer.env,
      AI_AGENT_PROVIDER: "openai",
      OPENAI_API_KEY: "",
      GEMINI_API_KEY: "",
      GOOGLE_API_KEY: "",
      REXTORA_PROVIDER_FIXTURE_LOG: fixtureLog,
      REXTORA_PROVIDER_FIXTURE: "1",
      NODE_OPTIONS: [existingNodeOptions, `--require=${shimPath}`].filter(Boolean).join(" "),
    },
  },
});
