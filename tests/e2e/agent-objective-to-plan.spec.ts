import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { getJobExecutionProfile } from "../../src/lib/rextora/strategySearch/jobExecutionProfile";
import { getSearchJob } from "../../src/lib/rextora/strategySearch/jobStore";
import { getSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { buildSearchPlanDraft } from "../../src/lib/rextora/agent/searchPlanDraft";
import { SEARCHABLE_PATTERN_SPACE_OPTIONS } from "../../components/rextora/strategySearch/formDefaults";
import { sanitizePrimaryUserText } from "../../src/lib/rextora/agent/v2/reasoning/userVisibleSanitizer";

async function readStrategySearchJobIds(page: Page, origin: string): Promise<string[]> {
  const response = await page.request.get(`${origin}/api/rextora/strategy-search`);
  expect(response.ok()).toBe(true);
  const body = await response.json() as { data?: Array<{ id?: string }> };
  expect(Array.isArray(body.data)).toBe(true);
  return (body.data ?? []).flatMap((job) => job.id ? [job.id] : []);
}

test("AI Desk turns an objective into an approval-gated Search and honors explicit limits", async ({ page }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const localApprovalMode = process.env.REXTORA_E2E_LOCAL_APPROVAL === "1";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const searchJobIdsBeforePlan = await readStrategySearchJobIds(page, origin);
  if (localApprovalMode) {
    const settingsResponse = await page.request.get(`${origin}/api/rextora/settings/ai-providers`);
    expect(settingsResponse.ok()).toBe(true);
    const settings = await settingsResponse.json() as {
      openai?: { configured?: boolean };
      gemini?: { configured?: boolean };
      runtime?: { provider?: string };
      toolPlanExecutionAvailable?: boolean;
    };
    expect(settings.openai?.configured).toBe(false);
    expect(settings.gemini?.configured).toBe(false);
    expect(settings.runtime?.provider).toBe("local");
    expect(settings.toolPlanExecutionAvailable).toBe(true);
  }

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const newConversation = workspace.getByTestId("agent-new-conversation");
  if (await newConversation.isEnabled()) {
    const previousSessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
    await newConversation.click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId")))
      .not.toBe(previousSessionId);
    await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  }

  const objective = "BTCUSDT 15분봉에서 최대 낙폭 12% 이하, 최소 거래 30회 이상, 최소 거래 40회 이상, 최소 수익률 -5% 이상인 후보를 한 개만 탐색하고 탐색을 60초 이내로 제한해 주세요. 수수료율 0.04%로 계산하고 슬리피지율 0.02%를 적용해 주세요.";
  await input.fill(objective);
  await workspace.getByTestId("agent-input-send").click();

  const turn = workspace.locator('[data-testid="agent-message-turn"]').last();
  const answer = turn.getByTestId("agent-conversational-answer");
  await expect(answer).toBeVisible({ timeout: 30_000 });
  await expect(turn.getByTestId("agent-provider-fallback-notice")).toContainText(
    "외부 모델이 작성한 응답이 아닌 로컬 처리 결과",
  );
  await expect(turn.getByTestId("agent-provider-fallback-notice")).toContainText(
    "실제 연구 실행이나 검증된 성과를 뜻하지 않습니다",
  );
  await expect(answer).toContainText("비트코인 15분봉");
  await expect(answer).toContainText("최대 낙폭 12%");
  await expect(answer).toContainText("최소 거래 40회");
  await expect(answer).toContainText("최소 수익률 -5%");
  await expect(turn).toContainText("수수료율 0.04%");
  await expect(turn).toContainText("슬리피지율 0.02%");
  await expect(turn).toContainText("후보 최대 1개");
  await expect(turn).toContainText("최대 1회 실험");
  await expect(turn).toContainText("최대 1분");
  await expect(turn).not.toContainText("maxMdd");
  await expect(turn).not.toContainText("minTradeCount");
  await expect(turn.getByTestId("agent-approval-requirement")).toBeVisible();
  await expect(turn.getByTestId("agent-research-hypotheses")).toBeVisible();
  await expect(turn.getByTestId("agent-research-hypotheses")).toContainText("검증 전 전략 가설");
  await expect(turn.getByTestId("agent-research-hypothesis-origin")).toHaveAttribute("data-origin", "local");
  await expect(turn.getByTestId("agent-research-hypothesis-origin")).toContainText("외부 AI 모델이 생성한 내용이 아닙니다");
  await expect(turn.getByTestId("agent-research-hypotheses")).not.toContainText("AI 연구 가설 미생성");
  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  const approvalFields = approval.getByTestId("agent-approval-plan-fields");
  await expect(approvalFields).toContainText("통과 기준");
  await expect(approvalFields).toContainText("최소 거래 40회");
  await expect(approvalFields).toContainText("최소 총수익 -5%");
  await expect(approvalFields).toContainText("최대 낙폭 12%");
  await expect(approvalFields).toContainText("검증 범위 한계");
  await expect(approvalFields).toContainText("탐색 계산 비용");
  await expect(approvalFields).toContainText("별도 가격 미산정");
  await expect(approvalFields).toContainText("0원으로 간주하지 마세요");
  await expect(approvalFields).toContainText("실제 활성 월 12개월 이상");
  await expect(approvalFields).toContainText("이번 탐색을 예비 조사로 진행하세요");

  expect(await readStrategySearchJobIds(page, origin)).toEqual(searchJobIdsBeforePlan);
  await expect(turn.getByTestId("agent-execution-result")).toHaveCount(0);

  if (localApprovalMode) {
    const approve = approval.getByTestId("agent-approval-approve");
    await expect(approve).toBeEnabled();
    const executionResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
    );
    await approve.click();
    const executionResponse = await executionResponsePromise;
    expect(executionResponse.ok()).toBe(true);
    const execution = await executionResponse.json() as {
      executionResult?: { jobId?: string | null; executionStatus?: string };
    };
    const jobId = execution.executionResult?.jobId;
    expect(jobId).toBeTruthy();
    const executionProfile = getJobExecutionProfile(jobId!, {
      rootDir: path.join(dataRoot, "strategy-search"),
    });
    expect(executionProfile?.passPolicy.thresholds).toMatchObject({
      maxMdd: -0.12,
      minTradeCount: 40,
      minTotalReturn: -0.05,
    });
    expect(executionProfile?.baseCostConfig).toMatchObject({
      feeRate: 0.0004,
      slippageRate: 0.0002,
    });
    const persistedPlan = getSearchPlan(jobId!, { rootDir: path.join(dataRoot, "strategy-search") });
    expect(persistedPlan?.researchObjectiveKo).toBe(objective);
    expect(persistedPlan?.settingSourceSnapshot).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "symbol", value: "BTCUSDT", source: "evidence" }),
      expect.objectContaining({ key: "timeframe", value: "15m", source: "evidence" }),
    ]));
    expect(persistedPlan?.researchHypotheses?.length).toBeGreaterThan(0);
    expect(persistedPlan?.researchHypotheses?.length).toBeLessThanOrEqual(3);
    expect(persistedPlan?.researchHypotheses?.every((hypothesis) =>
      persistedPlan.spaces.some((space) => space.id === hypothesis.patternSpaceId),
    )).toBe(true);
    if (localApprovalMode) {
      expect(persistedPlan?.researchHypotheses?.map((hypothesis) => hypothesis.patternSpaceId))
        .toEqual(persistedPlan?.spaces.map((space) => space.id));
      expect(persistedPlan?.researchHypotheses?.every((hypothesis) => hypothesis.origin === "local_fallback"))
        .toBe(true);
    }
    await expect(turn.getByTestId("agent-execution-result")).toBeVisible({ timeout: 30_000 });

    await expect.poll(async () => {
      const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
      if (!response.ok()) return `http-${response.status()}`;
      const body = await response.json() as {
        data?: { status?: string; initialCandidateBudget?: number };
      };
      expect(body.data?.initialCandidateBudget).toBe(1);
      return body.data?.status ?? "missing";
    }, { timeout: 90_000, intervals: [500, 1000, 2000] }).toBe("completed");

    const completedPlan = getSearchPlan(jobId!, { rootDir: path.join(dataRoot, "strategy-search") });
    expect(completedPlan?.researchObjectiveKo).toBe(objective);

    const trialsResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/trials`);
    expect(trialsResponse.ok()).toBe(true);
    const trials = await trialsResponse.json() as {
      data?: {
        total?: number;
        trials?: Array<{
          iteration?: number;
          searchSpaceId?: string;
          paramsHash?: string;
          passed?: boolean;
          windowResults?: Array<Record<string, unknown>>;
          jitterResults?: Array<{ passed?: boolean }>;
        }>;
      };
    };
    expect(trials.data?.total).toBe(1);
    expect(trials.data?.trials).toHaveLength(1);
    const persistedTrial = trials.data!.trials![0]!;
    expect(persistedTrial.paramsHash).toMatch(/^[a-f0-9]{12,64}$/i);
    const trialDir = path.join(dataRoot, "strategy-search", "trials", jobId!);
    const trialFiles = fs.readdirSync(trialDir).filter((name) => /^\d{8}\.json$/.test(name));
    expect(trialFiles).toHaveLength(1);
    const persistedTrialRecord = JSON.parse(
      fs.readFileSync(path.join(trialDir, trialFiles[0]!), "utf8"),
    ) as {
      iteration?: number;
      searchSpaceId?: string;
      paramsHash?: string;
      passed?: boolean;
      windowResults?: Array<Record<string, unknown>>;
    };
    expect(persistedTrialRecord.paramsHash).toBe(persistedTrial.paramsHash);
    expect(persistedTrialRecord.passed).toBe(persistedTrial.passed);
    expect(persistedTrialRecord.searchSpaceId).toBe(persistedPlan?.spaces[0]?.id);
    const evaluatedTrialWasRejected = persistedTrialRecord.passed === false &&
      (persistedTrialRecord.windowResults?.length ?? 0) > 0;

    const evidencePath = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.data-evidence`);
    const evidenceFiles = fs.readdirSync(evidencePath).filter((name) => name.endsWith(".json"));
    expect(evidenceFiles).toHaveLength(1);
    const evidence = JSON.parse(fs.readFileSync(path.join(evidencePath, evidenceFiles[0]!), "utf8")) as {
      status?: string;
      source?: string;
      windows?: Array<{ candleCount?: number; candleSha256?: string }>;
    };
    expect(evidence.status).toBe("captured");
    expect(evidence.source).toBe("binance_historical");
    expect(evidence.windows?.[0]?.candleCount).toBeGreaterThan(0);
    expect(evidence.windows?.[0]?.candleSha256).toMatch(/^[a-f0-9]{64}$/);

    const summaryResponse = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/results-summary`,
    );
    expect(summaryResponse.ok()).toBe(true);
    const summaryBody = await summaryResponse.json() as {
      data?: {
        counts?: { evaluatedStrategies?: number; recommendationEligibleStrategies?: number };
        top10?: Array<{
          displayAlias?: string;
          symbol?: string;
          timeframe?: string;
          netReturn?: number | null;
          maxDrawdown?: number | null;
          tradeCount?: number | null;
          winRate?: number | null;
          profitFactor?: number | null;
          totalCost?: number | null;
          finalRecommendable?: boolean;
        }>;
      };
    };
    expect(summaryBody.data?.counts?.evaluatedStrategies).toBe(1);
    expect(summaryBody.data?.top10?.length ?? 0).toBeLessThanOrEqual(1);
    const persistedCandidate = summaryBody.data?.top10?.[0] ?? null;
    if (persistedTrial.passed === false) {
      expect(persistedCandidate).toBeNull();
      expect(summaryBody.data?.counts?.recommendationEligibleStrategies).toBe(0);
    }

    const reportQuestion = "방금 완료된 탐색 결과와 검증 상태를 요약하고 추천 여부를 알려줘.";
    await input.fill(reportQuestion);
    const reportResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === reportQuestion,
    );
    await workspace.getByTestId("agent-input-send").click();
    const reportResponse = await reportResponsePromise;
    const reportText = await reportResponse.text();
    expect(reportResponse.ok(), reportText).toBe(true);
    const reportBody = JSON.parse(reportText) as {
      conversationRoute?: { mode?: string; requestedReadTools?: string[]; requestedWriteTools?: string[] };
      scope?: { jobId?: string | null; route?: string | null };
      facts?: Array<{ labelKo?: string; value?: string }>;
      researchReport?: {
        objectiveKo?: string | null;
        settingProvenance?: {
          status?: "partial" | "unavailable" | "mismatch";
          settingSources?: Array<{ key?: string; origin?: string; status?: string }>;
        };
        experiments?: { persistedTrialCount?: number; evaluatedCount?: number };
        researchHypotheses?: Array<{
          patternSpaceLabelKo?: string;
          origin?: "provider_model" | "local_fallback";
          searchEvaluatedCount?: number;
          searchSpaceStatusKo?: string;
          searchSpaceEvidence?: {
            coverage?: string;
            evaluatedTrialCount?: number | null;
            gatePassedTrialCount?: number | null;
          };
          outcomeEvaluation?: {
            status?: "prediction_met" | "prediction_not_met" | "inconclusive";
            evaluatedTrialCount?: number | null;
            gatePassedTrialCount?: number | null;
            rule?: string;
          };
          status?: "untested";
        }>;
        candidates?: Array<{
          name?: string;
          symbol?: string;
          timeframe?: string;
          statusKo?: string;
          metrics?: {
            totalReturn?: number | null;
            mdd?: number | null;
            tradeCount?: number | null;
            winRate?: number | null;
            profitFactor?: number | null;
            totalCost?: number | null;
          };
        }>;
        rejectedTrials?: Array<{
          attempt?: number;
          name?: string;
          searchSpaceLabelKo?: string | null;
          symbols?: string[];
          timeframe?: string;
          statusKo?: string;
          rejectionReasonsKo?: string[];
          searchChecks?: { costStress?: string; parameterSensitivity?: string };
        }>;
        validation?: {
          statusKo?: string;
          checks?: Array<{ labelKo?: string; statusKo?: string }>;
        };
        costAssumptions?: {
          feeRate?: number;
          slippageRate?: number;
          fundingRate?: number;
          fundingApplied?: boolean;
          spreadRate?: number;
          spreadApplied?: boolean;
        } | null;
      } | null;
    };
    expect(reportBody.conversationRoute).toMatchObject({
      mode: "READ_AND_ANSWER",
      requestedReadTools: ["research.summary"],
      requestedWriteTools: [],
    });
    expect(reportBody.scope?.jobId).toBe(jobId);
    expect(reportBody.researchReport?.objectiveKo).toBe(objective);
    expect(reportBody.researchReport?.settingProvenance?.status).toBe("partial");
    expect(reportBody.researchReport?.settingProvenance?.settingSources).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "symbol", origin: "user_requirement", status: "applied" }),
      expect.objectContaining({ key: "timeframe", origin: "user_requirement", status: "applied" }),
    ]));
    expect(reportBody.researchReport?.experiments?.persistedTrialCount).toBe(1);
    expect(reportBody.researchReport?.experiments?.evaluatedCount).toBe(1);
    expect(reportBody.researchReport?.researchHypotheses).toHaveLength(persistedPlan?.researchHypotheses?.length ?? 0);
    expect(reportBody.researchReport?.researchHypotheses?.every((hypothesis) =>
      hypothesis.origin === "local_fallback",
    )).toBe(true);
    expect(reportBody.researchReport?.researchHypotheses?.every((hypothesis) =>
      hypothesis.status === "untested" &&
      typeof hypothesis.searchEvaluatedCount === "number" &&
      hypothesis.searchEvaluatedCount >= 0 &&
      hypothesis.searchSpaceEvidence?.coverage === "complete" &&
      typeof hypothesis.searchSpaceEvidence.evaluatedTrialCount === "number" &&
      typeof hypothesis.searchSpaceEvidence.gatePassedTrialCount === "number",
    )).toBe(true);
    for (const hypothesis of reportBody.researchReport?.researchHypotheses ?? []) {
      const familyId = SEARCHABLE_PATTERN_SPACE_OPTIONS.find(
        (space) => space.labelKo === hypothesis.patternSpaceLabelKo,
      )?.id;
      expect(familyId).toBeTruthy();
      const familyTrials = persistedTrialRecord.searchSpaceId === familyId
        ? [persistedTrialRecord]
        : [];
      expect(hypothesis.searchSpaceEvidence?.evaluatedTrialCount).toBe(familyTrials.length);
      expect(hypothesis.searchSpaceEvidence?.gatePassedTrialCount).toBe(
        familyTrials.filter((trial) => trial.passed).length,
      );
    }
    const executedFamilyLabel = SEARCHABLE_PATTERN_SPACE_OPTIONS.find(
      (space) => space.id === persistedTrialRecord.searchSpaceId,
    )?.labelKo;
    expect(executedFamilyLabel).toBeTruthy();
    const executedHypothesis = reportBody.researchReport?.researchHypotheses?.find(
      (hypothesis) => hypothesis.patternSpaceLabelKo === executedFamilyLabel,
    );
    expect(executedHypothesis).toBeTruthy();
    if (executedHypothesis) {
      expect(executedHypothesis.searchSpaceEvidence).toEqual({
        coverage: "complete",
        evaluatedTrialCount: 1,
        gatePassedTrialCount: persistedTrialRecord.passed ? 1 : 0,
      });
    }
    const executedPlanSpace = completedPlan?.spaces.find(
      (space) => space.id === persistedTrialRecord.searchSpaceId,
    );
    const expectedHypothesisOutcome = persistedTrialRecord.passed
      ? "prediction_met"
      : executedPlanSpace?.status === "completed" &&
          Number.isSafeInteger(executedPlanSpace.budgetAllocated) &&
          (executedPlanSpace.budgetAllocated ?? 0) > 0 &&
          new Set([persistedTrialRecord.paramsHash]).size >= executedPlanSpace.budgetAllocated!
        ? "prediction_not_met"
        : "inconclusive";
    expect(executedHypothesis!.outcomeEvaluation).toMatchObject({
      status: expectedHypothesisOutcome,
      evaluatedTrialCount: 1,
      gatePassedTrialCount: persistedTrialRecord.passed ? 1 : 0,
    });
    expect(executedHypothesis!.outcomeEvaluation).not.toHaveProperty("rule");
    expect(reportBody.researchReport?.costAssumptions).toMatchObject({
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0.0001,
      fundingApplied: false,
      spreadRate: 0.0001,
      spreadApplied: true,
    });
    expect(reportBody.researchReport?.validation?.statusKo).toBe("근거 부족");
    expect(reportBody.researchReport?.validation?.checks).toContainEqual({
      labelKo: "워크포워드",
      statusKo: "근거 확인 안 됨",
    });
    if (persistedCandidate) {
      expect(reportBody.researchReport?.candidates).toEqual([expect.objectContaining({
        name: persistedCandidate.displayAlias,
        symbol: persistedCandidate.symbol,
        timeframe: persistedCandidate.timeframe,
        statusKo: persistedCandidate.finalRecommendable
          ? "탐색 내부 게이트 통과 · 독립 검증 전"
          : "검토 필요",
        metrics: {
          totalReturn: persistedCandidate.netReturn,
          mdd: persistedCandidate.maxDrawdown,
          tradeCount: persistedCandidate.tradeCount,
          winRate: persistedCandidate.winRate ?? null,
          profitFactor: persistedCandidate.profitFactor,
          totalCost: persistedCandidate.totalCost,
        },
      })]);
    } else {
      expect(reportBody.researchReport?.candidates).toEqual([]);
    }
    if (evaluatedTrialWasRejected) {
      expect(reportBody.researchReport?.rejectedTrials).toEqual([expect.objectContaining({
        attempt: (persistedTrial.iteration ?? 0) + 1,
        statusKo: "탐색 내부 기준 미통과",
        searchSpaceLabelKo: executedFamilyLabel,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        rejectionReasonsKo: expect.arrayContaining([expect.any(String)]),
      })]);
      expect(JSON.stringify(reportBody.researchReport?.rejectedTrials)).not.toContain(persistedTrial.paramsHash);
      expect(JSON.stringify(reportBody.researchReport?.rejectedTrials)).not.toContain("candidateId");
    }
    expect(reportBody.facts?.find((fact) => fact.labelKo === "추천 상태")?.value)
      .toMatch(/^추천 없음 —/);
    const reportTurn = workspace.locator('[data-testid="agent-message-turn"]').last();
    await expect(reportTurn).toContainText("수수료 0.04%");
    await expect(reportTurn).toContainText("슬리피지 0.02%");
    await reportTurn.getByText("상세 연구 보고서 보기").click();
    const hypothesisEvidence = reportTurn.getByTestId("agent-research-report-hypothesis-links");
    await expect(hypothesisEvidence).toContainText("저장 실험 직접 귀속");
    await expect(hypothesisEvidence).toContainText("자연어 가설과 인과 설명은 미검증 상태입니다");
    await expect(hypothesisEvidence).toContainText(
      expectedHypothesisOutcome === "prediction_met"
        ? "탐색 내부 예측 기준 · 충족"
        : expectedHypothesisOutcome === "prediction_not_met"
          ? "탐색 내부 예측 기준 · 미충족"
          : "탐색 내부 예측 기준 · 판정 불가",
    );
    if (evaluatedTrialWasRejected) {
      await expect(reportTurn.getByTestId("agent-research-rejected-trials")).toContainText(
        sanitizePrimaryUserText(executedFamilyLabel!),
      );
    }

    await expect.poll(async () => {
      const sessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
      if (!sessionId) return false;
      const sessionResponse = await page.request.get(
        `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId)}`,
      );
      if (!sessionResponse.ok()) return false;
      const sessionBody = await sessionResponse.json() as {
        session?: { conversationTurns?: Array<{ query?: string; response?: { researchReport?: { objectiveKo?: string | null; validation?: { statusKo?: string }; rejectedTrials?: Array<{ statusKo?: string; rejectionReasonsKo?: string[] }> } | null; scope?: { jobId?: string | null } | null } | null }> };
      };
      const savedTurn = sessionBody.session?.conversationTurns?.find(
        (savedTurn) => savedTurn.query === reportQuestion &&
          savedTurn.response?.scope?.jobId === jobId,
      );
      if (!savedTurn) return JSON.stringify({ savedTurn: false });
      const report = savedTurn.response?.researchReport;
      const reportHasRejection = !evaluatedTrialWasRejected || Boolean(
        report?.rejectedTrials?.length === 1 &&
        (report.rejectedTrials[0]?.rejectionReasonsKo?.length ?? 0) > 0,
      );
      return report?.objectiveKo === objective &&
        report.validation?.statusKo === "근거 부족" && reportHasRejection
        ? true
        : JSON.stringify({
            reportValidation: report?.validation?.statusKo ?? null,
            rejectedTrialCount: report?.rejectedTrials?.length ?? null,
            persistedTrialPassed: persistedTrial.passed,
            persistedWindowCount: persistedTrial.windowResults?.length ?? 0,
          });
    }, { timeout: 10_000, intervals: [200, 500, 1000] }).toBe(true);

    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.reload();
    const desktopRecoveredWorkspace = page.getByTestId("dashboard-agent-workspace");
    await expect(desktopRecoveredWorkspace).toHaveAttribute("data-agent-session-hydrated", "true");
    const sessionIdAfterReload = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
    expect(sessionIdAfterReload).toBeTruthy();
    const recoveredSessionResponse = await page.request.get(
      `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionIdAfterReload!)}`,
    );
    expect(recoveredSessionResponse.ok()).toBe(true);
    const recoveredSessionBody = await recoveredSessionResponse.json() as {
      session?: { conversationTurns?: Array<{ query?: string; response?: { scope?: { jobId?: string | null } | null; researchReport?: {
        objectiveKo?: string | null;
        validation?: { statusKo?: string };
        rejectedTrials?: Array<{ statusKo?: string; rejectionReasonsKo?: string[] }>;
        researchHypotheses?: Array<{
          patternSpaceLabelKo?: string;
          origin?: "provider_model" | "local_fallback";
          searchEvaluatedCount?: number;
          searchSpaceEvidence?: {
            coverage?: string;
            evaluatedTrialCount?: number | null;
            gatePassedTrialCount?: number | null;
          };
          outcomeEvaluation?: {
            status?: "prediction_met" | "prediction_not_met" | "inconclusive";
            evaluatedTrialCount?: number | null;
            gatePassedTrialCount?: number | null;
          };
        }>;
      } | null } | null }> };
    };
    const recoveredJobResponse = await page.request.get(
      `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`,
    );
    expect(recoveredJobResponse.ok()).toBe(true);
    const recoveredJobBody = await recoveredJobResponse.json() as {
      data?: { recentActivityEvents?: Array<{ type?: string; at?: string }> };
    };
    const persistedActivityEvents = recoveredJobBody.data?.recentActivityEvents ?? [];
    expect(persistedActivityEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "candidate_evaluated", at: expect.any(String) }),
    ]));
    expect(JSON.stringify(persistedActivityEvents)).not.toMatch(/paramsHash|strategyHash|candidateId|ownerUserId/);
    const recoveredReport = recoveredSessionBody.session?.conversationTurns?.find(
      (savedTurn) => savedTurn.query === reportQuestion,
    );
    expect(recoveredReport?.response?.scope?.jobId).toBe(jobId);
    expect(recoveredReport?.response?.researchReport?.objectiveKo).toBe(objective);
    expect(recoveredReport?.response?.researchReport?.validation?.statusKo).toBe("근거 부족");
    const projectHypothesisLineage = (hypotheses: typeof reportBody.researchReport.researchHypotheses) =>
      (hypotheses ?? []).map((hypothesis) => ({
        patternSpaceLabelKo: hypothesis.patternSpaceLabelKo,
        origin: hypothesis.origin,
        searchEvaluatedCount: hypothesis.searchEvaluatedCount,
        searchSpaceEvidence: hypothesis.searchSpaceEvidence,
        outcomeEvaluation: hypothesis.outcomeEvaluation,
      }));
    expect(projectHypothesisLineage(recoveredReport?.response?.researchReport?.researchHypotheses))
      .toEqual(projectHypothesisLineage(reportBody.researchReport?.researchHypotheses));
    expect(recoveredReport?.response?.researchReport?.researchHypotheses?.every((hypothesis) =>
      hypothesis.origin === "local_fallback" &&
      hypothesis.searchSpaceEvidence?.coverage === "complete" &&
      typeof hypothesis.searchSpaceEvidence.evaluatedTrialCount === "number" &&
      typeof hypothesis.searchSpaceEvidence.gatePassedTrialCount === "number" &&
      typeof hypothesis.outcomeEvaluation?.status === "string",
    )).toBe(true);
    if (evaluatedTrialWasRejected) {
      expect(recoveredReport?.response?.researchReport?.rejectedTrials).toEqual([
        expect.objectContaining({
          statusKo: "탐색 내부 기준 미통과",
          rejectionReasonsKo: expect.arrayContaining([expect.any(String)]),
        }),
      ]);
    }
    const desktopRecoveredReportTurn = desktopRecoveredWorkspace
      .locator('[data-testid="agent-message-turn"]').last();
    await expect(desktopRecoveredWorkspace.getByTestId("agent-details-toggle"))
      .toHaveAttribute("aria-expanded", "true");
    const recoveredActivity = desktopRecoveredWorkspace.getByTestId("agent-search-activity");
    await expect(recoveredActivity).toBeVisible();
    await expect(recoveredActivity.getByTestId("agent-search-activity-events"))
      .toContainText("후보 전략 1번째 평가 완료");
    await expect(desktopRecoveredReportTurn).toContainText("근거 부족");
    await expect(desktopRecoveredReportTurn).toContainText("수수료 0.04%");
    if (evaluatedTrialWasRejected) {
      await desktopRecoveredReportTurn.getByTestId("agent-research-report-details").locator("summary").click();
      await expect(desktopRecoveredReportTurn.getByTestId("agent-research-rejected-trials")).toContainText(
        "파라미터 민감도 기준 미통과",
      );
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    const mobileRecoveredWorkspace = page.getByTestId("dashboard-agent-workspace");
    await expect(mobileRecoveredWorkspace).toHaveAttribute("data-agent-session-hydrated", "true");
    const mobileRecoveredReportTurn = mobileRecoveredWorkspace
      .locator('[data-testid="agent-message-turn"]').last();
    await expect(mobileRecoveredReportTurn).toContainText("근거 부족");
    await expect(mobileRecoveredReportTurn).toContainText("추천 없음");
    await mobileRecoveredReportTurn.getByTestId("agent-evidence-toggle").click();
    await expect(mobileRecoveredReportTurn.getByTestId("agent-evidence-section"))
      .toContainText("실험 퍼널");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }
});

test("AI Desk blocks named unsupported strategy families instead of substituting default Search spaces", async ({ page }) => {
  test.setTimeout(45_000);
  expect(process.env.REXTORA_E2E_LOCAL_APPROVAL).toBe("1");
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const jobsBefore = await readStrategySearchJobIds(page, origin);

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const unsupportedFamilies = [
    "mean reversion",
    "평균회귀",
    "pairs trading",
    "페어 트레이딩",
    "statistical arbitrage",
    "통계적 차익거래",
    "market making",
    "마켓 메이킹",
    "grid trading",
    "그리드 트레이딩",
    "momentum trading",
    "모멘텀 매매",
  ];
  for (const family of unsupportedFamilies) {
    const objective = `BTCUSDT 15분봉 ${family} 전략을 검증해 주세요.`;
    const responsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === objective,
    );
    await workspace.getByTestId("agent-input-textarea").fill(objective);
    await workspace.getByTestId("agent-input-send").click();
    const response = await responsePromise;
    expect(response.ok(), await response.text()).toBe(true);
    const body = await response.json() as {
      safetyBlocked?: boolean;
      executionResult?: { jobId?: string | null };
      conversationRoute?: { mode?: string; requestedWriteTools?: string[]; requiresApproval?: boolean };
      proposedAction?: unknown;
    };

    expect(body.safetyBlocked).toBe(true);
    expect(body.executionResult?.jobId ?? null).toBeNull();
    expect(body.conversationRoute).toMatchObject({
      mode: "READ_AND_ANSWER",
      requestedWriteTools: [],
      requiresApproval: false,
    });
    expect(body.proposedAction ?? null).toBeNull();
    const turn = workspace.locator('[data-testid="agent-message-turn"]').last();
    await expect(turn).toContainText("지원하지 않는 전략 유형");
    await expect(workspace.getByTestId("agent-approval-center")).toHaveCount(0);
  }
  expect(await readStrategySearchJobIds(page, origin)).toEqual(jobsBefore);
});

test("AI Desk maps a Korean support/resistance alias to its canonical family before approval", async ({ page }) => {
  expect(process.env.REXTORA_E2E_LOCAL_APPROVAL).toBe("1");
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const jobsBefore = await readStrategySearchJobIds(page, origin);

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const objective = "BTCUSDT 15분봉에서 지지와 저항 반등 전략을 후보 한 개, 실험 한 번, 60초 이내로 검토할 계획을 준비해 주세요. 승인 전에는 실행하지 마세요.";
  const input = workspace.getByTestId("agent-input-textarea");
  await input.fill(objective);
  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === objective,
  );
  await workspace.getByTestId("agent-input-send").click();
  const response = await responsePromise;
  const responseText = await response.text();
  expect(response.ok(), responseText).toBe(true);
  const body = JSON.parse(responseText) as {
    plan?: {
      validationOk?: boolean;
      proposedAction?: { actionType?: string };
      typedCommand?: { parameters?: { createBody?: {
        operatorPlan?: { selectedSpaceIds?: string[]; candidateBudget?: number; maxRuntimeMs?: number };
      } } };
    } | null;
    executionResult?: unknown;
  };
  expect(body.plan?.validationOk, responseText).toBe(true);
  expect(body.plan?.proposedAction?.actionType).toBe("prepare_search_plan");
  expect(body.plan?.typedCommand?.parameters?.createBody?.operatorPlan).toMatchObject({
    selectedSpaceIds: ["support_resistance"],
    candidateBudget: 1,
    maxRuntimeMs: 60_000,
  });
  expect(body.executionResult).toBeUndefined();
  await expect(workspace.getByTestId("agent-approval-center")).toBeVisible();
  expect(await readStrategySearchJobIds(page, origin)).toEqual(jobsBefore);
});

test("AI Desk resolves an explicit 12-month objective before approval without starting Search", async ({ page }) => {
  test.setTimeout(45_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const searchJobIdsBeforePlan = await readStrategySearchJobIds(page, origin);

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await input.fill("BTCUSDT 15분봉에서 최근 12개월 데이터를 사용한 탐색 계획을 준비해 주세요. 실행은 아직 하지 마세요.");
  await workspace.getByTestId("agent-input-send").click();

  const turn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn.getByTestId("agent-conversational-answer")).toBeVisible({ timeout: 30_000 });
  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  const fields = approval.getByTestId("agent-approval-plan-fields");
  await expect(fields).toContainText("분석 기간");
  const renderedFields = await fields.innerText();
  expect(renderedFields).toMatch(/20\d\d-\d\d-\d\d\s*~\s*20\d\d-\d\d-\d\d/);
  expect(await readStrategySearchJobIds(page, origin)).toEqual(searchJobIdsBeforePlan);
  await expect(turn.getByTestId("agent-execution-result")).toHaveCount(0);
});

test("AI Desk executes an explicitly approved bounded annual Search with persisted historical evidence", async ({ page }) => {
  test.setTimeout(180_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();
  const searchJobIdsBeforePlan = await readStrategySearchJobIds(page, origin);

  // The shared E2E CEO account is reused by the serial suite. Bind this
  // approval workflow to a fresh server-owned session so an earlier pending
  // approval or conversation cannot leak into this test.
  const isolatedSessionId = `agent_annual_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const isolatedSession = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId: isolatedSessionId,
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
      entityMemory: emptyEntityMemory(),
    },
  });
  expect(isolatedSession.ok(), await isolatedSession.text()).toBe(true);
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: "rextora.agent.v2.sessionId",
    value: isolatedSessionId,
  });

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  const objective = "BTCUSDT 1시간봉에서 최근 12개월 실제 과거 데이터를 사용해 조사하고, 후보를 한 개만 탐색하며 탐색을 60초 이내로 제한해 주세요.";
  await input.fill(objective);
  await workspace.getByTestId("agent-input-send").click();

  const turn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn.getByTestId("agent-conversational-answer")).toBeVisible({ timeout: 30_000 });
  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  const approvalFields = approval.getByTestId("agent-approval-plan-fields");
  await expect(approvalFields).toContainText("분석 기간");
  await expect(approvalFields).toContainText("최대 실험 수");
  expect(await readStrategySearchJobIds(page, origin)).toEqual(searchJobIdsBeforePlan);
  await expect(turn.getByTestId("agent-execution-result")).toHaveCount(0);

  const approve = approval.getByTestId("agent-approval-approve");
  await expect(approve).toBeEnabled();
  const executeResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
  );
  await approve.click();
  const executeResponse = await executeResponsePromise;
  const executeText = await executeResponse.text();
  expect(executeResponse.ok(), executeText).toBe(true);
  const executeBody = JSON.parse(executeText) as {
    executionResult?: { jobId?: string | null; executionStatus?: string };
  };
  const jobId = executeBody.executionResult?.jobId;
  expect(jobId).toBeTruthy();

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { status?: string } };
    return body.data?.status ?? "missing";
  }, { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const jobPath = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.json`);
  const persistedJob = JSON.parse(fs.readFileSync(jobPath, "utf8")) as {
    id: string;
    ownerUserId: string | null;
    status: string;
    config: { symbols: string[]; timeframe: string; evaluationWindows: Array<{ fromOpenTime: number; toOpenTime: number }> };
    checkpoint: { completedIterations: number };
  };
  expect(persistedJob).toMatchObject({
    id: jobId,
    ownerUserId,
    status: "completed",
    config: { symbols: ["BTCUSDT"], timeframe: "1h" },
    checkpoint: { completedIterations: 1 },
  });
  expect(persistedJob.config.evaluationWindows).toHaveLength(1);
  const trialDir = path.join(dataRoot, "strategy-search", "trials", jobId!);
  expect(fs.readdirSync(trialDir).filter((name) => /^\d{8}\.json$/.test(name))).toHaveLength(1);
  const evidenceDir = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.data-evidence`);
  const evidenceFiles = fs.readdirSync(evidenceDir).filter((name) => name.endsWith(".json"));
  expect(evidenceFiles.length).toBeGreaterThan(0);
  const evidence = evidenceFiles.map((name) => JSON.parse(
    fs.readFileSync(path.join(evidenceDir, name), "utf8"),
  ) as { status?: string; source?: string; windows?: Array<{ candleCount?: number; candleSha256?: string; timeframe?: string }> })
    .find((attempt) => attempt.status === "captured");
  expect(evidence?.source).toBe("binance_historical");
  expect(evidence?.windows?.some((window) =>
    window.timeframe === "1h" && (window.candleCount ?? 0) >= 8_000 && /^[a-f0-9]{64}$/i.test(window.candleSha256 ?? ""),
  )).toBe(true);

  const summaryResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/results-summary`,
  );
  expect(summaryResponse.ok()).toBe(true);
  const summaryBody = await summaryResponse.json() as {
    data?: { jobId?: string; status?: string; counts?: { evaluatedStrategies?: number } };
  };
  expect(summaryBody.data).toMatchObject({
    jobId,
    status: "completed",
    counts: { evaluatedStrategies: 1 },
  });
  expect(await readStrategySearchJobIds(page, origin)).toEqual(expect.arrayContaining([jobId!]));
  await expect(turn.getByTestId("agent-execution-result")).toBeVisible({ timeout: 30_000 });

  const reportResponse = await page.request.post(`${origin}/api/rextora/agent`, {
    data: {
      query: "이 연간 탐색 결과의 검토 가능 여부와 부족한 검증 근거를 요약해 주세요.",
      history: [],
      entityMemory: { ...emptyEntityMemory(), jobId },
      pendingApprovals: [],
    },
    headers: { Origin: origin },
  });
  const reportText = await reportResponse.text();
  expect(reportResponse.ok(), reportText).toBe(true);
  const reportBody = JSON.parse(reportText) as {
    followUpSuggestions?: string[];
    proposedAction?: { requiresApproval?: boolean } | null;
    plan?: { steps?: Array<{ toolId?: string }> } | null;
    researchReport?: {
      experiments?: { persistedTrialCount?: number; evaluatedCount?: number };
      candidateReviewPolicy?: { eligibleCandidateCount?: number; summaryKo?: string };
      validation?: { missingEvidenceKo?: string[] };
    };
  };
  expect(reportBody.researchReport?.experiments).toMatchObject({ persistedTrialCount: 1, evaluatedCount: 1 });
  expect(reportBody.researchReport?.candidateReviewPolicy?.eligibleCandidateCount).toBe(0);
  expect(reportBody.researchReport?.candidateReviewPolicy?.summaryKo)
    .toContain("모든 필수 검증 근거를 충족한 사용자 검토 후보가 없습니다");
  expect(reportBody.followUpSuggestions).toEqual([
    "통과 후보가 없는 이유를 설명해줘",
    "필수 검증 근거 목록을 보여줘",
    "현재 조건을 유지한 후속 탐색 계획을 준비해줘",
  ]);
  expect(reportBody.researchReport?.validation?.missingEvidenceKo?.length).toBeGreaterThan(0);
  expect(reportBody.proposedAction?.requiresApproval ?? false).toBe(false);
  expect(reportBody.plan?.steps?.map((step) => step.toolId) ?? []).not.toEqual(
    expect.arrayContaining(["results.promote", "paper.prepare"]),
  );
});

test("AI Desk executes an approved bounded multi-market Search with separate persisted evidence", async ({ page }) => {
  test.setTimeout(180_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();
  const searchJobIdsBeforePlan = await readStrategySearchJobIds(page, origin);
  const isolatedSessionId = `agent_multi_market_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const isolatedSession = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId: isolatedSessionId,
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
      entityMemory: emptyEntityMemory(),
    },
  });
  expect(isolatedSession.ok(), await isolatedSession.text()).toBe(true);
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: "rextora.agent.v2.sessionId",
    value: isolatedSessionId,
  });

  const tradingWrites: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && /\/api\/(?:rextora\/)?(?:live|orders|trading)/i.test(request.url())) {
      tradingWrites.push(request.url());
    }
  });

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const objective = "BTCUSDT와 ETHUSDT를 15분봉으로 최근 30일 실제 과거 데이터에서 시장별로 따로 조사해 주세요. 후보 최대 1개, 최대 실험 1회, 최대 60초로 제한해 주세요.";
  await workspace.getByTestId("agent-input-textarea").fill(objective);
  await workspace.getByTestId("agent-input-send").click();
  const turn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn.getByTestId("agent-conversational-answer")).toBeVisible({ timeout: 30_000 });
  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  const approvalFields = approval.getByTestId("agent-approval-plan-fields");
  await expect(approvalFields).toContainText("조사 시장");
  await expect(approvalFields).toContainText("비트코인 · 이더리움");
  await expect(approvalFields).toContainText("최대 실험 수");
  expect(await readStrategySearchJobIds(page, origin)).toEqual(searchJobIdsBeforePlan);

  const executeResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const executeResponse = await executeResponsePromise;
  const executeText = await executeResponse.text();
  expect(executeResponse.ok(), executeText).toBe(true);
  const executeBody = JSON.parse(executeText) as {
    executionResult?: { jobId?: string | null; executionStatus?: string };
  };
  const jobId = executeBody.executionResult?.jobId;
  expect(jobId).toBeTruthy();

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { status?: string } };
    return body.data?.status ?? "missing";
  }, { timeout: 120_000, intervals: [500, 1000, 2000] }).toBe("completed");

  const jobPath = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.json`);
  const persistedJob = JSON.parse(fs.readFileSync(jobPath, "utf8")) as {
    id: string;
    ownerUserId: string | null;
    status: string;
    config: { symbols: string[]; timeframe: string };
    checkpoint: { completedIterations: number };
  };
  expect(persistedJob).toMatchObject({
    id: jobId,
    ownerUserId,
    status: "completed",
    config: { symbols: ["BTCUSDT", "ETHUSDT"], timeframe: "15m" },
    checkpoint: { completedIterations: 1 },
  });

  const trialDir = path.join(dataRoot, "strategy-search", "trials", jobId!);
  const trialFiles = fs.readdirSync(trialDir).filter((name) => /^\d{8}\.json$/.test(name));
  expect(trialFiles).toHaveLength(1);
  const persistedTrial = JSON.parse(fs.readFileSync(path.join(trialDir, trialFiles[0]!), "utf8")) as {
    passed?: boolean;
    windowResults?: Array<{ symbol?: string; totalReturn?: number | null; mdd?: number | null }>;
  };
  expect(persistedTrial.windowResults?.map((row) => row.symbol)).toEqual(["BTCUSDT", "ETHUSDT"]);

  const evidenceDir = path.join(dataRoot, "strategy-search", "jobs", `${jobId}.data-evidence`);
  const evidenceFiles = fs.readdirSync(evidenceDir).filter((name) => name.endsWith(".json"));
  const evidence = evidenceFiles.map((name) => JSON.parse(
    fs.readFileSync(path.join(evidenceDir, name), "utf8"),
  ) as { status?: string; source?: string; windows?: Array<{ symbol?: string; candleCount?: number; candleSha256?: string }> })
    .find((attempt) => attempt.status === "captured");
  expect(evidence?.source).toBe("binance_historical");
  expect(evidence?.windows?.map((window) => window.symbol)).toEqual(["BTCUSDT", "ETHUSDT"]);
  expect(evidence?.windows?.every((window) =>
    (window.candleCount ?? 0) > 0 && /^[a-f0-9]{64}$/i.test(window.candleSha256 ?? ""),
  )).toBe(true);

  const summaryResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/results-summary`,
  );
  expect(summaryResponse.ok()).toBe(true);
  const summaryBody = await summaryResponse.json() as {
    data?: {
      jobId?: string;
      status?: string;
      symbols?: string[];
      topRecommend?: unknown;
      backtestRecommendations?: unknown[];
      representatives?: Array<{
        netReturn?: number | null;
        maxDrawdown?: number | null;
        tradeCount?: number | null;
        score?: number | null;
        finalRecommendable?: boolean;
      }>;
    };
  };
  expect(summaryBody.data?.jobId).toBe(jobId);
  expect(summaryBody.data?.status).toBe("completed");
  expect(summaryBody.data?.symbols).toEqual(["BTCUSDT", "ETHUSDT"]);
  expect(summaryBody.data?.topRecommend).toBeNull();
  expect(summaryBody.data?.backtestRecommendations).toEqual([]);
  for (const candidate of summaryBody.data?.representatives ?? []) {
    expect(candidate.maxDrawdown).toBeNull();
    expect(candidate.tradeCount).toBeNull();
    expect(candidate.score).toBeNull();
    expect(candidate.netReturn).toBeNull();
    expect(candidate.finalRecommendable).toBe(false);
  }

  const researchReportResponse = await page.request.get(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}/research-report`,
  );
  expect(researchReportResponse.ok()).toBe(true);
  const researchReportBody = await researchReportResponse.json() as {
    data?: {
      jobId?: string;
      response?: {
        researchReport?: {
          scope?: { symbols?: string[] };
          recommendationDecision?: { kind?: string; candidateRank?: number | null };
          experiments?: { persistedTrialCount?: number; evaluatedCount?: number | null };
          outcomeKo?: string;
          candidates?: Array<{
            symbols?: string[];
            metrics?: {
              totalReturn?: number | null;
              mdd?: number | null;
              tradeCount?: number | null;
              winRate?: number | null;
              profitFactor?: number | null;
            };
            reviewBlockersKo?: string[];
            marketResults?: Array<{ symbol?: string; windowId?: string; totalReturn?: number | null }>;
          }>;
          rejectedTrials?: Array<{
            symbols?: string[];
            marketResults?: Array<{ symbol?: string; windowNumber?: number; totalReturn?: number | null }>;
          }>;
        };
      };
    };
  };
  const customerReport = researchReportBody.data?.response?.researchReport;
  expect(researchReportBody.data?.jobId).toBe(jobId);
  expect(customerReport?.scope?.symbols).toEqual(["BTCUSDT", "ETHUSDT"]);
  expect(customerReport?.recommendationDecision).toEqual({
    kind: "NO_RECOMMENDATION",
    candidateRank: null,
  });
  expect(customerReport?.experiments).toMatchObject({
    persistedTrialCount: 1,
    evaluatedCount: 1,
  });
  expect(customerReport?.outcomeKo?.trim().length).toBeGreaterThan(0);
  for (const candidate of customerReport?.candidates ?? []) {
    expect(candidate.symbols).toEqual(["BTCUSDT", "ETHUSDT"]);
    expect(candidate.metrics).toMatchObject({
      totalReturn: null,
      mdd: null,
      tradeCount: null,
      winRate: null,
      profitFactor: null,
    });
    expect(candidate.reviewBlockersKo).toContain(
      "시장별 결과를 단일 후보 추천·검토 자격으로 결합하는 정책이 없어 후보별 독립 판정을 보류했습니다.",
    );
    expect(candidate.marketResults?.map((row) => row.symbol)).toEqual(["BTCUSDT", "ETHUSDT"]);
    expect(candidate.marketResults?.every((row) => row.windowId && typeof row.totalReturn === "number")).toBe(true);
  }
  const persistedMarketEvidence = [
    ...(customerReport?.candidates ?? []).flatMap((candidate) => candidate.marketResults ?? []),
    ...(customerReport?.rejectedTrials ?? []).flatMap((trial) => trial.marketResults ?? []),
  ];
  expect(
    persistedMarketEvidence.map((row) => row.symbol),
    JSON.stringify({
      persistedTrialPassed: persistedTrial.passed,
      reportCandidateCount: customerReport?.candidates?.length ?? 0,
      reportRejectedCount: customerReport?.rejectedTrials?.length ?? 0,
      persistedTrialMarketCount: persistedTrial.windowResults?.length ?? 0,
    }),
  ).toEqual(["BTCUSDT", "ETHUSDT"]);
  expect(persistedMarketEvidence.every((row) => row.windowId || row.windowNumber)).toBe(true);
  expect(persistedMarketEvidence.every((row) => typeof row.totalReturn === "number")).toBe(true);

  const reportQuestion = "방금 완료된 두 시장 탐색의 실제 결과를 시장별로 설명하고 추천 여부를 알려줘.";
  const reportTurnResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuestion,
  );
  await workspace.getByTestId("agent-input-textarea").fill(reportQuestion);
  await workspace.getByTestId("agent-input-send").click();
  const reportTurnResponse = await reportTurnResponsePromise;
  const reportTurnText = await reportTurnResponse.text();
  expect(reportTurnResponse.ok(), reportTurnText).toBe(true);
  const reportTurnBody = JSON.parse(reportTurnText) as {
    scope?: { jobId?: string | null };
    facts?: Array<{ labelKo?: string; value?: string }>;
    researchReport?: {
      scope?: { symbols?: string[] };
      recommendationDecision?: { kind?: string; candidateRank?: number | null };
      candidates?: Array<{ marketResults?: Array<{ symbol?: string; totalReturn?: number | null }> }>;
      rejectedTrials?: Array<{ marketResults?: Array<{ symbol?: string; totalReturn?: number | null }> }>;
    };
  };
  expect(reportTurnBody.scope?.jobId).toBe(jobId);
  expect(reportTurnBody.researchReport?.scope?.symbols).toEqual(["BTCUSDT", "ETHUSDT"]);
  expect(reportTurnBody.researchReport?.recommendationDecision?.kind).toBe("NO_RECOMMENDATION");
  const conversationMarketEvidence = [
    ...(reportTurnBody.researchReport?.candidates ?? []).flatMap((candidate) => candidate.marketResults ?? []),
    ...(reportTurnBody.researchReport?.rejectedTrials ?? []).flatMap((trial) => trial.marketResults ?? []),
  ];
  expect(conversationMarketEvidence.map((row) => row.symbol)).toEqual(["BTCUSDT", "ETHUSDT"]);
  expect(conversationMarketEvidence.every((row) => typeof row.totalReturn === "number")).toBe(true);
  expect(reportTurnBody.facts?.find((fact) => fact.labelKo === "추천 상태")?.value).toMatch(/^추천 없음 —/);

  const renderedReportTurn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(renderedReportTurn.getByTestId("agent-research-report-summary")).toContainText("추천 없음");
  await renderedReportTurn.getByTestId("agent-research-report-details").locator("summary").click();
  if (persistedTrial.passed === false) {
    const renderedRejectedMarkets = renderedReportTurn.getByTestId("agent-research-rejected-market-results-1");
    await expect(renderedRejectedMarkets).toContainText("비트코인");
    await expect(renderedRejectedMarkets).toContainText("이더리움");
    await expect(renderedRejectedMarkets).toContainText("합산 수치나 후보 추천을 뜻하지 않습니다");
  }

  await page.reload();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const persistedMultiMarketTurn = workspace.locator('[data-testid="agent-message-turn"]')
    .filter({ hasText: reportQuestion }).last();
  await expect(persistedMultiMarketTurn.getByTestId("agent-research-report-summary"))
    .toContainText("추천 없음");
  await persistedMultiMarketTurn.getByTestId("agent-research-report-details").locator("summary").click();
  await expect(persistedMultiMarketTurn.getByTestId("agent-research-report-body"))
    .toContainText("BTCUSDT");
  await expect(persistedMultiMarketTurn.getByTestId("agent-research-report-body"))
    .toContainText("이더리움");
  await expect(persistedMultiMarketTurn.getByTestId("agent-research-report-body"))
    .toContainText("합산 수치나 후보 추천을 뜻하지 않습니다");
  expect(tradingWrites).toEqual([]);
  expect(await readStrategySearchJobIds(page, origin)).toEqual(expect.arrayContaining([jobId!]));
});

test("AI Search plan review handoff preloads persisted settings without starting a job", async ({ page }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const before = await readStrategySearchJobIds(page, origin);
  const objective = "BTCUSDT 15분봉에서 2024-01-01부터 2024-12-31까지, 최대 낙폭 12% 이하, 최소 거래 20회 이상, 최소 수익률 5% 이상, 레버리지 2배 이하로 조사해 주세요. 수수료율 0.04% 적용, 슬리피지율 0.02% 적용.";
  const draft = buildSearchPlanDraft({
    requestedSymbol: "BTCUSDT",
    requestedTimeframe: "15m",
    researchObjectiveKo: objective,
  });
  expect(draft.validationOk, draft.validationIssues.join("; ")).toBe(true);
  const reviewUrl = new URL(draft.proposedAction.targetRoute, origin);
  expect(reviewUrl.searchParams.get("draftLeverageMode")).toBe("range");
  expect(reviewUrl.searchParams.get("draftLeverageMax")).toBe("2");
  expect(reviewUrl.search).not.toContain(objective);

  await page.addInitScript(() => {
    sessionStorage.setItem("rextora.strategySearch.operatorForm.v1", JSON.stringify({
      schemaVersion: 1,
      updatedAt: new Date().toISOString(),
      form: { symbol: "ETHUSDT", timeframe: "1h", maxMdd: "40", mddPreset: "custom" },
    }));
  });
  await page.goto(draft.proposedAction.targetRoute);
  await expect(page.getByTestId("ss-symbols")).toHaveValue("BTCUSDT");
  await expect(page.getByTestId("ss-timeframe")).toHaveValue("15m");
  await expect(page.getByTestId("ss-period")).toHaveValue("custom");
  await expect(page.getByTestId("ss-available-from")).toHaveValue("2024-01-01");
  await expect(page.getByTestId("ss-available-to")).toHaveValue("2024-12-31");
  // The guided setup intentionally locks later stages until earlier stages
  // are reviewed. Advance through the normal setup flow without launching a job.
  await page.getByTestId("ss-guided-next").click();
  await page.getByTestId("ss-guided-next").click();
  await page.getByTestId("ss-guided-next").click();
  await expect(page.getByTestId("ss-guided-nav-step-validation")).toHaveAttribute(
    "aria-current",
    "step",
  );
  await expect(page.getByTestId("ss-max-mdd")).toHaveValue("custom");
  await expect(page.getByTestId("ss-max-mdd-custom")).toHaveValue("12");
  await expect(page.getByTestId("ss-min-trades")).toHaveValue("20");
  await expect(page.getByTestId("ss-target-return")).toHaveValue("5");
  await expect(page.getByTestId("ss-leverage-mode")).toHaveValue("range");
  await expect(page.getByTestId("ss-leverage-min")).toHaveValue("1");
  await expect(page.getByTestId("ss-leverage-max")).toHaveValue("2");
  await expect(page.getByTestId("ss-fee")).toHaveValue("0.0004");
  await expect(page.getByTestId("ss-slippage")).toHaveValue("0.0002");
  await page.reload();
  await expect(page.getByTestId("ss-symbols")).toHaveValue("BTCUSDT");
  await expect(page.getByTestId("ss-timeframe")).toHaveValue("15m");
  await page.getByTestId("ss-guided-next").click();
  await page.getByTestId("ss-guided-next").click();
  await page.getByTestId("ss-guided-next").click();
  await expect(page.getByTestId("ss-max-mdd")).toHaveValue("custom");
  await expect(page.getByTestId("ss-max-mdd-custom")).toHaveValue("12");
  await expect(page.getByTestId("ss-min-trades")).toHaveValue("20");
  await expect(page.getByTestId("ss-target-return")).toHaveValue("5");
  await expect(page.getByTestId("ss-leverage-mode")).toHaveValue("range");
  await expect(page.getByTestId("ss-leverage-max")).toHaveValue("2");
  await expect(page.getByTestId("ss-fee")).toHaveValue("0.0004");
  await expect(page.getByTestId("ss-slippage")).toHaveValue("0.0002");
  expect(await readStrategySearchJobIds(page, origin)).toEqual(before);
  await expect(page.getByTestId("ss-feedback")).toHaveCount(0);
});

test("AI Desk preserves explicit guardrails when a follow-up reuses the same conditions", async ({ page }) => {
  test.setTimeout(45_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const searchJobIdsBeforePlan = await readStrategySearchJobIds(page, origin);
  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const newConversation = workspace.getByTestId("agent-new-conversation");
  if (await newConversation.isEnabled()) {
    const previousSessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
    await newConversation.click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId")))
      .not.toBe(previousSessionId);
    await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  }

  const submitObjective = async (objective: string) => {
    await input.fill(objective);
    const responsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === objective,
    );
    await workspace.getByTestId("agent-input-send").click();
    const response = await responsePromise;
    expect(response.ok(), await response.text()).toBe(true);
    await expect(workspace.getByTestId("agent-input-send")).toBeEnabled();
    return response.json() as Promise<{
      plan?: {
        typedCommand?: {
          parameters?: {
            createBody?: {
              timeframe?: string;
              evaluationWindows?: Array<{ fromOpenTime?: number; toOpenTime?: number }>;
              baseCostConfig?: { feeRate?: number; spreadRate?: number; applySpread?: boolean };
              operatorPlan?: { candidateBudget?: number; maxExperiments?: number; maxRuntimeMs?: number };
              passPolicy?: { thresholds?: Record<string, number | null> };
            };
          };
        } | null;
      } | null;
      executionResult?: unknown;
    }>;
  };

  const first = await submitObjective(
    "BTCUSDT 15분봉에서 최대 낙폭 12% 이하, 최소 거래 30회 이상, 최소 수익률 5% 이상으로 탐색 계획을 준비해 주세요.",
  );
  const firstBody = first.plan?.typedCommand?.parameters?.createBody;
  expect(firstBody?.passPolicy?.thresholds).toMatchObject({
    maxMdd: -0.12,
    minTradeCount: 30,
    minTotalReturn: 0.05,
  });

  const followUp = await submitObjective("같은 조건으로 1시간봉 탐색 계획을 준비하되 2024-01-01부터 2024-12-31까지, 수수료율 0.1%와 스프레드율 0.08%를 적용하고 후보 최대 3개, 최대 4회 실험, 최대 20분으로 제한해 주세요.");
  const followUpBody = followUp.plan?.typedCommand?.parameters?.createBody;
  expect(followUpBody?.timeframe).toBe("1h");
  expect(followUpBody?.evaluationWindows?.[0]).toMatchObject({
    fromOpenTime: Date.parse("2024-01-01T00:00:00.000Z"),
    toOpenTime: Date.parse("2025-01-01T00:00:00.000Z") - 1,
  });
  expect(followUpBody?.baseCostConfig?.feeRate).toBe(0.001);
  expect(followUpBody?.baseCostConfig).toMatchObject({ spreadRate: 0.0008, applySpread: true });
  expect(followUpBody?.operatorPlan).toMatchObject({ candidateBudget: 3, maxExperiments: 3, maxRuntimeMs: 20 * 60_000 });
  expect(followUpBody?.passPolicy?.thresholds).toMatchObject({
    maxMdd: -0.12,
    minTradeCount: 30,
    minTotalReturn: 0.05,
  });
  expect(followUp.executionResult).toBeUndefined();
  expect(await readStrategySearchJobIds(page, origin)).toEqual(searchJobIdsBeforePlan);
});

test("AI Desk asks for prior conditions instead of guessing on an ungrounded same-conditions request", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const searchJobIdsBeforePlan = await readStrategySearchJobIds(page, origin);
  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await input.fill("같은 조건으로 1시간봉 탐색 계획을 준비해 주세요.");
  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") && response.request().method() === "POST",
  );
  await workspace.getByTestId("agent-input-send").click();
  const response = await responsePromise;
  expect(response.ok(), await response.text()).toBe(true);
  const body = await response.json() as {
    safetyBlocked?: boolean;
    executionResult?: unknown;
    plan?: { typedCommand?: unknown } | null;
    conversationRoute?: { mode?: string; requestedWriteTools?: string[]; requiresApproval?: boolean };
  };

  expect(body.safetyBlocked).toBe(true);
  expect(body.conversationRoute).toMatchObject({
    mode: "CLARIFY_REFERENCE",
    requestedWriteTools: [],
    requiresApproval: false,
  });
  expect(body.executionResult).toBeUndefined();
  expect(body.plan?.typedCommand ?? null).toBeNull();
  expect(await readStrategySearchJobIds(page, origin)).toEqual(searchJobIdsBeforePlan);
  await expect(workspace.locator('[data-testid="agent-message-turn"]').last())
    .toContainText("이전 조건을 확인하지 못해 기본값으로 새 계획을 만들지 않았습니다");
  await expect(workspace.getByTestId("agent-approval-center")).toHaveCount(0);
});

test("AI Desk blocks vague transaction-cost objectives before Search approval", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const searchJobIdsBeforeObjective = await readStrategySearchJobIds(page, origin);

  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/rextora\/(?:strategy-search|agent\/tools)/.test(request.url())) {
      writes.push(request.url());
    }
  });
  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const objective = "수수료와 펀딩비를 현실적으로 고려해서 BTCUSDT 15분봉 전략을 조사해 주세요.";
  await input.fill(objective);
  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === objective,
  );
  await workspace.getByTestId("agent-input-send").click();
  const response = await responsePromise;
  expect(response.ok()).toBe(true);
  await expect(workspace.getByTestId("agent-input-send")).toBeEnabled();
  const body = await response.json() as {
    safetyBlocked?: boolean;
    safetyReasonKo?: string;
    proposedAction?: unknown;
    plan?: { validationOk?: boolean; typedCommand?: unknown; validationIssues?: string[] } | null;
    reasoningMeta?: { toolIds?: string[] };
    executionResult?: unknown;
    intentType?: string;
    conversationRoute?: { mode?: string; topic?: string; legacyIntent?: string; requestedWriteTools?: string[]; requiresApproval?: boolean };
  };

  expect(body.intentType, JSON.stringify(body.conversationRoute)).toBe("prepare_search_plan");
  expect(body.conversationRoute).toMatchObject({
    mode: "READ_AND_ANSWER",
    requestedWriteTools: [],
    requiresApproval: false,
  });

  const turn = workspace.locator('[data-testid="agent-message-turn"]').last();
  const answer = turn.getByTestId("agent-conversational-answer");
  await expect(answer).toContainText("거래 비용 조건");
  await expect(answer).toContainText("탐색 화면");
  expect(body.safetyBlocked).toBe(true);
  expect(body.safetyReasonKo).toContain("비용 조건");
  expect(body.proposedAction).toBeNull();
  expect(body.plan).toBeNull();
  expect(body.reasoningMeta?.toolIds ?? []).toEqual([]);
  expect(body.executionResult).toBeUndefined();
  expect(writes).toEqual([]);

  expect(await readStrategySearchJobIds(page, origin)).toEqual(searchJobIdsBeforeObjective);
});

test("AI Desk blocks an unsupported low-trade-frequency objective without creating Search work", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const searchJobIdsBeforeObjective = await readStrategySearchJobIds(page, origin);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/rextora\/(?:strategy-search|agent\/tools)/.test(request.url())) {
      writes.push(request.url());
    }
  });

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const objective = "BTCUSDT 15분봉에서 거래 빈도가 낮은 전략을 찾아 주세요.";
  await input.fill(objective);
  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === objective,
  );
  await workspace.getByTestId("agent-input-send").click();
  const response = await responsePromise;
  expect(response.ok()).toBe(true);
  const body = await response.json() as {
    intentType?: string;
    safetyBlocked?: boolean;
    safetyReasonKo?: string;
    proposedAction?: unknown;
    plan?: unknown;
    reasoningMeta?: { toolIds?: string[] };
    executionResult?: unknown;
    conversationRoute?: { mode?: string; requestedWriteTools?: string[]; requiresApproval?: boolean };
  };
  expect(body.intentType).toBe("prepare_search_plan");
  expect(body.conversationRoute).toMatchObject({ mode: "READ_AND_ANSWER", requestedWriteTools: [], requiresApproval: false });
  expect(body.safetyBlocked).toBe(true);
  expect(body.safetyReasonKo).toContain("요구 조건");
  expect(body.proposedAction).toBeNull();
  expect(body.plan).toBeNull();
  expect(body.reasoningMeta?.toolIds ?? []).toEqual([]);
  expect(body.executionResult).toBeUndefined();

  const turn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn.getByTestId("agent-conversational-answer")).toContainText("낮은 거래 빈도 최적화 목표 미지원");
  await expect(turn).not.toContainText("maxTradeCount");
  await expect(workspace.getByTestId("agent-approval-center")).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(await readStrategySearchJobIds(page, origin)).toEqual(searchJobIdsBeforeObjective);
});

test("AI Desk blocks an unsupported volatility ceiling before Search approval", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const searchJobIdsBeforeObjective = await readStrategySearchJobIds(page, origin);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/rextora\/(?:strategy-search|agent\/tools)/.test(request.url())) {
      writes.push(request.url());
    }
  });

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const objective = "BTCUSDT 1시간봉에서 연환산 변동성 20% 미만인 전략을 찾아 주세요.";
  await input.fill(objective);
  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === objective,
  );
  await workspace.getByTestId("agent-input-send").click();
  const response = await responsePromise;
  expect(response.ok()).toBe(true);
  const body = await response.json() as {
    intentType?: string;
    safetyBlocked?: boolean;
    safetyReasonKo?: string;
    proposedAction?: unknown;
    plan?: unknown;
    reasoningMeta?: { toolIds?: string[] };
    executionResult?: unknown;
    conversationRoute?: { mode?: string; requestedWriteTools?: string[]; requiresApproval?: boolean };
  };
  expect(body.intentType).toBe("prepare_search_plan");
  expect(body.conversationRoute).toMatchObject({ mode: "READ_AND_ANSWER", requestedWriteTools: [], requiresApproval: false });
  expect(body.safetyBlocked).toBe(true);
  expect(body.safetyReasonKo).toContain("변동성 한도 조건");
  expect(body.proposedAction).toBeNull();
  expect(body.plan).toBeNull();
  expect(body.reasoningMeta?.toolIds ?? []).toEqual([]);
  expect(body.executionResult).toBeUndefined();

  const turn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn.getByTestId("agent-conversational-answer")).toContainText("변동성 한도 조건");
  await expect(workspace.getByTestId("agent-approval-center")).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(await readStrategySearchJobIds(page, origin)).toEqual(searchJobIdsBeforeObjective);
});

test("AI Desk asks for clarification on a signed drawdown bound before Search approval", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const searchJobIdsBeforeObjective = await readStrategySearchJobIds(page, origin);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/rextora\/(?:strategy-search|agent\/tools)/.test(request.url())) {
      writes.push(request.url());
    }
  });

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const objective = "BTCUSDT 15분봉에서 MDD -12% 이하 조건으로 탐색해 주세요.";
  await input.fill(objective);
  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === objective,
  );
  await workspace.getByTestId("agent-input-send").click();
  const response = await responsePromise;
  expect(response.ok(), await response.text()).toBe(true);
  const body = await response.json() as {
    safetyBlocked?: boolean;
    safetyReasonKo?: string;
    proposedAction?: unknown;
    plan?: unknown;
    executionResult?: unknown;
    conversationRoute?: { mode?: string; requestedWriteTools?: string[]; requiresApproval?: boolean };
  };

  expect(body.safetyBlocked).toBe(true);
  expect(body.conversationRoute).toMatchObject({ mode: "READ_AND_ANSWER", requestedWriteTools: [], requiresApproval: false });
  expect(body.safetyReasonKo).toContain("부호·방향");
  expect(body.proposedAction).toBeNull();
  expect(body.plan).toBeNull();
  expect(body.executionResult).toBeUndefined();
  expect(writes).toEqual([]);
  expect(await readStrategySearchJobIds(page, origin)).toEqual(searchJobIdsBeforeObjective);

  const turn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn).toContainText("부호·방향");
  await expect(turn.getByTestId("agent-approval-center")).toHaveCount(0);
});

test("AI Desk preserves a multi-symbol objective for reviewed Search planning", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const searchJobIdsBeforeObjective = await readStrategySearchJobIds(page, origin);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/rextora\/(?:strategy-search|agent\/tools)/.test(request.url())) {
      writes.push(request.url());
    }
  });

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  const objective = "BTCUSDT와 ETHUSDT를 15분봉으로 함께 조사해 주세요.";
  await input.fill(objective);
  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === objective,
  );
  await workspace.getByTestId("agent-input-send").click();
  const response = await responsePromise;
  expect(response.ok(), await response.text()).toBe(true);
  const body = await response.json() as {
    safetyBlocked?: boolean;
    safetyReasonKo?: string;
    proposedAction?: unknown;
    executionResult?: unknown;
  };

  expect(body.safetyBlocked).not.toBe(true);
  expect(body.proposedAction).not.toBeNull();
  expect(body.executionResult).toBeUndefined();
  expect(writes).toEqual([]);
  expect(await readStrategySearchJobIds(page, origin)).toEqual(searchJobIdsBeforeObjective);

  const turn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn).toContainText("BTCUSDT");
  await expect(turn).toContainText("ETHUSDT");
  await expect(turn).not.toContainText("단일 심볼만 지원합니다");
  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  await expect(approval).toContainText("비트코인");
  await expect(approval).toContainText("이더리움");
  const approvalFields = approval.getByTestId("agent-approval-plan-fields");
  await expect(approvalFields).toContainText("조사 시장");
  await expect(approvalFields).toContainText("비트코인 · 이더리움");
  await approval.getByTestId("agent-approval-review").click();
  await expect(page).toHaveURL(/\/strategy-search\?/);
  await expect(page.getByTestId("ss-symbols")).toHaveValue("BTCUSDT");
  await expect(page.getByTestId("ss-market-scope").locator("summary")).toContainText("BTCUSDT, ETHUSDT");
  await expect(page.getByTestId("ss-market-option-BTCUSDT")).toBeChecked();
  await expect(page.getByTestId("ss-market-option-ETHUSDT")).toBeChecked();
  await page.reload();
  await expect(page.getByTestId("ss-market-option-BTCUSDT")).toBeChecked();
  await expect(page.getByTestId("ss-market-option-ETHUSDT")).toBeChecked();
  expect(writes).toEqual([]);
  expect(await readStrategySearchJobIds(page, origin)).toEqual(searchJobIdsBeforeObjective);
});

test("AI Desk shows an explicit recent-day analysis range before approval", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const searchJobIdsBeforeObjective = await readStrategySearchJobIds(page, origin);

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const objective = "지난 45일 데이터로 BTCUSDT 15분봉 후보를 한 개만 탐색하고 탐색을 60초 이내로 제한하는 계획을 보여주세요.";
  await input.fill(objective);
  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === objective,
  );
  await workspace.getByTestId("agent-input-send").click();
  const response = await responsePromise;
  expect(response.ok()).toBe(true);
  await expect(workspace.getByTestId("agent-input-send")).toBeEnabled();
  const body = await response.json() as {
    plan?: { validationOk?: boolean; fields?: Array<{ labelKo?: string; value?: string }> } | null;
    executionResult?: unknown;
  };

  const period = body.plan?.fields?.find((field) => field.labelKo === "분석 기간")?.value;
  expect(body.plan?.validationOk).toBe(true);
  expect(period).toMatch(/^\d{4}-\d{2}-\d{2} — \d{4}-\d{2}-\d{2} \(UTC 날짜; 최신 미완료 캔들 제외\)$/);
  const start = Date.parse(`${period!.slice(0, 10)}T00:00:00.000Z`);
  const end = Date.parse(`${period!.slice(13, 23)}T00:00:00.000Z`);
  expect(end - start).toBe(45 * 24 * 60 * 60 * 1000);
  expect(body.executionResult).toBeUndefined();

  const turn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(turn).toContainText(period!.slice(0, 23));
  await expect(turn).toContainText("UTC 날짜");
  await expect(workspace.getByTestId("agent-approval-center")).toBeVisible();

  expect(await readStrategySearchJobIds(page, origin)).toEqual(searchJobIdsBeforeObjective);

  if (process.env.REXTORA_E2E_LOCAL_APPROVAL !== "1") return;
  const approve = workspace.getByTestId("agent-approval-center").getByTestId("agent-approval-approve");
  await expect(approve).toBeEnabled();
  const executionResponsePromise = page.waitForResponse((candidate) =>
    candidate.url().endsWith("/api/rextora/agent") && candidate.request().method() === "POST",
  );
  await approve.click();
  const executionResponse = await executionResponsePromise;
  expect(executionResponse.ok()).toBe(true);
  const execution = await executionResponse.json() as {
    executionResult?: { jobId?: string | null; executionStatus?: string };
  };
  const jobId = execution.executionResult?.jobId;
  expect(jobId).toBeTruthy();
  const profile = getJobExecutionProfile(jobId!, { rootDir: path.join(dataRoot, "strategy-search") });
  expect(profile?.dataRef.availableFrom).toBe(start);
  expect(profile?.dataRef.availableTo).toBeLessThan(Date.parse(`${period!.slice(13, 23)}T23:59:59.999Z`));
  expect(profile?.dataRef.source).toBe("binance_historical");
  const savedPlan = getSearchPlan(jobId!, { rootDir: path.join(dataRoot, "strategy-search") });
  expect(savedPlan?.maxRuntimeMs).toBe(60_000);
  expect(savedPlan?.candidateBudget).toBe(1);
  const savedJob = getSearchJob(jobId!, { rootDir: path.join(dataRoot, "strategy-search") });
  expect(savedJob?.config.evaluationWindows[0]?.fromOpenTime).toBe(start);
  expect(savedJob?.config.evaluationWindows[0]?.toOpenTime).toBe(profile?.dataRef.availableTo);

  await expect.poll(async () => {
    const response = await page.request.get(`${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId!)}`);
    if (!response.ok()) return `http-${response.status()}`;
    const body = await response.json() as { data?: { status?: string; initialCandidateBudget?: number } };
    expect(body.data?.initialCandidateBudget).toBe(1);
    return body.data?.status ?? "missing";
  }, { timeout: 90_000, intervals: [500, 1000, 2000] }).toBe("completed");
});

test("AI Desk cancellation clears the persisted approval and task after reload without creating Search work", async ({ page }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const searchJobIdsBeforePlan = await readStrategySearchJobIds(page, origin);

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const objective = "BTCUSDT 15분봉 후보 한 개를 60초 이내로 탐색하는 계획만 준비해 주세요.";
  await input.fill(objective);
  const planResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === objective,
  );
  await workspace.getByTestId("agent-input-send").click();
  const planResponse = await planResponsePromise;
  await expect(workspace.getByTestId("agent-input-send")).toBeEnabled();
  const planBody = await planResponse.json() as {
    entityMemory?: { pendingProposedAction?: { actionId?: string; parameters?: { typedCommandId?: string } } };
    plan?: { typedCommand?: { commandId?: string } };
  };
  const plannedAction = planBody.entityMemory?.pendingProposedAction;
  const typedCommandId = planBody.plan?.typedCommand?.commandId;
  expect(plannedAction?.actionId).toBeTruthy();
  expect(typedCommandId).toBeTruthy();
  expect(plannedAction?.parameters?.typedCommandId).toBe(typedCommandId);
  const pendingTurn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(pendingTurn.getByTestId("agent-approval-requirement")).toBeVisible();
  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  const sessionId = await page.evaluate(() => localStorage.getItem("rextora.agent.v2.sessionId"));
  expect(sessionId).toBeTruthy();
  const beforeResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`,
  );
  expect(beforeResponse.ok()).toBe(true);
  const before = await beforeResponse.json() as {
    session?: {
      sessionId?: string;
      taskQueueSummary?: { pendingCommandCount?: number };
      pendingApproval?: {
        actionId?: string;
        parameters?: { planId?: string };
      } | null;
    };
  };
  const persistedSessionId = before.session?.sessionId;
  expect(persistedSessionId).toBeTruthy();
  expect(before.session?.taskQueueSummary?.pendingCommandCount).toBe(1);
  const authoritativeAction = before.session?.pendingApproval;
  expect(authoritativeAction?.actionId).toBeTruthy();
  expect(authoritativeAction?.parameters?.planId).toBeTruthy();

  const cancelResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "취소",
  );
  await approval.getByTestId("agent-approval-cancel").click();
  const cancelResponse = await cancelResponsePromise;
  const cancelRequest = cancelResponse.request().postDataJSON() as {
    pendingProposedAction?: { actionId?: string; parameters?: { typedCommandId?: string } };
    entityMemory?: { pendingProposedAction?: { actionId?: string; parameters?: { typedCommandId?: string } } };
  };
  const cancelledAction = cancelRequest.pendingProposedAction ?? cancelRequest.entityMemory?.pendingProposedAction;
  // The V2 approval ID and linked typed-command ID are distinct correlation
  // identifiers; either may represent this same persisted approval request.
  expect([authoritativeAction?.actionId, typedCommandId]).toContain(cancelledAction?.actionId);
  expect(cancelledAction?.parameters?.planId).toBe(authoritativeAction?.parameters?.planId);
  const cancelText = await cancelResponse.text();
  expect(cancelResponse.ok(), cancelText).toBe(true);
  await expect(workspace.getByTestId("agent-approval-center-empty")).toBeVisible();

  await expect.poll(async () => {
    const response = await page.request.get(
      `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(sessionId!)}`,
    );
    if (!response.ok()) return null;
    const body = await response.json() as {
      session?: {
        taskQueueSummary?: { pendingCommandCount?: number; summaryKo?: string };
        entityMemory?: { pendingProposedAction?: unknown };
      };
    };
    const summary = body.session?.taskQueueSummary;
    return summary?.pendingCommandCount === 0 &&
      body.session?.entityMemory?.pendingProposedAction == null
      ? summary.summaryKo
      : null;
  }, { timeout: 10_000, intervals: [200, 500, 1000] }).toBe("현재 작업이 취소됐습니다.");

  const planLedger = JSON.parse(fs.readFileSync(
    path.join(dataRoot, "agent-plans-v2", `${persistedSessionId}.json`),
    "utf8",
  )) as { plans?: Array<{ planId?: string; approvalId?: string; status?: string; parameters?: { typedCommandId?: string } }> };
  const linkedPlan = planLedger.plans?.find((plan) => plan.parameters?.typedCommandId === typedCommandId);
  expect(linkedPlan).toMatchObject({ status: "cancelled" });
  const taskLedger = JSON.parse(fs.readFileSync(
    path.join(dataRoot, "agent-tasks", `${persistedSessionId}.json`),
    "utf8",
  )) as { tasks?: Array<{ planId?: string; state?: string; steps?: Array<{ status?: string }> }> };
  const cancelledTask = taskLedger.tasks?.find((task) => task.planId === linkedPlan?.planId);
  expect(cancelledTask?.state).toBe("cancelled");
  expect(cancelledTask?.steps?.every((step) => step.status === "cancelled")).toBe(true);
  const savedCommand = JSON.parse(fs.readFileSync(
    path.join(dataRoot, "agent-commands", `${typedCommandId}.json`),
    "utf8",
  )) as { approvalStatus?: string; executionStatus?: string; errorCode?: string };
  expect(savedCommand).toMatchObject({
    approvalStatus: "cancelled",
    executionStatus: "not_started",
    errorCode: "USER_CANCELLED",
  });

  expect(await readStrategySearchJobIds(page, origin)).toEqual(searchJobIdsBeforePlan);

  await page.reload();
  const recoveredWorkspace = page.getByTestId("dashboard-agent-workspace");
  await expect(recoveredWorkspace).toHaveAttribute("data-agent-session-hydrated", "true");
  await expect(recoveredWorkspace.getByTestId("agent-approval-center-empty")).toBeVisible();
});

