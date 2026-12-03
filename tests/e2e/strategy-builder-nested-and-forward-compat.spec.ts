import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type { OhlcvCandle } from "../../src/lib/rextora/data/ohlcvTypes";
import { evaluateBuilderSignal, evaluateConditionNode } from "../../src/lib/rextora/strategy/conditions/evaluator";
import { buildIndicatorSeries } from "../../src/lib/rextora/strategy/conditions/indicators";
import { buildConditionTimeframeSeries } from "../../src/lib/rextora/strategy/conditions/multiTimeframe";
import type { CanonicalStrategyDefinition, LeafCondition } from "../../src/lib/rextora/strategy/definition/types";
import type { CandlePoint } from "../../src/lib/rextora/charts/types";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const origin = "http://127.0.0.1:3100";

async function createConditionStrategy(page: Page) {
  const response = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "create",
      name: `격리 중첩 조건 ${Date.now()}`,
      strategyType: "condition_builder",
      timeframe: "15m",
    },
    headers: { Origin: origin },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const body = await response.json() as {
    data?: { id?: string; strategyHash?: string; strategyRevision?: string; definition?: { entryConditions?: { long?: { id?: string } } } };
  };
  expect(body.data?.id).toBeTruthy();
  expect(body.data?.definition?.entryConditions?.long?.id).toBeTruthy();
  return {
    id: body.data!.id!,
    strategyHash: body.data!.strategyHash!,
    strategyRevision: body.data!.strategyRevision!,
    longRootId: body.data!.definition!.entryConditions!.long!.id!,
  };
}

async function getSavedStrategyIdentity(page: Page, id: string) {
  const response = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(id)}`,
  );
  expect(response.ok(), await response.text()).toBe(true);
  const body = await response.json() as {
    data?: {
      id?: string;
      name?: string;
      ownerUserId?: string;
      strategyHash?: string;
      paramsHash?: string;
      strategyRevision?: string;
      definition?: CanonicalStrategyDefinition;
    };
  };
  expect(body.data?.definition).toBeTruthy();
  return body.data!;
}

async function authenticate(page: Page) {
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
}

test("legacy indicator defaults match runtime semantics and survive a browser no-op save", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  await authenticate(page);
  const strategy = await createConditionStrategy(page);
  const before = await getSavedStrategyIdentity(page, strategy.id);
  const definition = structuredClone(before.definition!);
  const legacyIndicator: LeafCondition = {
    id: "legacy-sma-period-omitted",
    type: "sma",
    category: "indicator",
    enabled: true,
    parameters: { compare_to_price: false },
    comparison: "above",
    value: 140,
    validationStatus: "ok",
  };
  definition.entryConditions.long.children = [legacyIndicator];
  const seed = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "save",
      id: strategy.id,
      expectedStrategyRevision: before.strategyRevision,
      patch: { definition },
    },
    headers: { Origin: origin },
  });
  expect(seed.ok(), await seed.text()).toBe(true);
  const seeded = await getSavedStrategyIdentity(page, strategy.id);
  expect(seeded.definition?.entryConditions.long.children[0]).toEqual(legacyIndicator);

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await builder.getByTestId(`strategy-row-${strategy.id}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  const period = builder.getByLabel("기간");
  await expect(period).toHaveValue("20");
  await builder.getByRole("button", { name: "그리고(AND)" }).click();
  const save = builder.getByTestId("strategy-save");
  await expect(save).toBeEnabled();
  await save.click();
  await expect(builder.getByTestId("strategy-step-chip-2")).toHaveAttribute("data-state", "current");

  const after = await getSavedStrategyIdentity(page, strategy.id);
  expect(after).toMatchObject({
    id: seeded.id,
    ownerUserId: seeded.ownerUserId,
    strategyHash: seeded.strategyHash,
    paramsHash: seeded.paramsHash,
  });
  expect(after.definition?.entryConditions.long.children[0]).toEqual(legacyIndicator);
});

test("switching between saved strategies keeps each long and short condition tree isolated", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  await authenticate(page);
  const first = await createConditionStrategy(page);
  const second = await createConditionStrategy(page);

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  const add = (type: string) => builder
    .getByRole("combobox", { name: /그룹 .*에 조건 추가/ })
    .first()
    .selectOption(type);
  const saveAndAdvance = async (nextStep: number) => {
    const save = builder.getByTestId("strategy-save");
    await expect(save).toBeEnabled();
    await save.click();
    await expect(builder.getByTestId(`strategy-step-chip-${nextStep}`)).toHaveAttribute("data-state", "current");
  };

  await builder.getByTestId(`strategy-row-${first.id}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  await add("rsi");
  await saveAndAdvance(2);
  await builder.getByTestId("strategy-step-chip-2").click();
  await add("roc");
  await saveAndAdvance(3);
  const savedFirst = await getSavedStrategyIdentity(page, first.id);

  await builder.getByTestId("strategy-step-chip-0").click();
  await builder.getByTestId(`strategy-row-${second.id}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  await add("atr");
  await saveAndAdvance(2);
  await builder.getByTestId("strategy-step-chip-2").click();
  await add("volume");
  await saveAndAdvance(3);
  const savedSecond = await getSavedStrategyIdentity(page, second.id);

  expect(savedFirst.id).toBe(first.id);
  expect(savedSecond.id).toBe(second.id);
  expect(savedFirst.ownerUserId).toBe(savedSecond.ownerUserId);
  expect(savedFirst.definition?.entryConditions.long.children.map((node) => node.type)).toEqual(["rsi"]);
  expect(savedFirst.definition?.entryConditions.short.children.map((node) => node.type)).toEqual(["roc"]);
  expect(savedSecond.definition?.entryConditions.long.children.map((node) => node.type)).toEqual(["atr"]);
  expect(savedSecond.definition?.entryConditions.short.children.map((node) => node.type)).toEqual(["volume"]);

  await builder.getByTestId("strategy-step-chip-0").click();
  await builder.getByTestId(`strategy-row-${first.id}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  const firstLong = builder.locator('[data-testid^="condition-node-"]');
  await expect(firstLong).toHaveCount(1);
  await expect(firstLong.first()).toContainText("RSI");
  await expect(firstLong.first()).not.toContainText("ATR");
  await builder.getByTestId("strategy-step-chip-2").click();
  const firstShort = builder.locator('[data-testid^="condition-node-"]');
  await expect(firstShort).toHaveCount(1);
  await expect(firstShort.first()).toContainText("ROC");
  await expect(firstShort.first()).not.toContainText("거래량");

  await builder.getByTestId("strategy-step-chip-0").click();
  await builder.getByTestId(`strategy-row-${second.id}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  const secondLong = builder.locator('[data-testid^="condition-node-"]');
  await expect(secondLong).toHaveCount(1);
  await expect(secondLong.first()).toContainText("ATR");
  await expect(secondLong.first()).not.toContainText("RSI");
  await builder.getByTestId("strategy-step-chip-2").click();
  const secondShort = builder.locator('[data-testid^="condition-node-"]');
  await expect(secondShort).toHaveCount(1);
  await expect(secondShort.first()).toContainText("거래량");
  await expect(secondShort.first()).not.toContainText("ROC");

  const afterFirst = await getSavedStrategyIdentity(page, first.id);
  const afterSecond = await getSavedStrategyIdentity(page, second.id);
  expect(afterFirst).toMatchObject({
    id: savedFirst.id,
    ownerUserId: savedFirst.ownerUserId,
    strategyHash: savedFirst.strategyHash,
    paramsHash: savedFirst.paramsHash,
    definition: savedFirst.definition,
  });
  expect(afterSecond).toMatchObject({
    id: savedSecond.id,
    ownerUserId: savedSecond.ownerUserId,
    strategyHash: savedSecond.strategyHash,
    paramsHash: savedSecond.paramsHash,
    definition: savedSecond.definition,
  });
});

test("stale Builder tab receives a save conflict without overwriting the newer canonical definition", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  await authenticate(page);
  const strategy = await createConditionStrategy(page);
  const baseSnapshot = await getSavedStrategyIdentity(page, strategy.id);
  const staleContext = await page.context().browser()!.newContext();
  const stalePage = await staleContext.newPage();
  try {
    await authenticate(stalePage);
    await Promise.all([
      page.goto("/strategies?expert=1"),
      stalePage.goto("/strategies?expert=1"),
    ]);
    const currentBuilder = page.getByTestId("strategy-builder");
    const staleBuilder = stalePage.getByTestId("strategy-builder");
    await expect(currentBuilder.getByTestId(`strategy-row-${strategy.id}`)).toBeVisible();
    await expect(staleBuilder.getByTestId(`strategy-row-${strategy.id}`)).toBeVisible();
    await Promise.all([
      currentBuilder.getByTestId(`strategy-row-${strategy.id}`).click(),
      staleBuilder.getByTestId(`strategy-row-${strategy.id}`).click(),
    ]);
    await currentBuilder.getByTestId("strategy-step-chip-1").click();
    await staleBuilder.getByTestId("strategy-step-chip-1").click();
    await currentBuilder.getByRole("combobox", { name: /그룹 .*에 조건 추가/ }).first().selectOption("rsi");
    await staleBuilder.getByRole("combobox", { name: /그룹 .*에 조건 추가/ }).first().selectOption("atr");
    const currentSaveResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/strategies") && response.request().method() === "POST" &&
      response.request().postDataJSON()?.action === "save",
    );
    await currentBuilder.getByTestId("strategy-save").click();
    const currentSaveResponse = await currentSaveResponsePromise;
    expect(currentSaveResponse.request().postDataJSON()?.expectedStrategyRevision).toBe(baseSnapshot.strategyRevision);
    expect(currentSaveResponse.status(), await currentSaveResponse.text()).toBe(200);
    await expect(currentBuilder.getByTestId("strategy-step-chip-2")).toHaveAttribute("data-state", "current");
    const savedCurrent = await getSavedStrategyIdentity(page, strategy.id);
    expect(savedCurrent.strategyHash).not.toBe(baseSnapshot.strategyHash);
    expect(savedCurrent.definition?.entryConditions.long.children.map((node) => node.type)).toEqual(["rsi"]);

    const staleSaveResponsePromise = stalePage.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/strategies") && response.request().method() === "POST" &&
      response.request().postDataJSON()?.action === "save",
    );
    await staleBuilder.getByTestId("strategy-save").click();
    const staleSaveResponse = await staleSaveResponsePromise;
    expect(staleSaveResponse.request().postDataJSON()?.expectedStrategyRevision).toBe(baseSnapshot.strategyRevision);
    expect(staleSaveResponse.status(), await staleSaveResponse.text()).toBe(409);
    await expect(staleBuilder.getByText(/다른 곳에서 전략이 변경되어 저장하지 않았습니다/)).toBeVisible();
    await expect(staleBuilder.locator('[data-testid^="condition-node-"]')).toContainText("ATR");

    const persisted = await getSavedStrategyIdentity(page, strategy.id);
    const savedConditions = persisted.definition!.entryConditions.long.children;
    const savedConditionTypes = savedConditions.map((node) => node.type);
    expect(savedConditionTypes).toEqual(["rsi"]);
    expect(persisted.ownerUserId).toBeTruthy();
    expect(persisted.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  } finally {
    await staleContext.close();
  }
});

