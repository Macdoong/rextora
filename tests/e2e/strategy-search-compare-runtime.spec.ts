import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import {
  createStrategySearchJobApi,
  markSearchJobCompleted,
  markSearchJobRunning,
} from "../../src/lib/rextora/strategySearch";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("compare page isolates prior pair data while loading a new selection at desktop and mobile widths", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const searchRoot = path.join(dataRoot, "strategy-search");
  process.env.REXTORA_DATA_DIR = dataRoot;
  process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
  process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
  fs.mkdirSync(searchRoot, { recursive: true });

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = (await login.json()) as {
    data?: { user?: { userId?: string } };
  };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const jobs = ["A", "B", "C"].map((label) => {
    const form = {
      ...createDefaultOperatorFormState(),
      searchName: `격리된 비교 화면 QA ${label}`,
    };
    const job = createStrategySearchJobApi(operatorFormToCreateBody(form), {
      rootDir: searchRoot,
      ownerUserId: ownerUserId!,
      researchObjectiveKo: "비교 화면의 페어 전환 로딩 격리 검증용 빈 결과 fixture",
    });
    markSearchJobRunning(job.id, { rootDir: searchRoot });
    markSearchJobCompleted(job.id, { rootDir: searchRoot });
    return job;
  });
  const [first, second, third] = jobs;
  expect(first && second && third).toBeTruthy();

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(
    `/strategy-search/compare?left=${encodeURIComponent(first!.id)}&right=${encodeURIComponent(second!.id)}`,
  );
  await expect(page.getByTestId("ss-compare-loaded")).toBeVisible();
  await expect(page.locator(".ss-compare-target").nth(0)).toContainText(
    "격리된 비교 화면 QA A",
  );
  await expect(page.locator(".ss-compare-target").nth(1)).toContainText(
    "격리된 비교 화면 QA B",
  );
  await page.screenshot({
    path: path.join(dataRoot, "strategy-search-compare-desktop.png"),
    fullPage: true,
  });

  let releaseThirdSummary!: () => void;
  const thirdSummaryGate = new Promise<void>((resolve) => {
    releaseThirdSummary = resolve;
  });
  let thirdSummaryRequested = false;
  await page.route(
    `**/api/rextora/strategy-search/${third!.id}/results-summary`,
    async (route) => {
      thirdSummaryRequested = true;
      await thirdSummaryGate;
      await route.continue();
    },
  );

  await page.getByTestId("ss-compare-left").click();
  await page.getByTestId(`ss-compare-picker-row-${third!.id}`).click();
  await expect.poll(() => thirdSummaryRequested).toBe(true);
  await expect(page).toHaveURL(new RegExp(`left=${third!.id}`));
  await expect(page.getByTestId("ss-compare-loaded")).toHaveCount(0);
  await expect(page.getByText("비교 자료를 불러오는 중입니다.")).toBeVisible();

  releaseThirdSummary();
  await expect(page.getByTestId("ss-compare-loaded")).toBeVisible();
  await expect(page.locator(".ss-compare-target").nth(0)).toContainText(
    "격리된 비교 화면 QA C",
  );

  await page.getByTestId("global-agent-fab").click();
  const assistant = page.getByTestId("global-agent-drawer");
  const compareQuery = "이 두 탐색 결과를 비교해줘";
  const assistantResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === compareQuery,
  );
  await assistant.getByTestId("agent-input-textarea").fill(compareQuery);
  await assistant.getByTestId("agent-input-send").click();
  const assistantResponse = await assistantResponsePromise;
  const assistantText = await assistantResponse.text();
  expect(assistantResponse.ok(), assistantText).toBe(true);
  const assistantBody = JSON.parse(assistantText) as {
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    facts?: Array<{ labelKo?: string; value?: string }>;
  };
  expect(assistantBody.conversationRoute?.requestedReadTools).toEqual(["research.compare_jobs"]);
  expect(assistantBody.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
  expect(assistantBody.facts?.some((fact) => fact.labelKo === "비교 대상")).toBe(true);
  expect(assistantBody.facts?.some((fact) => fact.labelKo?.includes("평가 → 조건 통과 → 최종 적격"))).toBe(true);
  expect(JSON.stringify(assistantBody.facts)).not.toContain(first!.id);
  expect(JSON.stringify(assistantBody.facts)).not.toContain(second!.id);
  await assistant.getByTestId("global-agent-close").click();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("ss-compare-loaded")).toBeVisible();
  const mobileWidth = await page.evaluate(
    () => document.documentElement.scrollWidth,
  );
  expect(mobileWidth).toBeLessThanOrEqual(390);
  const fabBox = await page.getByTestId("global-agent-fab").boundingBox();
  const metricBoxes = await page
    .locator(".ss-compare-target__summary-metrics")
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const rect = node.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
      }),
    );
  expect(fabBox).not.toBeNull();
  expect(
    metricBoxes.some(
      (rect) =>
        fabBox!.left < rect.right &&
        fabBox!.right > rect.left &&
        fabBox!.top < rect.bottom &&
        fabBox!.bottom > rect.top,
    ),
  ).toBe(false);
  await page.screenshot({
    path: path.join(dataRoot, "strategy-search-compare-mobile.png"),
    fullPage: true,
  });
});
