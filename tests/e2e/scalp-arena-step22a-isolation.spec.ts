import { expect, test, type Page, type Request } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

test.use({ video: "on" });

async function readSession(page: Page, isolation: string) {
  return page.evaluate(async (id) => {
    const response = await fetch(`/api/rextora/scalp-arena?mode=virtual&isolation=${encodeURIComponent(id)}`, { cache: "no-store" });
    const json = await response.json() as { data?: { view?: { session?: {
      id?: string;
      status?: string;
      revision?: number;
      positions?: Array<{ id?: string; entryFee?: number; breakevenArmed?: boolean; trailArmed?: boolean }>;
      closed?: Array<{ id?: string; entryFee?: number; exitFee?: number }>;
      actionIds?: string[];
    } } } };
    const session = json.data?.view?.session;
    return {
      id: session?.id ?? null,
      status: session?.status ?? null,
      revision: session?.revision ?? 0,
      positionIds: session?.positions?.map((item) => item.id) ?? [],
      positionCount: session?.positions?.length ?? 0,
      closedIds: session?.closed?.map((item) => item.id) ?? [],
      closedCount: session?.closed?.length ?? 0,
      actionCount: session?.actionIds?.length ?? 0,
      fees: (session?.positions?.reduce((sum, item) => sum + (item.entryFee ?? 0), 0) ?? 0)
        + (session?.closed?.reduce((sum, item) => sum + (item.entryFee ?? 0) + (item.exitFee ?? 0), 0) ?? 0),
      breakevenArmed: session?.positions?.[0]?.breakevenArmed ?? false,
      trailArmed: session?.positions?.[0]?.trailArmed ?? false,
    };
  }, isolation);
}

async function chooseFixture(page: Page, name: string) {
  const fixtures = page.getByTestId("arena-v2-fixtures");
  if (!await fixtures.evaluate((node) => (node as HTMLDetailsElement).open)) await fixtures.locator("summary").click();
  await fixtures.getByRole("button", { name, exact: true }).click();
}

test("Canonical and redirected Arena tabs share one virtual lifecycle without duplicate execution or protection", async ({ page }) => {
  test.setTimeout(90_000);
  await loginAsE2eCeo(page);
  const isolation = `step22a-tabs-${Date.now()}`;
  const v2Reads = { count: 0 };
  const v1Reads = { count: 0 };
  const v2Posts: string[] = [];
  const v1Posts: string[] = [];
  const pageErrors: string[] = [];
  const track = (target: "v1" | "v2", request: Request) => {
    const url = new URL(request.url());
    if (url.pathname !== "/api/rextora/scalp-arena") return;
    if (request.method() === "GET" && url.searchParams.get("isolation") === isolation && url.searchParams.get("mode") === "virtual") {
      if (target === "v1") v1Reads.count += 1;
      else v2Reads.count += 1;
    }
    if (request.method() === "POST") {
      try {
        const body = request.postDataJSON() as { isolation?: string; mode?: string } | null;
        if (body?.isolation === isolation && body.mode === "virtual") (target === "v1" ? v1Posts : v2Posts).push(url.pathname);
      } catch { /* A malformed body is not part of this isolated workflow. */ }
    }
  };
  page.on("request", (request) => track("v2", request));
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.goto(`/scalp-arena?isolation=${encodeURIComponent(isolation)}&lab=1`);
  await page.getByLabel("매매 방식", { exact: true }).selectOption("condition_based");
  await page.getByRole("button", { name: "가상 세션 시작" }).click();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible();
  await chooseFixture(page, "long");
  const long = page.locator('[data-testid="arena-v2-actions"] [data-action="long"]');
  await expect(long).toBeEnabled({ timeout: 15_000 });
  await long.click();
  await expect(page.getByTestId("arena-v2-position")).toHaveClass(/is-open/);
  const entryState = await readSession(page, isolation);
  expect(entryState.positionCount).toBe(1);
  expect(new Set(entryState.positionIds).size).toBe(1);

  await chooseFixture(page, "breakeven");
  await expect.poll(async () => (await readSession(page, isolation)).breakevenArmed).toBe(true);
  const armedState = await readSession(page, isolation);

  const v1 = await page.context().newPage();
  v1.on("request", (request) => track("v1", request));
  v1.on("pageerror", (error) => pageErrors.push(error.message));
  await v1.setViewportSize({ width: 1366, height: 768 });
  await v1.goto(`/scalp-arena-v2?isolation=${encodeURIComponent(isolation)}&lab=1`);
  await expect(v1).toHaveURL(`/scalp-arena?isolation=${encodeURIComponent(isolation)}&lab=1`);
  await expect(v1.getByTestId("arena-v2-ready")).toBeVisible({ timeout: 15_000 });
  const close = v1.locator('[data-testid="arena-v2-actions"] [data-action="close"]');
  await expect(close).toBeEnabled();
  expect(v1Posts).toHaveLength(0);
  v1Reads.count = 0;
  v2Reads.count = 0;
  await page.waitForTimeout(2_200);
  const pollCounts = { v1: v1Reads.count, v2: v2Reads.count };
  expect(pollCounts.v1).toBeGreaterThanOrEqual(2);
  expect(pollCounts.v1).toBeLessThanOrEqual(4);
  expect(pollCounts.v2).toBeGreaterThanOrEqual(2);
  expect(pollCounts.v2).toBeLessThanOrEqual(4);

  const stateV1 = await readSession(v1, isolation);
  const stateV2 = await readSession(page, isolation);
  expect(stateV1).toMatchObject({
    id: armedState.id,
    status: "running",
    positionIds: armedState.positionIds,
    positionCount: 1,
    closedCount: 0,
    actionCount: armedState.actionCount,
    fees: armedState.fees,
    breakevenArmed: true,
  });
  expect(stateV2).toMatchObject(stateV1);
  expect(v2Posts).toHaveLength(4);

  await close.click();
  await expect.poll(async () => (await readSession(v1, isolation)).closedCount).toBe(1);
  const closedState = await readSession(page, isolation);
  expect(closedState.positionCount).toBe(0);
  expect(closedState.closedCount).toBe(1);
  expect(new Set(closedState.closedIds).size).toBe(1);
  expect(closedState.actionCount).toBe(armedState.actionCount + 1);
  expect(closedState.fees).toBeGreaterThan(armedState.fees);
  expect(v1Posts).toHaveLength(1);
  await page.waitForTimeout(1_200);
  const settledState = await readSession(v1, isolation);
  expect(settledState.closedCount).toBe(1);
  expect(settledState.fees).toBe(closedState.fees);
  expect(pageErrors).toEqual([]);

  console.log("STEP22A_TAB_ISOLATION " + JSON.stringify({ isolation, pollCounts, entryState, armedState, stateV1, stateV2, closedState, settledState, v1Posts, v2Posts, pageErrors }));
  await v1.close();
});