test("support-resistance age and volatility ATR parameters survive browser save and reload", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  await authenticate(page);
  const strategy = await createConditionStrategy(page);

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await builder.getByTestId(`strategy-row-${strategy.id}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  const add = builder.getByRole("combobox", { name: /그룹 .*에 조건 추가/ }).first();
  await add.selectOption("previous_high");
  await add.selectOption("previous_low");

  const maxAgeInputs = builder.getByLabel("최대 유효 봉");
  await expect(maxAgeInputs).toHaveCount(2);
  await expect(maxAgeInputs.nth(0)).toHaveValue("120");
  await expect(maxAgeInputs.nth(1)).toHaveValue("120");
  await maxAgeInputs.nth(0).fill("30");
  await maxAgeInputs.nth(1).fill("75");
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByTestId("strategy-step-chip-2")).toHaveAttribute("data-state", "current");

  const saved = await getSavedStrategyIdentity(page, strategy.id);
  expect(saved.definition?.entryConditions.long.children).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: "previous_high", parameters: expect.objectContaining({ max_age_bars: 30 }) }),
    expect.objectContaining({ type: "previous_low", parameters: expect.objectContaining({ max_age_bars: 75 }) }),
  ]));

  await page.reload();
  await builder.getByTestId(`strategy-row-${strategy.id}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  await expect(builder.getByLabel("최대 유효 봉").nth(0)).toHaveValue("30");
  await expect(builder.getByLabel("최대 유효 봉").nth(1)).toHaveValue("75");

  const addConditionPicker = builder.getByRole("combobox", { name: /그룹 .*에 조건 추가/ }).first();
  await addConditionPicker.selectOption("min_volatility");
  await addConditionPicker.selectOption("max_volatility");
  const volatilityPeriods = builder.getByLabel("ATR 계산 기간");
  await expect(volatilityPeriods).toHaveCount(2);
  await expect(volatilityPeriods.nth(0)).toHaveValue("14");
  await expect(volatilityPeriods.nth(1)).toHaveValue("14");
  await volatilityPeriods.nth(0).fill("20");
  await volatilityPeriods.nth(1).fill("40");
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByTestId("strategy-step-chip-2")).toHaveAttribute("data-state", "current");
  const savedWithVolatility = await getSavedStrategyIdentity(page, strategy.id);
  expect(savedWithVolatility.definition?.entryConditions.long.children).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: "min_volatility", parameters: expect.objectContaining({ atr_period: 20 }) }),
    expect.objectContaining({ type: "max_volatility", parameters: expect.objectContaining({ atr_period: 40 }) }),
  ]));
  await page.reload();
  await builder.getByTestId(`strategy-row-${strategy.id}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  await expect(builder.getByLabel("ATR 계산 기간").nth(0)).toHaveValue("20");
  await expect(builder.getByLabel("ATR 계산 기간").nth(1)).toHaveValue("40");
});

test("Builder copy retries the same request key after a committed response is lost", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  await authenticate(page);
  const source = await createConditionStrategy(page);
  const observedKeys: string[] = [];
  let loseFirstResponse = true;
  await page.route("**/api/rextora/strategies", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as { action?: string };
    if (body.action !== "clone") return route.continue();
    observedKeys.push((await route.request().allHeaders())["idempotency-key"] ?? "");
    if (loseFirstResponse) {
      loseFirstResponse = false;
      await route.fetch(); // The isolated store commits, but the browser loses the acknowledgement.
      await route.abort("failed");
      return;
    }
    await route.continue();
  });

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await builder.getByTestId(`strategy-row-${source.id}`).click();
  await builder.getByTestId("strategy-copy").click();
  await expect(page.getByText(/같은 복사 요청/)).toBeVisible();
  await builder.getByTestId("strategy-copy").click();
  await expect.poll(() => observedKeys.length).toBe(2);
  expect(observedKeys[0]).toBeTruthy();
  expect(observedKeys[1]).toBe(observedKeys[0]);

  const response = await page.request.get(`${origin}/api/rextora/strategies?includeTest=1`);
  expect(response.ok()).toBe(true);
  const listed = await response.json() as { data?: Array<{ sourceStrategyId?: string; ownerUserId?: string }> };
  expect(listed.data?.filter((strategy) => strategy.sourceStrategyId === source.id && strategy.ownerUserId)).toHaveLength(1);
});

test("Builder preserves and edits the evaluator fallback for legacy minimum quote volume", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  await authenticate(page);
  const created = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "create", name: `거래대금 fallback ${Date.now()}`, strategyType: "condition_builder", timeframe: "15m" },
    headers: { Origin: origin },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const createdBody = await created.json() as { data: { id: string; definition: CanonicalStrategyDefinition } };
  const strategy = createdBody.data;
  strategy.definition.entryConditions.long.children.push({
    id: "legacy-minimum-volume-fallback",
    type: "min_quote_volume",
    category: "filter",
    enabled: true,
    parameters: { min: 1_000_000 },
    comparison: "true",
    value: null,
    validationStatus: "ok",
  });
  const seeded = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "save", id: strategy.id, expectedStrategyRevision: strategy.strategyRevision, patch: { definition: strategy.definition } },
    headers: { Origin: origin },
  });
  expect(seeded.ok(), await seeded.text()).toBe(true);

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await builder.getByTestId(`strategy-row-${strategy.id}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  const threshold = builder.getByTestId("condition-settings-legacy-minimum-volume-fallback")
    .getByLabel("최소 거래대금");
  await expect(threshold).toHaveValue("1000000");
  await threshold.fill("2000000");
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByTestId("strategy-step-chip-2")).toHaveAttribute("data-state", "current");
  const reloaded = await getSavedStrategyIdentity(page, strategy.id);
  expect(reloaded.definition?.entryConditions.long.children).toEqual(expect.arrayContaining([
    expect.objectContaining({
      id: "legacy-minimum-volume-fallback",
      type: "min_quote_volume",
      value: 2_000_000,
      parameters: { min: 1_000_000 },
    }),
  ]));
});

