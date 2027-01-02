import path from "node:path";
import { defineConfig } from "@playwright/test";
import base from "../../playwright.config";

const server = base.webServer;
if (!server || Array.isArray(server)) throw new Error("single isolated server required");
export default defineConfig({
  ...base,
  testDir: __dirname,
  testMatch: "step30-arena.spec.ts",
  globalSetup: path.resolve("tests/e2e/global-setup.ts"),
  globalTeardown: path.resolve("tests/e2e/teardown.ts"),
  use: { ...base.use, baseURL: "http://127.0.0.1:3120" },
  webServer: {
    ...server,
    cwd: path.resolve("."),
    command: "npx next dev --hostname 127.0.0.1 -p 3120",
    url: "http://127.0.0.1:3120/dashboard",
    env: { ...server.env, REXTORA_ISOLATED_RUNTIME: "1", REXTORA_BLOCK_EXTERNAL_SIDE_EFFECTS: "1",
      REXTORA_ARENA_SUPERVISOR: "0", REXTORA_BACKTEST_WORKER_ENABLED: "0" },
  },
});
