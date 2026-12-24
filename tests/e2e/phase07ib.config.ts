import fs from "node:fs";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

const configDir = __dirname;
const projectRoot = path.resolve(configDir, "../..");
const dataRoot = path.resolve(process.env.REXTORA_PHASE07IB_DATA_ROOT ?? "");
const evidenceDir = path.resolve(process.env.REXTORA_PHASE07IB_EVIDENCE_DIR ?? "");
const telemetryFile = path.resolve(process.env.REXTORA_PHASE07IB_TELEMETRY_FILE ?? "");
if (!process.env.REXTORA_PHASE07IB_DATA_ROOT || !process.env.REXTORA_PHASE07IB_EVIDENCE_DIR || !process.env.REXTORA_PHASE07IB_TELEMETRY_FILE) {
  throw new Error("Set isolated PHASE 07-I-B data, evidence, and telemetry paths before running this config");
}

process.env.REXTORA_DATA_DIR = dataRoot;
process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(dataRoot, "strategy-search");
process.env.REXTORA_E2E_DATA_ROOT = dataRoot;
process.env.REXTORA_PHASE07IB_EVIDENCE_DIR = evidenceDir;
process.env.REXTORA_PHASE07IB_TELEMETRY_FILE = telemetryFile;

export default defineConfig({
  testDir: ".",
  testMatch: "results-phase07ib-backend.spec.ts",
  testIgnore: [],
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://127.0.0.1:3120",
    trace: "retain-on-failure",
    launchOptions: {
      executablePath: fs.existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined,
    },
  },
  webServer: {
    command: "node node_modules/next/dist/bin/next start -p 3120",
    cwd: projectRoot,
    url: "http://127.0.0.1:3120/login",
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...process.env,
      NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require=${path.join(configDir, "phase07ib-safety-telemetry.cjs")}`].filter(Boolean).join(" "),
      REXTORA_DATA_DIR: dataRoot,
      REXTORA_STRATEGIES_DIR: path.join(dataRoot, "strategies"),
      REXTORA_STRATEGY_SEARCH_DIR: path.join(dataRoot, "strategy-search"),
      REXTORA_E2E_DATA_ROOT: dataRoot,
      REXTORA_PHASE07IB_TELEMETRY_FILE: telemetryFile,
      REXTORA_ORPHAN_AUTO_RESUME_LIMIT: "0",
    },
  },
});
