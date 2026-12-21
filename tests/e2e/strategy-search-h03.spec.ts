import { expect, test } from "@playwright/test";
import path from "node:path";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../../components/rextora/strategySearch/formDefaults";
import { createStrategySearchJobApi, markSearchJobCancelled, markSearchJobRunning, requestCancelSearchJob } from "../../src/lib/rextora/strategySearch";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME, loginAsE2eCeo } from "./e2eAuth";

test("H03: isolated history deletion requires a fresh impact and explicit confirmation", async ({ page, baseURL }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot || !baseURL || path.resolve(dataRoot).startsWith(path.resolve("data/rextora"))) {
    throw new Error("Isolated E2E storage required");
  }
  const login = await page.request.post("/api/rextora/auth/login", {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD }, headers: { Origin: baseURL },
  });
  expect(login.ok()).toBe(true);
  const ownerUserId = (await login.json()).data.user.userId;
  const store = { rootDir: path.join(dataRoot, "strategy-search") };
  const form = { ...createDefaultOperatorFormState(), searchName: "H03 격리 삭제 검증" };
  const job = createStrategySearchJobApi(operatorFormToCreateBody(form), { ...store, ownerUserId });
  markSearchJobRunning(job.id, store);
  requestCancelSearchJob(job.id, store);
  markSearchJobCancelled(job.id, store);
  await page.goto("/strategy-search");
  await page.getByRole("button", { name: /^탐색 이력/ }).click();
  const row = page.getByTestId("ss-v5-history-drawer").locator(".hist-row").filter({ hasText: form.searchName });
  await row.getByRole("button", { name: "삭제 영향" }).click();
  const dialog = page.getByRole("dialog", { name: "탐색 삭제 영향 확인" });
  await expect(dialog.getByText("참조가 없어 안전하게 삭제할 수 있습니다.")).toBeVisible();
  const remove = dialog.getByRole("button", { name: "영구 삭제" });
  await expect(remove).toBeDisabled();
  await dialog.getByRole("checkbox").check();
  const response = page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().endsWith(`/${job.id}`));
  await remove.click();
  expect((await response).ok()).toBe(true);
  await expect(dialog).toBeHidden();
  await expect(row).toHaveCount(0);
});

test("H03: protected or unavailable impact never enables deletion", async ({ page }) => {
  await loginAsE2eCeo(page);
  const id = "search_h03_protected";
  const now = new Date().toISOString();
  const job = { id, status: "completed", searchName: "보호된 격리 기록", symbols: ["BTCUSDT"], timeframe: "15m", createdAt: now, updatedAt: now };
  await page.route("**/api/rextora/strategy-search**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/deletion-impact")) return route.fulfill({ json: { ok: true, data: {
      targetId: id, classification: "protected", reasonsKo: ["실행 중인 작업"], trialCount: 0, top10Count: 0,
      registeredStrategyRefs: [], backtestRefs: [], paperRefs: [], liveRefs: [], bytesToRemove: 0,
    } } });
    if (url.pathname === "/api/rextora/strategy-search") return route.fulfill({ json: { ok: true, data: [job] } });
    return route.continue();
  });
  await page.goto("/strategy-search");
  await page.getByRole("button", { name: /^탐색 이력/ }).click();
  await page.getByTestId("ss-v5-history-drawer").locator(".hist-row").filter({ hasText: job.searchName }).getByRole("button", { name: "삭제 영향" }).click();
  const dialog = page.getByRole("dialog", { name: "탐색 삭제 영향 확인" });
  await expect(dialog.getByText("현재 작업은 영구 삭제할 수 없습니다.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "영구 삭제" })).toBeDisabled();
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
});

test("H03: pattern combination controls retain the selected policy and block settings", async ({ page }) => {
  await loginAsE2eCeo(page);
  await page.goto("/strategy-search");
  await page.getByRole("tab", { name: "전문가 탐색" }).click();
  await page.locator('[data-step="strategy"]').click();
  await page.getByRole("button", { name: "전체 해제" }).click();
  await page.getByRole("button", { name: /오더블럭/ }).first().click();
  await page.getByRole("button", { name: /FVG \(가격 공백\)/ }).first().click();
  await page.getByText("패턴 블록 · 실패 정책 세부 설정").click();
  await page.getByLabel("실패 시 청산 정책").selectOption("all");
  await page.getByText(/2\. fvg · 블록 설정/).click();
  await expect(page.getByLabel("필수 블록").last()).toBeChecked();
  await page.getByLabel("필수 블록").last().uncheck();
  await expect(page.getByLabel("실패 시 청산 정책")).toHaveValue("all");
  await expect(page.getByLabel("필수 블록").last()).not.toBeChecked();
});
