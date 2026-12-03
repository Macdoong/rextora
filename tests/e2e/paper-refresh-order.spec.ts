import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("Paper polling does not let an older snapshot overwrite a newer session state", async ({ page }) => {
  test.setTimeout(45_000);
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);

  let requestCount = 0;
  let firstResponseFinished = false;
  const snapshot = (status: "active" | "paused") => {
    const session = {
      id: "paper-refresh-order-fixture",
      strategyId: "paper-refresh-order-strategy",
      strategyHash: "fixture-hash",
      strategyName: "Paper refresh ordering fixture",
      status,
      mode: "paper",
      exchangeCalled: false,
      virtualBalance: 10_000,
      realizedPnl: 0,
      unrealizedPnl: 0,
      tradeCount: 0,
      signalCount: 0,
      heartbeatAt: null,
      createdAt: "2026-10-16T00:00:00.000Z",
      updatedAt: "2026-10-16T00:00:00.000Z",
    };
    return { data: { sessions: [session], active: session } };
  };

  await page.route("**/api/rextora/paper/session", async (route) => {
    requestCount += 1;
    if (requestCount === 1) {
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      await route.fulfill({ json: snapshot("active") });
      firstResponseFinished = true;
      return;
    }
    await route.fulfill({ json: snapshot("paused") });
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/paper-trading");
  await expect.poll(() => requestCount).toBe(1);
  await expect.poll(() => requestCount, { timeout: 12_000 }).toBe(2);

  const stateChip = page.getByTestId("paper-session-state-chip");
  await expect(stateChip).toContainText("일시정지");
  await expect.poll(() => firstResponseFinished, { timeout: 5_000 }).toBe(true);
  await page.waitForTimeout(250);
  expect(await stateChip.textContent()).toBe("일시정지");
});
