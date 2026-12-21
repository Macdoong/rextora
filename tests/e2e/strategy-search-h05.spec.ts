import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";
import { createDefaultOperatorFormState } from "../../components/rextora/strategySearch/formDefaults";
import { operatorFormSessionKey } from "../../components/rextora/strategySearch/operatorFormSession";

test("H05 guided lab uses responsive drawing sizes and keeps controls accessible", async ({ page }) => {
  await loginAsE2eCeo(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/strategy-search");
  const chart = page.getByTestId("ss-v5-stage1-canvas");
  await expect(chart).toBeVisible();
  const rect = await chart.boundingBox();
  expect(rect!.height).toBeGreaterThanOrEqual(330);
  expect(rect!.width).toBeGreaterThan(550);
  await page.locator('[data-step="approach"]').click();
  await page.getByRole("button", { name: "다시 재생" }).click();
  await expect(page.locator(".demo-story-rail .is-reached")).toHaveCount(4, { timeout: 8000 });
  await page.locator('[data-step="strategy"]').click();
  await expect(page.getByTestId("ss-v5-range-scrubber")).toBeVisible();
  await page.locator('[data-step="validation"]').click();
  await page.getByLabel(/워크포워드 검증/).check();
  await expect(page.getByLabel("첫 검증 시작")).toBeVisible();
  await expect(page.getByLabel("두 번째 검증 종료")).toBeVisible();
  await page.locator('[data-step="review"]').click();
  await expect(page.getByRole("alert").filter({ hasText: /검증/ })).toBeVisible();
  await expect(page.getByTestId("ss-create-submit")).toBeDisabled();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('[data-step="validation"]').click();
  await expect(page.getByLabel(/워크포워드 검증/)).toBeChecked();
  await page.getByLabel(/워크포워드 검증/).uncheck();
  await page.getByLabel(/독립 Holdout 예약/).check();
  await expect(page.getByLabel("첫 검증 시작")).toBeVisible();
});

test("H05 reduced motion finishes the educational sequence without delay", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await loginAsE2eCeo(page);
  await page.goto("/strategy-search");
  await page.locator('[data-step="approach"]').click();
  await expect(page.locator(".demo-story-rail .is-reached")).toHaveCount(4);
});

test("H05 reserves and starts a bounded walk-forward from the actual editor", async ({ page }) => {
  test.setTimeout(220_000);
  const root = process.env.REXTORA_E2E_DATA_ROOT;
  expect(root).toBeTruthy();
  expect(root).not.toContain(`${process.cwd()}/data/rextora`);
  await loginAsE2eCeo(page);
  const me = await page.request.get("/api/rextora/auth/me");
  const { data: { user } } = await me.json();
  const date = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
  const form = {
    ...createDefaultOperatorFormState(), periodPreset: "custom" as const,
    availableFromDate: date(24), availableToDate: date(17), searchName: "H05 isolated walk-forward",
    depthProfile: "fast" as const, durationPreset: "custom" as const,
    candidateBudgetOverride: "1", maxExperimentsOverride: "1", maxRuntimeMinutesOverride: "1",
    stressEnabled: true, jitterEnabled: false,
  };
  await page.addInitScript(({ key, storedForm }) => {
    sessionStorage.setItem(key, JSON.stringify({ schemaVersion: 1, updatedAt: new Date().toISOString(), form: storedForm }));
  }, { key: operatorFormSessionKey(user.userId), storedForm: form });
  await page.goto("/strategy-search");
  await page.locator('[data-step="validation"]').click();
  await page.getByLabel(/워크포워드 검증/).check();
  await page.getByLabel("첫 검증 시작").fill(date(16));
  await page.getByLabel("첫 검증 종료").fill(date(15));
  await page.getByLabel("두 번째 검증 시작").fill(date(14));
  await page.getByLabel("두 번째 검증 종료").fill(date(13));
  await page.locator('[data-step="review"]').click();
  await expect(page.getByTestId("ss-create-submit")).toBeEnabled();
  const created = page.waitForResponse(r => new URL(r.url()).pathname === "/api/rextora/strategy-search" && r.request().method() === "POST");
  await page.getByTestId("ss-create-submit").click();
  const response = await created;
  expect(response.status()).toBe(201);
  const id = (await response.json()).data.id as string;
  const api = "/api/rextora/strategy-search/" + encodeURIComponent(id) + "/walk-forward";
  try {
    await page.getByText("연구 도구", { exact: true }).click();
    await page.getByRole("button", { name: "근거 · 저장소" }).click();
    await expect(page.getByRole("region", { name: "세대 진단 · 공간 변이" })).toBeVisible();
    await page.getByRole("button", { name: "닫기", exact: true }).click();
    await expect.poll(async () => {
      const r = await page.request.get(api);
      return r.ok() ? (await r.json()).data?.state?.status ?? "reserved" : `http-${r.status()}`;
    }, { timeout: 180_000, intervals: [1000, 2000, 5000] }).toMatch(/^(completed|insufficient_evidence|no_recommendation)$/);
    const result = (await (await page.request.get(api)).json()).data;
    expect(result.protocol.folds).toHaveLength(2);
    expect(result.protocol.recommendationEligible).toBe(false);
    expect(result.state.folds).toHaveLength(2);
    console.log(JSON.stringify({
      evidence: "isolated-walk-forward",
      status: result.state.status,
      folds: result.state.folds.map((fold: { status: string }) => fold.status),
    }));
  } finally {
    const current = await page.request.get("/api/rextora/strategy-search/" + encodeURIComponent(id));
    if (current.ok() && ["running", "paused", "pause_requested", "queued"].includes((await current.json()).data?.status)) {
      await page.request.post("/api/rextora/strategy-search/" + encodeURIComponent(id) + "/cancel");
    }
  }
});
