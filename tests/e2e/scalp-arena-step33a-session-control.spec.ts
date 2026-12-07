import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const cases = [
  { width: 390, height: 844, presentation: "compact-portrait", preference: "standard" },
  { width: 360, height: 568, presentation: "compact-portrait", preference: "focus" },
  { width: 390, height: 616, presentation: "compact-portrait", preference: "focus" },
  { width: 412, height: 651, presentation: "compact-portrait", preference: "focus" },
  { width: 720, height: 540, presentation: "wide-landscape", preference: "standard" },
  { width: 720, height: 900, presentation: "wide-portrait", preference: "standard" },
  { width: 720, height: 954, presentation: "wide-portrait", preference: "standard" },
  { width: 1366, height: 768, presentation: "desktop", preference: "standard" },
] as const;

async function choosePresentation(page: import("@playwright/test").Page, preference: "standard" | "focus") {
  const root = page.locator(".arena-v2-root");
  if (await root.getAttribute("data-presentation-preference") === preference) return;
  const bottomMore = page.getByTestId("arena-v2-bottom-nav").getByRole("button", { name: "더보기" });
  const focusMenu = page.getByRole("button", { name: "집중 매매 메뉴 열기" });
  if (await bottomMore.isVisible()) await bottomMore.click();
  else await focusMenu.click();
  const menu = page.getByRole("dialog", { name: "Arena 메뉴" });
  await menu.getByRole("button", { name: preference === "focus" ? "집중 매매 모드" : "표준 모드" }).click();
  await expect(root).toHaveAttribute("data-presentation-preference", preference);
}

test("STEP 33-A session control remains directly visible and operable across required layouts", async ({ page, baseURL }) => {
  test.setTimeout(120_000);
  const isolation = `step33a-session-ui-${Date.now()}`;
  await loginAsE2eCeo(page, baseURL);
  await page.goto(`/scalp-arena?market=virtual&isolation=${encodeURIComponent(isolation)}&lab=1`);
  await expect(page.getByTestId("arena-v2-start")).toBeVisible();
  await page.getByLabel("매매 방식", { exact: true }).selectOption("free_manual");
  await page.getByLabel("시장 시나리오", { exact: true }).selectOption("mixed");
  await page.getByRole("button", { name: "격리 내부 시험만 허용" }).click();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible();

  for (const item of cases) {
    await page.setViewportSize({ width: item.width, height: item.height });
    await choosePresentation(page, item.preference);
    const root = page.locator(".arena-v2-root");
    await expect(root).toHaveAttribute("data-presentation", item.presentation);
    await expect(page.locator(".v2-chart-panel")).toBeVisible();
    await expect(page.locator(".v2-instrument-panel")).toBeVisible();
    const visiblePositionSummary = page.locator(
      "[data-testid='arena-v2-mobile-position-summary']:visible, [data-testid='arena-v2-position']:visible",
    ).first();
    await expect(visiblePositionSummary).toBeVisible();
    const immediateClose = page.locator(".v2-primary-actions [data-action='close']");
    await expect(immediateClose).toBeVisible();
    const closeHeight = await immediateClose.evaluate((element) => element.getBoundingClientRect().height);
    expect(closeHeight).toBeGreaterThanOrEqual(48);
    const control = page.getByTestId("arena-v2-session-control");
    await expect(control).toBeVisible();
    await expect(control).toHaveText("세션 종료");
    const geometry = await control.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        x: rect.x, y: rect.y, width: rect.width, height: rect.height,
        bottom: rect.bottom, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
        display: style.display, visibility: style.visibility, fontSize: style.fontSize,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    expect(geometry.height).toBeGreaterThanOrEqual(44);
    expect(geometry.x).toBeGreaterThanOrEqual(0);
    expect(geometry.y).toBeGreaterThanOrEqual(0);
    expect(geometry.width).toBeGreaterThan(0);
    expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewportHeight + 1);
    expect(geometry.display).not.toBe("none");
    expect(geometry.visibility).toBe("visible");
    expect(geometry.overflowX).toBe(false);
    await test.info().attach(`session-control-${item.width}x${item.height}-${item.preference}.json`, {
      body: JSON.stringify(geometry, null, 2), contentType: "application/json",
    });
  }

  const end = page.getByTestId("arena-v2-session-control");
  await end.click();
  const dialog = page.getByRole("dialog", { name: "현재 모의 세션을 종료할까요?" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("포지션을 자동 청산하지 않습니다");
  await dialog.getByRole("button", { name: "세션 종료 확인" }).click();
  const start = page.getByTestId("arena-v2-session-control");
  await expect(start).toHaveText("세션 시작");
  await expect(page.getByTestId("arena-v2-current-session")).toContainText("상태 종료");
  for (const item of cases) {
    await page.setViewportSize({ width: item.width, height: item.height });
    // Ending a session intentionally navigates to the session-history screen,
    // which has no Arena layout switcher. The header start control remains the
    // acceptance target across these viewport sizes.
    await expect(start).toBeVisible();
    await expect(start).toHaveText("세션 시작");
    const rect = await start.evaluate((element) => element.getBoundingClientRect().toJSON());
    expect(rect.height).toBeGreaterThanOrEqual(44);
    expect(rect.bottom).toBeLessThanOrEqual(item.height + 1);
  }
});
