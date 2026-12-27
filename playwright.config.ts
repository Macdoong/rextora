import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { createOwnedE2eDataRoot } from "./tests/e2e/e2eDataRootLifecycle";
import { createPlaywrightRunId, createPlaywrightRunOutputDir } from "./tests/e2e/playwrightOutputDirectory";

const configuredDataRoot = process.env.REXTORA_E2E_DATA_ROOT?.trim();
const configuredOutputRoot = process.env.REXTORA_E2E_OUTPUT_ROOT?.trim();
const externalBacktestWorkerMode = process.env.REXTORA_E2E_EXTERNAL_BACKTEST_WORKER === "1";
const transportTraceEnabled = process.env.REXTORA_E2E_TRANSPORT_TRACE === "1";
const configuredChromiumPath = process.env.REXTORA_E2E_CHROMIUM_PATH?.trim();
const baseNodeOptions = process.env.NODE_OPTIONS;
process.env.NODE_OPTIONS = [
  baseNodeOptions,
  `--require=${path.join(process.cwd(), "tests/e2e/localApiKeepAliveGuard.cjs")}`,
].filter(Boolean).join(" ");
const ownedDataRoot = configuredDataRoot ? null : createOwnedE2eDataRoot();
const e2eDataRoot = configuredDataRoot
  ? path.resolve(configuredDataRoot)
  : ownedDataRoot!.root;
const e2eOutputRoot = configuredOutputRoot
  ? path.resolve(configuredOutputRoot)
  : path.join(os.tmpdir(), "rextora-playwright-runs");
const e2eOutputRunId = createPlaywrightRunId(process.env.REXTORA_E2E_OUTPUT_RUN_ID);
process.env.REXTORA_E2E_OUTPUT_RUN_ID = e2eOutputRunId;
const e2eOutputDir = createPlaywrightRunOutputDir(e2eOutputRoot, e2eOutputRunId);
const transportTraceFile = path.join(e2eOutputDir, "server-transport.jsonl");
const reasoningAuditDir = path.join(e2eDataRoot, "reasoning-audit");
fs.mkdirSync(path.join(e2eDataRoot, "strategies"), { recursive: true });
process.env.REXTORA_E2E_DATA_ROOT = e2eDataRoot;
process.env.REXTORA_DATA_DIR = e2eDataRoot;
process.env.REXTORA_REASONING_AUDIT_DIR = reasoningAuditDir;
process.env.REXTORA_E2E_DATA_ROOT_CLEANUP_TOKEN = ownedDataRoot?.cleanupToken ?? "";

const appWebServer = {
  command: `REXTORA_ARENA_FIXTURES=1 REXTORA_DATA_DIR=${e2eDataRoot} REXTORA_STRATEGIES_DIR=${path.join(e2eDataRoot, "strategies")} REXTORA_STRATEGY_SEARCH_DIR=${path.join(e2eDataRoot, "strategy-search")} npx next start -p 3100`,
  url: "http://127.0.0.1:3100/dashboard",
  reuseExistingServer: false,
  timeout: 120_000,
  env: {
    ...process.env,
    // Keep browser acceptance deterministic and prevent test runs from
    // inheriting machine-level provider credentials. The reasoning engine
    // still runs its local, deterministic fallback and approval checks.
    AGENT_V2_REASONING_ENABLED: "1",
    OPENAI_API_KEY: "",
    GEMINI_API_KEY: "",
    GOOGLE_API_KEY: "",
    // The keep-alive guard is for Playwright's Node API client only; don't
    // preload it into the application or optional worker server processes.
    NODE_OPTIONS: baseNodeOptions ?? "",
    REXTORA_DATA_DIR: e2eDataRoot,
    REXTORA_STRATEGIES_DIR: path.join(e2eDataRoot, "strategies"),
    REXTORA_STRATEGY_SEARCH_DIR: path.join(e2eDataRoot, "strategy-search"),
    REXTORA_REASONING_AUDIT_DIR: reasoningAuditDir,
    REXTORA_E2E_DATA_ROOT_CLEANUP_TOKEN: "",
    REXTORA_ORPHAN_AUTO_RESUME_LIMIT: "0",
    REXTORA_ARENA_FIXTURES: "1",
    REXTORA_RESEARCH_SOCKET_PROBE: "1",
    ...(transportTraceEnabled
      ? {
          NODE_OPTIONS: [
            baseNodeOptions,
            `--require=${path.join(process.cwd(), "tests/e2e/serverTransportTelemetry.cjs")}`,
          ].filter(Boolean).join(" "),
          REXTORA_E2E_TRANSPORT_TRACE_FILE: transportTraceFile,
        }
      : {}),
    ...(externalBacktestWorkerMode
      ? { REXTORA_BACKTEST_EXECUTION_MODE: "external_worker" }
      : {}),
  },
};

const backtestWorkerWebServer = {
  command: "npm run start:backtest-worker",
  url: "http://127.0.0.1:3101/healthz",
  reuseExistingServer: false,
  timeout: 120_000,
  env: {
    ...process.env,
    AGENT_V2_REASONING_ENABLED: "1",
    OPENAI_API_KEY: "",
    GEMINI_API_KEY: "",
    GOOGLE_API_KEY: "",
    NODE_OPTIONS: baseNodeOptions ?? "",
    REXTORA_DATA_DIR: e2eDataRoot,
    REXTORA_STRATEGIES_DIR: path.join(e2eDataRoot, "strategies"),
    REXTORA_BACKTESTS_DIR: path.join(e2eDataRoot, "backtests"),
    REXTORA_STRATEGY_SEARCH_DIR: path.join(e2eDataRoot, "strategy-search"),
    REXTORA_REASONING_AUDIT_DIR: reasoningAuditDir,
    REXTORA_BACKTEST_WORKER_PORT: "3101",
    REXTORA_BACKTEST_WORKER_ENABLED: "1",
    REXTORA_BACKTEST_EXECUTION_MODE: "external_worker",
    REXTORA_ORPHAN_AUTO_RESUME_LIMIT: "0",
  },
};

export default defineConfig({
  testDir: "./tests/e2e",
  testIgnore: ["**/release/**"],
  outputDir: e2eOutputDir,
  // Browser specs share one isolated file-backed application store and the
  // Paper execution slot is intentionally singleton. Parallel workers can
  // replace one another's Paper fixture and make acceptance nondeterministic.
  workers: 1,
  globalSetup: "./tests/e2e/global-setup.ts",
  globalTeardown: "./tests/e2e/teardown.ts",
  timeout: 30_000,
  expect: {
    timeout: 10_000
  },
  use: {
    baseURL: "http://127.0.0.1:3100",
    trace: "on-first-retry",
    viewport: { width: 1440, height: 1000 },
    ...(configuredChromiumPath
      ? { launchOptions: { executablePath: configuredChromiumPath, args: ["--no-sandbox"] } }
      : {}),
  },
  webServer: externalBacktestWorkerMode
    ? [appWebServer, backtestWorkerWebServer]
    : appWebServer,
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] }
    }
  ]
});
