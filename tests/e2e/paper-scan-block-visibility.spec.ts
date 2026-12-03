import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { activatePaperSession, stopPaperSession } from "../../src/lib/rextora/paper/paperSessionStore";
import { createStrategy } from "../../src/lib/rextora/strategy/strategyStore";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

let sessionFixture: { id: string; rootDir: string } | null = null;

test.afterEach(() => {
  if (sessionFixture) {
    stopPaperSession(sessionFixture.id, { rootDir: sessionFixture.rootDir });
    sessionFixture = null;
  }
});

test("Paper shows the active session's safe scan block without implying an automatic stop", async ({ page }) => {
  test.setTimeout(90_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));

  const strategiesRoot = path.join(dataRoot, "strategies");
  const paperRoot = path.join(dataRoot, "paper-sessions");
  process.env.REXTORA_DATA_DIR = path.resolve(dataRoot);
  process.env.REXTORA_STRATEGIES_DIR = strategiesRoot;
  process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
  fs.mkdirSync(strategiesRoot, { recursive: true });
  const orderLedgerBefore = snapshotPaperOrderLedger(dataRoot);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const strategy = createStrategy({
    name: "[E2E] Paper scan block visibility",
    ownerUserId,
    strategyType: "safe_params",
    timeframe: "15m",
  });
  const prepare = await page.request.post(`${origin}/api/rextora/paper/session`, {
    data: { strategyId: strategy.id, requireApproval: true, symbol: "BTCUSDT", timeframe: "15m" },
    headers: { Origin: origin },
  });
  const prepareText = await prepare.text();
  expect(prepare.status(), prepareText).toBe(201);
  const preparedBody = JSON.parse(prepareText) as { data?: { session?: { id?: string } } };
  const sessionId = preparedBody.data?.session?.id;
  expect(sessionId).toBeTruthy();
  sessionFixture = { id: sessionId!, rootDir: paperRoot };
  const active = activatePaperSession(sessionId!, { rootDir: paperRoot });
  expect(active).toMatchObject({ id: sessionId, status: "active", exchangeCalled: false });

  const blockMessage = "저장된 전략 정의가 세션 기록과 일치하지 않아 신규 진입을 차단했습니다.";
  await page.route("**/api/rextora/bot/status", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        data: {
          riskView: null,
          runtime: {
            running: true,
            state: "거래 차단",
            paperScanBlock: {
              sessionId,
              code: "PAPER_STRATEGY_RESOLUTION_FAILED",
              message: blockMessage,
            },
          },
        },
        meta: { source: "paper-runtime-fixture", cached: false, durationMs: 0, updatedAt: null },
      }),
    });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/paper-trading?sessionId=${encodeURIComponent(sessionId!)}`);
  const alert = page.getByTestId("paper-runtime-scan-block");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText(blockMessage);
  await expect(alert).toContainText("자동 일시정지하거나 종료하지 않습니다");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  const persisted = await page.request.get(`${origin}/api/rextora/paper/session/${encodeURIComponent(sessionId!)}`);
  expect(persisted.ok(), await persisted.text()).toBe(true);
  const persistedBody = await persisted.json() as { data?: { session?: { status?: string; exchangeCalled?: boolean } } };
  expect(persistedBody.data?.session).toMatchObject({ status: "active", exchangeCalled: false });
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(orderLedgerBefore);
});
