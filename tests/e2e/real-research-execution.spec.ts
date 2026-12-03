import fs from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";
import {
  formatCustomerFailureReasonKo,
  mapCustomerFailureReasonCodes,
} from "../../src/lib/rextora/strategySearch/activityTelemetry";
import { computeParamsHash } from "../../src/lib/rextora/strategy/strategyHash";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

function contrastAgainstResearchSurface(foreground: string): number {
  const linearChannel = (channel: number) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  const colorLuminance = (value: string) => {
    const oklch = value.match(/oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)/);
    if (oklch) {
      const lightness = Number(oklch[1]);
      const chroma = Number(oklch[2]);
      const hue = Number(oklch[3]) * Math.PI / 180;
      const a = chroma * Math.cos(hue);
      const b = chroma * Math.sin(hue);
      const lRoot = lightness + 0.3963377774 * a + 0.2158037573 * b;
      const mRoot = lightness - 0.1055613458 * a - 0.0638541728 * b;
      const sRoot = lightness - 0.0894841775 * a - 1.2914855480 * b;
      const l = lRoot ** 3;
      const m = mRoot ** 3;
      const s = sRoot ** 3;
      return 0.2126 * (4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s) +
        0.7152 * (-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s) +
        0.0722 * (-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s);
    }
    const rgb = value.match(/[\d.]+/g)?.slice(0, 3).map(Number) ?? [];
    const [r = 0, g = 0, blue = 0] = rgb.map((channel) => linearChannel(channel / 255));
    return 0.2126 * r + 0.7152 * g + 0.0722 * blue;
  };
  const fg = colorLuminance(foreground);
  // #1e293b is lighter than the report's nested slate-950 and drawer surfaces,
  // so it provides a conservative background for its small neutral labels.
  const bg = 0.021776624192530118;
  return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
}

