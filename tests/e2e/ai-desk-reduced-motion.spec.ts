import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("AI Desk mobile assistant honors reduced-motion preference at runtime", async ({ page }) => {
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/dashboard");
  await page.getByTestId("global-agent-fab").click();

  const overlay = page.getByTestId("global-agent-overlay");
  const drawer = page.getByTestId("global-agent-drawer");
  await expect(overlay).toHaveAttribute("aria-modal", "true");
  await expect(drawer).toBeVisible();
  const defaultMotion = await Promise.all([
    overlay.evaluate((element) => getComputedStyle(element).animationName),
    drawer.evaluate((element) => getComputedStyle(element).animationName),
  ]);
  expect(defaultMotion).toEqual(["v3-overlay-in", "v3-drawer-in"]);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect.poll(async () => page.evaluate(() =>
    matchMedia("(prefers-reduced-motion: reduce)").matches,
  )).toBe(true);
  const reducedMotion = await Promise.all([
    overlay.evaluate((element) => getComputedStyle(element).animationName),
    drawer.evaluate((element) => getComputedStyle(element).animationName),
  ]);
  expect(reducedMotion).toEqual(["none", "none"]);
  await expect(drawer).toBeVisible();
});

test("desktop lifecycle and mobile primary navigation disable motion when requested", async ({ page }) => {
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/dashboard");
  await expect.poll(() => page.evaluate(() =>
    matchMedia("(prefers-reduced-motion: reduce)").matches,
  )).toBe(true);

  const lifecycleLink = page.getByTestId("shell-lifecycle-navigation").getByRole("link").first();
  await expect(lifecycleLink).toBeVisible();
  expect(await lifecycleLink.evaluate((element) => {
    const style = getComputedStyle(element);
    return { transitionProperty: style.transitionProperty, animationName: style.animationName };
  })).toEqual({ transitionProperty: "none", animationName: "none" });

  await page.setViewportSize({ width: 390, height: 844 });
  const mobileNavLink = page.getByTestId("shell-bottom-nav-strategy-search");
  await expect(mobileNavLink).toBeVisible();
  expect(await mobileNavLink.evaluate((element) => {
    const style = getComputedStyle(element);
    return { transitionProperty: style.transitionProperty, animationName: style.animationName };
  })).toEqual({ transitionProperty: "none", animationName: "none" });
});
