import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("reduced-motion preference disables representative dashboard and Backtest motion", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  await page.emulateMedia({ reducedMotion: "reduce" });
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("lifecycle-dashboard")).toBeVisible();
  expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true);

  const dashboardMotion = await page.locator(".v3-oc-page > .v3-oc-pagehead").evaluate((element) => {
    const style = getComputedStyle(element);
    return { animationName: style.animationName, transitionDuration: style.transitionDuration };
  });
  expect(dashboardMotion.animationName).toBe("none");
  expect(
    dashboardMotion.transitionDuration.split(",").every((duration) => Number.parseFloat(duration) <= 0.001),
    `Dashboard transition is not effectively instant under reduced motion: ${JSON.stringify(dashboardMotion)}`,
  ).toBe(true);

  await page.goto("/backtest", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("backtest-review-workbench")).toBeVisible();
  const backtestMotion = await page.locator(".v3-backtest > .v3-bt-pagehead").evaluate((element) => {
    const style = getComputedStyle(element);
    return { animationName: style.animationName, animationDuration: style.animationDuration };
  });
  expect(backtestMotion.animationName).toBe("none");
  expect(backtestMotion.animationDuration.split(",").every((duration) => Number.parseFloat(duration) <= 0.001)).toBe(true);
});