test("AI Desk keeps a Korean market name and blocks an unsupported market", async ({ page }) => {
  test.setTimeout(60_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(dataRoot).not.toContain(`${process.cwd()}/data/rextora`);
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok()).toBe(true);
  const jobsBefore = await readStrategySearchJobIds(page, origin);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/rextora\/(?:strategy-search|agent\/tools)/.test(request.url())) {
      writes.push(request.url());
    }
  });

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  await expect(input).toBeVisible();
  await expect(workspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const newConversation = workspace.getByTestId("agent-new-conversation");
  if (await newConversation.isEnabled()) await newConversation.click();

  const namedObjective = "비트코인 15분봉에서 최대 낙폭 12% 이하, 최소 거래 30회 이상, 후보를 한 개만 탐색해 주세요.";
  await input.fill(namedObjective);
  const namedResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === namedObjective,
  );
  await workspace.getByTestId("agent-input-send").click();
  const namedResponse = await namedResponsePromise;
  expect(namedResponse.ok()).toBe(true);
  const namedBody = await namedResponse.json() as {
    intentType?: string;
    safetyBlocked?: boolean;
    plan?: { validationOk?: boolean; symbol?: string; timeframe?: string } | null;
    proposedAction?: { parameters?: Record<string, unknown> } | null;
    executionResult?: unknown;
  };
  expect(namedBody.intentType).toBe("prepare_search_plan");
  expect(namedBody.safetyBlocked ?? false).toBe(false);
  expect(namedBody.executionResult).toBeUndefined();
  const namedTurn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(namedTurn.getByTestId("agent-conversational-answer")).toBeVisible({ timeout: 30_000 });
  await expect(namedTurn).toContainText("비트코인");
  await expect(namedTurn).toContainText("15분");
  await expect(namedTurn).toContainText("최대 낙폭 12%");
  await expect(namedTurn.getByTestId("agent-approval-requirement")).toBeVisible();
  await expect(namedTurn.getByTestId("agent-execution-result")).toHaveCount(0);
  expect(JSON.stringify(namedBody)).toContain("BTCUSDT");
  expect(JSON.stringify(namedBody)).toContain("15m");

  const blockedObjective = "나스닥 15분봉에서 탐색해 주세요.";
  await input.fill(blockedObjective);
  const blockedResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === blockedObjective,
  );
  await workspace.getByTestId("agent-input-send").click();
  const blockedResponse = await blockedResponsePromise;
  expect(blockedResponse.ok()).toBe(true);
  const blockedBody = await blockedResponse.json() as {
    intentType?: string;
    safetyBlocked?: boolean;
    safetyReasonKo?: string;
    proposedAction?: unknown;
    plan?: unknown;
    executionResult?: unknown;
    conversationRoute?: { mode?: string; requestedWriteTools?: string[]; requiresApproval?: boolean };
  };
  expect(blockedBody.intentType).toBe("prepare_search_plan");
  expect(blockedBody.conversationRoute).toMatchObject({ mode: "READ_AND_ANSWER", requestedWriteTools: [], requiresApproval: false });
  expect(blockedBody.safetyBlocked).toBe(true);
  expect(blockedBody.safetyReasonKo).toContain("지원하지 않는 시장");
  expect(blockedBody.proposedAction).toBeNull();
  expect(blockedBody.plan).toBeNull();
  expect(blockedBody.executionResult).toBeUndefined();
  const blockedTurn = workspace.locator('[data-testid="agent-message-turn"]').last();
  await expect(blockedTurn.getByTestId("agent-conversational-answer")).toContainText("지원하지 않는 시장");
  await expect(blockedTurn.getByTestId("agent-execution-result")).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(await readStrategySearchJobIds(page, origin)).toEqual(jobsBefore);
});