test("Builder explains and resolves the new minimum-volume placeholder before save", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  await authenticate(page);
  const strategy = await createConditionStrategy(page);
  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await builder.getByTestId(`strategy-row-${strategy.id}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  await builder.getByRole("combobox", { name: /그룹 .*에 조건 추가/ }).first().selectOption("min_quote_volume");
  await expect(page.getByRole("alert").filter({ hasText: "최소 거래대금은 0보다 큰 값을 입력해야 합니다." })).toBeVisible();
  await builder.getByRole("spinbutton", { name: "최소 거래대금" }).fill("1000000");
  await expect(page.getByRole("alert").filter({ hasText: "최소 거래대금은 0보다 큰 값을 입력해야 합니다." })).toHaveCount(0);
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByTestId("strategy-step-chip-2")).toHaveAttribute("data-state", "current");
  const persisted = await getSavedStrategyIdentity(page, strategy.id);
  expect(persisted.definition?.entryConditions.long.children).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: "min_quote_volume", value: 1_000_000 }),
  ]));
});

test("nested condition groups retain their operators and children through browser save and reload", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  await authenticate(page);
  const strategy = await createConditionStrategy(page);

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder.getByTestId(`strategy-row-${strategy.id}`)).toBeVisible();
  await builder.getByTestId(`strategy-row-${strategy.id}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();

  const longRoot = builder.getByTestId(`condition-group-${strategy.longRootId}`);
  await longRoot.getByRole("button", { name: "또는(OR)" }).click();
  await longRoot.getByRole("button", { name: "하위 그룹 추가" }).click();

  const groups = builder.locator('[data-testid^="condition-group-"]');
  await expect(groups).toHaveCount(2);
  const nested = groups.nth(1);
  const nestedAdd = builder.getByRole("combobox", { name: /그룹 .*에 조건 추가/ }).nth(1);
  await nestedAdd.selectOption("rsi");
  await nestedAdd.selectOption("roc");

  await expect(nested).toContainText("하위 조건 그룹 · AND");
  await expect(nested.locator('[data-testid^="condition-node-"]')).toHaveCount(2);
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  await reloaded.getByTestId(`strategy-row-${strategy.id}`).click();
  await reloaded.getByTestId("strategy-step-chip-1").click();

  const response = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategy.id)}`,
  );
  expect(response.ok()).toBe(true);
  const payload = await response.json() as {
    data?: {
      definition?: {
        entryConditions?: {
          long?: {
            operator?: string;
            children?: Array<{
              type?: string;
              operator?: string;
              children?: Array<{ type?: string }>;
            }>;
          };
        };
      };
    };
  };
  const root = payload.data?.definition?.entryConditions?.long;
  expect(root?.operator).toBe("OR");
  expect(root?.children).toHaveLength(1);
  expect(root?.children?.[0]).toMatchObject({
    type: "group",
    operator: "AND",
    children: [{ type: "rsi" }, { type: "roc" }],
  });
  await expect(reloaded.getByText("하위 조건 그룹 · AND")).toBeVisible();
});

test("new supply and demand zones persist canonical category and body-only bounds", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  await authenticate(page);
  const strategy = await createConditionStrategy(page);

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await builder.getByTestId(`strategy-row-${strategy.id}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  const addCondition = builder.getByRole("combobox", { name: /그룹 .*에 조건 추가/ }).first();
  await addCondition.selectOption("demand_zone");
  await addCondition.selectOption("supply_zone");
  const demandNode = builder.locator('[data-testid^="condition-node-"]').filter({ hasText: "수요 구간" }).first();
  const demandTestId = await demandNode.getAttribute("data-testid");
  expect(demandTestId).toMatch(/^condition-node-/);
  if (!demandTestId) throw new Error("new demand-zone condition is missing its canonical UI identity");
  const demandSettings = builder.getByTestId(`condition-settings-${demandTestId.slice("condition-node-".length)}`);
  await demandSettings.getByLabel("조회 구간(봉)").fill("1");
  await demandSettings.getByLabel("기준 캔들 수").fill("3");
  await demandSettings.getByLabel("몸통 기준 구간").check();
  const supplyNode = builder.locator('[data-testid^="condition-node-"]').filter({ hasText: "공급 구간" }).first();
  const supplyTestId = await supplyNode.getAttribute("data-testid");
  expect(supplyTestId).toMatch(/^condition-node-/);
  if (!supplyTestId) throw new Error("new supply-zone condition is missing its canonical UI identity");
  const supplySettings = builder.getByTestId(`condition-settings-${supplyTestId.slice("condition-node-".length)}`);
  await supplySettings.getByLabel("몸통 기준 구간").check();
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  const response = await page.request.get(`${origin}/api/rextora/strategies?id=${encodeURIComponent(strategy.id)}`);
  expect(response.ok(), await response.text()).toBe(true);
  const body = await response.json() as {
    data?: { definition?: CanonicalStrategyDefinition };
  };
  const children = body.data?.definition?.entryConditions.long.children;
  expect(children?.map((node) => ({ type: node.type, category: node.type === "group" ? undefined : node.category }))).toEqual([
    { type: "demand_zone", category: "supply_demand" },
    { type: "supply_zone", category: "supply_demand" },
  ]);
  expect(children?.find((node) => node.type === "demand_zone")?.parameters).toMatchObject({
    lookback: 1,
    base_candle_count: 3,
    zone_body_only: true,
  });
  expect(children?.find((node) => node.type === "supply_zone")?.parameters).toMatchObject({
    zone_body_only: true,
  });

  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  await reloaded.getByTestId(`strategy-row-${strategy.id}`).click();
  await reloaded.getByTestId("strategy-step-chip-1").click();
  await expect(reloaded.locator('[data-testid^="condition-node-"]').filter({ hasText: "수요 구간" })).toHaveCount(1);
  await expect(reloaded.locator('[data-testid^="condition-node-"]').filter({ hasText: "공급 구간" })).toHaveCount(1);
  const reloadedDemandTestId = await reloaded.locator('[data-testid^="condition-node-"]')
    .filter({ hasText: "수요 구간" }).first().getAttribute("data-testid");
  expect(reloadedDemandTestId).toMatch(/^condition-node-/);
  if (!reloadedDemandTestId) throw new Error("reloaded demand-zone condition is missing its canonical UI identity");
  const reloadedDemandSettings = reloaded.getByTestId(`condition-settings-${reloadedDemandTestId.slice("condition-node-".length)}`);
  await expect(reloadedDemandSettings.getByLabel("조회 구간(봉)")).toHaveValue("1");
  await expect(reloadedDemandSettings.getByLabel("기준 캔들 수")).toHaveValue("3");
  await expect(reloadedDemandSettings.getByLabel("몸통 기준 구간")).toBeChecked();
  const reloadedSupplyTestId = await reloaded.locator('[data-testid^="condition-node-"]')
    .filter({ hasText: "공급 구간" }).first().getAttribute("data-testid");
  expect(reloadedSupplyTestId).toMatch(/^condition-node-/);
  if (!reloadedSupplyTestId) throw new Error("reloaded supply-zone condition is missing its canonical UI identity");
  await expect(reloaded.getByTestId(`condition-settings-${reloadedSupplyTestId.slice("condition-node-".length)}`)
    .getByLabel("몸통 기준 구간")).toBeChecked();
});

