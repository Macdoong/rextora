import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

function envelope<T>(data: T) {
  return { ok: true, data, meta: { ts: new Date().toISOString() }, error: null };
}

test("operator can choose an explicit Search ranking basis without changing gate semantics", async ({ page }) => {
  await loginAsE2eCeo(page);
  await page.route("**/api/rextora/strategy-search**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname.replace(/\/$/, "");
    if (request.method() === "GET" && pathname === "/api/rextora/strategy-search") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(envelope([])) });
      return;
    }
    if (request.method() === "GET" && pathname.endsWith("/recover")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(envelope({ scanned: 0, resumed: [], skipped: [], recordRecovered: [], errors: [], audits: [] })),
      });
      return;
    }
    if (request.method() === "GET" && pathname.endsWith("/configs")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(envelope([])) });
      return;
    }
    await route.continue();
  });

  await page.goto("/strategy-search");
  await expect(page.getByTestId("ss-guided-setup")).toBeVisible();

  await page.getByTestId("ss-guided-next").click();
  await page.getByTestId("ss-guided-next").click();
  await page.getByTestId("ss-guided-next").click();
  await expect(page.getByTestId("ss-guided-step-surface")).toHaveAttribute(
    "data-guided-step-id",
    "validation",
  );
  const rankingObjective = page.getByTestId("ss-ranking-objective");
  await expect(rankingObjective).toBeVisible();
  await expect(rankingObjective).toHaveValue("balanced_composite");
  await expect(page.getByTestId("ss-step4-workspace")).toContainText("합격 게이트는 완화하지 않습니다");

  await rankingObjective.selectOption("minimize_max_drawdown");
  await expect(rankingObjective).toHaveValue("minimize_max_drawdown");
  await rankingObjective.selectOption("maximize_total_return");
  await expect(rankingObjective).toHaveValue("maximize_total_return");
});
