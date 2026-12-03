import { expect, test } from "@playwright/test";
import fs from "node:fs";
import { loginAsE2eCeo } from "./e2eAuth";

async function assertNoWcagAaViolations(page: import("@playwright/test").Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const finiteAnimations = document.getAnimations({ subtree: true }).filter((animation) => {
      const endTime = animation.effect?.getComputedTiming().endTime;
      return typeof endTime === "number" && Number.isFinite(endTime);
    });
    await Promise.allSettled(finiteAnimations.map((animation) => animation.finished));
  });
  const hasAxe = await page.evaluate(() => Boolean((window as Window & { axe?: unknown }).axe));
  if (!hasAxe) {
    await page.addScriptTag({ content: fs.readFileSync(require.resolve("axe-core/axe.min.js"), "utf8") });
  }

  const violations = await page.evaluate(async () => {
    const axe = (window as Window & {
      axe?: {
        run: (context: Document, options: unknown) => Promise<{
          violations: Array<{
            id: string;
            impact: string | null;
            help: string;
            nodes: Array<{ target: string[]; failureSummary?: string }>;
          }>;
        }>;
      };
    }).axe;
    if (!axe) throw new Error("axe did not initialize");
    return (await axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
    })).violations;
  });

  const summary = violations.map((violation) => ({
    id: violation.id,
    impact: violation.impact,
    help: violation.help,
    nodes: violation.nodes.map((node) => ({ target: node.target, failureSummary: node.failureSummary })),
  }));
  expect(summary, JSON.stringify(summary, null, 2)).toEqual([]);
}

async function assertTabCycle(page: import("@playwright/test").Page, dialog: import("@playwright/test").Locator) {
  const closeButton = dialog.getByRole("button", { name: "닫기" });
  const lastFocusable = dialog.locator(
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  ).last();

  await lastFocusable.focus();
  await page.keyboard.press("Tab");
  await expect(closeButton).toBeFocused();

  await page.keyboard.press("Shift+Tab");
  await expect(lastFocusable).toBeFocused();

  // Even if code moves focus outside the modal, the next sequential tab stays inside.
  await page.getByTestId("admin-create-open").focus();
  await page.keyboard.press("Tab");
  await expect(closeButton).toBeFocused();
}

test("V3 dialogs and drawers contain keyboard focus and restore their opener", async ({ page, baseURL }) => {
  await loginAsE2eCeo(page, baseURL);
  await page.goto("/admin");

  const createButton = page.getByTestId("admin-create-open");
  await expect(createButton).toBeVisible();
  await createButton.click();

  const createDialog = page.getByRole("dialog", { name: "계정 만들기" });
  await expect(createDialog).toBeVisible();
  await assertNoWcagAaViolations(page);
  await assertTabCycle(page, createDialog);
  await page.keyboard.press("Escape");
  await expect(createDialog).toHaveCount(0);
  await expect(createButton).toBeFocused();

  // Open the disposable CEO's account drawer without saving or changing any data.
  const ceoRow = page.locator('[data-testid^="admin-user-row-"]').filter({ hasText: "temp_ceo" });
  const manageButton = ceoRow.getByRole("button", { name: "내 계정 관리" });
  await expect(manageButton).toBeVisible();
  await manageButton.click();

  const accountDrawer = page.getByRole("dialog", { name: "내 계정 관리" });
  await expect(accountDrawer).toBeVisible();
  await assertNoWcagAaViolations(page);
  await assertTabCycle(page, accountDrawer);
  await page.keyboard.press("Escape");
  await expect(accountDrawer).toHaveCount(0);
  await expect(manageButton).toBeFocused();
});