for (const trendlineCase of [
  { type: "support_trend_line", label: "지지 추세선" },
  { type: "resistance_trend_line", label: "저항 추세선" },
  { type: "ascending_trend_line", label: "상승 추세선" },
  { type: "descending_trend_line", label: "하락 추세선" },
]) {
test(`${trendlineCase.label} confirmation edits survive save, reload, and a subsequent edit`, async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  await authenticate(page);
  const strategy = await createConditionStrategy(page);
  const origin = "http://127.0.0.1:3100";
  const original = await getSavedStrategyIdentity(page, strategy.id);

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await builder.getByTestId(`strategy-row-${strategy.id}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  await builder.getByRole("combobox", { name: /그룹 .*에 조건 추가/ }).first().selectOption(trendlineCase.type);

  const trendline = builder.locator('[data-testid^="condition-node-"]').filter({ hasText: trendlineCase.label }).first();
  const trendlineTestId = await trendline.getAttribute("data-testid");
  expect(trendlineTestId).toMatch(/^condition-node-/);
  if (!trendlineTestId) throw new Error("support trendline condition is missing its canonical UI identity");
  const settings = builder.getByTestId(`condition-settings-${trendlineTestId.slice("condition-node-".length)}`);
  await settings.getByLabel("확인 봉 수").fill("8");
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  const firstSave = await getSavedStrategyIdentity(page, strategy.id);
  const firstTrendline = firstSave.definition?.entryConditions.long.children.find((node) =>
    node.type === trendlineCase.type,
  );
  expect(firstSave.id).toBe(strategy.id);
  expect(firstSave.ownerUserId).toBe(original.ownerUserId);
  expect(firstTrendline?.parameters).toMatchObject({ confirmation_candles: 8 });

  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  await reloaded.getByTestId(`strategy-row-${strategy.id}`).click();
  await reloaded.getByTestId("strategy-step-chip-1").click();
  const reloadedTrendline = reloaded.locator('[data-testid^="condition-node-"]').filter({ hasText: trendlineCase.label });
  await expect(reloadedTrendline).toHaveCount(1);
  const reloadedTrendlineTestId = await reloadedTrendline.first().getAttribute("data-testid");
  expect(reloadedTrendlineTestId).toMatch(/^condition-node-/);
  if (!reloadedTrendlineTestId) throw new Error("reloaded trendline condition is missing its canonical UI identity");
  const reloadedSettings = reloaded.getByTestId(`condition-settings-${reloadedTrendlineTestId.slice("condition-node-".length)}`);
  await expect(reloadedSettings.getByLabel("확인 봉 수")).toHaveValue("8");
  await reloadedSettings.getByLabel("확인 봉 수").fill("9");
  await reloaded.getByTestId("strategy-save").click();
  await expect(reloaded.getByText("저장되었습니다.")).toBeVisible();

  const secondSave = await getSavedStrategyIdentity(page, strategy.id);
  const secondTrendline = secondSave.definition?.entryConditions.long.children.find((node) =>
    node.type === trendlineCase.type,
  );
  expect(secondSave.id).toBe(firstSave.id);
  expect(secondSave.ownerUserId).toBe(firstSave.ownerUserId);
  expect(secondTrendline?.id).toBe(firstTrendline?.id);
  expect(secondTrendline?.parameters).toMatchObject({ confirmation_candles: 9 });

  await page.reload();
  const finalBuilder = page.getByTestId("strategy-builder");
  await finalBuilder.getByTestId("strategy-step-chip-0").click();
  await finalBuilder.getByTestId(`strategy-row-${strategy.id}`).click();
  await finalBuilder.getByTestId("strategy-step-chip-1").click();
  const finalTrendline = finalBuilder.locator('[data-testid^="condition-node-"]').filter({ hasText: trendlineCase.label });
  const finalTrendlineTestId = await finalTrendline.first().getAttribute("data-testid");
  expect(finalTrendlineTestId).toMatch(/^condition-node-/);
  if (!finalTrendlineTestId) throw new Error("final reloaded trendline is missing its canonical UI identity");
  await expect(finalBuilder.getByTestId(`condition-settings-${finalTrendlineTestId.slice("condition-node-".length)}`)
    .getByLabel("확인 봉 수")).toHaveValue("9");
});
}

test("manually authored nested AND and root OR conditions control persisted canonical Backtest trades", async ({ page }) => {
  test.setTimeout(150_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  await authenticate(page);
  const strategy = await createConditionStrategy(page);
  const origin = "http://127.0.0.1:3100";

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await builder.getByTestId(`strategy-row-${strategy.id}`).click();
  await builder.getByTestId("strategy-step-chip-1").click();
  const rootGroup = builder.getByTestId(`condition-group-${strategy.longRootId}`);
  await rootGroup.getByRole("button", { name: "또는(OR)" }).click();
  await rootGroup.getByRole("button", { name: "하위 그룹 추가" }).click();
  const adders = builder.getByRole("combobox", { name: /그룹 .*에 조건 추가/ });
  await adders.nth(1).selectOption("rsi");
  await adders.nth(1).selectOption("roc");
  await adders.first().selectOption("candle_body_ratio");
  await expect(builder.locator('[data-testid^="condition-group-"]')).toHaveCount(2);
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();
  await expect(builder.getByRole("heading", { name: "3. 매도 조건 설정" })).toBeVisible();
  await builder.getByTestId("strategy-step-chip-1").click();
  await expect(builder.getByRole("heading", { name: "2. 매수 조건 설정" })).toBeVisible();

  const initialResponse = await page.request.get(`${origin}/api/rextora/strategies?id=${encodeURIComponent(strategy.id)}`);
  expect(initialResponse.ok(), await initialResponse.text()).toBe(true);
  const initialBody = await initialResponse.json() as {
    data?: { id?: string; ownerUserId?: string; strategyHash?: string; definition?: CanonicalStrategyDefinition };
  };
  const saved = initialBody.data;
  expect(saved?.definition).toBeTruthy();
  if (!saved?.definition) throw new Error("nested Builder strategy has no canonical definition");
  const canonical = structuredClone(saved.definition);
  const root = canonical.entryConditions.long;
  expect(root.operator).toBe("OR");
  expect(root.children).toHaveLength(2);
  const nestedGroup = root.children.find((child) => child.type === "group");
  const directLeaf = root.children.find((child) => child.type !== "group");
  expect(nestedGroup?.type).toBe("group");
  expect(nestedGroup?.operator).toBe("AND");
  expect(directLeaf?.type).toBe("candle_body_ratio");
  if (nestedGroup?.type !== "group" || !directLeaf || directLeaf.type === "group") {
    throw new Error("Builder did not produce the intended nested AND plus second OR branch");
  }
  const rsiLeaf = nestedGroup.children.find((child) => child.type === "rsi");
  const rocLeaf = nestedGroup.children.find((child) => child.type === "roc");
  expect(rsiLeaf?.type).toBe("rsi");
  expect(rocLeaf?.type).toBe("roc");
  if (rsiLeaf?.type !== "rsi" || rocLeaf?.type !== "roc") throw new Error("nested indicator leaves are missing");

  const previewResponse = await page.request.get(
    `${origin}/api/rextora/strategies/preview?id=${encodeURIComponent(strategy.id)}&symbol=BTCUSDT&interval=15m`,
  );
  expect(previewResponse.ok(), await previewResponse.text()).toBe(true);
  const preview = await previewResponse.json() as { data?: { source?: string; candles?: CandlePoint[] } };
  expect(preview.data?.source).toBe("binance");
  const points = preview.data?.candles ?? [];
  expect(points.length).toBeGreaterThan(140);
  const intervalMs = 15 * 60_000;
  const candles: OhlcvCandle[] = points.map((point) => ({
    openTime: point.time,
    closeTime: point.time + intervalMs - 1,
    open: point.open,
    high: point.high,
    low: point.low,
    close: point.close,
    volume: point.volume,
  }));

  type BranchThreshold = { rsi: number; roc: number; body: number };
  let thresholds: BranchThreshold | null = null;
  const rsiSeries = buildIndicatorSeries(candles, "rsi", 14);
  const rocSeries = buildIndicatorSeries(candles, "roc", 14);
  const candidateBars = Array.from({ length: Math.max(0, candles.length - 120) }, (_, offset) => offset + 120);
  const signals = (definition: CanonicalStrategyDefinition): number[] => {
    const matches: number[] = [];
    for (let bar = 120; bar < candles.length; bar += 1) {
      if (evaluateBuilderSignal(definition, {
        candles,
        bar,
        timeframe: "15m",
        baseTimeframe: "15m",
        baseBarIndex: bar,
      }) === "LONG") matches.push(bar);
    }
    return matches;
  };
  for (const rsiThreshold of [35, 40, 45, 50, 55, 60, 65]) {
    for (const rocThreshold of [-2, -1, -0.5, 0, 0.5, 1, 2]) {
      for (const bodyThreshold of [0.2, 0.35, 0.5, 0.65]) {
        const candidate = structuredClone(canonical);
        const group = candidate.entryConditions.long.children.find((child) => child.type === "group");
        const candleLeaf = candidate.entryConditions.long.children.find((child) => child.type === "candle_body_ratio");
        if (!group || group.type !== "group" || !candleLeaf || candleLeaf.type === "group") continue;
        const rsi = group.children.find((child) => child.type === "rsi");
        const roc = group.children.find((child) => child.type === "roc");
        if (!rsi || rsi.type === "group" || !roc || roc.type === "group") continue;
        rsi.comparison = "above";
        rsi.value = rsiThreshold;
        roc.comparison = "above";
        roc.value = rocThreshold;
        candleLeaf.comparison = "above";
        candleLeaf.value = bodyThreshold;
        candleLeaf.parameters = {
          ...candleLeaf.parameters,
          direction: "bullish",
          offset_bars: 0,
          max_upper_wick_ratio: 1,
          max_lower_wick_ratio: 1,
        };
        const nestedHits = candidateBars.filter((bar) =>
          Number.isFinite(rsiSeries[bar]) && Number.isFinite(rocSeries[bar]) &&
          rsiSeries[bar]! > rsiThreshold && rocSeries[bar]! > rocThreshold,
        );
        const directHits = candidateBars.filter((bar) => {
          const candle = candles[bar]!;
          const bodyRatio = Math.abs(candle.close - candle.open) / Math.max(candle.high - candle.low, 1e-9);
          return candle.close > candle.open && bodyRatio > bodyThreshold;
        });
        const nestedExclusive = nestedHits.some((bar) => !directHits.includes(bar));
        const directExclusive = directHits.some((bar) => !nestedHits.includes(bar));
        if (nestedExclusive && directExclusive) {
          canonical.entryConditions.long.children = candidate.entryConditions.long.children;
          thresholds = { rsi: rsiThreshold, roc: rocThreshold, body: bodyThreshold };
          break;
        }
      }
      if (thresholds) break;
    }
    if (thresholds) break;
  }
  expect(thresholds, "real completed candles must exercise both root-OR branches independently").not.toBeNull();
  if (!thresholds) throw new Error("No real-candle nested/OR threshold witness was found");

  const rsiSettings = builder.getByTestId(`condition-settings-${rsiLeaf.id}`);
  await rsiSettings.getByLabel("기준 RSI").fill(String(thresholds.rsi));
  await rsiSettings.locator('select[id$="-comparison"]').selectOption("above");
  const rocSettings = builder.getByTestId(`condition-settings-${rocLeaf.id}`);
  await rocSettings.getByLabel("ROC 기준 변화율(%)").fill(String(thresholds.roc));
  await rocSettings.locator('select[id$="-comparison"]').selectOption("above");
  const directSettings = builder.getByTestId(`condition-settings-${directLeaf.id}`);
  await directSettings.getByLabel("봉 방향").selectOption("bullish");
  await directSettings.getByLabel("최소 몸통 비율").fill(String(thresholds.body));
  await directSettings.locator('select[id$="-comparison"]').selectOption("above");
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();
  await expect(builder.getByRole("heading", { name: "3. 매도 조건 설정" })).toBeVisible();

  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  await reloaded.getByTestId(`strategy-row-${strategy.id}`).click();
  await reloaded.getByTestId("strategy-step-chip-1").click();
  const reloadedResponse = await page.request.get(`${origin}/api/rextora/strategies?id=${encodeURIComponent(strategy.id)}`);
  expect(reloadedResponse.ok(), await reloadedResponse.text()).toBe(true);
  const reloadedBody = await reloadedResponse.json() as {
    data?: { id?: string; ownerUserId?: string; strategyHash?: string; definition?: CanonicalStrategyDefinition };
  };
  const savedStrategy = reloadedBody.data;
  expect(savedStrategy?.id).toBe(strategy.id);
  expect(savedStrategy?.ownerUserId).toBe(saved?.ownerUserId);
  expect(savedStrategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  expect(savedStrategy?.definition?.entryConditions.long.operator).toBe("OR");
  expect(savedStrategy?.definition?.entryConditions.long.children).toHaveLength(2);
  expect(savedStrategy?.definition?.entryConditions.long.children).toContainEqual(expect.objectContaining({
    type: "group",
    operator: "AND",
    children: expect.arrayContaining([
      expect.objectContaining({ type: "rsi", comparison: "above", value: thresholds.rsi }),
      expect.objectContaining({ type: "roc", comparison: "above", value: thresholds.roc }),
    ]),
  }));
  expect(savedStrategy?.definition?.entryConditions.long.children).toContainEqual(expect.objectContaining({
    type: "candle_body_ratio",
    comparison: "above",
    value: thresholds.body,
    parameters: expect.objectContaining({ direction: "bullish" }),
  }));
  if (!savedStrategy?.definition) throw new Error("reloaded nested definition is missing");

  const nested = savedStrategy.definition.entryConditions.long.children.find((child) => child.type === "group");
  const direct = savedStrategy.definition.entryConditions.long.children.find((child) => child.type === "candle_body_ratio");
  if (!nested || nested.type !== "group" || !direct || direct.type === "group") throw new Error("saved OR branches are incomplete");
  const nestedOnly = structuredClone(savedStrategy.definition);
  nestedOnly.entryConditions.long.children = [nested];
  const directOnly = structuredClone(savedStrategy.definition);
  directOnly.entryConditions.long.children = [direct];
  const nestedHits = signals(nestedOnly);
  const directHits = signals(directOnly);
  expect(nestedHits.some((bar) => !directHits.includes(bar))).toBe(true);
  expect(directHits.some((bar) => !nestedHits.includes(bar))).toBe(true);
  const witness = nestedHits.find((bar) => !directHits.includes(bar))!;
  expect(evaluateBuilderSignal(savedStrategy.definition, {
    candles,
    bar: witness,
    timeframe: "15m",
    baseTimeframe: "15m",
    baseBarIndex: witness,
  })).toBe("LONG");

  const backtestResponse = await page.request.post(`${origin}/api/rextora/backtest/run`, {
    data: {
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: points[witness]!.time - 230 * intervalMs,
      toOpenTime: points[witness]!.time + 20 * intervalMs,
      balance: 10_000,
      save: true,
    },
    headers: { Origin: origin },
  });
  const backtestText = await backtestResponse.text();
  expect(backtestResponse.ok(), backtestText).toBe(true);
  const backtest = JSON.parse(backtestText) as {
    data?: {
      report?: { dataSource?: string; tradeCount?: number; strategyHash?: string };
      saved?: { id?: string; strategyId?: string; strategyHash?: string; ownerUserId?: string };
    };
  };
  expect(backtest.data?.saved).toMatchObject({
    strategyId: strategy.id,
    strategyHash: savedStrategy.strategyHash,
    ownerUserId: savedStrategy.ownerUserId,
  });
  expect(backtest.data?.report).toMatchObject({ dataSource: "binance", strategyHash: savedStrategy.strategyHash });
  expect(backtest.data?.report?.tradeCount).toBeGreaterThan(0);
  const resultResponse = await page.request.get(`${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(backtest.data!.saved!.id!)}`);
  expect(resultResponse.ok(), await resultResponse.text()).toBe(true);
  const result = await resultResponse.json() as {
    data?: { strategyId?: string; strategyHash?: string; ownerUserId?: string; trades?: Array<{ entryTime?: number; signalType?: string; side?: string }> };
  };
  expect(result.data).toMatchObject({
    strategyId: strategy.id,
    strategyHash: savedStrategy.strategyHash,
    ownerUserId: savedStrategy.ownerUserId,
  });
  const persistedTrades = result.data?.trades ?? [];
  expect(persistedTrades.length).toBeGreaterThan(0);
  const persistedChartResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(backtest.data!.saved!.id!)}&hydrateChart=1`,
  );
  expect(persistedChartResponse.ok(), await persistedChartResponse.text()).toBe(true);
  const persistedChartBody = await persistedChartResponse.json() as {
    data?: { chartSource?: string; reproducibilityGuaranteed?: boolean; chartCandles?: OhlcvCandle[] };
  };
  expect(persistedChartBody.data).toMatchObject({
    chartSource: "persisted",
    reproducibilityGuaranteed: true,
  });
  const actualRunCandles = persistedChartBody.data?.chartCandles ?? [];
  expect(actualRunCandles.length).toBeGreaterThan(140);
  const tradeSignalChecks = persistedTrades.map((trade) => {
    const bar = typeof trade.entryTime === "number"
      ? actualRunCandles.findIndex((candle) => candle.openTime === trade.entryTime)
      : -1;
    const expectedSide = bar >= 0
      ? evaluateBuilderSignal(savedStrategy.definition!, {
          candles: actualRunCandles,
          bar,
          timeframe: "15m",
          baseTimeframe: "15m",
          baseBarIndex: bar,
        })
      : null;
    return { entryTime: trade.entryTime, side: trade.side, signalType: trade.signalType, bar, expectedSide };
  });
  expect(tradeSignalChecks.every((trade) =>
    trade.signalType === "CONDITION_BUILDER" && trade.side === "LONG" && trade.expectedSide === trade.side,
  ), JSON.stringify(tradeSignalChecks)).toBe(true);
});

