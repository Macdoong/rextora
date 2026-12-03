import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const origin = "http://127.0.0.1:3100";

async function tabTo(page: import("@playwright/test").Page, target: import("@playwright/test").Locator) {
  for (let index = 0; index < 80; index += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("The requested navigation target was not reachable by sequential Tab navigation.");
}

async function expectVisibleKeyboardFocus(target: import("@playwright/test").Locator) {
  const focus = await target.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      focusVisible: element.matches(":focus-visible"),
      outlineVisible: style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0,
      shadowVisible: style.boxShadow !== "none",
    };
  });
  expect(focus.focusVisible).toBe(true);
  expect(focus.outlineVisible || focus.shadowVisible).toBe(true);
}

test("lifecycle destinations remain keyboard operable across desktop, tablet, and mobile", async ({ page }) => {
  test.setTimeout(90_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  for (const viewport of [
    { name: "desktop", width: 1440, height: 1000 },
    { name: "tablet", width: 768, height: 1024 },
    { name: "mobile", width: 390, height: 844 },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/dashboard", { waitUntil: "domcontentloaded" });

    if (viewport.width >= 1180) {
      const lifecycle = page.getByRole("navigation", { name: "거래 파이프라인" });
      await expect(lifecycle).toBeVisible();

      for (const step of [
        { id: "research", href: "/strategy-search" },
        { id: "strategy", href: "/results" },
        { id: "backtest", href: "/backtest" },
        { id: "paper", href: "/paper-trading" },
        { id: "live-gate", href: "/live-trading" },
      ]) {
        const link = page.getByTestId(`shell-lifecycle-nav-${step.id}`);
        await expect(link).toBeVisible();
        await tabTo(page, link);
        expect(await link.evaluate((element) => document.activeElement === element), `${viewport.name}: ${step.id} receives keyboard focus`).toBe(true);
        await expectVisibleKeyboardFocus(link);
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL(new RegExp(`${step.href.replaceAll("/", "\\/")}(?:\\?.*)?$`));
        await expect(page.getByTestId(`shell-lifecycle-nav-${step.id}`)).toHaveAttribute("aria-current", "page");
      }
    } else {
      const menuButton = page.getByTestId("shell-full-menu-open");
      await expect(menuButton).toBeVisible();

      for (const step of [
        { name: "전략 탐색", href: "/strategy-search" },
        { name: "탐색 결과", href: "/results" },
        { name: "백테스트", href: "/backtest" },
        { name: "모의매매", href: "/paper-trading" },
        { name: "실전 진입", href: "/live-trading" },
      ]) {
        const trigger = page.getByTestId("shell-full-menu-open");
        await tabTo(page, trigger);
        await page.keyboard.press("Enter");
        await expect(page.getByRole("navigation", { name: "전체 메뉴" })).toBeVisible();

        const link = page.getByRole("navigation", { name: "전체 메뉴" }).getByRole("link", { name: step.name, exact: true });
        await tabTo(page, link);
        expect(await link.evaluate((element) => document.activeElement === element), `${viewport.name}: ${step.name} receives keyboard focus`).toBe(true);
        await expectVisibleKeyboardFocus(link);
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL(new RegExp(`${step.href.replaceAll("/", "\\/")}(?:\\?.*)?$`));
        await expect(page.getByTestId("mobile-nav")).toHaveAttribute("data-open", "false");
        await expect(page.getByTestId("mobile-nav").locator(`a[href="${step.href}"]`)).toHaveAttribute("aria-current", "page");
      }
    }
  }
});
