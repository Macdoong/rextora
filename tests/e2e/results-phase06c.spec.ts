import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { isPathInsideProductionRextoraStore } from "../../src/lib/rextora/storage/testStoreGuard";

test("isolated storage cache-only navigation and refresh", async ({ page }, info) => {
  const root = fs.realpathSync(process.env.REXTORA_E2E_DATA_ROOT ?? "");
  if (path.dirname(root) !== fs.realpathSync(os.tmpdir()) ||
      !path.basename(root).startsWith("rextora-e2e-data-") ||
      isPathInsideProductionRextoraStore(root) ||
      !fs.existsSync(path.join(root, ".rextora-e2e-data-root-owner"))) {
    throw new Error("Owned isolated E2E root required");
  }
  const searchRoot = path.join(root, "strategy-search");
  fs.mkdirSync(searchRoot, { recursive: true });
  const file = path.join(searchRoot, ".storage-summary-cache.json");
  const contents = JSON.stringify({ version: 1, trials: { fixture: { mtimeMs: 1, files: 3, bytes: 42 } } });
  fs.writeFileSync(file, contents);
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(origin + "/api/rextora/auth/login", {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD }, headers: { Origin: origin },
  });
  expect(login.ok()).toBeTruthy();
  let requests = 0;
  page.on("request", req => { if (req.url().includes("/strategy-search/storage-summary")) requests++; });
  await page.goto("/results?tab=advanced");
  await expect(page.getByTestId("storage-summary-ready")).toBeVisible();
  await expect(page.getByTestId("storage-aggregate-status")).toContainText("캐시된 부분 집계 · 전체 합계 미확인");
  await expect(page.getByTestId("storage-aggregate-status")).toContainText("기준");
  await expect(page.getByText("총 사용량").locator("..")).toContainText("미확인");
  await page.getByTestId("storage-cache-diagnostics").locator("summary").click();
  await expect(page.getByTestId("storage-cache-diagnostics")).toContainText("조회 1회");
  await page.screenshot({ path: info.outputPath("cache-only-isolated.png") });
  await page.getByRole("button", { name: "저장 상태 조회" }).click();
  await expect.poll(() => requests).toBe(2);
  await expect(page.getByTestId("storage-summary-ready")).toBeVisible();
  expect(fs.readFileSync(file, "utf8")).toBe(contents);
  const old = new Date(Date.now() - 120_000);
  fs.utimesSync(file, old, old);
  await page.getByRole("button", { name: "결과 요약" }).click();
  await page.getByRole("button", { name: "저장소" }).click();
  await expect(page.getByTestId("storage-aggregate-status")).toContainText("오래된 부분 캐시 · 현재 값 아님");
  fs.writeFileSync(file, "{invalid");
  await page.getByRole("button", { name: "저장 상태 조회" }).click();
  await expect(page.getByTestId("storage-aggregate-status")).toContainText("집계 값 확인 불가 · 캐시가 유효하지 않음 · 자동 집계를 시작하지 않습니다.");
  await page.goto("/results?tab=advanced&storageTrace=1");
  const trace = page.getByTestId("storage-entry-trace");
  await expect(trace).toBeVisible();
  await trace.locator("summary").click();
  await expect(trace).toContainText('"storageRequests": 1');
  await expect(trace).toContainText('"shellAuthMs"');
});

test("direct storage completes before the background agent snapshot", async ({ page }) => {
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(origin + "/api/rextora/auth/login", {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD }, headers: { Origin: origin },
  });
  expect(login.ok()).toBeTruthy();
  const events: string[] = [];
  let release!: () => void;
  let intercepted!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { intercepted = resolve; });
  await page.route("**/api/rextora/strategy-search/storage-summary**", async (route) => {
    intercepted();
    await blocked;
    await route.continue();
  });
  page.on("response", (response) => {
    if (response.url().includes("/strategy-search/storage-summary")) events.push("storage-response");
  });
  page.on("request", (request) => {
    if (request.url().includes("/api/rextora/agent/session?")) events.push("agent-request");
  });
  try {
    await page.goto("/results?tab=advanced", { waitUntil: "domcontentloaded" });
    await started;
    expect(events).not.toContain("agent-request");
  } finally { release(); }
  await expect.poll(() => events.includes("agent-request")).toBe(true);
  expect(events.indexOf("storage-response")).toBeLessThan(events.indexOf("agent-request"));
});