test("condition timeframe overrides and risk settings survive browser save and reload", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  await authenticate(page);
  const strategy = await createConditionStrategy(page);

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await builder.getByTestId(`strategy-row-${strategy.id}`).click();

  for (const step of [1, 2]) {
    await builder.getByTestId(`strategy-step-chip-${step}`).click();
    await builder.getByRole("combobox", { name: /그룹 .*에 조건 추가/ }).first().selectOption("rsi");
    const timeframe = builder.locator('select[aria-label^="조건 "]').first();
    await expect(timeframe).toHaveValue("");
    await timeframe.selectOption("1h");
  }

  await builder.getByTestId("strategy-step-chip-3").click();
  await builder.getByLabel("손절 기준 (ATR 배수)").fill("1.25");
  await builder.getByLabel("익절 기준 (ATR 배수)").fill("2.75");
  await builder.getByLabel("최대 보유 시간 (봉)").fill("12");
  await builder.getByTestId("strategy-save").click();
  await expect(builder.getByText("저장되었습니다.")).toBeVisible();

  const savedResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategy.id)}`,
  );
  expect(savedResponse.ok(), await savedResponse.text()).toBe(true);
  const savedPayload = await savedResponse.json() as {
    data?: {
      definition?: CanonicalStrategyDefinition;
    };
  };
  expect(savedPayload.data?.definition?.entryConditions?.long?.children?.[0]?.timeframeOverride).toBe("1h");
  expect(savedPayload.data?.definition?.entryConditions?.short?.children?.[0]?.timeframeOverride).toBe("1h");

  await page.reload();
  const reloaded = page.getByTestId("strategy-builder");
  await reloaded.getByTestId("strategy-step-chip-0").click();
  await reloaded.getByTestId(`strategy-row-${strategy.id}`).click();
  await reloaded.getByTestId("strategy-step-chip-1").click();
  await expect(reloaded.locator('select[aria-label^="조건 "]').first()).toHaveValue("1h");
  await reloaded.getByTestId("strategy-step-chip-2").click();
  await expect(reloaded.locator('select[aria-label^="조건 "]').first()).toHaveValue("1h");
  await reloaded.getByTestId("strategy-step-chip-3").click();
  await expect(reloaded.getByLabel("손절 기준 (ATR 배수)")).toHaveValue("1.25");
  await expect(reloaded.getByLabel("익절 기준 (ATR 배수)")).toHaveValue("2.75");
  await expect(reloaded.getByLabel("최대 보유 시간 (봉)")).toHaveValue("12");

  const response = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategy.id)}`,
  );
  expect(response.ok(), await response.text()).toBe(true);
  const payload = await response.json() as {
    data?: {
      id?: string;
      ownerUserId?: string;
      strategyHash?: string;
      definition?: CanonicalStrategyDefinition;
    };
  };
  expect(payload.data?.id).toBe(strategy.id);
  expect(payload.data?.ownerUserId).toBeTruthy();
  expect(payload.data?.definition?.entryConditions?.long?.children?.[0]?.timeframeOverride).toBe("1h");
  expect(payload.data?.definition?.entryConditions?.short?.children?.[0]?.timeframeOverride).toBe("1h");
  expect(payload.data?.definition?.risk).toMatchObject({
    stopLossAtrMult: 1.25,
    takeProfitAtrMult: 2.75,
    maxHoldBars: 12,
  });

  await reloaded.getByTestId("strategy-step-chip-6").click();
  const backtestLink = reloaded.getByTestId("strategy-backtest-link");
  await expect(backtestLink).toHaveAttribute(
    "href",
    `/backtest?strategyId=${encodeURIComponent(strategy.id)}`,
  );
  await backtestLink.click();
  await expect(page.getByTestId("backtest-strategy-select")).toHaveValue(strategy.id);
  const endDate = new Date(Date.now() - 3 * 86_400_000);
  const startDate = new Date(endDate.getTime() - 7 * 86_400_000);
  await page.getByTestId("backtest-from").fill(startDate.toISOString().slice(0, 10));
  await page.getByTestId("backtest-to").fill(endDate.toISOString().slice(0, 10));
  const backtestResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/backtest/run") &&
    response.request().method() === "POST",
  );
  await page.getByTestId("backtest-run").click();
  const backtestResponse = await backtestResponsePromise;
  expect(backtestResponse.ok(), await backtestResponse.text()).toBe(true);
  expect(backtestResponse.status()).toBe(202);
  expect(backtestResponse.request().postDataJSON()).toMatchObject({ asyncJob: true, save: true });
  expect(backtestResponse.request().postDataJSON()?.idempotencyKey).toBeTruthy();
  const submission = await backtestResponse.json() as {
    data?: { id?: string; statusUrl?: string };
  };
  expect(submission.data?.id).toMatch(/^btx_[a-z0-9]+_[a-f0-9]{12}$/);
  expect(submission.data?.statusUrl).toContain(encodeURIComponent(submission.data!.id!));

  let savedRunId: string | null = null;
  await expect.poll(async () => {
    const statusResponse = await page.request.get(`${origin}${submission.data!.statusUrl!}`);
    if (!statusResponse.ok()) return `http-${statusResponse.status()}`;
    const statusBody = await statusResponse.json() as {
      data?: { status?: string; savedRunId?: string | null };
    };
    if (statusBody.data?.status === "completed") savedRunId = statusBody.data.savedRunId ?? null;
    return statusBody.data?.status ?? "missing";
  }, { timeout: 120_000, intervals: [500, 1_000, 2_000] }).toBe("completed");
  await expect(page.getByTestId("backtest-overview")).toBeVisible({ timeout: 120_000 });
  expect(savedRunId).toBeTruthy();
  const savedRunResponse = await page.request.get(
    `${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(savedRunId!)}&hydrateChart=1`,
  );
  expect(savedRunResponse.ok(), await savedRunResponse.text()).toBe(true);
  const savedRunEnvelope = await savedRunResponse.json() as {
    data?: {
      run?: {
        id?: string;
        strategyId?: string;
        strategyHash?: string;
        status?: string;
        report?: { dataSource?: string };
        trades?: Array<{ entryTime?: number; side?: "LONG" | "SHORT" }>;
      };
      chartCandles?: OhlcvCandle[];
      chartSource?: string;
    };
  };
  expect(savedRunEnvelope.data?.run).toMatchObject({
    id: savedRunId,
    strategyId: strategy.id,
    strategyHash: payload.data?.strategyHash,
    status: "completed",
  });
  expect(savedRunEnvelope.data?.run?.report?.dataSource).toBe("binance");
  expect(savedRunEnvelope.data?.chartSource).toBe("persisted");
  const definition = payload.data?.definition;
  const chartCandles = savedRunEnvelope.data?.chartCandles ?? [];
  expect(definition).toBeTruthy();
  expect(chartCandles.length).toBeGreaterThan(0);
  if (!definition || chartCandles.length === 0) throw new Error("Persisted canonical definition or chart evidence is missing");

  const timeframeSeries = buildConditionTimeframeSeries(chartCandles, definition.timeframe).get("1h");
  expect(timeframeSeries).toBeTruthy();
  if (!timeframeSeries) throw new Error("Persisted chart cannot construct the configured 1h condition series");
  const firstCompletedHourlyBaseBar = timeframeSeries.indexByBaseBar.findIndex((index) => index >= 0);
  expect(firstCompletedHourlyBaseBar).toBeGreaterThan(0);
  const conditionHits = new Map<number, Set<"LONG" | "SHORT">>();
  for (let bar = 0; bar < chartCandles.length; bar += 1) {
    const context = {
      candles: chartCandles,
      bar,
      timeframe: definition.timeframe,
      baseTimeframe: definition.timeframe,
      baseBarIndex: bar,
      conditionTimeframeSeries: new Map([["1h", timeframeSeries]]),
    };
    const hits = new Set<"LONG" | "SHORT">();
    if (evaluateConditionNode(definition.entryConditions.long, context)) hits.add("LONG");
    if (evaluateConditionNode(definition.entryConditions.short, context)) hits.add("SHORT");
    if (hits.size > 0) conditionHits.set(chartCandles[bar]!.openTime, hits);
    if (bar < firstCompletedHourlyBaseBar) expect(hits.size).toBe(0);
  }
  const persistedTrades = savedRunEnvelope.data?.run?.trades ?? [];
  expect(persistedTrades.length).toBeGreaterThan(0);
  expect(persistedTrades.every((trade) =>
    typeof trade.entryTime === "number" &&
    (trade.side === "LONG" || trade.side === "SHORT") &&
    conditionHits.get(trade.entryTime)?.has(trade.side),
  ), JSON.stringify({
    firstCompletedHourlyBaseBar,
    persistedTrades: persistedTrades.map(({ entryTime, side }) => ({ entryTime, side })),
    conditionSignalCount: conditionHits.size,
  })).toBe(true);
});

