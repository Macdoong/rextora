import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("browser tests, setup, and app server share one isolated data root", async ({ page }) => {
  const configuredRoot = process.env.REXTORA_E2E_DATA_ROOT;
  expect(configuredRoot).toBeTruthy();
  if (!configuredRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");

  const dataRoot = path.resolve(configuredRoot);
  expect(path.resolve(process.env.REXTORA_DATA_DIR ?? "")).toBe(dataRoot);
  expect(dataRoot).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  expect(fs.existsSync(path.join(dataRoot, "auth-users.json"))).toBe(true);

  const origin = "http://127.0.0.1:3100";
  const response = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(response.ok()).toBe(true);
  expect(fs.existsSync(path.join(dataRoot, "auth-sessions.json"))).toBe(true);
});
