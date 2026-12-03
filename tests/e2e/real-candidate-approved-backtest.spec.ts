import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { getPersistedJitterPassStatus } from "../../src/lib/rextora/strategySearch/persistedJitterGate";
import type { StrategySearchTrial } from "../../src/lib/rextora/strategySearch/types";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { ensureNaturalSearchCandidate } from "./naturalSearchCandidateFixture";
import { snapshotPaperOrderLedger } from "./paperOrderLedgerSnapshot";

async function persistAcceptanceArtifact(name: string, value: unknown): Promise<void> {
  const body = Buffer.from(JSON.stringify(value, null, 2));
  const outputPath = test.info().outputPath(name);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, body, { mode: 0o600 });
  const artifactJobId =
    value && typeof value === "object" && "jobId" in value
      ? (value as { jobId?: unknown }).jobId
      : null;
  if (typeof artifactJobId === "string" && /^[A-Za-z0-9_-]+$/.test(artifactJobId)) {
    const retainedPath = path.join(
      process.cwd(),
      "tmp",
      "codex-master-run",
      "acceptance-evidence",
      artifactJobId,
      name,
    );
    fs.mkdirSync(path.dirname(retainedPath), { recursive: true });
    fs.writeFileSync(retainedPath, body, { mode: 0o600 });
  }
  await test.info().attach(name, { body, contentType: "application/json" });
}