test("an unsupported persisted condition makes the full Strategy Builder read-only without rewriting the strategy", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  const resolvedRoot = path.resolve(dataRoot);
  expect(resolvedRoot).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  await authenticate(page);
  const strategy = await createConditionStrategy(page);
  const strategiesDir = path.resolve(resolvedRoot, "strategies");
  expect(strategiesDir.startsWith(`${resolvedRoot}${path.sep}`)).toBe(true);
  const dirStat = await fs.lstat(strategiesDir);
  expect(dirStat.isDirectory()).toBe(true);
  expect(dirStat.isSymbolicLink()).toBe(false);
  const strategyFile = path.resolve(strategiesDir, `${strategy.id}.json`);
  expect(strategyFile.startsWith(`${strategiesDir}${path.sep}`)).toBe(true);
  const fileStat = await fs.lstat(strategyFile);
  expect(fileStat.isFile()).toBe(true);
  expect(fileStat.isSymbolicLink()).toBe(false);

  const raw = JSON.parse(await fs.readFile(strategyFile, "utf8")) as {
    definition: {
      entryConditions: { long: { operator: string; children: Array<Record<string, unknown>> } };
    };
  };
  expect(raw.definition).not.toHaveProperty("eventSequence");
  raw.definition.entryConditions.long.operator = "XOR";
  raw.definition.entryConditions.long.children.push({
    id: "future-zone-enum-e2e",
    type: "drawn_price_zone",
    category: "visual_pattern",
    enabled: true,
    validationStatus: "ok",
    description: "Future price-zone enum values",
    parameters: {
      anchor_offset_bars: 1,
      low_close_ratio: 0.99,
      high_close_ratio: 1.01,
      match_tolerance_pct: 0,
      authored_zone_kind: "future_zone_kind",
      side: "long",
      trigger: "future_zone_trigger",
      invalidate_on_close_beyond: true,
      first_touch_only: false,
    },
    comparison: "true",
    value: true,
  });
  raw.definition.entryConditions.long.children.push({
    id: "future-comparison-e2e",
    type: "rsi",
    category: "indicator",
    enabled: true,
    validationStatus: "ok",
    description: "Future RSI comparison",
    parameters: { period: 14 },
    comparison: "future_comparison",
    value: 35,
  });
  raw.definition.entryConditions.long.children.push({
    id: "future-condition-group-e2e",
    type: "group",
    category: "group",
    enabled: true,
    validationStatus: "ok",
    operator: "OR",
    children: [{
      id: "future-condition-e2e",
      type: "future_volatility_rule",
      category: "future",
      enabled: true,
      validationStatus: "unknown",
      description: "Future volatility rule",
      parameters: { window: 21, threshold: 0.08 },
    }],
  });
  await fs.writeFile(strategyFile, `${JSON.stringify(raw, null, 2)}\n`);
  const bytesBeforeSave = await fs.readFile(strategyFile);
  const unsupportedDefinition = raw.definition;

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await builder.getByTestId(`strategy-row-${strategy.id}`).click();
  await expect(builder.getByTestId("strategy-condition-definition-readonly")).toContainText(
    "전체 편집과 저장을 비활성화했습니다",
  );
  await builder.getByTestId("strategy-step-chip-1").click();
  await expect(builder.getByTestId(`condition-group-unsupported-operator-${strategy.longRootId}`))
    .toContainText("XOR");
  const futureZoneNode = builder.getByTestId("condition-node-future-zone-enum-e2e");
  await expect(futureZoneNode.getByRole("combobox", { name: /직접 지정 구간 분류/ }))
    .toHaveValue("future_zone_kind");
  await expect(futureZoneNode.getByRole("combobox", { name: /직접 지정 구간 분류/ }))
    .toBeDisabled();
  await expect(futureZoneNode.getByRole("combobox", { name: "구간 신호 기준" }))
    .toHaveValue("future_zone_trigger");
  await expect(futureZoneNode.getByRole("combobox", { name: "구간 신호 기준" }))
    .toBeDisabled();
  const futureComparisonNode = builder.getByTestId("condition-node-future-comparison-e2e");
  await expect(futureComparisonNode.getByRole("combobox", { name: "Future RSI comparison 비교 방식" }))
    .toHaveValue("future_comparison");
  await expect(futureComparisonNode.getByRole("combobox", { name: "Future RSI comparison 비교 방식" }))
    .toBeDisabled();
  await expect(builder.getByText("Future volatility rule")).toBeVisible();
  const futureConditionGroup = builder.getByTestId("condition-group-future-condition-group-e2e");
  await expect(futureConditionGroup.getByRole("combobox", {
    name: "그룹 future-condition-group-e2e에 조건 추가",
  })).toBeDisabled();
  const futureConditionNode = futureConditionGroup.getByTestId("condition-node-future-condition-e2e");
  await expect(futureConditionNode.getByRole("checkbox", { name: "사용" })).toBeDisabled();
  await expect(futureConditionNode.getByRole("button", { name: "삭제" })).toBeDisabled();
  await expect(builder.getByRole("combobox", { name: /그룹 .*에 조건 추가/ }).first()).toBeDisabled();
  await expect(builder.getByTestId("strategy-save")).toHaveCount(0);
  await builder.getByTestId("strategy-step-chip-3").click();
  await expect(builder.getByLabel("손절 기준 (ATR 배수)")).toBeDisabled();
  await builder.getByTestId("strategy-step-chip-8").click();
  await expect(builder.getByTestId("strategy-live-execution-unsupported")).toContainText(
    "유효한 이벤트 시퀀스",
  );
  await expect(builder.getByTestId("strategy-live-execution-unsupported")).toContainText(
    "실전 활성화나 주문을 시작하지 않습니다",
  );

  const rejectedSave = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "save",
      id: strategy.id,
      expectedStrategyRevision: strategy.strategyRevision,
      patch: { definition: unsupportedDefinition },
    },
    headers: { Origin: origin },
  });
  expect(rejectedSave.ok()).toBe(false);
  expect(await fs.readFile(strategyFile)).toEqual(bytesBeforeSave);
});

