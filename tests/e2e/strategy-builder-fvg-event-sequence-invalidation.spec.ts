import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { buildFvgSequence } from "../../src/lib/rextora/strategy/definition/eventSequence";
import { defaultDefinition } from "../../src/lib/rextora/strategy/definition/validator";
import type { CanonicalStrategyDefinition } from "../../src/lib/rextora/strategy/definition/types";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("Builder preserves the event-sequence FVG full-fill invalidation control through save and reload", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const ownerUserId = ((await login.json()) as { data?: { user?: { userId?: string } } })
    .data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const strategyName = `격리 FVG 완전 채움 제어 ${randomUUID().slice(0, 8)}`;
  const definition = defaultDefinition({
    strategyId: "pending",
    strategyName,
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  definition.eventSequence = buildFvgSequence({
    penetrationPct: 0.5,
    stopAtrMult: 1.5,
    tpAtrMult: 2.5,
    maxHoldBars: 80,
    zoneLookback: 20,
    atrRelativeMult: 0.25,
    minGapPct: 0.2,
    fullFillInvalidates: false,
  });
  const create = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "create",
      name: strategyName,
      strategyType: "condition_builder",
      timeframe: "15m",
      definition,
    },
    headers: { Origin: origin },
  });
  expect(create.ok(), await create.text()).toBe(true);
  const created = (await create.json() as {
    data?: { id?: string; ownerUserId?: string; definition?: CanonicalStrategyDefinition };
  }).data;
  expect(created?.id).toBeTruthy();
  expect(created?.ownerUserId).toBe(ownerUserId);

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  const row = builder.getByTestId(`strategy-row-${created!.id}`);
  await expect(row).toBeVisible();
  await row.click();
  const editor = builder.getByTestId("event-sequence-condition-editor");
  await expect(editor).toBeVisible();

  const invalidation = editor.getByLabel("시퀀스 1단계 · 완전 채움 시 무효화");
  await expect(invalidation).toBeVisible();
  await expect(invalidation).not.toBeChecked();
  const saveResponsePromise = page.waitForResponse((response) =>
    response.url().includes("/api/rextora/strategies") && response.request().method() === "POST",
  );
  await invalidation.check();
  await editor.getByTestId("event-sequence-save").click();
  const saveResponse = await saveResponsePromise;
  expect(saveResponse.ok(), await saveResponse.text()).toBe(true);

  const savedResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(created!.id!)}`,
  );
  expect(savedResponse.ok(), await savedResponse.text()).toBe(true);
  const saved = (await savedResponse.json() as {
    data?: { id?: string; ownerUserId?: string; definition?: CanonicalStrategyDefinition };
  }).data;
  expect(saved?.id).toBe(created?.id);
  expect(saved?.ownerUserId).toBe(ownerUserId);
  expect(saved?.definition?.eventSequence?.steps[0]).toMatchObject({
    kind: "pattern_creation",
    patternFamily: "fvg",
    params: { fullFillInvalidates: true },
  });

  await page.reload();
  const reloadedBuilder = page.getByTestId("strategy-builder");
  const reloadedRow = reloadedBuilder.getByTestId(`strategy-row-${created!.id}`);
  await expect(reloadedRow).toBeVisible();
  await reloadedRow.click();
  await expect(
    reloadedBuilder.getByTestId("event-sequence-condition-editor")
      .getByLabel("시퀀스 1단계 · 완전 채움 시 무효화"),
  ).toBeChecked();
});
