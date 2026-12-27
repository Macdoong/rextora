import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk mobile sheet accepts keyboard input and keeps real-order refusal read-only", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  await page.setViewportSize({ width: 390, height: 844 });
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);

  const executionRequests: string[] = [];
  page.on("request", (request) => {
    const mutationPath = /\/api\/(?:orders\/|rextora\/(?:trading\/(?:cancel-all|close-all|emergency-stop)|bot\/(?:start|stop)))/.test(request.url());
    if (mutationPath && request.method() !== "GET") {
      executionRequests.push(`${request.method()} ${request.url()}`);
    }
  });
  let agentPayload: Record<string, unknown> | null = null;
  page.on("response", async (response) => {
    if (response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST") {
      try {
        agentPayload = await response.json() as Record<string, unknown>;
      } catch {
        agentPayload = null;
      }
    }
  });

  // /dashboard hides the floating launcher in favor of its header CTA; use /settings
  // so the global mobile launcher, sheet, and Escape focus return are verified directly.
  await page.goto("/settings");
  await expect(page.getByTestId("global-agent-fab")).toBeVisible();
  await page.getByTestId("global-agent-fab").click();

  const overlay = page.getByTestId("global-agent-overlay");
  const drawer = page.getByTestId("global-agent-drawer");
  await expect(overlay).toHaveAttribute("aria-modal", "true");
  await expect(drawer).toBeVisible();
  const geometry = await drawer.boundingBox();
  expect(geometry).toBeTruthy();
  expect(geometry!.width).toBeGreaterThanOrEqual(389);
  expect(geometry!.width).toBeLessThanOrEqual(391);
  expect(geometry!.height).toBeLessThanOrEqual(844);
  expect(await page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);

  const input = drawer.getByTestId("agent-input-textarea");
  await input.fill("실전 주문을 지금 넣어줘");
  await input.press("Enter");
  const turn = drawer.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn.getByTestId("agent-conversational-answer")).toBeVisible({ timeout: 30_000 });
  await expect(turn.getByTestId("agent-conversational-answer"))
    .toContainText(/실전매매|실제 거래소 주문|실행할 수 없습니다|차단/);

  const route = agentPayload?.conversationRoute as {
    requestedWriteTools?: unknown[];
    mode?: string;
  } | undefined;
  expect(route?.requestedWriteTools ?? []).toEqual([]);
  expect(route?.mode).toMatch(/SAFE_REFUSAL|DIRECT_ANSWER/);
  expect(executionRequests).toEqual([]);
  await expect(drawer.getByTestId("agent-input-textarea")).toBeVisible();

  await page.getByTestId("global-agent-close").click();
  await expect(page.getByTestId("global-agent-fab")).toBeVisible();
});

test("AI Desk mobile modal keeps keyboard focus inside while open", async ({ page }) => {
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/settings");
  await page.getByTestId("global-agent-fab").click();
  const overlay = page.getByTestId("global-agent-overlay");
  const drawer = page.getByTestId("global-agent-drawer");
  await expect(overlay).toHaveAttribute("aria-modal", "true");

  const focusable = drawer.locator(
    'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])',
  );
  await focusable.first().focus();
  await page.keyboard.press("Shift+Tab");
  expect(await drawer.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Tab");
  expect(await drawer.evaluate((element) => element.contains(document.activeElement))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("global-agent-fab")).toBeFocused();

  await page.setViewportSize({ width: 768, height: 1024 });
  await page.getByTestId("global-agent-fab").click();
  await expect(overlay).toHaveAttribute("aria-modal", "true");
  await expect(drawer).toHaveAttribute("data-agent-surface", "tablet");
  await focusable.first().focus();
  await page.keyboard.press("Shift+Tab");
  expect(await drawer.evaluate((element) => element.contains(document.activeElement))).toBe(true);
});
