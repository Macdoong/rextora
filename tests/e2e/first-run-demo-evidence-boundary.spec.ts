import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("first-run demo records stay visibly separate from completed research evidence", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  expect(dataRoot).toBeTruthy();
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const identity = await page.request.get(`${origin}/api/rextora/auth/me`);
  const identityText = await identity.text();
  expect(identity.ok(), identityText).toBe(true);
  const identityBody = JSON.parse(identityText) as { data?: { user?: { role?: string } } };
  expect(identityBody.data?.user?.role).toBe("ceo");

  const paperBeforeResponse = await page.request.get(`${origin}/api/rextora/paper/session`);
  const paperBeforeText = await paperBeforeResponse.text();
  expect(paperBeforeResponse.ok(), paperBeforeText).toBe(true);
  const paperBefore = JSON.parse(paperBeforeText) as {
    data?: { sessions?: Array<{ id?: string }>; active?: { id?: string } | null };
  };
  const paperSessionIdsBefore = (paperBefore.data?.sessions ?? [])
    .map((session) => session.id)
    .filter((id): id is string => Boolean(id))
    .sort();
  const activePaperSessionIdBefore = paperBefore.data?.active?.id ?? null;

  const initialize = await page.request.post(`${origin}/api/rextora/first-run/demo`, {
    data: { confirm: true },
    headers: { Origin: origin },
  });
  const initializeText = await initialize.text();
  expect(initialize.status(), initializeText).toBe(200);
  const initialized = JSON.parse(initializeText) as {
    data?: {
      result?: {
        resultsDeepLink?: string;
        backtestDeepLink?: string;
        paperDeepLink?: string;
      };
      noticeKo?: string;
    };
  };
  const links = initialized.data?.result;
  expect(links?.resultsDeepLink).toBeTruthy();
  expect(links?.backtestDeepLink).toBeTruthy();
  expect(links?.paperDeepLink).toBeTruthy();
  expect(initialized.data?.noticeKo).toContain("데모 데이터는 예시");
  expect(initialized.data?.noticeKo).toContain("Paper/Live는 자동 시작되지 않습니다");

  await page.goto(
    `${origin}/strategy-search?jobId=search_d0000001-0000-4000-8000-000000000001`,
  );
  const strategySearchDemoWarning = page.getByTestId("strategy-search-demo-banner");
  await expect(strategySearchDemoWarning).toBeVisible();
  await expect(strategySearchDemoWarning).toContainText("데모 데이터");
  await expect(strategySearchDemoWarning).toContainText("실제 연구 결과나 시장 성과가 아닙니다");

  await page.goto(`${origin}/strategy-search/compare?left=search_d0000001-0000-4000-8000-000000000001`);
  const compareDemoWarning = page.getByTestId("ss-compare-demo-banner");
  await expect(compareDemoWarning).toBeVisible();
  await expect(compareDemoWarning).toContainText("실제 연구 결과나 시장 성과가 아닙니다");

  const strategyListBeforePromotionResponse = await page.request.get(
    `${origin}/api/rextora/strategies?includeTest=1`,
  );
  const strategyListBeforePromotionText = await strategyListBeforePromotionResponse.text();
  expect(strategyListBeforePromotionResponse.ok(), strategyListBeforePromotionText).toBe(true);
  const strategyIdsBeforePromotion = ((JSON.parse(strategyListBeforePromotionText) as {
    data?: Array<{ id: string }>;
  }).data ?? []).map((strategy) => strategy.id).sort();

  const demoPromotion = await page.request.post(
    `${origin}/api/rextora/strategy-search/search_d0000001-0000-4000-8000-000000000001/promote`,
    { data: { iteration: 0 }, headers: { Origin: origin } },
  );
  const demoPromotionText = await demoPromotion.text();
  expect(demoPromotion.status(), demoPromotionText).toBe(404);
  expect(demoPromotionText).toContain("strategy-search job not found");

  const strategyListAfterPromotionResponse = await page.request.get(
    `${origin}/api/rextora/strategies?includeTest=1`,
  );
  const strategyListAfterPromotionText = await strategyListAfterPromotionResponse.text();
  expect(strategyListAfterPromotionResponse.ok(), strategyListAfterPromotionText).toBe(true);
  const strategyIdsAfterPromotion = ((JSON.parse(strategyListAfterPromotionText) as {
    data?: Array<{ id: string }>;
  }).data ?? []).map((strategy) => strategy.id).sort();
  expect(strategyIdsAfterPromotion).toEqual(strategyIdsBeforePromotion);

  await page.goto(links!.resultsDeepLink!);
  const resultsWarning = page.getByTestId("results-demo-banner");
  await expect(resultsWarning).toBeVisible();
  await expect(resultsWarning).toContainText("데모 데이터");
  await expect(resultsWarning).toContainText("실전 시장 성과나 실전 주문이 아닙니다");

  await page.goto(links!.backtestDeepLink!);
  const backtestWarning = page.getByTestId("backtest-demo-banner");
  await expect(backtestWarning).toBeVisible();
  await expect(backtestWarning).toContainText("데모 데이터");
  await expect(backtestWarning).toContainText("예시 수치이며 실전 시장 성과가 아닙니다");

  await page.goto(links!.paperDeepLink!);
  const paperWarning = page.getByTestId("paper-demo-deep-link");
  await expect(paperWarning).toBeVisible();
  await expect(paperWarning).toContainText("데모 딥링크입니다");
  await expect(paperWarning).toContainText("세션은 자동 시작되지 않으며");
  await expect(paperWarning).toContainText("자동 시작 없음");

  const paperSessions = await page.request.get(`${origin}/api/rextora/paper/session`);
  const paperSessionsText = await paperSessions.text();
  expect(paperSessions.ok(), paperSessionsText).toBe(true);
  const paperState = JSON.parse(paperSessionsText) as {
    data?: { sessions?: Array<{ id?: string }>; active?: { id?: string } | null };
  };
  expect((paperState.data?.sessions ?? [])
    .map((session) => session.id)
    .filter((id): id is string => Boolean(id))
    .sort()).toEqual(paperSessionIdsBefore);
  expect(paperState.data?.active?.id ?? null).toBe(activePaperSessionIdBefore);

  const demoStrategyId = new URL(links!.paperDeepLink!, origin).searchParams.get("strategyId");
  expect(demoStrategyId).toBeTruthy();
  const demoPaperPrepare = await page.request.post(`${origin}/api/rextora/paper/session`, {
    data: { strategyId: demoStrategyId, action: "prepare" },
    headers: { Origin: origin },
  });
  const demoPaperPrepareText = await demoPaperPrepare.text();
  expect(demoPaperPrepare.status(), demoPaperPrepareText).toBe(404);

  const candidateAttempt = await page.request.post(`${origin}/api/rextora/strategies`, {
    data: { action: "mark_live_candidate", id: demoStrategyId },
    headers: { Origin: origin },
  });
  const candidateAttemptText = await candidateAttempt.text();
  expect(candidateAttempt.ok(), candidateAttemptText).toBe(false);

  const demoStrategyResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(demoStrategyId!)}`,
  );
  const demoStrategyText = await demoStrategyResponse.text();
  expect(demoStrategyResponse.ok(), demoStrategyText).toBe(true);
  const demoStrategyBody = JSON.parse(demoStrategyText) as {
    data?: { liveEligible?: boolean; liveActive?: boolean };
  };
  expect(demoStrategyBody.data).toMatchObject({ liveEligible: false, liveActive: false });
});
