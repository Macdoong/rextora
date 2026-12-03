import { expect, test } from "@playwright/test";
import { buildOrderBlockLongSequence } from "../../src/lib/rextora/strategy/definition/eventSequence";
import { defaultDefinition } from "../../src/lib/rextora/strategy/definition/validator";
import type { CanonicalStrategyDefinition } from "../../src/lib/rextora/strategy/definition/types";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("Strategy Builder edits only executor-backed event-sequence risk values", async ({ page }) => {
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
    strategyName: "E2E sequence risk editor",
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  const eventSequence = buildOrderBlockLongSequence({
    direction: "long",
    penetrationPct: 0.5,
    stopAtrMult: 1.5,
    tpAtrMult: 2.5,
    maxHoldBars: 80,
    zoneLookback: 20,
  });
  eventSequence.steps.find((step) => step.kind === "pattern_creation")!.params.institutionalQuality = false;
  eventSequence.steps.find((step) => step.kind === "pattern_creation")!.params.requireStructureBreak = true;
  eventSequence.steps.find((step) => step.kind === "pattern_creation")!.params.structureBreakLookback = 20;
  eventSequence.steps.find((step) => step.kind === "pattern_creation")!.params.unknownFutureParam = "must-survive";
  eventSequence.steps.find((step) => step.kind === "stop_loss")!.params.unknownFutureParam = "must-survive";
  definition.eventSequence = eventSequence;

  const createdResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "create",
      name: definition.strategyName,
      strategyType: "condition_builder",
      timeframe: "15m",
      definition,
    },
    headers: { Origin: origin },
  });
  expect(createdResponse.ok(), await createdResponse.text()).toBe(true);
  const createdBody = await createdResponse.json() as {
    data?: { id?: string; ownerUserId?: string; paramsHash?: string; strategyHash?: string; definition?: CanonicalStrategyDefinition };
  };
  const created = createdBody.data;
  expect(created?.id).toBeTruthy();
  expect(created?.ownerUserId).toBeTruthy();
  const strategyListResponse = await page.request.get(`${origin}/api/rextora/strategies`);
  expect(strategyListResponse.ok(), await strategyListResponse.text()).toBe(true);
  const strategyListBody = await strategyListResponse.json() as { data?: Array<{ id?: string }> };
  expect(strategyListBody.data?.filter((item) => item.id === created?.id)).toHaveLength(1);

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder).toBeVisible();
  const row = builder.getByTestId(`strategy-row-${created!.id}`);
  await expect(row).toBeVisible();
  await row.click();
  await expect(row).toHaveClass(/border-sky-500/);
  await expect(builder.getByTestId("event-sequence-condition-editor")).toHaveCount(1);
  await expect(builder.getByTestId("strategy-event-sequence-readonly")).toBeVisible();
  const conditionEditor = builder.getByTestId("event-sequence-condition-editor");
  await expect(conditionEditor).toBeVisible();
  await conditionEditor.getByLabel("이벤트 시퀀스 적용 방향").selectOption("both");
  await conditionEditor.getByLabel("시퀀스 1단계 · 조회 기간(봉)").fill("31");
  await conditionEditor.getByLabel("시퀀스 1단계 · 구조 조회 기간(봉)").fill("8");
  await expect(conditionEditor.getByLabel("이벤트 시퀀스 적용 방향")).toHaveValue("both");
  await expect(conditionEditor.getByLabel("시퀀스 1단계 · 조회 기간(봉)")).toHaveValue("31");
  await expect(conditionEditor.getByTestId("event-sequence-save")).toBeEnabled();
  const conditionSaveResponsePromise = page.waitForResponse((response) =>
    response.url().includes("/api/rextora/strategies") && response.request().method() === "POST",
  );
  await conditionEditor.getByTestId("event-sequence-save").click();
  const conditionSaveResponse = await conditionSaveResponsePromise;
  expect(conditionSaveResponse.ok(), await conditionSaveResponse.text()).toBe(true);

  const conditionReloadResponse = await page.request.get(`${origin}/api/rextora/strategies?id=${encodeURIComponent(created!.id!)}`);
  expect(conditionReloadResponse.ok(), await conditionReloadResponse.text()).toBe(true);
  const conditionReloadBody = await conditionReloadResponse.json() as { data?: typeof created };
  const conditionReload = conditionReloadBody.data;
  expect(conditionReload?.id).toBe(created?.id);
  expect(conditionReload?.ownerUserId).toBe(created?.ownerUserId);
  expect(conditionReload?.definition?.eventSequence?.direction).toBe("both");
  expect(conditionReload?.definition?.eventSequence?.steps[0]?.params).toMatchObject({
    lookback: 31,
    institutionalQuality: false,
    requireStructureBreak: true,
    structureBreakLookback: 8,
    unknownFutureParam: "must-survive",
  });

  await page.reload();
  const conditionReloadBuilder = page.getByTestId("strategy-builder");
  const reloadedConditionRow = conditionReloadBuilder.getByTestId(`strategy-row-${created!.id}`);
  await expect(reloadedConditionRow).toBeVisible();
  await reloadedConditionRow.click();
  await expect(reloadedConditionRow).toHaveClass(/border-sky-500/);
  await expect(conditionReloadBuilder.getByTestId("event-sequence-condition-editor")).toHaveCount(1);
  const hydratedConditionEditor = conditionReloadBuilder.getByTestId("event-sequence-condition-editor");
  await expect(hydratedConditionEditor.getByLabel("이벤트 시퀀스 적용 방향")).toHaveValue("both");
  await expect(hydratedConditionEditor.getByLabel("시퀀스 1단계 · 조회 기간(봉)")).toHaveValue("31");
  await expect(hydratedConditionEditor.getByLabel("시퀀스 1단계 · 구조 조회 기간(봉)")).toHaveValue("8");

  const riskEditor = builder.getByTestId("event-sequence-risk-editor").filter({ visible: true }).first();
  await expect(riskEditor).toBeVisible();

  await riskEditor.getByLabel("시퀀스 손절 ATR 배수").fill("1.8");
  await riskEditor.getByLabel("시퀀스 익절 ATR 배수").fill("2.9");
  await riskEditor.getByLabel("시퀀스 최대 보유 봉").fill("95");
  await riskEditor.getByTestId("event-sequence-risk-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  const reloadResponse = await page.request.get(`${origin}/api/rextora/strategies?id=${encodeURIComponent(created!.id!)}`);
  expect(reloadResponse.ok(), await reloadResponse.text()).toBe(true);
  const reloadedBody = await reloadResponse.json() as { data?: typeof created };
  const reloaded = reloadedBody.data;
  expect(reloaded?.id).toBe(created?.id);
  expect(reloaded?.ownerUserId).toBe(created?.ownerUserId);
  expect(reloaded?.paramsHash).not.toBe(created?.paramsHash);
  expect(reloaded?.strategyHash).not.toBe(created?.strategyHash);
  expect(reloaded?.definition?.risk).toMatchObject({ stopLossAtrMult: 1.8, takeProfitAtrMult: 2.9, maxHoldBars: 95 });
  expect(reloaded?.definition?.eventSequence?.steps.find((step) => step.kind === "stop_loss")?.params)
    .toMatchObject({ atrMult: 1.8, anchor: "zone_low", unknownFutureParam: "must-survive" });
  expect(reloaded?.definition?.eventSequence?.steps.find((step) => step.kind === "take_profit")?.params.atrMult).toBe(2.9);
  expect(reloaded?.definition?.eventSequence?.steps.find((step) => step.kind === "max_hold_exit")?.params.maxHoldBars).toBe(95);
  expect(reloaded?.definition?.entryConditions).toEqual(created?.definition?.entryConditions);
  expect(reloaded?.definition?.exitConditions).toEqual(created?.definition?.exitConditions);
  expect(reloaded?.liveActive).toBe(false);
  expect(reloaded?.liveEligible).toBe(false);

  await page.reload();
  const reloadedBuilder = page.getByTestId("strategy-builder");
  await reloadedBuilder.getByTestId(`strategy-row-${created!.id}`).click();
  const reloadedRiskEditor = reloadedBuilder.getByTestId("event-sequence-risk-editor").filter({ visible: true }).first();
  await expect(reloadedRiskEditor.getByLabel("시퀀스 손절 ATR 배수")).toHaveValue("1.8");
  await expect(reloadedRiskEditor.getByLabel("시퀀스 익절 ATR 배수")).toHaveValue("2.9");
  await expect(reloadedRiskEditor.getByLabel("시퀀스 최대 보유 봉")).toHaveValue("95");
});
