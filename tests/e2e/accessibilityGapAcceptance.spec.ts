import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

test("Results in-page section jumps expose navigation semantics, not tab semantics", async ({ page, baseURL }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  await loginAsE2eCeo(page, baseURL);
  await page.goto("/results", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("results-workbench")).toBeVisible();

  const sectionNavigation = page.getByRole("navigation", { name: "결과 섹션 바로가기" });
  await expect(sectionNavigation).toBeVisible();
  await expect(sectionNavigation.getByRole("button")).toHaveCount(4);
  await expect(sectionNavigation.getByRole("tab")).toHaveCount(0);
});