test("a persisted filter operator the evaluator ignores is preserved read-only and rejected on save", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  const resolvedRoot = path.resolve(dataRoot);
  expect(resolvedRoot).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  await authenticate(page);
  const strategy = await createConditionStrategy(page);
  const strategiesDir = path.resolve(resolvedRoot, "strategies");
  const strategyFile = path.resolve(strategiesDir, `${strategy.id}.json`);
  expect(strategyFile.startsWith(`${strategiesDir}${path.sep}`)).toBe(true);
  const raw = JSON.parse(await fs.readFile(strategyFile, "utf8")) as {
    definition: CanonicalStrategyDefinition;
  };
  const incompatibleFilter: LeafCondition = {
    id: "legacy-minimum-volume-operator",
    type: "min_quote_volume",
    category: "filter",
    enabled: true,
    parameters: {},
    comparison: "above",
    value: 100,
    validationStatus: "ok",
    description: "Legacy minimum volume",
  };
  raw.definition.entryConditions.long.children = [incompatibleFilter];
  await fs.writeFile(strategyFile, `${JSON.stringify(raw, null, 2)}\n`);
  const bytesBeforeInteraction = await fs.readFile(strategyFile);

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await builder.getByTestId(`strategy-row-${strategy.id}`).click();
  await expect(builder.getByTestId("strategy-condition-definition-readonly"))
    .toContainText("전체 편집과 저장을 비활성화했습니다");
  await builder.getByTestId("strategy-step-chip-1").click();
  const conditionNode = builder.getByTestId(`condition-node-${incompatibleFilter.id}`);
  await expect(conditionNode.getByRole("checkbox", { name: "사용" })).toBeDisabled();
  await expect(conditionNode.getByRole("button", { name: "삭제" })).toBeDisabled();
  await expect(conditionNode.getByLabel("최소 거래대금")).toBeDisabled();
  await expect(builder.getByTestId("strategy-save")).toHaveCount(0);

  const rejectedSave = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "save",
      id: strategy.id,
      expectedStrategyRevision: strategy.strategyRevision,
      patch: { definition: raw.definition },
    },
    headers: { Origin: origin },
  });
  expect(rejectedSave.ok()).toBe(false);
  expect(await fs.readFile(strategyFile)).toEqual(bytesBeforeInteraction);
});

