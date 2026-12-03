import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

test("step12 shared public socket and isolated virtual position", async ({ page }) => {
  test.setTimeout(120_000);
  await loginAsE2eCeo(page);
  await page.goto("/scalp-arena");
  await expect(page.getByTestId("scalp-arena")).toBeVisible();

  const call = (url: string, body: Record<string, unknown>) => page.evaluate(async ({ url, body }) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: response.status, json: await response.json() };
  }, { url, body });

  await call("/api/rextora/scalp-arena", { mode: "live_paper", action: "start", symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"] });
  await expect.poll(async () => {
    const status = await page.evaluate(async () => {
      const response = await fetch("/api/rextora/scalp-arena-research/socket-probe");
      return response.json();
    });
    return status.data?.appliedBookUpdates ?? 0;
  }, { timeout: 30_000 }).toBeGreaterThan(0);

  const before = await page.evaluate(async () => {
    const response = await fetch("/api/rextora/scalp-arena-research/socket-probe");
    return response.json();
  });
  const openedBefore = before.data.openedPublic as number;
  const booksBefore = before.data.appliedBookUpdates as number;

  await call("/api/rextora/scalp-arena", { mode: "virtual", action: "start", symbols: ["BTCUSDT"] });
  await call("/api/rextora/scalp-arena", { mode: "virtual", action: "fixture", fixture: "long" });
  await call("/api/rextora/scalp-arena", { mode: "virtual", action: "tick" });
  const entered = await call("/api/rextora/scalp-arena", {
    mode: "virtual",
    action: "enter",
    side: "long",
    symbol: "BTCUSDT",
    actionId: "step12-virtual-long",
  });
  const openPositions = entered.json?.data?.view?.openPositions?.length ?? 0;

  const started = await call("/api/rextora/scalp-arena-research/socket-probe", { action: "start" });
  expect(started.json.data.openedPublic).toBe(openedBefore);
  await expect.poll(async () => {
    const status = await page.evaluate(async () => {
      const response = await fetch("/api/rextora/scalp-arena-research/socket-probe");
      return response.json();
    });
    return status.data.messages as number;
  }).toBeGreaterThan(0);

  await call("/api/rextora/scalp-arena-research/socket-probe", { action: "stop" });
  await expect.poll(async () => {
    const status = await page.evaluate(async () => {
      const response = await fetch("/api/rextora/scalp-arena-research/socket-probe");
      return response.json();
    });
    return status.data.appliedBookUpdates as number;
  }).toBeGreaterThan(booksBefore);

  const restarted = await call("/api/rextora/scalp-arena-research/socket-probe", { action: "start" });
  expect(restarted.json.data.openedPublic).toBe(openedBefore);
  await call("/api/rextora/scalp-arena-research/socket-probe", { action: "stop" });

  const virtual = await page.evaluate(async () => {
    const response = await fetch("/api/rextora/scalp-arena?mode=virtual");
    return response.json();
  });
  expect(openPositions).toBe(1);
  expect(virtual.data.view.openPositions).toHaveLength(1);
  expect(virtual.data.view.openPositions[0].id).toBeTruthy();
});