test("AI Desk follows persisted Search eligibility and approval before candidate Backtest", async ({ page }) => {
  test.setTimeout(600_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  const paperOrdersBefore = snapshotPaperOrderLedger(dataRoot);
  const paperSessionRoot = path.join(dataRoot, "paper-sessions");
  const paperSessionFilesBefore = fs.existsSync(paperSessionRoot)
    ? fs.readdirSync(paperSessionRoot).filter((name) => name.endsWith(".json")).sort()
    : [];

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const loginBody = await login.json() as { data?: { user?: { userId?: string } } };
  const ownerUserId = loginBody.data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const { jobId, candidate: verifiedCandidate } = await ensureNaturalSearchCandidate({
    page,
    origin,
    dataRoot,
    ownerUserId: ownerUserId!,
    periodEndOffsetDays: Number(process.env.REXTORA_E2E_SEARCH_WINDOW_OFFSET_DAYS ?? 725),
    trainingDays: Number(process.env.REXTORA_E2E_SEARCH_TRAINING_DAYS ?? 45),
    validationFoldDays: Number(process.env.REXTORA_E2E_SEARCH_VALIDATION_FOLD_DAYS ?? 15),
    requireFinalRecommendable: false,
  });

  const searchRoot = path.join(dataRoot, "strategy-search");
  process.env.REXTORA_DATA_DIR = dataRoot;
  process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
  process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
  const persistedJob = JSON.parse(fs.readFileSync(path.join(searchRoot, "jobs", `${jobId}.json`), "utf8")) as {
    id?: string;
    ownerUserId?: string;
    status?: string;
    config?: { symbols?: string[]; timeframe?: string };
  };
  expect(persistedJob).toMatchObject({ id: jobId, ownerUserId, status: "completed" });

  const summaryResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${jobId}/results-summary`);
  expect(summaryResponse.ok(), await summaryResponse.text()).toBe(true);
  const summaryEnvelope = await summaryResponse.json() as {
    data?: {
      counts?: { evaluatedStrategies?: number; recommendationEligibleStrategies?: number };
      top10?: Array<{ rank?: number; iteration?: number; paramsHash?: string; finalRecommendable?: boolean }>;
    };
  };
  const selectedCandidate = summaryEnvelope.data?.top10?.[0];
  const trialsDir = path.join(searchRoot, "trials", jobId);
  const trialFiles = fs.readdirSync(trialsDir).filter((name) => /^\d{8}\.json$/.test(name));
  expect(trialFiles).toHaveLength(20);
  const persistedTrials = trialFiles.map((name) => JSON.parse(
    fs.readFileSync(path.join(trialsDir, name), "utf8"),
  ) as StrategySearchTrial);
  await persistAcceptanceArtifact("real-search-candidate-outcome.json", {
      jobId,
      evaluatedStrategies: summaryEnvelope.data?.counts?.evaluatedStrategies ?? null,
      candidateFinalRecommendable: selectedCandidate?.finalRecommendable === true,
      candidateIteration: selectedCandidate?.iteration ?? null,
      candidateParamsHash: selectedCandidate?.paramsHash ?? null,
      candidateOutcome: selectedCandidate?.finalRecommendable === true
        ? "PERSISTED_CANDIDATE_ELIGIBLE_AWAITING_APPROVAL"
        : "NO_RECOMMENDATION",
  });
  expect(summaryEnvelope.data?.counts?.evaluatedStrategies).toBe(20);
  if (!verifiedCandidate) {
    expect(selectedCandidate?.finalRecommendable).not.toBe(true);
    const researchStatusResponse = await page.request.post(`${origin}/api/rextora/agent`, {
      data: {
        query: "연구 현황 알려줘",
        history: [],
        entityMemory: { ...emptyEntityMemory(), jobId },
        pendingApprovals: [],
      },
      headers: { Origin: origin },
    });
    const researchStatusText = await researchStatusResponse.text();
    expect(researchStatusResponse.ok(), researchStatusText).toBe(true);
    const researchStatus = JSON.parse(researchStatusText) as {
      researchReport?: {
        objectiveKo?: string | null;
        nextActionKo?: string;
        experiments?: {
          evaluatedCount?: number | null;
          unclassifiedFailureCount?: number;
          rejectionReasons?: Array<{ labelKo?: string; count?: number }>;
        };
        recommendationDecision?: { kind?: string; candidateRank?: number | null };
        candidateReviewPolicy?: { eligibleCandidateCount?: number; summaryKo?: string };
        candidates?: Array<{ rank?: number; statusKo?: string; reviewBlockersKo?: string[] }>;
      } | null;
      conversationRoute?: { requestedWriteTools?: string[] };
      proposedAction?: unknown;
      executionResult?: unknown;
    };
    expect(researchStatus.researchReport?.experiments?.evaluatedCount).toBe(20);
    if (!selectedCandidate) {
      expect(researchStatus.researchReport?.experiments?.unclassifiedFailureCount).toBe(0);
      const expectedSensitivityFailureCount = persistedTrials.filter((trial) =>
        trial.windowResults?.length && getPersistedJitterPassStatus(trial) === false,
      ).length;
      const sensitivityFailure = researchStatus.researchReport?.experiments?.rejectionReasons
        ?.find((reason) => reason.labelKo === "파라미터 민감도 기준 미통과");
      if (expectedSensitivityFailureCount > 0) {
        expect(sensitivityFailure?.count).toBe(expectedSensitivityFailureCount);
      } else {
        expect(sensitivityFailure).toBeUndefined();
      }
      expect(researchStatus.researchReport?.experiments?.rejectionReasons).not.toContainEqual(
        expect.objectContaining({ labelKo: "비용 스트레스 기준 미통과" }),
      );
    }
    expect(researchStatus.researchReport?.objectiveKo).toContain("BTCUSDT 15분봉");
    expect(researchStatus.researchReport?.recommendationDecision).toMatchObject({
      kind: "NO_RECOMMENDATION",
      candidateRank: null,
    });
    expect(researchStatus.researchReport?.candidateReviewPolicy).toMatchObject({
      eligibleCandidateCount: 0,
    });
    expect(researchStatus.researchReport?.candidateReviewPolicy?.summaryKo)
      .toContain("모든 필수 검증 근거를 충족한 사용자 검토 후보가 없습니다");
    if (selectedCandidate) {
      expect(researchStatus.researchReport?.candidates?.length).toBeGreaterThan(0);
      expect(researchStatus.researchReport?.candidates?.some((candidate) =>
        (candidate.reviewBlockersKo?.length ?? 0) > 0,
      )).toBe(true);
    } else {
      expect(researchStatus.researchReport?.candidates ?? []).toEqual([]);
    }
    expect(researchStatus.researchReport?.candidates?.flatMap((candidate) =>
      candidate.reviewBlockersKo ?? [],
    )).not.toContain("저장된 사용자 연구 목표가 없습니다.");
    expect(researchStatus.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
    expect(researchStatus.proposedAction ?? null).toBeNull();
    expect(researchStatus.executionResult).toBeUndefined();

    // Verify the actual customer-facing no-recommendation report on a narrow
    // viewport, not only the API projection. This uses the same disposable job
    // and must not expose a candidate Paper action.
    const noRecommendationSessionId = `agent_real_no_recommendation_${Date.now()}`;
    const noRecommendationSession = await page.request.patch(`${origin}/api/rextora/agent/session`, {
      data: {
        sessionId: noRecommendationSessionId,
        updatedAt: new Date(Date.now() + 60_000).toISOString(),
        entityMemory: { ...emptyEntityMemory(), jobId },
        workspace: { currentSearchJobId: jobId },
      },
    });
    expect(noRecommendationSession.ok(), await noRecommendationSession.text()).toBe(true);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript((sessionId) => {
      localStorage.setItem("rextora.agent.v2.sessionId", sessionId);
    }, noRecommendationSessionId);
    await page.goto("/ai-desk");
    const aiDesk = page.getByTestId("dashboard-agent-workspace");
    await expect(aiDesk).toHaveAttribute("data-agent-session-hydrated", "true");
    const researchQuery = "연구 현황 알려줘";
    await aiDesk.getByTestId("agent-input-textarea").fill(researchQuery);
    const reportUiResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === researchQuery,
    );
    await aiDesk.getByTestId("agent-input-send").click();
    const reportUiResponse = await reportUiResponsePromise;
    expect(reportUiResponse.ok(), await reportUiResponse.text()).toBe(true);
    const reportUiBody = await reportUiResponse.json() as {
      researchReport?: { nextActionKo?: string } | null;
    };
    const nextActionKo = reportUiBody.researchReport?.nextActionKo?.trim();
    expect(nextActionKo).toBeTruthy();
    const reportSummary = aiDesk.getByTestId("agent-research-report-summary").last();
    await expect(reportSummary).toBeVisible();
    await expect(reportSummary).toContainText("추천 없음");
    await expect(reportSummary).toContainText("다음 검토");
    await expect(reportSummary).toContainText(nextActionKo!);
    await aiDesk.getByText("상세 연구 보고서 보기").last().click();
    await expect(aiDesk.getByTestId("agent-research-report-body").last())
      .toContainText(`다음 단계: ${nextActionKo}`);
    await expect(aiDesk.getByTestId("agent-research-candidate-review-policy").last())
      .toContainText("사용자 검토 후보가 없습니다");
    await expect(aiDesk.getByTestId("agent-candidate-paper-followup-1")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    const strategyIndexPath = path.join(dataRoot, "strategies", "index.json");
    const strategyIndexBefore = fs.existsSync(strategyIndexPath)
      ? fs.readFileSync(strategyIndexPath, "utf8")
      : null;
    const beforeRunsResponse = await page.request.get(`${origin}/api/rextora/backtest/run?limit=100`);
    expect(beforeRunsResponse.ok(), await beforeRunsResponse.text()).toBe(true);
    const beforeRuns = await beforeRunsResponse.json() as { data?: Array<{ id?: string }> };
    const selectedTrial = selectedCandidate
      ? persistedTrials.find((trial) =>
          trial.iteration === selectedCandidate.iteration && trial.paramsHash === selectedCandidate.paramsHash,
        ) ?? null
      : null;
    if (selectedCandidate) {
      expect(selectedTrial).toMatchObject({
        iteration: selectedCandidate.iteration,
        paramsHash: selectedCandidate.paramsHash,
        passed: true,
      });
    } else {
      expect(persistedTrials.every((trial) => trial.passed === false)).toBe(true);
      const failedOptionalStressScenarios = persistedTrials.flatMap((trial) =>
        (trial.costStressResults ?? []).filter((row) => row.passed === false),
      );
      expect(failedOptionalStressScenarios.length).toBeGreaterThan(0);
      expect(failedOptionalStressScenarios.every((row) => row.requiredForPass === false)).toBe(true);
    }
    const reportedTopCandidate = researchStatus.researchReport?.candidates?.find(
      (candidate) => candidate.rank === 1,
    );
    const reportedBlockers = reportedTopCandidate?.reviewBlockersKo ?? [];
    const rejectionReasonCounts = new Map<string, number>();
    const customerFailureReasonCounts = new Map<string, number>();
    for (const trial of persistedTrials) {
      for (const reason of trial.failureReasons ?? []) {
        const code = reason.code ?? "UNKNOWN";
        rejectionReasonCounts.set(code, (rejectionReasonCounts.get(code) ?? 0) + 1);
      }
      for (const code of trial.customerFailureReasonCodes ?? []) {
        customerFailureReasonCounts.set(code, (customerFailureReasonCounts.get(code) ?? 0) + 1);
      }
    }
    if (selectedTrial?.passed === true) {
      expect(reportedTopCandidate?.statusKo).toBe("탐색 내부 게이트 통과 · 독립 검증 전");
      expect(reportedBlockers).not.toContain("탐색 내부 최종 게이트를 통과하지 못했습니다.");
      if (selectedTrial.costStressResults?.some((row) => row.passed === false)) {
        expect(reportedBlockers).toContain("후보별 비용 스트레스 통과 증거가 없습니다.");
      }
      if (selectedTrial.jitterResults?.length) {
        const persistedJitterGate = getPersistedJitterPassStatus(selectedTrial);
        if (persistedJitterGate === true) {
          expect(reportedBlockers).not.toContain("후보별 파라미터 민감도 통과 증거가 없습니다.");
        } else {
          expect(reportedBlockers).toContain("후보별 파라미터 민감도 통과 증거가 없습니다.");
        }
      }
    } else {
      expect(reportedTopCandidate ?? null).toBeNull();
    }
    const noCandidateResponse = await page.request.post(`${origin}/api/rextora/agent`, {
      data: {
        query: "후보 1 백테스트 계획 준비해줘",
        history: [],
        entityMemory: { ...emptyEntityMemory(), jobId },
        pendingApprovals: [],
      },
      headers: { Origin: origin },
    });
    const noCandidateText = await noCandidateResponse.text();
    expect(noCandidateResponse.ok(), noCandidateText).toBe(true);
    const noCandidateBody = JSON.parse(noCandidateText) as {
      conclusionKo?: string;
      explanationKo?: string;
      proposedAction?: { requiresApproval?: boolean; parameters?: { toolPlan?: unknown[] } } | null;
      executionResult?: unknown;
    };
    expect(noCandidateBody.conclusionKo)
      .toContain("후보 근거를 확인할 수 없어 백테스트 승인을 만들지 않았습니다.");
    expect(noCandidateBody.explanationKo)
      .toContain("이전에 선택된 다른 전략으로 대체하지 않았습니다.");
    expect(noCandidateBody.proposedAction?.requiresApproval).not.toBe(true);
    expect(noCandidateBody.proposedAction?.parameters?.toolPlan ?? []).toEqual([]);
    expect(noCandidateBody.executionResult).toBeUndefined();
    const afterRunsResponse = await page.request.get(`${origin}/api/rextora/backtest/run?limit=100`);
    expect(afterRunsResponse.ok(), await afterRunsResponse.text()).toBe(true);
    const afterRuns = await afterRunsResponse.json() as { data?: Array<{ id?: string }> };
    expect((afterRuns.data ?? []).map((run) => run.id).sort())
      .toEqual((beforeRuns.data ?? []).map((run) => run.id).sort());
    expect(fs.existsSync(strategyIndexPath)).toBe(strategyIndexBefore !== null);
    if (strategyIndexBefore !== null) {
      expect(fs.readFileSync(strategyIndexPath, "utf8")).toBe(strategyIndexBefore);
    }
    expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
    await persistAcceptanceArtifact("real-search-no-recommendation-blockers.json", {
        jobId,
        evaluatedStrategies: researchStatus.researchReport?.experiments?.evaluatedCount ?? null,
        recommendationDecision: researchStatus.researchReport?.recommendationDecision ?? null,
        candidateReviewPolicy: researchStatus.researchReport?.candidateReviewPolicy ?? null,
        topCandidateTrial: {
          iteration: selectedTrial?.iteration ?? null,
          paramsHash: selectedTrial?.paramsHash ?? null,
          passed: selectedTrial?.passed ?? null,
          failureReasonCodes: (selectedTrial?.failureReasons ?? []).map((reason) => reason.code ?? "UNKNOWN"),
          windowResults: selectedTrial?.windowResults ?? [],
          costStressResults: selectedTrial?.costStressResults ?? [],
          jitterResults: selectedTrial?.jitterResults ?? [],
          persistedTrialCount: persistedTrials.length,
          persistedGatePassedCount: persistedTrials.filter((trial) => trial.passed === true).length,
          rejectionReasonCounts: [...rejectionReasonCounts.entries()]
            .sort(([codeA], [codeB]) => codeA.localeCompare(codeB))
            .map(([code, count]) => ({ code, count })),
          customerFailureReasonCounts: [...customerFailureReasonCounts.entries()]
            .sort(([codeA], [codeB]) => codeA.localeCompare(codeB))
            .map(([code, count]) => ({ code, count })),
          trialDiagnostics: persistedTrials.map((trial) => ({
            iteration: trial.iteration ?? null,
            passed: trial.passed ?? false,
            failureReasonCodes: (trial.failureReasons ?? []).map((reason) => reason.code ?? "UNKNOWN"),
            customerFailureReasonCodes: trial.customerFailureReasonCodes ?? [],
            windows: trial.windowResults ?? [],
            costStressResults: trial.costStressResults ?? [],
            jitterResults: trial.jitterResults ?? [],
          })),
        },
        candidates: (researchStatus.researchReport?.candidates ?? []).map((candidate) => ({
          rank: candidate.rank ?? null,
          statusKo: candidate.statusKo ?? null,
          reviewBlockersKo: candidate.reviewBlockersKo ?? [],
        })),
        backtestRunIdsBefore: (beforeRuns.data ?? []).map((run) => run.id).sort(),
        backtestRunIdsAfter: (afterRuns.data ?? []).map((run) => run.id).sort(),
        strategyIndexUnchanged: strategyIndexBefore === null
          ? !fs.existsSync(strategyIndexPath)
          : fs.readFileSync(strategyIndexPath, "utf8") === strategyIndexBefore,
        paperOrderLedgerUnchanged: true,
        outcome: "NO_RECOMMENDATION",
    });
    return;
  }
  expect(selectedCandidate).toMatchObject({
    iteration: verifiedCandidate.iteration,
    paramsHash: verifiedCandidate.paramsHash,
    finalRecommendable: verifiedCandidate.finalRecommendable,
  });
  expect(selectedCandidate?.paramsHash).toMatch(/^[a-f0-9]{12,64}$/i);
  const trialResponse = await page.request.get(`${origin}/api/rextora/strategy-search/${jobId}/trials`);
  expect(trialResponse.ok(), await trialResponse.text()).toBe(true);
  const trialEnvelope = await trialResponse.json() as {
    data?: { trials?: Array<{ iteration?: number; paramsHash?: string; passed?: boolean; stressPassed?: boolean; jitterPassed?: boolean }> };
  };
  expect(trialEnvelope.data?.trials).toEqual(expect.arrayContaining([
    expect.objectContaining({
      iteration: selectedCandidate?.iteration,
      paramsHash: selectedCandidate?.paramsHash,
      passed: true,
    }),
  ]));

  const strategiesIndexPath = path.join(dataRoot, "strategies", "index.json");
  const activeBefore = (JSON.parse(fs.readFileSync(strategiesIndexPath, "utf8")) as {
    strategies?: Array<{ id?: string; liveActive?: boolean }>;
  }).strategies?.filter((strategy) => strategy.liveActive).map((strategy) => strategy.id).sort() ?? [];
  const clientSessionId = `agent_actual_candidate_${Math.random().toString(36).slice(2, 10)}`;
  const patch = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId: clientSessionId,
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
      entityMemory: { ...emptyEntityMemory(), jobId },
    },
  });
  expect(patch.ok(), await patch.text()).toBe(true);
  const initialSessionPatchBody = await patch.json() as { session?: { sessionId?: string } };
  const canonicalSessionId = initialSessionPatchBody.session?.sessionId;
  expect(canonicalSessionId).toMatch(/^agent_[a-f0-9]{24}_[a-f0-9]{24}$/i);
  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: "rextora.agent.v2.sessionId",
    value: clientSessionId,
  });

  await page.goto("/ai-desk");
  const workspace = page.getByTestId("dashboard-agent-workspace");
  const input = workspace.getByTestId("agent-input-textarea");
  const query = "후보 1 백테스트 계획 준비해줘";
  await input.fill(query);
  const proposalResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === query,
  );
  await workspace.getByTestId("agent-input-send").click();
  const proposalResponse = await proposalResponsePromise;
  const proposalText = await proposalResponse.text();
  expect(proposalResponse.ok(), proposalText).toBe(true);
  const proposal = JSON.parse(proposalText) as {
    conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
    proposedAction?: { requiresApproval?: boolean; parameters?: { toolPlan?: Array<{ toolId?: string; arguments?: Record<string, unknown>; requiresApproval?: boolean }> } } | null;
    executionResult?: unknown;
  };
  expect(proposal.conversationRoute).toMatchObject({
    requestedReadTools: ["research.summary"],
    requestedWriteTools: ["results.promote", "backtest.run"],
  });
  const plan = proposal.proposedAction?.parameters?.toolPlan ?? [];
  expect(plan.map((step) => step.toolId)).toEqual(["results.promote", "backtest.run"]);
  expect(plan.every((step) => step.requiresApproval === true)).toBe(true);
  expect(plan[0]?.arguments).toMatchObject({
    jobId,
    mode: "single",
    candidateRank: 1,
    expectedIteration: selectedCandidate?.iteration,
    expectedParamsHash: selectedCandidate?.paramsHash,
    requireQualified: true,
  });
  expect(proposal.proposedAction?.requiresApproval).toBe(true);
  expect(proposal.executionResult).toBeUndefined();

  const approval = workspace.getByTestId("agent-approval-center");
  await expect(approval).toBeVisible();
  const beforeApprovalRuns = await page.request.get(`${origin}/api/rextora/backtest/run?limit=100`);
  expect(beforeApprovalRuns.ok()).toBe(true);
  const beforeApprovalBody = await beforeApprovalRuns.json() as { data?: Array<{ id?: string }> };
  const beforeRunIds = (beforeApprovalBody.data ?? []).map((run) => run.id).sort();
  const approveResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await approval.getByTestId("agent-approval-approve").click();
  const approveResponse = await approveResponsePromise;
  const approveText = await approveResponse.text();
  expect(approveResponse.ok(), approveText).toBe(true);
  const approved = JSON.parse(approveText) as {
    executionResult?: { executionStatus?: string; runId?: string | null };
    entityMemory?: { strategyId?: string | null };
  };
  expect(approved.executionResult?.executionStatus).toBe("succeeded");
  const runId = approved.executionResult?.runId;
  const strategyId = approved.entityMemory?.strategyId;
  expect(runId).toBeTruthy();
  expect(strategyId).toBeTruthy();

  const promotedRecord = JSON.parse(fs.readFileSync(path.join(dataRoot, "strategies", `${strategyId}.json`), "utf8")) as {
    ownerUserId?: string;
    strategyHash?: string;
    sourceParamsHash?: string;
    executionProvenance?: { sourceResearchJobId?: string; sourceIteration?: number; candidateParamsHash?: string };
    liveEligible?: boolean;
    liveActive?: boolean;
  };
  expect(promotedRecord).toMatchObject({
    ownerUserId,
    sourceParamsHash: selectedCandidate?.paramsHash,
    executionProvenance: {
      sourceResearchJobId: jobId,
      sourceIteration: selectedCandidate?.iteration,
      candidateParamsHash: selectedCandidate?.paramsHash,
    },
    liveEligible: false,
    liveActive: false,
  });
  const savedRunResponse = await page.request.get(`${origin}/api/rextora/backtest/run?runId=${encodeURIComponent(runId!)}`);
  expect(savedRunResponse.ok(), await savedRunResponse.text()).toBe(true);
  const savedRunBody = await savedRunResponse.json() as {
    data?: {
      id?: string;
      status?: string;
      ownerUserId?: string;
      strategyId?: string;
      sourceType?: string;
      report?: {
        symbols?: string[];
        timeframe?: string;
        dataSource?: string;
        candleCount?: number;
        actualFirstCandleTime?: string | null;
        actualLastCandleTime?: string | null;
        totalReturn?: number | null;
        mdd?: number | null;
        tradeCount?: number | null;
      };
    };
  };
  expect(savedRunBody.data).toMatchObject({
    id: runId,
    status: "completed",
    ownerUserId,
    strategyId,
    sourceType: "user_backtest_run",
    report: { symbols: persistedJob.config?.symbols, timeframe: persistedJob.config?.timeframe },
  });
  expect(savedRunBody.data?.report).toMatchObject({ dataSource: "binance" });
  expect(savedRunBody.data?.report?.candleCount).toBeGreaterThan(0);
  expect(savedRunBody.data?.report?.actualFirstCandleTime).toBeTruthy();
  expect(savedRunBody.data?.report?.actualLastCandleTime).toBeTruthy();
  const afterRuns = await page.request.get(`${origin}/api/rextora/backtest/run?limit=100`);
  expect(afterRuns.ok()).toBe(true);
  const afterRunsBody = await afterRuns.json() as { data?: Array<{ id?: string }> };
  expect((afterRunsBody.data ?? []).map((run) => run.id).filter((id) => id && !beforeRunIds.includes(id))).toEqual([runId]);

  const activeAfter = (JSON.parse(fs.readFileSync(strategiesIndexPath, "utf8")) as {
    strategies?: Array<{ id?: string; liveActive?: boolean }>;
  }).strategies?.filter((strategy) => strategy.liveActive).map((strategy) => strategy.id).sort() ?? [];
  expect(activeAfter).toEqual(activeBefore);
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);

  const backtestSummaryQuery = "백테스트 결과 보여줘";
  await input.fill(backtestSummaryQuery);
  const backtestSummaryPromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === backtestSummaryQuery,
  );
  await workspace.getByTestId("agent-input-send").click();
  const backtestSummaryResponse = await backtestSummaryPromise;
  expect(backtestSummaryResponse.ok(), await backtestSummaryResponse.text()).toBe(true);
  const backtestSummary = await backtestSummaryResponse.json() as {
    scope?: { runId?: string | null };
    facts?: Array<{ labelKo?: string; value?: string; source?: string }>;
  };
  expect(backtestSummary.scope?.runId).toBe(runId);
  expect(backtestSummary.facts).toEqual(expect.arrayContaining([
    expect.objectContaining({ source: "backtest_store", labelKo: "최근 완료 백테스트 ID", value: runId }),
  ]));
  const resultCard = workspace.getByTestId("agent-backtest-result-card").last();
  await expect(resultCard).toBeVisible();
  await expect(resultCard).toContainText("저장된 백테스트 결과");
  await expect(resultCard).toContainText("BTCUSDT · 15m");

  const reportQuery = "연구 현황 알려줘";
  await input.fill(reportQuery);
  const reportResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === reportQuery,
  );
  await workspace.getByTestId("agent-input-send").click();
  const reportResponse = await reportResponsePromise;
  expect(reportResponse.ok(), await reportResponse.text()).toBe(true);
  const report = await reportResponse.json() as {
    researchReport?: {
      candidateReviewPolicy?: { eligibleCandidateCount?: number };
      candidates?: Array<{
        rank?: number;
        statusKo?: string;
        reviewEligibilityKo?: string;
        reviewBlockersKo?: string[];
        recommendationSelectionKo?: string;
        paperPreparationAvailable?: boolean;
        paperPreparationStatusKo?: string;
        paperPreparationReasonKo?: string | null;
        searchChecks?: { costStress?: string; parameterJitter?: string };
        metrics?: Record<string, number | null>;
      }>;
      recommendationDecision?: { kind?: string; candidateRank?: number | null };
      validation?: { statusKo?: string; missingEvidenceKo?: string[] };
      linkedBacktests?: Array<{
        candidateRank?: number;
        backtestRunId?: string;
        statusKo?: string;
        symbols?: string[];
        timeframe?: string;
        actualFirstCandleTime?: string | null;
        actualLastCandleTime?: string | null;
        dataSourceLabel?: string;
        paperPreparationSelectable?: boolean;
        paperPreparationReasonKo?: string | null;
        totalReturn?: number | null;
        mdd?: number | null;
        tradeCount?: number | null;
      }>;
    };
  };
  expect(report.researchReport?.candidateReviewPolicy?.eligibleCandidateCount).toBe(0);
  expect(report.researchReport?.recommendationDecision).toMatchObject({
    kind: "NO_RECOMMENDATION",
    candidateRank: null,
  });
  expect(report.researchReport?.candidates).toEqual(expect.arrayContaining([
    expect.objectContaining({
      rank: 1,
      reviewEligibilityKo: "사용자 검토 기준 미충족",
      paperPreparationAvailable: false,
      paperPreparationStatusKo: "Paper 준비 보류",
    }),
  ]));
  const reviewedCandidate = report.researchReport?.candidates?.find((candidate) => candidate.rank === 1);
  expect(reviewedCandidate?.paperPreparationReasonKo).toBeTruthy();
  expect(report.researchReport?.linkedBacktests).toEqual(expect.arrayContaining([
    expect.objectContaining({
      candidateRank: 1,
      backtestRunId: runId,
      paperPreparationSelectable: false,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      actualFirstCandleTime: savedRunBody.data?.report?.actualFirstCandleTime,
      actualLastCandleTime: savedRunBody.data?.report?.actualLastCandleTime,
      dataSourceLabel: "Binance 과거 데이터",
      totalReturn: savedRunBody.data?.report?.totalReturn,
      mdd: savedRunBody.data?.report?.mdd,
      tradeCount: savedRunBody.data?.report?.tradeCount,
    }),
  ]));
  expect(report.researchReport?.linkedBacktests?.find((backtest) => backtest.backtestRunId === runId)
    ?.paperPreparationReasonKo).toBeTruthy();

  const promotedStrategyResponse = await page.request.get(
    `${origin}/api/rextora/strategies?id=${encodeURIComponent(strategyId!)}`,
  );
  expect(promotedStrategyResponse.ok(), await promotedStrategyResponse.text()).toBe(true);
  const promotedStrategyEnvelope = await promotedStrategyResponse.json() as {
    data?: {
      id?: string;
      strategyRevision?: string;
      strategyHash?: string;
      sourceParamsHash?: string;
      description?: string;
      executionProvenance?: {
        sourceResearchJobId?: string;
        sourceIteration?: number;
        candidateParamsHash?: string;
      };
    };
  };
  const promotedStrategy = promotedStrategyEnvelope.data;
  expect(promotedStrategy).toMatchObject({
    id: strategyId,
    strategyHash: promotedRecord.strategyHash,
    sourceParamsHash: selectedCandidate?.paramsHash,
    executionProvenance: {
      sourceResearchJobId: jobId,
      sourceIteration: selectedCandidate?.iteration,
      candidateParamsHash: selectedCandidate?.paramsHash,
    },
  });
  expect(promotedStrategy?.strategyHash).toMatch(/^[a-f0-9]{64}$/);
  expect(promotedStrategy?.strategyRevision).toMatch(/^[a-f0-9]{64}$/);
  const blockedPaperQuery = "후보 1 모의매매 계획 준비해줘";
  const blockedPaperResponse = await page.request.post(`${origin}/api/rextora/agent`, {
    data: {
      query: blockedPaperQuery,
      sessionId: clientSessionId,
      history: [],
      entityMemory: { ...emptyEntityMemory(), jobId, strategyId, runId },
      pendingApprovals: [],
    },
    headers: { Origin: origin },
  });
  const blockedPaperText = await blockedPaperResponse.text();
  expect(blockedPaperResponse.ok(), blockedPaperText).toBe(true);
  const blockedPaperBody = JSON.parse(blockedPaperText) as {
    conversationRoute?: { requestedWriteTools?: string[] };
    proposedAction?: unknown;
    executionResult?: unknown;
  };
  expect(blockedPaperBody.conversationRoute?.requestedWriteTools ?? []).toEqual([]);
  expect(blockedPaperBody.proposedAction ?? null).toBeNull();
  expect(blockedPaperBody.executionResult).toBeUndefined();
  expect(fs.existsSync(paperSessionRoot)
    ? fs.readdirSync(paperSessionRoot).filter((name) => name.endsWith(".json")).sort()
    : []).toEqual(paperSessionFilesBefore);
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
  const heldOutUrl = `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId)}/held-out-validation`;
  const beforeHeldOutResponse = await page.request.get(heldOutUrl);
  expect(beforeHeldOutResponse.ok(), await beforeHeldOutResponse.text()).toBe(true);
  const beforeHeldOutEnvelope = await beforeHeldOutResponse.json() as {
    data?: { reservation?: { windows?: Array<{ id?: string; fromUtc?: string; toUtc?: string }> }; result?: unknown };
  };
  expect(beforeHeldOutEnvelope.data?.reservation?.windows?.length).toBeGreaterThan(0);
  expect(beforeHeldOutEnvelope.data?.result).toBeNull();
  const jobFile = path.join(searchRoot, "jobs", `${jobId}.json`);
  const jobBeforeHeldOut = JSON.parse(fs.readFileSync(jobFile, "utf8")) as {
    id?: string;
    ownerUserId?: string;
    status?: string;
    checkpoint?: unknown;
  };
  expect(jobBeforeHeldOut).toMatchObject({ id: jobId, ownerUserId, status: "completed" });

  const validationQuery = `후보 ${selectedCandidate?.rank ?? 1}번의 예약된 독립 검증을 진행해줘`;
  await input.fill(validationQuery);
  const validationPlanResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === validationQuery,
  );
  await workspace.getByTestId("agent-input-send").click();
  const validationPlanResponse = await validationPlanResponsePromise;
  const validationPlanText = await validationPlanResponse.text();
  expect(validationPlanResponse.ok(), validationPlanText).toBe(true);
  const validationPlan = JSON.parse(validationPlanText) as {
    conversationRoute?: { mode?: string; requestedReadTools?: string[]; requestedWriteTools?: string[] };
    proposedAction?: {
      requiresApproval?: boolean;
      parameters?: { toolPlan?: Array<{ toolId?: string; requiresApproval?: boolean; arguments?: Record<string, unknown> }> };
    } | null;
    executionResult?: unknown;
  };
  expect(validationPlan.executionResult).toBeUndefined();
  if (selectedCandidate?.finalRecommendable !== true) {
    expect(validationPlan.proposedAction?.requiresApproval).not.toBe(true);
    expect(validationPlan.proposedAction?.parameters?.toolPlan ?? []).toEqual([]);
    expect(validationPlan.executionResult).toBeUndefined();
    const blockedHeldOutResponse = await page.request.get(heldOutUrl);
    expect(blockedHeldOutResponse.ok(), await blockedHeldOutResponse.text()).toBe(true);
    const blockedHeldOut = await blockedHeldOutResponse.json() as { data?: { result?: unknown } };
    expect(blockedHeldOut.data?.result).toBeNull();
    await persistAcceptanceArtifact("real-search-candidate-outcome.json", {
      jobId,
      candidateFinalRecommendable: false,
      candidateIteration: selectedCandidate?.iteration ?? null,
      candidateParamsHash: selectedCandidate?.paramsHash ?? null,
      outcome: "APPROVED_CANONICAL_BACKTEST_COMPLETED_NO_RECOMMENDATION",
      recommendationDecision: report.researchReport?.recommendationDecision ?? null,
      candidateReviewPolicy: report.researchReport?.candidateReviewPolicy ?? null,
      reviewedCandidate: reviewedCandidate ? {
        statusKo: reviewedCandidate.statusKo ?? null,
        reviewEligibilityKo: reviewedCandidate.reviewEligibilityKo ?? null,
        reviewBlockersKo: reviewedCandidate.reviewBlockersKo ?? [],
        recommendationSelectionKo: reviewedCandidate.recommendationSelectionKo ?? null,
        searchChecks: reviewedCandidate.searchChecks ?? null,
        paperPreparationStatusKo: reviewedCandidate.paperPreparationStatusKo ?? null,
        paperPreparationReasonKo: reviewedCandidate.paperPreparationReasonKo ?? null,
      } : null,
      validation: report.researchReport?.validation ?? null,
      linkedBacktests: report.researchReport?.linkedBacktests ?? [],
      runId,
      strategyId,
      heldOutValidationResult: null,
    });
    return;
  }
  expect(validationPlan.conversationRoute).toMatchObject({
    mode: "PLAN_AND_APPROVE",
    requestedReadTools: ["research.summary"],
    requestedWriteTools: ["research.validate_candidate"],
  });
  expect(validationPlan.proposedAction?.requiresApproval).toBe(true);
  expect(validationPlan.proposedAction?.parameters?.toolPlan).toEqual(expect.arrayContaining([
    expect.objectContaining({
      toolId: "research.validate_candidate",
      requiresApproval: true,
      arguments: expect.objectContaining({
        jobId,
        candidateRank: selectedCandidate?.rank ?? 1,
        expectedIteration: selectedCandidate?.iteration,
        expectedParamsHash: selectedCandidate?.paramsHash,
      }),
    }),
  ]));
  const validationApproval = workspace.getByTestId("agent-approval-center").last();
  await expect(validationApproval).toBeVisible();
  const validationApproveResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/api/rextora/agent") &&
    response.request().method() === "POST" &&
    response.request().postDataJSON()?.query === "진행해",
  );
  await validationApproval.getByTestId("agent-approval-approve").click();
  const validationApproveResponse = await validationApproveResponsePromise;
  const validationApproveText = await validationApproveResponse.text();
  expect(validationApproveResponse.ok(), validationApproveText).toBe(true);
  const validationApprovalResult = JSON.parse(validationApproveText) as {
    executionResult?: { executionStatus?: string };
  };
  expect(validationApprovalResult.executionResult?.executionStatus).toBe("succeeded");

  const heldOutResponse = await page.request.get(heldOutUrl);
  expect(heldOutResponse.ok(), await heldOutResponse.text()).toBe(true);
  const heldOutEnvelope = await heldOutResponse.json() as {
    data?: {
      result?: {
        jobId?: string;
        status?: string;
        recommendationEligible?: boolean;
        candidate?: { iteration?: number; paramsHash?: string };
        holdoutEvidence?: Array<{ status?: string; candleCount?: number; candleSha256?: string }>;
        evaluation?: { windows?: Array<{ metrics?: { trades?: number; totalReturn?: number; mdd?: number } }> };
      };
    };
  };
  const heldOutResult = heldOutEnvelope.data?.result;
  expect(heldOutResult).toMatchObject({
    jobId,
    candidate: { iteration: selectedCandidate?.iteration, paramsHash: selectedCandidate?.paramsHash },
    recommendationEligible: false,
  });
  expect(heldOutResult?.status).toMatch(/^(evaluated|insufficient_evidence)$/);
  expect(heldOutResult?.holdoutEvidence).toHaveLength(beforeHeldOutEnvelope.data?.reservation?.windows?.length);
  expect(heldOutResult?.holdoutEvidence?.every((evidence) =>
    (evidence.candleCount ?? 0) > 0 && /^[a-f0-9]{64}$/i.test(evidence.candleSha256 ?? ""),
  )).toBe(true);
  expect(heldOutResult?.evaluation?.windows).toHaveLength(beforeHeldOutEnvelope.data?.reservation?.windows?.length);
  expect(JSON.parse(fs.readFileSync(jobFile, "utf8"))).toMatchObject({
    id: jobId,
    ownerUserId,
    status: "completed",
    checkpoint: jobBeforeHeldOut.checkpoint,
  });
  const heldOutResearchReportResponse = await page.request.post(`${origin}/api/rextora/agent`, {
    data: {
      query: "예약된 독립 검증 결과와 남은 검증 단계를 알려줘",
      history: [],
      entityMemory: { ...emptyEntityMemory(), jobId },
      pendingApprovals: [],
    },
    headers: { Origin: origin },
  });
  const heldOutResearchReportText = await heldOutResearchReportResponse.text();
  expect(heldOutResearchReportResponse.ok(), heldOutResearchReportText).toBe(true);
  const heldOutResearchReport = JSON.parse(heldOutResearchReportText) as {
    researchReport?: {
      candidateReviewPolicy?: { eligibleCandidateCount?: number };
      recommendationDecision?: { kind?: string; candidateRank?: number | null };
      validation?: { statusKo?: string; missingEvidenceKo?: string[] };
      heldOutValidation?: { statusKo?: string; evaluatedWindows?: Array<{ tradeCount?: number; totalReturn?: number; mdd?: number }> };
      candidates?: Array<{ rank?: number; reviewBlockersKo?: string[] }>;
    };
  };
  expect(heldOutResearchReport.researchReport?.recommendationDecision?.kind).toBe("NO_RECOMMENDATION");
  expect(heldOutResearchReport.researchReport?.candidateReviewPolicy?.eligibleCandidateCount).toBe(0);
  expect(heldOutResearchReport.researchReport?.heldOutValidation?.evaluatedWindows).toHaveLength(
    beforeHeldOutEnvelope.data?.reservation?.windows?.length,
  );
  expect(heldOutResearchReport.researchReport?.candidates?.find((candidate) => candidate.rank === 1)
    ?.reviewBlockersKo).not.toContain("동일 후보의 독립 예약 구간 평가가 완료되지 않았습니다.");

  // Persist the final, owner-authorized report snapshot into the same AI Desk
  // session that carried candidate approval and canonical Backtest. A direct
  // report response alone does not prove the completed chain survives reload.
  const persistHeldOutReportResponse = await page.request.post(
    `${origin}/api/rextora/strategy-search/${encodeURIComponent(jobId)}/research-report`,
    { data: { sessionId: canonicalSessionId }, headers: { Origin: origin } },
  );
  const persistHeldOutReportText = await persistHeldOutReportResponse.text();
  expect(persistHeldOutReportResponse.ok(), persistHeldOutReportText).toBe(true);
  const persistedReportResult = JSON.parse(persistHeldOutReportText) as {
    data?: { jobId?: string; persisted?: boolean; appended?: boolean };
  };
  expect(persistedReportResult.data).toMatchObject({
    jobId,
    persisted: true,
    appended: true,
  });

  const persistedSessionResponse = await page.request.get(
    `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(canonicalSessionId!)}`,
  );
  expect(persistedSessionResponse.ok(), await persistedSessionResponse.text()).toBe(true);
  const persistedSessionBody = await persistedSessionResponse.json() as {
    session?: {
      sessionId?: string;
      ownerUserId?: string;
      conversationTurns?: Array<{
        id?: string;
        response?: {
          scope?: { jobId?: string };
          researchReport?: {
            recommendationDecision?: { kind?: string };
            heldOutValidation?: {
              candidate?: { iteration?: number; paramsHash?: string };
              evaluatedWindows?: unknown[];
            };
            linkedBacktests?: Array<{ backtestRunId?: string }>;
          };
        };
      }>;
    };
  };
  expect(persistedSessionBody.session).toMatchObject({
    sessionId: canonicalSessionId,
  });
  const persistedHeldOutTurn = persistedSessionBody.session?.conversationTurns?.find((turn) =>
    turn.id?.startsWith("research-report-snapshot-") &&
      turn.response?.scope?.jobId === jobId && turn.response?.researchReport?.heldOutValidation,
  );
  expect(persistedHeldOutTurn?.id).toMatch(/^research-report-snapshot-/);
  expect(persistedHeldOutTurn?.response?.researchReport).toMatchObject({
    recommendationDecision: { kind: "NO_RECOMMENDATION" },
    heldOutValidation: {
      candidate: { rank: selectedCandidate?.rank ?? 1, symbol: "BTCUSDT", timeframe: "15m" },
      evaluatedWindows: expect.arrayContaining([expect.any(Object)]),
    },
    linkedBacktests: expect.arrayContaining([expect.objectContaining({ backtestRunId: runId })]),
  });

  await page.reload();
  const reloadedWorkspace = page.getByTestId("dashboard-agent-workspace");
  await expect(reloadedWorkspace).toHaveAttribute("data-agent-session-hydrated", "true");
  const reloadedReportCard = reloadedWorkspace.getByTestId("agent-research-report-summary").last();
  await expect(reloadedReportCard).toBeVisible();
  await expect(reloadedReportCard).toContainText("추천 없음");
  await reloadedReportCard.getByTestId("agent-research-report-details").locator("summary").click();
  const reloadedReportDetails = reloadedReportCard.getByTestId("agent-research-report-body");
  await expect(reloadedReportDetails).toBeVisible();
  await expect(reloadedReportDetails.getByTestId("agent-research-report-heldout-candidate")).toBeVisible();
  const reloadedLinkedBacktest = reloadedReportDetails.getByTestId("agent-research-report-backtests");
  await expect(reloadedLinkedBacktest).toContainText("비트코인 15분봉");
  await expect(reloadedLinkedBacktest).toContainText("백테스트 MDD");

  const finalBacktestRunsResponse = await page.request.get(`${origin}/api/rextora/backtest/run?limit=100`);
  expect(finalBacktestRunsResponse.ok(), await finalBacktestRunsResponse.text()).toBe(true);
  const finalBacktestRuns = await finalBacktestRunsResponse.json() as { data?: Array<{ id?: string }> };
  expect((finalBacktestRuns.data ?? []).map((run) => run.id).sort())
    .toEqual((afterRunsBody.data ?? []).map((run) => run.id).sort());
  expect(snapshotPaperOrderLedger(dataRoot)).toEqual(paperOrdersBefore);
  await persistAcceptanceArtifact("real-search-candidate-outcome.json", {
    jobId,
    candidateFinalRecommendable: true,
    candidateIteration: selectedCandidate?.iteration ?? null,
    candidateParamsHash: selectedCandidate?.paramsHash ?? null,
    outcome: "APPROVED_CANONICAL_BACKTEST_COMPLETED",
    recommendationDecision: report.researchReport?.recommendationDecision ?? null,
    candidateReviewPolicy: report.researchReport?.candidateReviewPolicy ?? null,
    reviewedCandidate: report.researchReport?.candidates?.find((candidate) => candidate.rank === 1) ?? null,
    validation: report.researchReport?.validation ?? null,
    heldOutValidation: {
      status: heldOutResult?.status ?? null,
      recommendationEligible: heldOutResult?.recommendationEligible ?? null,
      candidate: heldOutResult?.candidate ?? null,
      holdoutEvidence: heldOutResult?.holdoutEvidence ?? [],
      evaluation: heldOutResult?.evaluation ?? null,
    },
    postHeldOutReport: {
      recommendationDecision: heldOutResearchReport.researchReport?.recommendationDecision ?? null,
      candidateReviewPolicy: heldOutResearchReport.researchReport?.candidateReviewPolicy ?? null,
      validation: heldOutResearchReport.researchReport?.validation ?? null,
      heldOutValidation: heldOutResearchReport.researchReport?.heldOutValidation ?? null,
      reviewedCandidate: heldOutResearchReport.researchReport?.candidates?.find((candidate) => candidate.rank === 1) ?? null,
    },
    linkedBacktests: report.researchReport?.linkedBacktests ?? [],
    runId,
    strategyId,
    dataSource: savedRunBody.data?.report?.dataSource ?? null,
    symbol: savedRunBody.data?.report?.symbols?.[0] ?? null,
    timeframe: savedRunBody.data?.report?.timeframe ?? null,
    candleCount: savedRunBody.data?.report?.candleCount ?? null,
    actualFirstCandleTime: savedRunBody.data?.report?.actualFirstCandleTime ?? null,
    actualLastCandleTime: savedRunBody.data?.report?.actualLastCandleTime ?? null,
    linkedReportEligibleCandidateCount:
      report.researchReport?.candidateReviewPolicy?.eligibleCandidateCount ?? null,
  });
});