test("bounded isolated multi-experiment Search persists evidence and reports matching counts", async ({ page }) => {
  test.setTimeout(120_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));

  const origin = "http://127.0.0.1:3100";
  const screenshotDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-ai-desk-evidence-"));
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const form = createDefaultOperatorFormState();
  const end = new Date();
  end.setUTCDate(end.getUTCDate() - 14);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 7);
  form.periodPreset = "custom";
  form.availableFromDate = start.toISOString().slice(0, 10);
  form.availableToDate = end.toISOString().slice(0, 10);
  form.depthProfile = "fast";
  form.qualificationProfile = "balanced";
  form.searchName = "[테스트 전용] 격리된 3회 실험 검색";
  form.candidateBudgetOverride = "3";
  form.maxExperimentsOverride = "3";
  form.maxRuntimeMinutesOverride = "1";
  form.stressEnabled = false;
  form.jitterEnabled = false;

  const create = await page.request.post(`${origin}/api/rextora/strategy-search`, {
    data: operatorFormToCreateBody(form),
    headers: { "Idempotency-Key": `e2e-real-research-${randomUUID()}` },
  });
  expect(create.status(), await create.text()).toBe(201);
  const createBody = (await create.json()) as {
    data?: { id?: string; status?: string; config?: { maxIterations?: number } };
  };
  const jobId = createBody.data?.id;
  expect(jobId).toBeTruthy();
  expect(createBody.data?.status).toBe("queued");
  expect(createBody.data?.config?.maxIterations).toBe(3);
  const persistedJobPath = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.json`);

  const startResponse = await page.request.post(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/start`,
  );
  expect(startResponse.ok(), await startResponse.text()).toBe(true);

  let finalJob: { status?: string; finishedAt?: string | null; failureMessage?: string | null; completionReason?: string | null } | null = null;
  await expect.poll(async () => {
    const response = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
    );
    if (!response.ok()) return `http-${response.status()}`;
    const body = (await response.json()) as { data?: typeof finalJob };
    finalJob = body.data ?? null;
    return finalJob?.status ?? "missing";
  }, { timeout: 90_000, intervals: [500, 1000, 2000] }).toMatch(/^(completed|failed)$/);

  expect(finalJob?.status, finalJob?.failureMessage ?? "search did not reach a terminal state").toBe("completed");
  expect(finalJob?.finishedAt).toBeTruthy();
  expect(finalJob?.completionReason).toBe("MAX_CANDIDATE_BUDGET");
  const persistedJob = JSON.parse(fs.readFileSync(persistedJobPath, "utf8")) as {
    id: string;
    ownerUserId: string | null;
    status: string;
    config: { symbols: string[]; timeframe: string; evaluationWindows: Array<{ id: string }> };
    checkpoint: { completedIterations: number };
  };
  expect(persistedJob).toMatchObject({
    id: jobId,
    ownerUserId,
    status: "completed",
    checkpoint: { completedIterations: 3 },
  });

  const trialsResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`,
  );
  expect(trialsResponse.ok()).toBe(true);
  const trialsBody = (await trialsResponse.json()) as {
    data?: { total?: number; trials?: Array<{
      iteration?: number;
      candidateId?: string;
      params?: Record<string, number | boolean | string | null>;
      paramsHash?: string;
    }> };
  };
  expect(trialsBody.data?.total).toBe(3);
  expect(trialsBody.data?.trials).toHaveLength(3);
  for (const [index, trial] of (trialsBody.data?.trials ?? []).entries()) {
    expect(trial.iteration).toBe(index);
    expect(trial.candidateId).toBeTruthy();
    expect(trial.params).toBeTruthy();
    expect(trial.paramsHash).toBe(computeParamsHash(trial.params!));
  }
  const persistedTrialDir = path.join(dataRoot, "strategy-search", "trials", jobId!);
  const persistedTrialFiles = fs.readdirSync(persistedTrialDir)
    .filter((name) => /^\d{8}\.json$/.test(name))
    .sort();
  expect(persistedTrialFiles).toHaveLength(3);
  const persistedTrials = persistedTrialFiles.map((name) =>
    JSON.parse(fs.readFileSync(path.join(persistedTrialDir, name), "utf8")) as {
      jobId: string;
      iteration: number;
      candidateId: string;
      params: Record<string, number | boolean | string | null>;
      paramsHash: string;
      passed: boolean;
      failureReasons?: Array<{ code?: string | null }>;
      customerFailureReasonCodes?: string[];
    },
  );
  for (const [index, trial] of persistedTrials.entries()) {
    expect(trial).toMatchObject({ jobId, iteration: index });
    expect(trial.candidateId).toBeTruthy();
    expect(trial.paramsHash).toBe(computeParamsHash(trial.params));
  }
  const expectedReasonCounts = new Map<string, number>();
  for (const trial of persistedTrials) {
    if (trial.passed) continue;
    const codes = mapCustomerFailureReasonCodes(
      [
        ...(trial.customerFailureReasonCodes ?? []).map((code) => ({ code })),
        ...(trial.failureReasons ?? []),
      ],
    );
    for (const code of codes) {
      expectedReasonCounts.set(code, (expectedReasonCounts.get(code) ?? 0) + 1);
    }
  }

  const evidenceDir = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.data-evidence`);
  const evidenceFiles = fs.readdirSync(evidenceDir).filter((name) => name.endsWith(".json"));
  expect(evidenceFiles.length).toBeGreaterThan(0);
  const evidenceAttempts = evidenceFiles.map((name) =>
    JSON.parse(fs.readFileSync(path.join(evidenceDir, name), "utf8")) as {
      status?: string;
      source?: "binance_historical" | "preloaded_fixture" | "custom_loader";
      jobId?: string;
      dataVersion?: string;
      windows?: Array<{
        symbol?: string;
        timeframe?: string;
        windowId?: string;
        requestedFromUtc?: string;
        requestedToUtc?: string;
        actualFirstCandleUtc?: string | null;
        actualLastCandleUtc?: string | null;
        candleCount?: number;
        candleSha256?: string;
      }>;
    },
  );
  const capturedInputAttempt = evidenceAttempts.find((attempt) =>
    attempt.status === "captured" &&
    attempt.windows?.some((window) =>
      (window.candleCount ?? 0) > 0 && /^[a-f0-9]{64}$/i.test(window.candleSha256 ?? ""),
    ),
  );
  expect(capturedInputAttempt).toBeTruthy();
  expect(capturedInputAttempt?.jobId).toBe(jobId);
  expect(capturedInputAttempt?.source).toBe("binance_historical");
  const capturedWindow = capturedInputAttempt?.windows?.find((window) =>
    (window.candleCount ?? 0) > 0 && /^[a-f0-9]{64}$/i.test(window.candleSha256 ?? ""),
  );
  expect(capturedWindow).toBeTruthy();
  expect(capturedWindow?.symbol).toBe(persistedJob.config.symbols[0]);
  expect(capturedWindow?.timeframe).toBe(persistedJob.config.timeframe);
  expect(persistedJob.config.evaluationWindows.some((window) => window.id === capturedWindow?.windowId)).toBe(true);

  const resultResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/results-summary`,
  );
  expect(resultResponse.ok()).toBe(true);
  const resultBody = (await resultResponse.json()) as {
    data?: { jobId?: string; status?: string; counts?: { evaluatedStrategies?: number } };
  };
  expect(resultBody.data?.jobId).toBe(jobId);
  expect(resultBody.data?.status).toBe("completed");
  expect(resultBody.data?.counts?.evaluatedStrategies).toBe(3);

  await page.goto(`/results?jobId=${encodeURIComponent(jobId!)}`);
  const sensitivityStage = page.getByTestId("stage-overfit");
  await expect(sensitivityStage).toContainText("민감도 통과");
  await expect(sensitivityStage).toContainText("0");

  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/dashboard?jobId=${encodeURIComponent(jobId!)}`);
  await page.getByTestId("global-agent-fab").click();
  const drawer = page.getByTestId("global-agent-drawer");
  const input = drawer.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  let agentResponsePayload: unknown = null;
  page.on("response", async (response) => {
    if (response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST") {
      try {
        agentResponsePayload = await response.json();
      } catch {
        agentResponsePayload = null;
      }
    }
  });
  await input.fill("이 탐색 결과의 실험 수와 검증 한계를 설명해줘");
  await drawer.getByTestId("agent-input-send").click();
  const turn = page.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn.getByTestId("agent-conversational-answer")).toBeVisible({ timeout: 30_000 });
  const desktopDrawer = page.getByTestId("global-agent-drawer");
  const desktopDrawerBounds = await desktopDrawer.boundingBox();
  expect(desktopDrawerBounds).toBeTruthy();
  expect(desktopDrawerBounds!.width).toBeGreaterThan(360);
  expect(desktopDrawerBounds!.height).toBeGreaterThan(700);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
  await turn.getByTestId("agent-evidence-toggle").click();
  const evidence = turn.getByTestId("agent-evidence-section");
  expect(JSON.stringify(agentResponsePayload)).toContain("평가 3개");
  await expect(evidence).toContainText("실험 퍼널");
  await expect(evidence).toContainText("평가 3개");
  await expect(evidence).toContainText("추천 상태");
  await expect(evidence).toContainText("추천 없음");
  await expect(evidence).toContainText("미사용 표본과 워크포워드 검증은 확인되지 않았습니다");
  await expect(evidence).not.toContainText(jobId!);
  const customerReport = (agentResponsePayload as { researchReport?: {
    experiments?: {
      persistedTrialCount?: number;
      evaluatedCount?: number;
      rejectedTrialCount?: number;
      rejectionReasons?: Array<{ labelKo: string; count: number }>;
    };
    dataEvidence?: {
      status?: string;
      sourceLabelKo?: string | null;
      windows?: Array<{
        symbol?: string;
        timeframe?: string;
        windowNumber?: number;
        requestedFromUtc?: string;
        requestedToUtc?: string;
        actualFirstCandleUtc?: string | null;
        actualLastCandleUtc?: string | null;
        candleCount?: number;
      }>;
    };
    candidates?: Array<Record<string, unknown>>;
  } } | null)?.researchReport;
  expect(customerReport?.experiments).toMatchObject({ persistedTrialCount: 3, evaluatedCount: 3, rejectedTrialCount: 3 });
  expect(customerReport?.experiments?.rejectionReasons).toEqual(
    [...expectedReasonCounts.entries()]
      .sort(([codeA, countA], [codeB, countB]) => countB - countA || codeA.localeCompare(codeB))
      .map(([code, count]) => ({
        labelKo: formatCustomerFailureReasonKo(code as Parameters<typeof formatCustomerFailureReasonKo>[0]),
        count,
      })),
  );
  expect(customerReport?.candidates).toHaveLength(0);
  expect(customerReport?.dataEvidence?.status).toBe("captured");
  expect(customerReport?.dataEvidence?.sourceLabelKo).toBe(
    capturedInputAttempt?.source === "binance_historical"
      ? "Binance 과거 데이터"
      : capturedInputAttempt?.source === "preloaded_fixture"
        ? "사전 적재 데이터"
        : "사용자 지정 데이터 로더",
  );
  const persistedInputWindow = capturedInputAttempt?.windows?.[0];
  expect(customerReport?.dataEvidence?.windows).toEqual([{
    symbol: persistedInputWindow?.symbol,
    timeframe: persistedInputWindow?.timeframe,
    windowNumber: 1,
    requestedFromUtc: persistedInputWindow?.requestedFromUtc,
    requestedToUtc: persistedInputWindow?.requestedToUtc,
    actualFirstCandleUtc: persistedInputWindow?.actualFirstCandleUtc,
    actualLastCandleUtc: persistedInputWindow?.actualLastCandleUtc,
    candleCount: persistedInputWindow?.candleCount,
  }]);
  expect(JSON.stringify(customerReport)).not.toContain(jobId!);
  expect(JSON.stringify(customerReport)).not.toMatch(/[a-f0-9]{64}/);
  expect(JSON.stringify(customerReport)).not.toContain("safe_execution_price_v1");

  const detailToggle = turn.getByText("상세 연구 보고서 보기");
  await detailToggle.click();
  const reportBody = turn.getByTestId("agent-research-report-body");
  await expect(reportBody).toContainText("저장 실험 기록 3개 · 평가 3개");
  await expect(reportBody).toContainText("상세 검토 후보가 없습니다.");
  await expect(reportBody).toContainText("추천할 후보가 없습니다.");
  await expect(reportBody).toContainText("입력 데이터 출처와 범위");
  await expect(reportBody).toContainText("전체 평가 입력의 저장 증거가 확인되었습니다.");
  await expect(reportBody).toContainText("Binance 과거 데이터");
  await expect(reportBody).not.toContainText("요청을 완료하지 못했습니다.");
  const compactReportText = await reportBody.locator('dt, [class*="text-[10px]"], [class*="text-[11px]"]').evaluateAll((elements) =>
    elements.map((element) => ({
      text: element.textContent?.trim() ?? "",
      color: getComputedStyle(element).color,
    })),
  );
  expect(compactReportText.length).toBeGreaterThan(0);
  expect(compactReportText.filter((item) => contrastAgainstResearchSurface(item.color) < 4.5)).toEqual([]);
  await page.screenshot({ path: path.join(screenshotDir, "desktop-real-research-report.png") });

  const clientSessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
  expect(clientSessionId).toBeTruthy();
  await expect.poll(async () => {
    const sessionResponse = await page.request.get(
      `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId!)}`,
    );
    if (!sessionResponse.ok()) return false;
    const sessionBody = await sessionResponse.json() as {
      session?: { conversationTurns?: Array<{ response?: { researchReport?: { experiments?: { evaluatedCount?: number } } | null } | null }> };
    };
    return sessionBody.session?.conversationTurns?.some(
      (savedTurn) => savedTurn.response?.researchReport?.experiments?.evaluatedCount === 3,
    ) ?? false;
  }, { timeout: 10_000, intervals: [200, 500, 1000] }).toBe(true);

  await page.reload();
  await page.getByTestId("global-agent-fab").click();
  const restoredTurn = page.locator('[data-testid="agent-message-turn"]').last();
  await expect(restoredTurn.getByTestId("agent-research-report-summary")).toBeVisible();
  await restoredTurn.getByText("상세 연구 보고서 보기").click();
  await expect(restoredTurn.getByTestId("agent-research-report-body")).toContainText("저장 실험 기록 3개 · 평가 3개");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByTestId("global-agent-fab").click();
  const mobileDrawer = page.getByTestId("global-agent-drawer");
  await expect(mobileDrawer.getByTestId("agent-model-selector"))
    .not.toContainText("모델 불러오는 중");
  const mobileDrawerBounds = await mobileDrawer.boundingBox();
  expect(mobileDrawerBounds).toBeTruthy();
  expect(mobileDrawerBounds!.width).toBeGreaterThanOrEqual(389);
  expect(mobileDrawerBounds!.width).toBeLessThanOrEqual(391);
  expect(mobileDrawerBounds!.height).toBeLessThanOrEqual(844);
  const mobileComposer = mobileDrawer.getByTestId("agent-input-textarea");
  await expect(mobileComposer).toBeVisible();
  await expect(mobileDrawer.getByTestId("agent-approval-center-empty")).toHaveCount(0);
  const mobileConversationBounds = await mobileDrawer.getByTestId("agent-conversation-scroll").boundingBox();
  expect(mobileConversationBounds).toBeTruthy();
  expect(mobileConversationBounds!.height).toBeGreaterThan(400);
  const mobileComposerBounds = await mobileComposer.boundingBox();
  expect(mobileComposerBounds).toBeTruthy();
  expect(mobileComposerBounds!.y + mobileComposerBounds!.height).toBeLessThanOrEqual(844);
  const mobileTurn = page.locator('[data-testid="agent-message-turn"]').last();
  await expect(mobileTurn.getByTestId("agent-research-report-summary")).toBeVisible();
  await mobileTurn.getByText("상세 연구 보고서 보기").click();
  await expect(mobileTurn.getByTestId("agent-research-report-body")).toContainText("저장 실험 기록 3개 · 평가 3개");
  await page.screenshot({ path: path.join(screenshotDir, "mobile-real-research-report.png") });
  const mobileDocumentWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(mobileDocumentWidth).toBeLessThanOrEqual(390);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/ai-desk");
  const researchHistory = page.getByTestId("agent-research-history");
  const savedJob = researchHistory.locator(`[data-testid="agent-research-history-item"][data-job-id="${jobId}"]`);
  await expect(savedJob).toBeVisible({ timeout: 10_000 });
  const reportRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes(`/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/research-report`)) {
      reportRequests.push(request.url());
    }
  });
  expect(reportRequests).toHaveLength(0);
  await savedJob.click();
  const historyReport = page.getByTestId("agent-research-job-report");
  await expect(historyReport.getByTestId("agent-research-report-summary")).toBeVisible({ timeout: 15_000 });
  const originalConversationLink = page.getByTestId("agent-research-history-open-conversation");
  await expect(page.getByTestId("agent-research-history-conversation-current")).toContainText("현재 열려 있습니다");
  await historyReport.getByText("상세 연구 보고서 보기").click();
  await expect(historyReport.getByTestId("agent-research-report-body")).toContainText("저장 실험 기록 3개 · 평가 3개");
  expect(reportRequests).toHaveLength(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(historyReport.getByTestId("agent-research-report-summary")).toBeVisible();
  await expect(historyReport.getByTestId("agent-research-report-body")).toContainText("저장 실험 기록 3개 · 평가 3개");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(reportRequests).toHaveLength(1);
  await expect(originalConversationLink).toHaveCount(0);
  const activeConversation = page.locator('[data-testid="agent-message-turn"]').last();
  await expect(activeConversation.getByTestId("agent-research-report-summary")).toBeVisible();
  await expect(activeConversation.getByTestId("agent-research-report-body")).toContainText("저장 실험 기록 3개 · 평가 3개");
  console.log(`AI Desk real-evidence screenshots: ${screenshotDir}`);
});
