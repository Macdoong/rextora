import { defineConfig } from "@playwright/test";
import config from "./playwright.config";

const server = config.webServer;
if (!server || Array.isArray(server)) throw new Error("Arena requires a single isolated web server");

export default defineConfig({
  ...config,
  use: { ...config.use, trace: "retain-on-failure" },
  webServer: { ...server, command: server.command.replace("npx next start -p 3100", "npx next dev --hostname 127.0.0.1 -p 3100") },
});
