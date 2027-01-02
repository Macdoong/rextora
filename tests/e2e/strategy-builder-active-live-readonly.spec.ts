import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const origin = "http://127.0.0.1:3100";

test("an already-active Live strategy is read-only in Strategy Builder", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  const strategiesRoot = process.env.REXTORA_STRATEGIES_DIR;
  expect(dataRoot).toBeTruthy();
  expect(strategiesRoot).toBeTruthy();
  expect(path.resolve(dataRoot!)).not.toBe(path.resolve(process.cwd(), "data/rextora"));

  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);

  const name = `[E2E] active-target read-only ${Date.now()}`;
  const create = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: {
      action: "create",
      name,
      strategyType: "condition_builder",
      timeframe: "15m",
    },
    headers: { Origin: origin },
  });
  expect(create.ok(), await create.text()).toBe(true);
  const created = await create.json() as {
    data?: { id?: string; ownerUserId?: string; liveActive?: boolean };
  };
  const strategyId = created.data?.id;
  expect(strategyId).toBeTruthy();
  expect(created.data?.liveActive).toBe(false);

  // Seed an already-active record directly in the disposable fixture store.
  // This does not call the Live activation service or start any execution.
  const strategyPath = path.join(strategiesRoot!, `${strategyId}.json`);
  const record = JSON.parse(fs.readFileSync(strategyPath, "utf8")) as {
    liveActive?: boolean;
    liveEligible?: boolean;
  };
  record.liveActive = true;
  record.liveEligible = true;
  fs.writeFileSync(strategyPath, JSON.stringify(record, null, 2));

  const activeRead = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId!)}`,
  );
  expect(activeRead.ok(), await activeRead.text()).toBe(true);
  const active = await activeRead.json() as {
    data?: { id?: string; ownerUserId?: string; liveActive?: boolean; liveEligible?: boolean };
  };
  expect(active.data).toMatchObject({
    id: strategyId,
    ownerUserId: created.data?.ownerUserId,
    liveActive: true,
    liveEligible: true,
  });

  const forbiddenRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/(?:live|bot\/start|orders)(?:\/|\?|$)/i.test(request.url())) {
      forbiddenRequests.push(`${request.method()} ${request.url()}`);
    }
  });

  await page.goto("/strategies?expert=1");
  const builder = page.getByTestId("strategy-builder");
  await expect(builder.getByTestId(`strategy-row-${strategyId}`)).toBeVisible();
  await builder.getByTestId(`strategy-row-${strategyId}`).click();
  await expect(builder.getByTestId("strategy-active-live-readonly")).toBeVisible();
  await expect(builder.getByLabel("전략 이름")).toBeDisabled();
  await expect(builder.getByTestId("strategy-save")).toHaveCount(0);
  await expect(builder.getByTestId("strategy-copy")).toBeEnabled();
  await builder.getByRole("button", { name: "고급 설정", exact: true }).click();
  await builder.getByText("추가 작업", { exact: true }).click();
  await builder.getByRole("checkbox", { name, exact: true }).check();
  await builder.getByRole("button", { name: "선택 전략 비교" }).click();
  await expect(builder.getByText("전략 비교 (저장된 백테스트 기준)", { exact: true })).toBeVisible();
  await expect(builder.getByTestId("strategy-delete")).toHaveCount(0);
  expect(forbiddenRequests).toEqual([]);

  const after = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId!)}`,
  );
  expect(after.ok()).toBe(true);
  const afterBody = await after.json() as {
    data?: { id?: string; ownerUserId?: string; liveActive?: boolean; liveEligible?: boolean };
  };
  expect(afterBody.data).toMatchObject({
    id: strategyId,
    ownerUserId: created.data?.ownerUserId,
    liveActive: true,
    liveEligible: true,
  });
});
