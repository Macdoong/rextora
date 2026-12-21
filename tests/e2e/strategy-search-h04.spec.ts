import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";
import path from "node:path";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../../components/rextora/strategySearch/formDefaults";
import { createStrategySearchJobApi } from "../../src/lib/rextora/strategySearch/jobApiService";
import { markSearchJobCompleted, markSearchJobRunning } from "../../src/lib/rextora/strategySearch/jobStore";

test("H04: compact header and guided visual controls remain usable", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginAsE2eCeo(page);
  await page.goto("/strategy-search");
  const header = page.locator(".ss-studio-bar");
  await expect(header.getByRole("heading", { name: "전략 탐색" })).toBeVisible();
  const bounds = await header.boundingBox();
  expect(bounds!.height).toBeLessThan(100);
  await header.getByText("연구 도구", { exact: true }).click();
  await expect(header.getByRole("button", { name: "프리셋" })).toBeVisible();
  await header.getByText("연구 도구", { exact: true }).click();
  await expect(page.getByTestId("ss-v5-stage1-canvas")).toBeVisible();
  await page.locator('[data-step="approach"]').click();
  await page.getByRole("button", { name: "다시 재생" }).click();
  await expect(page.locator(".demo-story-rail .is-reached")).toHaveCount(4, { timeout: 8000 });
  await page.locator('[data-step="strategy"]').click();
  await expect(page.getByTestId("ss-v5-range-scrubber")).toBeVisible();
  await page.locator('[data-step="validation"]').click();
  await expect(page.getByTestId("ss-v5-stage4-canvas")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(header.getByRole("button", { name: "+ 새 탐색" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("H04: completed job opens a linked, editable follow-up draft", async ({ page, baseURL }) => {
  const root = process.env.REXTORA_E2E_DATA_ROOT;
  if (!root || !baseURL || path.resolve(root).startsWith(path.resolve("data/rextora"))) throw new Error("Isolated store required");
  await loginAsE2eCeo(page, baseURL);
  const me = await page.request.get("/api/rextora/auth/me");
  const user = (await me.json()).data.user;
  const store = { rootDir: path.join(root, "strategy-search"), ownerUserId: user.userId };
  const parent = createStrategySearchJobApi(operatorFormToCreateBody(createDefaultOperatorFormState()), store);
  markSearchJobRunning(parent.id, store);
  markSearchJobCompleted(parent.id, store);
  await page.goto("/strategy-search?jobId=" + encodeURIComponent(parent.id));
  await page.getByRole("button", { name: "후속 탐색" }).click();
  await expect(page.getByText("완료 탐색의 후속 초안")).toBeVisible();
  await page.getByRole("button", { name: "원본 연결 해제" }).click();
  await expect(page.getByText("완료 탐색의 후속 초안")).toHaveCount(0);
});
