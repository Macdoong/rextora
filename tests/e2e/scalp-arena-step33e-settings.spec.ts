import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

const evidenceRoot = process.env.REXTORA_STEP33E_EVIDENCE_ROOT?.trim()
  ? path.resolve(process.env.REXTORA_STEP33E_EVIDENCE_ROOT)
  : path.join(os.tmpdir(), "rextora-step33e-settings-evidence");

test("STEP 33-E Arena settings save to isolated authoritative configuration and remain usable responsively", async ({ page }) => {
  test.setTimeout(60_000);
  fs.mkdirSync(evidenceRoot, { recursive: true });
  await loginAsE2eCeo(page);
  let sharedSettingsWrites = 0;
  let liveSessionMutations = 0;
  page.on("request", (request) => {
    if (request.method() === "PUT" && new URL(request.url()).pathname === "/api/rextora/settings") sharedSettingsWrites += 1;
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/rextora/scalp-arena/live-session") liveSessionMutations += 1;
  });
  const isolation = `step33e-settings-${Date.now()}`;
  await page.route("**/api/rextora/scalp-arena/live-leverage**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, data: {
        ok: true, symbol: "BTCUSDT", currentExchangeLeverage: 2, currentMarginType: "ISOLATED",
        bracketOneMaximum: 100, configuredMaximum: 5,
        message: "격리 E2E Binance 응답 fixture · 계정 변경 없음", observedAt: new Date(0).toISOString(),
      } }),
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  const url = `/scalp-arena?market=live_paper&isolation=${encodeURIComponent(isolation)}`;
  await page.goto(url);
  await expect(page.getByTestId("arena-v2-start")).toBeVisible();
  await expect(page.getByTestId("arena-paper-mode")).toBeVisible();
  await page.getByRole("button", { name: "Paper Trading 시작" }).click();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "매매 설정 바로 열기" }).click();
  const settings = page.getByTestId("arena-v2-settings");
  await expect(settings).toBeVisible();

  const defaults = settings.getByTestId("scalp-trade-settings").last();
  await defaults.locator('input[name="startingBalance"]').fill("12345");
  await defaults.locator('input[name="orderMargin"]').fill("60");
  await defaults.locator('input[name="leverage"]').fill("3");
  await defaults.locator('input[name="paperExecutionLatencyMs"]').fill("500");
  await expect(defaults.getByText("저장하지 않은 변경사항")).toBeVisible();
  await defaults.getByRole("button", { name: "저장", exact: true }).click();
  await expect(defaults.getByText("저장 완료 · 다음 새 세션부터 적용")).toBeVisible();
  const savedPaperJson = await page.evaluate(async (requestIsolation) => {
    const response = await fetch(`/api/rextora/scalp-arena?mode=live_paper&isolation=${encodeURIComponent(requestIsolation)}`, { cache: "no-store" });
    return { status: response.status, json: await response.json() };
  }, isolation) as { status: number; json: { data?: { settings?: { defaults?: { live_paper?: { startingBalance?: number; orderMargin?: number; leverage?: number; paperExecutionLatencyMs?: number } } } } } };
  expect(savedPaperJson.status).toBe(200);
  expect(savedPaperJson.json.data?.settings?.defaults?.live_paper).toMatchObject({ startingBalance: 12_345, orderMargin: 60, leverage: 3, paperExecutionLatencyMs: 500 });
  await expect(settings.getByTestId("arena-live-settings")).toContainText("Binance 확인 2x");
  await expect(settings.getByTestId("arena-live-settings")).toContainText("Binance 확인 2x / ISOLATED");

  const viewportCases = [
    { width: 390, height: 844, label: "compact-portrait" },
    { width: 720, height: 900, label: "wide-portrait" },
    { width: 1366, height: 768, label: "desktop" },
  ];
  for (const viewport of viewportCases) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await expect(settings.getByTestId("scalp-trade-settings").last().locator('input[name="startingBalance"]')).toBeVisible();
    await expect(settings.getByTestId("arena-live-settings").getByRole("button", { name: /별도 적용/ }).first()).toBeVisible();
    await settings.evaluate((element) => {
      (document.activeElement as HTMLElement | null)?.blur();
      document.documentElement.style.scrollBehavior = "auto";
      document.body.style.scrollBehavior = "auto";
      let current: HTMLElement | null = element;
      while (current) {
        current.scrollTop = 0;
        current = current.parentElement;
      }
      for (const node of document.querySelectorAll<HTMLElement>("*")) node.scrollTop = 0;
      if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
      window.scrollTo({ top: 0, behavior: "instant" });
    });
    const layout = await page.evaluate(() => ({
      viewport: { width: innerWidth, height: innerHeight, visualWidth: visualViewport?.width ?? null, visualHeight: visualViewport?.height ?? null, scale: devicePixelRatio },
      documentWidth: document.documentElement.scrollWidth,
      settings: (() => { const rect = document.querySelector<HTMLElement>("[data-testid='arena-v2-settings']")!.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }; })(),
      formWidth: document.querySelector<HTMLElement>("[data-testid='arena-live-settings'] form")?.getBoundingClientRect().width ?? null,
      header: (() => {
        const root = document.querySelector<HTMLElement>(".arena-v2-header");
        const brand = root?.querySelector<HTMLElement>(".arena-v2-brand-copy strong");
        const firstAction = root?.querySelector<HTMLElement>(".arena-v2-header-actions .v2-mode-chip");
        if (!root || !brand || !firstAction) return null;
        const range = document.createRange();
        range.selectNodeContents(brand);
        const textRect = range.getBoundingClientRect();
        const headerRect = root.getBoundingClientRect();
        return { brandText: { left: textRect.left, right: textRect.right, top: textRect.top, bottom: textRect.bottom }, firstActionLeft: firstAction.getBoundingClientRect().left, headerBottom: headerRect.bottom };
      })(),
    }));
    expect(layout.documentWidth).toBeLessThanOrEqual(viewport.width + 1);
    expect(layout.settings.width).toBeGreaterThan(0);
    expect(layout.settings.y).toBeGreaterThan(0);
    expect(layout.settings.y).toBeLessThan(viewport.height);
    expect(layout.header?.brandText.right).toBeLessThanOrEqual((layout.header?.firstActionLeft ?? 0) + 1);
    expect(layout.header?.brandText.bottom).toBeLessThanOrEqual((layout.header?.headerBottom ?? 0) + 1);
    await page.screenshot({ path: path.join(evidenceRoot, `settings-${viewport.label}-${viewport.width}x${viewport.height}.png`) });
    console.log("STEP33E_SETTINGS_VIEWPORT " + JSON.stringify(layout));
  }

  const liveFixed = settings.getByTestId("arena-live-settings").locator('input[type="number"]').first();
  await liveFixed.fill("101");
  await expect(settings.getByTestId("arena-live-settings-dirty")).toHaveAttribute("data-pending", "true");
  const liveFormState = await settings.getByTestId("arena-live-settings").locator("form").evaluate((form) => ({
    valid: form.checkValidity(),
    invalid: [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input,select")]
      .filter((field) => !field.checkValidity()).map((field) => ({ name: field.getAttribute("name"), value: field.value, message: field.validationMessage })),
    saveDisabled: (form.querySelector('button[type="submit"]') as HTMLButtonElement | null)?.disabled,
  }));
  expect(liveFormState.valid, JSON.stringify(liveFormState)).toBe(true);
  const liveSaveResponses: Array<{ status: number; body: string }> = [];
  page.on("response", async (response) => {
    if (response.request().method() === "PUT" && new URL(response.url()).pathname === "/api/rextora/scalp-arena/live-settings") {
      liveSaveResponses.push({ status: response.status(), body: await response.text() });
    }
  });
  await settings.getByTestId("arena-live-settings").getByRole("button", { name: "Arena Live 설정 저장" }).click();
  await page.waitForTimeout(500);
  console.log("STEP33E_LIVE_SAVE_RESPONSE " + JSON.stringify(liveSaveResponses));
  expect(liveSaveResponses.at(-1)?.status, JSON.stringify(liveSaveResponses)).toBe(200);
  await expect(settings.getByTestId("arena-live-settings")).toContainText("Arena 전용 Live 설정 저장 완료");
  expect(sharedSettingsWrites).toBe(0);
  expect(liveSessionMutations).toBe(0);
  const rejectedLeverage = await page.evaluate(async (requestIsolation) => {
    const url = `/api/rextora/scalp-arena/live-settings?isolation=${encodeURIComponent(requestIsolation)}`;
    const currentResponse = await fetch(url, { cache: "no-store" });
    const current = await currentResponse.json() as { data: { revision: number; preferences: Record<string, unknown>; authorization: { configuredGlobalMaxLeverage: number } } };
    const response = await fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({
      expectedRevision: current.data.revision,
      preferences: { ...current.data.preferences, requestedLeverage: current.data.authorization.configuredGlobalMaxLeverage + 1 },
    }) });
    return { status: response.status, body: await response.json() };
  }, isolation) as { status: number; body: { error?: string } };
  expect(rejectedLeverage.status).toBe(400);
  expect(rejectedLeverage.body.error).toContain("공용 Rextora 최대 레버리지");
  await page.reload();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "설정", exact: true }).click();
  const reloaded = page.getByTestId("arena-v2-settings").getByTestId("scalp-trade-settings").last();
  await expect(reloaded.locator('input[name="startingBalance"]')).toBeVisible();
  await expect(reloaded.locator('input[name="orderMargin"]')).toHaveValue("60");
  await expect(reloaded.locator('input[name="leverage"]')).toHaveValue("3");
  await expect(reloaded.locator('input[name="paperExecutionLatencyMs"]')).toHaveValue("500");
  await expect(page.getByTestId("arena-v2-settings").getByTestId("arena-live-settings").locator('input[type="number"]').first()).toHaveValue("101");
  const reloadedPaperJson = await page.evaluate(async (requestIsolation) => {
    const response = await fetch(`/api/rextora/scalp-arena?mode=live_paper&isolation=${encodeURIComponent(requestIsolation)}`, { cache: "no-store" });
    return { status: response.status, json: await response.json() };
  }, isolation) as { status: number; json: { data?: { settings?: { defaults?: { live_paper?: { startingBalance?: number; orderMargin?: number; leverage?: number; paperExecutionLatencyMs?: number } } } } } };
  expect(reloadedPaperJson.status).toBe(200);
  expect(reloadedPaperJson.json.data?.settings?.defaults?.live_paper).toMatchObject({ startingBalance: 12_345, orderMargin: 60, leverage: 3, paperExecutionLatencyMs: 500 });
});
