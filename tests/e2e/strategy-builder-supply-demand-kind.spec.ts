import { expect, test } from "@playwright/test";
import { buildSupplyDemandSequence } from "../../src/lib/rextora/strategy/definition/eventSequence";
import { defaultDefinition } from "../../src/lib/rextora/strategy/definition/validator";
import type { CanonicalStrategyDefinition } from "../../src/lib/rextora/strategy/definition/types";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("Strategy Builder edits and reloads the explicit Supply/Demand sequence kind", async ({ page }) => {
  test.setTimeout(90_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  const definition = defaultDefinition({
    strategyId: "pending",
    strategyName: "E2E isolated Supply/Demand kind",
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  definition.eventSequence = buildSupplyDemandSequence({
    penetrationPct: 0.5,
    stopAtrMult: 1.5,
    tpAtrMult: 2.5,
    maxHoldBars: 80,
    zoneLookback: 20,
    baseCandleCount: 2,
    maxBaseRangeAtrMult: 1,
    minDepartureAtrMult: 1,
    minDeparturePct: 0.5,
    zoneBodyOnly: false,
    firstTouchOnly: true,
    requireRejectionClose: false,
    invalidateOnCloseBeyond: true,
    direction: "long",
  });
  const create = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name: definition.strategyName, strategyType: "condition_builder", timeframe: "15m", definition },
    headers: { Origin: origin },
  });
  expect(create.ok(), await create.text()).toBe(true);
  const createBody = await create.json() as { data?: { id?: string; ownerUserId?: string } };
  const strategy = createBody.data;
  expect(strategy?.id).toBeTruthy();
  expect(strategy?.ownerUserId).toBeTruthy();

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  const row = builder.getByTestId(`strategy-row-${strategy!.id}`);
  await expect(row).toBeVisible();
  await row.click();
  const editor = builder.getByTestId("event-sequence-condition-editor");
  const kind = editor.getByLabel("시퀀스 1단계 · 구간 유형");
  await expect(kind).toHaveValue("demand");
  await kind.selectOption("supply");
  const save = page.waitForResponse((response) =>
    response.url().includes("/api/rextora/strategies") && response.request().method() === "POST",
  );
  await editor.getByTestId("event-sequence-save").click();
  expect((await save).ok()).toBe(true);

  const persistedResponse = await page.request.get(`${origin}/api/rextora/strategies?id=${encodeURIComponent(strategy!.id!)}`);
  expect(persistedResponse.ok(), await persistedResponse.text()).toBe(true);
  const persistedBody = await persistedResponse.json() as { data?: { id?: string; ownerUserId?: string; definition?: CanonicalStrategyDefinition } };
  expect(persistedBody.data?.id).toBe(strategy?.id);
  expect(persistedBody.data?.ownerUserId).toBe(strategy?.ownerUserId);
  expect(persistedBody.data?.definition?.eventSequence?.steps[0]?.params.kind).toBe("supply");

  await page.reload();
  const reloadedBuilder = page.getByTestId("strategy-builder");
  const reloadedRow = reloadedBuilder.getByTestId(`strategy-row-${strategy!.id}`);
  await expect(reloadedRow).toBeVisible();
  await reloadedRow.click();
  await expect(reloadedBuilder.getByTestId("event-sequence-condition-editor").getByLabel("시퀀스 1단계 · 구간 유형"))
    .toHaveValue("supply");
});