test("an unknown persisted strategy family is explained and cannot be offered to Paper or Live", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  const resolvedRoot = path.resolve(dataRoot);
  expect(resolvedRoot).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  await authenticate(page);
  const paperBeforeResponse = await page.request.get(`${origin}/api/rextora/paper/session`);
  expect(paperBeforeResponse.ok()).toBe(true);
  const paperBefore = await paperBeforeResponse.json();
  const strategy = await createConditionStrategy(page);
  const strategiesDir = path.resolve(resolvedRoot, "strategies");
  const strategyFile = path.resolve(strategiesDir, `${strategy.id}.json`);
  const raw = JSON.parse(await fs.readFile(strategyFile, "utf8")) as {
    strategyType?: string;
  };
  raw.strategyType = "future_strategy_family";
  await fs.writeFile(strategyFile, `${JSON.stringify(raw, null, 2)}\n`);
  const bytesBeforeInteraction = await fs.readFile(strategyFile);

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await builder.getByTestId(`strategy-row-${strategy.id}`).click();
  await expect(builder.getByTestId("strategy-unsupported-type-readonly")).toContainText(
    "원본 실행 의미를 보존하기 위해 편집과 저장을 비활성화했습니다",
  );
  await expect(builder.getByTestId("strategy-save")).toHaveCount(0);

  await builder.getByTestId("strategy-step-chip-7").click();
  await expect(builder.getByTestId("strategy-paper-execution-unsupported")).toContainText(
    "전략 유형이 지원되지 않거나 전략 정의와 일치하지 않아 Paper 실행을 차단했습니다",
  );
  await expect(builder.getByTestId("strategy-apply-paper")).toBeDisabled();

  await builder.getByTestId("strategy-step-chip-8").click();
  await expect(builder.getByTestId("strategy-live-execution-unsupported")).toContainText(
    "전략 유형이 지원되지 않거나 전략 정의와 일치하지 않아 Live 실행 경로를 확인할 수 없습니다",
  );
  const paperAfterResponse = await page.request.get(`${origin}/api/rextora/paper/session`);
  expect(paperAfterResponse.ok()).toBe(true);
  const paperAfter = await paperAfterResponse.json() as { data?: unknown };
  expect(paperAfter.data).toEqual(paperBefore.data);
  expect(await fs.readFile(strategyFile)).toEqual(bytesBeforeInteraction);
});

test("a conflicting stored and canonical strategy family is blocked in Builder and Paper API", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  const resolvedRoot = path.resolve(dataRoot);
  expect(resolvedRoot).not.toBe(path.resolve(process.cwd(), "data/rextora"));
  await authenticate(page);
  const paperBeforeResponse = await page.request.get(`${origin}/api/rextora/paper/session`);
  expect(paperBeforeResponse.ok()).toBe(true);
  const paperBefore = await paperBeforeResponse.json() as { data?: unknown };
  const strategy = await createConditionStrategy(page);
  const strategyFile = path.resolve(resolvedRoot, "strategies", `${strategy.id}.json`);
  const raw = JSON.parse(await fs.readFile(strategyFile, "utf8")) as {
    strategyType?: string;
    definition?: { strategyType?: string };
  };
  expect(raw.definition?.strategyType).toBe("condition_builder");
  raw.strategyType = "safe_params";
  await fs.writeFile(strategyFile, `${JSON.stringify(raw, null, 2)}\n`);
  const conflictBytes = await fs.readFile(strategyFile);

  const applyResponse = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "apply_paper",
      id: strategy.id,
      idempotencyKey: "nested-forward-compat-invalid-apply-paper",
      symbol: "BTCUSDT",
      timeframe: "15m",
    },
    headers: { Origin: origin },
  });
  expect(applyResponse.ok()).toBe(false);
  const paperAfterResponse = await page.request.get(`${origin}/api/rextora/paper/session`);
  expect(paperAfterResponse.ok()).toBe(true);
  const paperAfter = await paperAfterResponse.json() as { data?: unknown };
  expect(paperAfter.data).toEqual(paperBefore.data);
  expect(await fs.readFile(strategyFile)).toEqual(conflictBytes);

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await builder.getByTestId(`strategy-row-${strategy.id}`).click();
  await expect(builder.getByTestId("strategy-unsupported-type-readonly")).toContainText(
    "원본 실행 의미를 보존하기 위해 편집과 저장을 비활성화했습니다",
  );
  await builder.getByTestId("strategy-step-chip-7").click();
  await expect(builder.getByTestId("strategy-paper-execution-unsupported")).toContainText(
    "전략 유형이 지원되지 않거나 전략 정의와 일치하지 않아 Paper 실행을 차단했습니다",
  );
  await expect(builder.getByTestId("strategy-apply-paper")).toBeDisabled();
  await builder.getByTestId("strategy-step-chip-8").click();
  await expect(builder.getByTestId("strategy-live-execution-unsupported")).toContainText(
    "전략 유형이 지원되지 않거나 전략 정의와 일치하지 않아 Live 실행 경로를 확인할 수 없습니다",
  );
});
