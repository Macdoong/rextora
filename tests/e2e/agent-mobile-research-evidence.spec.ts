import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  createStrategySearchJobApi,
  markSearchJobCompleted,
  markSearchJobRunning,
} from "../../src/lib/rextora/strategySearch";
import { createWalkForwardProtocol } from "../../src/lib/rextora/strategySearch/walkForwardProtocol";
import { saveWalkForwardProtocol } from "../../src/lib/rextora/strategySearch/walkForwardProtocolStore";
import { initializeWalkForwardRun } from "../../src/lib/rextora/strategySearch/walkForwardRunStore";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

test("390px AI Desk keeps persisted research evidence readable and bounded", async ({ page }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  const searchRoot = path.join(dataRoot, "strategy-search");
  fs.mkdirSync(searchRoot, { recursive: true });

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const objective = "[모바일 테스트 전용] 증거와 검증 한계를 확인합니다.";
  const interval = 15 * 60 * 1_000;
  const at = (day: number, bar = 0) => Date.UTC(2026, 0, day) + bar * interval;
  const body = operatorFormToCreateBody(createDefaultOperatorFormState());
  body.symbols = ["BTCUSDT"];
  body.timeframe = "15m";
  body.evaluationWindows = [{
    id: "mobile-wf-training-one",
    label: "mobile walk-forward training",
    fromOpenTime: at(1),
    toOpenTime: at(7, 95),
    requiredForPass: true,
  }];
  body.dataRef = { source: "binance_historical", availableFrom: at(1), availableTo: at(16, 95) };
  body.heldOutValidationWindow = { fromOpenTime: at(8), toOpenTime: at(9, 95) };
  body.passPolicy = { ...body.passPolicy, thresholds: { ...body.passPolicy.thresholds, minTradeCount: 10 } };
  body.operatorPlan = {
    ...body.operatorPlan!,
    candidateBudget: 10,
    maxExperiments: 10,
    stageBatchSize: 10,
    maxRuntimeMs: 300_000,
  };
  const job = createStrategySearchJobApi(
    body,
    { rootDir: searchRoot, ownerUserId, researchObjectiveKo: objective },
  );
  const protocol = createWalkForwardProtocol({
    ownerUserId,
    sourceJobId: job.id,
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    rankingCompatibilityGroup: "safe_execution_price_v1",
    dataAvailable: { fromOpenTime: at(1), toOpenTime: at(16, 95) },
    createdAt: new Date().toISOString(),
    folds: [
      {
        id: "mobile-private-fold-one",
        training: { fromOpenTime: at(1), toOpenTime: at(7, 95) },
        test: { fromOpenTime: at(8), toOpenTime: at(9, 95) },
      },
      {
        id: "mobile-private-fold-two",
        training: { fromOpenTime: at(1), toOpenTime: at(9, 95) },
        test: { fromOpenTime: at(10), toOpenTime: at(11, 95) },
      },
    ],
    acceptance: { minimumTradesPerSymbolPerFold: 10, maximumDrawdown: -0.1 },
    executionBudget: { maxExperimentsPerFold: 10, maxRuntimeMsPerFold: 300_000 },
  });
  saveWalkForwardProtocol(protocol, { rootDir: searchRoot });
  initializeWalkForwardRun(job.id, ownerUserId, { rootDir: searchRoot });
  markSearchJobRunning(job.id, { rootDir: searchRoot });
  markSearchJobCompleted(job.id, { rootDir: searchRoot });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/dashboard?jobId=${encodeURIComponent(job.id)}`);
  await page.getByTestId("global-agent-fab").click();
  const drawer = page.getByTestId("global-agent-drawer");
  await expect(drawer).toBeVisible();
  const geometry = await drawer.boundingBox();
  expect(geometry).toBeTruthy();
  expect(geometry!.width).toBeGreaterThanOrEqual(389);
  expect(geometry!.width).toBeLessThanOrEqual(391);

  const input = drawer.getByTestId("agent-input-textarea");
  await input.fill("이 탐색 결과를 실제 근거와 한계에 따라 설명해줘");
  await input.press("Enter");
  const turn = drawer.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn.getByTestId("agent-conversational-answer")).toBeVisible({ timeout: 30_000 });
  await turn.getByTestId("agent-evidence-toggle").click();
  const evidence = turn.getByTestId("agent-evidence-section");
  await expect(evidence).toBeVisible();
  await expect(evidence).toContainText(objective);
  await expect(evidence).toContainText("실험 퍼널");
  await expect(evidence).toContainText("미사용 표본과 워크포워드 검증은 확인되지 않았습니다");
  const report = turn.getByTestId("agent-research-report-summary");
  const mobileReportWidth = await report.evaluate((element) => element.getBoundingClientRect().width);
  expect(mobileReportWidth).toBeGreaterThanOrEqual(340);
  const mobileSummaryColumns = await report.locator("dl").first().evaluate((element) =>
    getComputedStyle(element).gridTemplateColumns.split(" ").length,
  );
  expect(mobileSummaryColumns).toBe(1);
  await report.locator("summary").click();
  await expect(report).toContainText("순차 확장형 워크포워드");
  const conversation = drawer.getByTestId("agent-conversation-scroll");
  const composer = drawer.locator(".rextora-agent-composer");
  await expect(composer).toBeVisible();
  const drawerBounds = await drawer.boundingBox();
  const composerBeforeScroll = await composer.boundingBox();
  expect(drawerBounds && composerBeforeScroll).toBeTruthy();
  if (!drawerBounds || !composerBeforeScroll) throw new Error("mobile AI composer geometry is unavailable");
  expect(composerBeforeScroll.y).toBeGreaterThanOrEqual(drawerBounds.y);
  expect(composerBeforeScroll.y + composerBeforeScroll.height).toBeLessThanOrEqual(
    drawerBounds.y + drawerBounds.height + 1,
  );
  await conversation.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect.poll(() => conversation.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const composerAfterScroll = await composer.boundingBox();
  expect(composerAfterScroll).toBeTruthy();
  if (!composerAfterScroll) throw new Error("mobile AI composer left the viewport during conversation scrolling");
  expect(Math.abs(composerAfterScroll.y - composerBeforeScroll.y)).toBeLessThanOrEqual(1);
  await expect(composer.getByTestId("agent-input-textarea")).toBeVisible();
  const mobileReportTypography = await report.getByTestId("agent-research-report-body").evaluate((element) => {
    const smallEvidenceLabels = Array.from(
      element.querySelectorAll('[class*="text-[10px]"], [class*="text-[11px]"]'),
    );
    return {
      bodyFontPx: Number.parseFloat(getComputedStyle(element).fontSize),
      smallEvidenceLabelFontPx: smallEvidenceLabels.map((label) =>
        Number.parseFloat(getComputedStyle(label).fontSize),
      ),
    };
  });
  expect(mobileReportTypography.bodyFontPx).toBeGreaterThanOrEqual(14);
  expect(mobileReportTypography.smallEvidenceLabelFontPx.length).toBeGreaterThan(0);
  expect(Math.min(...mobileReportTypography.smallEvidenceLabelFontPx)).toBeGreaterThanOrEqual(12);
  const reviewPolicy = turn.getByTestId("agent-research-candidate-review-policy");
  await expect(reviewPolicy).toBeVisible();
  await expect(reviewPolicy).toContainText("사용자 검토 정책 · candidate-review-v1");
  await expect(reviewPolicy).toContainText("모든 필수 검증 근거를 충족한 사용자 검토 후보가 없습니다");
  await expect(reviewPolicy).toContainText("Live 승인 또는 거래 권한이 아닙니다");
  await expect(report).toContainText("학습 2026-01-01 00:00–2026-01-07 23:45 UTC");
  await expect(report).toContainText("검증 2026-01-08 00:00–2026-01-09 23:45 UTC");
  await expect(report).toContainText("전체 기간을 미사용 표본으로 보장하지 않습니다");
  await expect(evidence).not.toContainText(job.id);
  expect(await page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(390);

  await turn.getByTestId("agent-evidence-toggle").click();
  await expect(turn.getByTestId("agent-evidence-toggle")).toHaveAttribute("aria-expanded", "false");
  await expect(turn.getByTestId("agent-decision-surface")).toBeHidden();

  const sessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
  expect(sessionId).toBeTruthy();
  const persistedSessionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`,
  );
  expect(persistedSessionResponse.ok()).toBe(true);
  const persistedSession = await persistedSessionResponse.json() as {
    session?: {
      conversationTurns?: Array<{
        query?: string;
        response?: {
          facts?: Array<{ labelKo?: string; value?: string }>;
          researchReport?: {
            validation?: { statusKo?: string };
            recommendationDecision?: { kind?: string; candidateRank?: number | null };
          } | null;
        } | null;
      }>;
    };
  };
  const persistedResearchTurn = persistedSession.session?.conversationTurns?.find(
    (item) => item.query === "이 탐색 결과를 실제 근거와 한계에 따라 설명해줘",
  );
  expect(persistedResearchTurn?.response?.researchReport?.validation?.statusKo).toBe("근거 부족");
  expect(persistedResearchTurn?.response?.researchReport?.recommendationDecision).toEqual({
    kind: "NO_RECOMMENDATION",
    candidateRank: null,
  });
  expect(persistedResearchTurn?.response?.facts?.find((fact) => fact.labelKo === "추천 상태")?.value)
    .toContain("추천 없음");

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.reload();
  await page.getByTestId("global-agent-fab").click();
  const desktopDrawer = page.getByTestId("global-agent-drawer");
  const desktopRecoveredTurn = desktopDrawer.locator('[data-testid="agent-message-turn"]').last();
  await expect(desktopRecoveredTurn).toContainText(objective);
  await expect(desktopRecoveredTurn.getByTestId("agent-research-report-summary")).toBeVisible();
  const desktopReport = desktopRecoveredTurn.getByTestId("agent-research-report-summary");
  await expect(desktopReport).toContainText("추천 없음");
  const desktopReportLayout = await desktopReport.evaluate((element) => ({
    width: element.getBoundingClientRect().width,
    columns: getComputedStyle(element.querySelector("dl")!).gridTemplateColumns.split(" ").length,
  }));
  expect(desktopReportLayout.columns).toBe(desktopReportLayout.width >= 448 ? 2 : 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);

  for (const { width, surface } of [
    { width: 1024, surface: "tablet" },
    { width: 1179, surface: "tablet" },
    { width: 1180, surface: "desktop" },
    { width: 1280, surface: "desktop" },
  ]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(desktopDrawer).toHaveAttribute("data-agent-surface", surface);
    await expect(desktopDrawer).toBeVisible();
    await expect(page.getByTestId("global-agent-overlay")).toHaveAttribute(
      "aria-modal",
      surface === "desktop" ? "false" : "true",
    );
    await expect(desktopDrawer.getByTestId("agent-input-textarea")).toBeVisible();
    const responsiveBounds = await desktopDrawer.boundingBox();
    expect(responsiveBounds).toBeTruthy();
    expect(responsiveBounds!.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByTestId("global-agent-fab").click();
  const mobileRecoveredTurn = page.getByTestId("global-agent-drawer")
    .locator('[data-testid="agent-message-turn"]').last();
  await expect(mobileRecoveredTurn).toContainText(objective);
  const recoveredReport = mobileRecoveredTurn.getByTestId("agent-research-report-summary");
  await expect(recoveredReport).toContainText("추천 없음");
  await recoveredReport.locator("summary").click();
  await expect(recoveredReport).toContainText("전체 기간을 미사용 표본으로 보장하지 않습니다");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(desktopDrawer).toHaveAttribute("data-agent-surface", "tablet");
  const tabletBounds = await desktopDrawer.boundingBox();
  expect(tabletBounds).toBeTruthy();
  expect(tabletBounds!.width).toBeLessThanOrEqual(768);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(768);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByTestId("global-agent-fab").click();
  const finalMobileTurn = page.getByTestId("global-agent-drawer")
    .locator('[data-testid="agent-message-turn"]')
    .filter({ hasText: "이 탐색 결과를 실제 근거와 한계에 따라 설명해줘" });
  const finalMobileReport = finalMobileTurn.getByTestId("agent-research-report-summary");
  const openResults = finalMobileReport.getByTestId("agent-research-report-open-results");
  await expect(openResults).toHaveAttribute("href", `/results?jobId=${job.id}`);
  const resultsSummaryResponse = page.waitForResponse((response) =>
    response.url().endsWith(`/api/rextora/strategy-search/${encodeURIComponent(job.id)}/results-summary`),
  );
  await openResults.click();
  await expect(page).toHaveURL(new RegExp(`/results\\?jobId=${job.id}$`));
  await expect(page.getByTestId("results-workbench")).toBeVisible();
  const resultsSummary = await resultsSummaryResponse;
  expect(resultsSummary.ok()).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
