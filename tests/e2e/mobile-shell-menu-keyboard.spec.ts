import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("mobile full-menu drawer is a keyboard-contained dialog and returns focus on close", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/dashboard");
  const trigger = page.getByTestId("shell-full-menu-open");
  const drawer = page.getByTestId("mobile-nav");
  await trigger.click();
  await expect(drawer).toBeVisible();
  await expect(drawer).toHaveAttribute("role", "dialog");
  await expect(drawer).toHaveAttribute("aria-modal", "true");

  const firstDrawerLink = drawer.getByRole("link").first();
  await expect(firstDrawerLink).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(drawer.getByRole("button").last()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(firstDrawerLink).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(trigger).toBeFocused();
});
