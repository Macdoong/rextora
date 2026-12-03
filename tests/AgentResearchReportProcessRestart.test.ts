import { spawn } from "node:child_process";
import fs from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveOwnedAgentSessionId } from "../src/lib/rextora/agent/v2/session/sessionPersistence";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";

const childMode = process.env.REXTORA_AGENT_REPORT_RESTART_CHILD === "1";
const roots: string[] = [];

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("authenticated Agent session and Search process-restart persistence", () => {
  if (childMode) {
    it("writer process creates an authenticated owner session, queued search, and linked report", async () => {
      const clientSessionId = process.env.REXTORA_AGENT_REPORT_CLIENT_SESSION;
      const otherClientSessionId = "agent_foreignreport9876";
      const resultPath = process.env.REXTORA_AGENT_REPORT_RESTART_RESULT;
      if (!clientSessionId || !resultPath) throw new Error("Report restart fixture is missing.");
      const { createUser } = await import("../src/lib/rextora/auth/userStore");
      const { createSession } = await import("../src/lib/rextora/auth/sessionStore");
      const { POST: createSearchJob } = await import("../app/api/rextora/strategy-search/route");
      const { PATCH: patchSession } = await import("../app/api/rextora/agent/session/route");
      const { saveSearchTrial } = await import("../src/lib/rextora/strategySearch/jobStore");
      const owner = await createUser({
        username: "restart_report_owner",
        displayName: "Restart Report Owner",
        role: "operator",
        password: "restart-report-owner-test-7f31",
      });
      const other = await createUser({
        username: "restart_report_other",
        displayName: "Restart Report Other",
        role: "operator",
        password: "restart-report-other-test-82ab",
      });
      const ownerToken = createSession(owner.userId).token;
      const otherToken = createSession(other.userId).token;
      const authHeaders = (token: string) => ({
        cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        origin: "http://localhost",
        "content-type": "application/json",
      });
      const from = Date.UTC(2024, 0, 1);
      const to = Date.UTC(2024, 0, 10);
      const createResponse = await createSearchJob(new Request(
        "http://localhost/api/rextora/strategy-search",
        {
          method: "POST",
          headers: { ...authHeaders(ownerToken), "Idempotency-Key": crypto.randomUUID() },
          body: JSON.stringify({
            searchVersion: "phase6",
            strategyTemplateId: "template_search_base",
            symbols: ["BTCUSDT"],
            timeframe: "15m",
            researchObjectiveKo: "BTCUSDT 15분봉에서 최대 낙폭 12% 이하, 샤프 비율 1.5 이상으로 조사해 주세요.",
            dataVersion: "synthetic-v1",
            seed: 101,
            generatorType: "random",
            maxIterations: 1,
            parameterRanges: [{ key: "ema_fast", min: 10, max: 10, step: 1, valueType: "integer" }],
            evaluationWindows: [{ id: "full", label: "full", fromOpenTime: from, toOpenTime: to, requiredForPass: true }],
            balance: 10_000,
            baseCostConfig: { feeRate: 0.0004, slippageRate: 0.0002, fundingRate: 0, applyFunding: false, applySpread: false, spreadRate: 0 },
            passPolicy: { thresholds: { minTradeCount: 0, maxMdd: -0.12 } },
            scoreWeights: { returnWeight: 1, mddWeight: 0.5, profitFactorWeight: 0.25, winRateWeight: 0.25, tradeAdequacyWeight: 0.25, negativeMonthWeight: 0.1, consistencyWeight: 0.1 },
            costStressScenarios: [{ id: "base", label: "base", requiredForPass: true, feeMultiplier: 1, slippageMultiplier: 1, fundingMultiplier: 1, spreadMultiplier: 1, costGuardKMultiplier: 1 }],
            jitterConfig: { enabled: false, sampleCount: 1, mutationScale: 0.2, seed: 1, minimumPassRate: 0, maximumScoreDropRatio: 1, parameterRanges: [{ key: "ema_fast", min: 10, max: 10, step: 1, valueType: "integer" }] },
            dataRef: { source: "binance_historical", availableFrom: from, availableTo: to },
            operatorPlan: {
              depthProfile: "standard",
              qualificationProfile: "balanced",
              qualifiedTarget: 1,
              candidateBudget: 1,
              maxExperiments: 1,
              stageBatchSize: 1,
              maxRuntimeMs: 300_000,
              minScore: null,
              searchName: "restart provenance fixture",
              errorWarningRate: 0.35,
              errorAutoPauseRate: 0.55,
              repeatedSignatureThreshold: 25,
            },
          }),
        },
      ));
      if (createResponse.status !== 201) throw new Error(`Isolated Search API create failed: ${createResponse.status}`);
      const createBody = await createResponse.json() as { data?: { id?: string } };
      const jobId = createBody.data?.id;
      if (!jobId) throw new Error("Isolated Search API did not return a job ID.");

      const { getSearchPlan, saveSearchPlan } = await import("../src/lib/rextora/strategySearch/searchPlan");
      const persistedPlan = getSearchPlan(jobId);
      const mappedSpaceId = persistedPlan?.spaces[0]?.id;
      if (!persistedPlan || !mappedSpaceId) {
        throw new Error("Isolated Search plan did not persist a canonical family.");
      }
      saveSearchPlan(jobId, {
        ...persistedPlan,
        researchHypotheses: [
          {
            titleKo: "모멘텀 지속 가설",
            hypothesisKo: "상승 모멘텀이 유지될 때 후속 수익 구간이 나타날 수 있습니다.",
            rationaleKo: "추세 지속 여부를 별도 후보 탐색으로 살펴봅니다.",
            testablePredictionKo: "연결한 탐색 영역에서 사용자의 통과 기준을 충족하는 후보가 평가될 수 있습니다.",
            falsificationCriteriaKo: "후보가 통과 기준을 충족하지 못하면 가설을 지지하지 않습니다.",
            assumptionsKo: [],
            patternSpaceId: mappedSpaceId,
            origin: "provider_model",
            status: "untested",
          },
          {
            titleKo: "미연결 변동성 가설",
            hypothesisKo: "변동성 수축 후 확장이 별도 진입 기회를 제공할 수 있습니다.",
            rationaleKo: "현재 선택한 탐색 영역이 이 개념을 충실히 나타내지 않습니다.",
            testablePredictionKo: "현재 탐색 작업에서는 이 개념을 시험했다고 볼 수 없습니다.",
            falsificationCriteriaKo: "전용 탐색 규칙이 없으므로 이번 작업으로는 검증할 수 없습니다.",
            assumptionsKo: [],
            origin: "provider_model",
            status: "untested",
          },
        ],
      });

      // Persist an isolated incomplete-evaluation failure so the fresh process
      // must reconstruct the aggregate count without inventing candidate metrics.
      saveSearchTrial({
        jobId,
        iteration: 0,
        candidateId: "restart-incomplete-evaluation",
        params: {},
        paramsHash: "restart-incomplete-evaluation-hash",
        generatorType: "random",
        parentCandidateIds: [],
        score: null,
        passed: false,
        failureReasons: [{ code: "EVALUATION_ERROR", message: "private restart fixture error" }],
        windowResults: [],
        costStressResults: [],
        jitterResults: [],
        durationMs: 0,
        createdAt: new Date().toISOString(),
      });

      const sessionId = resolveOwnedAgentSessionId(clientSessionId, owner.userId);
      const now = new Date().toISOString();
      const report = {
        objectiveKo: "BTCUSDT 15분봉 연구 작업의 상태 확인",
        scope: { symbols: ["BTCUSDT"], timeframe: "15m" },
        outcomeKo: "조작된 완료 보고서",
        experiments: {
          persistedTrialCount: 999,
          evaluatedCount: 999,
          gatePassedCount: 999,
          rejectedTrialCount: 0,
          unclassifiedFailureCount: 0,
          rejectionReasons: [],
        },
        candidates: [{
          rank: 1,
          name: "조작 후보",
          symbol: "BTCUSDT",
          timeframe: "15m",
          statusKo: "탐색 내부 게이트 통과",
          metrics: { totalReturn: 99, mdd: 0.01, tradeCount: 999 },
        }],
        validation: {
          statusKo: "사용자 검토 필수 근거 충족 · 거래 추천·권한·성과 보장 아님",
          checks: [],
          missingEvidenceKo: [],
        },
        candidateReviewPolicy: {
          version: "candidate-review-v1",
          eligibleCandidateCount: 1,
          summaryKo: "1개 후보가 필수 증거 검토를 통과했습니다.",
          criteriaKo: [],
        },
        // Browser-supplied recommendation claims must be replaced with the
        // owner-authorized decision reconstructed from persisted Search evidence.
        recommendationDecision: { kind: "RECOMMEND_FOR_USER_REVIEW", candidateRank: 1 },
      };
      const patchResponse = await patchSession(new Request(
        "http://localhost/api/rextora/agent/session",
        {
          method: "PATCH",
          headers: authHeaders(ownerToken),
          body: JSON.stringify({
            sessionId: clientSessionId,
            updatedAt: now,
            conversationTurns: [{
          id: "turn-process-restart-report",
          query: "탐색 작업 상태를 확인해 주세요",
          response: {
            intentType: "recommend_next",
            conclusionKo: "탐색 작업이 생성됐습니다.",
            explanationKo: "아직 실행 결과는 없습니다.",
            interpretationKo: "",
            interpretationSource: "local",
            facts: [{ labelKo: "실험 퍼널", value: "평가 999개 · 통과 999개", source: "strategy_search_jobs", fetchedAt: now }],
            researchReport: report,
            actions: [],
            safetyBlocked: false,
            respondedAt: now,
            scope: { route: "/strategy-search", jobId, symbol: "BTCUSDT", timeframe: "15m" },
          } as never,
          error: null,
          timestamp: now,
            }],
          }),
        },
      ));
      if (patchResponse.status !== 200) throw new Error(`Authenticated session PATCH failed: ${patchResponse.status}`);
      const patchBody = await patchResponse.json() as { applied?: boolean };
      if (!patchBody.applied) throw new Error("Isolated report fixture was not persisted.");
      const foreignPatchResponse = await patchSession(new Request(
        "http://localhost/api/rextora/agent/session",
        {
          method: "PATCH",
          headers: authHeaders(otherToken),
          body: JSON.stringify({
            sessionId: otherClientSessionId,
            updatedAt: now,
            conversationTurns: [{
              id: "turn-foreign-job-report",
              query: "다른 사용자의 탐색을 요약해 주세요",
              response: {
                intentType: "recommend_next",
                conclusionKo: "가짜 보고서",
                explanationKo: "다른 사용자의 작업을 참조합니다.",
                facts: [{ labelKo: "실험 퍼널", value: "평가 999개", source: "strategy_search_jobs", fetchedAt: now }],
                researchReport: report,
                actions: [],
                safetyBlocked: false,
                respondedAt: now,
                scope: { route: "/strategy-search", jobId, symbol: "BTCUSDT", timeframe: "15m" },
              } as never,
              error: null,
              timestamp: now,
            }],
          }),
        },
      ));
      if (foreignPatchResponse.status !== 200) throw new Error("Foreign-job session patch failed unexpectedly.");
      fs.writeFileSync(resultPath, JSON.stringify({ clientSessionId, otherClientSessionId, ownerUserId: owner.userId, otherUserId: other.userId, ownerToken, otherToken, jobId, mappedSpaceId }), "utf8");
    }, 30_000);

    it("fresh reader process reloads authenticated session and Search API state with ownership enforced", async () => {
      const clientSessionId = process.env.REXTORA_AGENT_REPORT_CLIENT_SESSION;
      const resultPath = process.env.REXTORA_AGENT_REPORT_RESTART_RESULT;
      if (!clientSessionId || !resultPath) throw new Error("Report restart reader fixture is incomplete.");
      const fixture = JSON.parse(fs.readFileSync(resultPath, "utf8")) as { ownerUserId: string; otherUserId: string; ownerToken: string; otherToken: string; jobId: string; otherClientSessionId: string; mappedSpaceId: string };
      const { GET: getAgentSession } = await import("../app/api/rextora/agent/session/route");
      const { GET: getSearchJob } = await import("../app/api/rextora/strategy-search/[jobId]/route");
      const { GET: listSearchJobs } = await import("../app/api/rextora/strategy-search/route");
      const { readAgentEvents } = await import("../src/lib/rextora/agent/v2/events/eventStore");
      const { getSearchPlan } = await import("../src/lib/rextora/strategySearch/searchPlan");
      const { listOwnedAgentSessions } = await import("../src/lib/rextora/agent/v2/session/sessionPersistence");
      const cookie = (token: string) => ({ cookie: `${AUTH_SESSION_COOKIE}=${token}` });
      const sessionUrl = `http://localhost/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`;
      const ownerSessionResponse = await getAgentSession(new Request(sessionUrl, { headers: cookie(fixture.ownerToken) }));
      const eventsAfterFirstRead = readAgentEvents(
        resolveOwnedAgentSessionId(clientSessionId, fixture.ownerUserId),
      ).length;
      const repeatedOwnerSessionResponse = await getAgentSession(new Request(sessionUrl, { headers: cookie(fixture.ownerToken) }));
      const eventsAfterRepeatedRead = readAgentEvents(
        resolveOwnedAgentSessionId(clientSessionId, fixture.ownerUserId),
      ).length;
      const otherSessionResponse = await getAgentSession(new Request(sessionUrl, { headers: cookie(fixture.otherToken) }));
      const foreignClaimSessionResponse = await getAgentSession(new Request(
        `http://localhost/api/rextora/agent/session?sessionId=${encodeURIComponent(fixture.otherClientSessionId)}`,
        { headers: cookie(fixture.otherToken) },
      ));
      const ownerSessionBody = await ownerSessionResponse.json() as { session?: { sessionId: string; conversationTurns: Array<{ response?: Record<string, unknown> }> } };
      const repeatedOwnerSessionBody = await repeatedOwnerSessionResponse.json() as { session?: { sessionId: string; conversationTurns: Array<{ response?: Record<string, unknown> }> } };
      const otherSessionBody = await otherSessionResponse.json() as { session?: { conversationTurns: Array<{ response?: Record<string, unknown> }> } };
      const foreignClaimSessionBody = await foreignClaimSessionResponse.json() as { session?: { conversationTurns: Array<{ response?: Record<string, unknown> }> } };
      const ownerSearchResponse = await getSearchJob(new Request(`http://localhost/api/rextora/strategy-search/${fixture.jobId}`, { headers: cookie(fixture.ownerToken) }), { params: Promise.resolve({ jobId: fixture.jobId }) });
      const otherSearchResponse = await getSearchJob(new Request(`http://localhost/api/rextora/strategy-search/${fixture.jobId}`, { headers: cookie(fixture.otherToken) }), { params: Promise.resolve({ jobId: fixture.jobId }) });
      const ownerListResponse = await listSearchJobs(new Request("http://localhost/api/rextora/strategy-search", { headers: cookie(fixture.ownerToken) }));
      const otherListResponse = await listSearchJobs(new Request("http://localhost/api/rextora/strategy-search", { headers: cookie(fixture.otherToken) }));
      const ownerSearchBody = await ownerSearchResponse.json() as { data?: { id?: string; ownerUserId?: string; status?: string } };
      const persistedSearchPlan = getSearchPlan(fixture.jobId);
      const otherSearchBody = await otherSearchResponse.json() as { code?: string };
      const ownerListBody = await ownerListResponse.json() as { data?: Array<{ id: string }> };
      const otherListBody = await otherListResponse.json() as { data?: Array<{ id: string }> };
      const ownerSessionId = resolveOwnedAgentSessionId(clientSessionId, fixture.ownerUserId);
      const otherSessionId = resolveOwnedAgentSessionId(clientSessionId, fixture.otherUserId);
      const ownerSession = ownerSessionBody.session;
      const otherSession = otherSessionBody.session;
      const foreignClaimSession = foreignClaimSessionBody.session;
      const response = ownerSession?.conversationTurns[0]?.response;
      const repeatedResponse = repeatedOwnerSessionBody.session?.conversationTurns[0]?.response;
      const stableFactContent = (facts: unknown) => Array.isArray(facts)
        ? facts.map((fact) => {
            if (!fact || typeof fact !== "object") return fact;
            const { fetchedAt: _fetchedAt, ...stableFact } = fact as Record<string, unknown>;
            return stableFact;
          })
        : facts;
      fs.writeFileSync(path.join(path.dirname(resultPath), "reader-result.json"), JSON.stringify({
        ownerSessionStatus: ownerSessionResponse.status,
        repeatedOwnerSessionStatus: repeatedOwnerSessionResponse.status,
        repeatedReportStable: JSON.stringify(ownerSessionBody.session?.conversationTurns[0]?.response?.researchReport) ===
          JSON.stringify(repeatedOwnerSessionBody.session?.conversationTurns[0]?.response?.researchReport),
        repeatedFactsStable: JSON.stringify(stableFactContent(response?.facts)) ===
          JSON.stringify(stableFactContent(repeatedResponse?.facts)),
        repeatedTurnCount: repeatedOwnerSessionBody.session?.conversationTurns.length ?? null,
        eventCountAfterFirstRead: eventsAfterFirstRead,
        eventCountAfterRepeatedRead: eventsAfterRepeatedRead,
        otherSessionStatus: otherSessionResponse.status,
        sessionId: ownerSession?.sessionId ?? null,
        otherSessionId: otherSession?.sessionId ?? null,
        responseFact: response?.facts instanceof Array ? (response.facts[0] as { value?: string } | undefined)?.value : null,
        responseConclusion: response?.conclusionKo ?? null,
        report: response?.researchReport,
        reportValidationStatusKo: (response?.researchReport as { validation?: { statusKo?: string } } | undefined)?.validation?.statusKo ?? null,
        reportEligibleCandidateCount: (response?.researchReport as { candidateReviewPolicy?: { eligibleCandidateCount?: number } } | undefined)?.candidateReviewPolicy?.eligibleCandidateCount ?? null,
        sessionJobId: (response?.scope as { jobId?: string } | undefined)?.jobId ?? null,
        persistedObjective: persistedSearchPlan?.researchObjectiveKo ?? null,
        persistedSpaceIds: persistedSearchPlan?.spaces.map((space) => space.id) ?? [],
        ownerSearchStatus: ownerSearchResponse.status,
        ownerSearchId: ownerSearchBody.data?.id ?? null,
        ownerSearchOwner: ownerSearchBody.data?.ownerUserId ?? null,
        ownerSearchState: ownerSearchBody.data?.status ?? null,
        ownerListIds: (ownerListBody.data ?? []).map((item) => item.id),
        ownerListStatus: ownerListResponse.status,
        otherSearchStatus: otherSearchResponse.status,
        otherSearchCode: otherSearchBody.code ?? null,
        otherListStatus: otherListResponse.status,
        otherListIds: (otherListBody.data ?? []).map((item) => item.id),
        ownerList: listOwnedAgentSessions(fixture.ownerUserId).map((item) => item.sessionId),
        otherList: listOwnedAgentSessions(fixture.otherUserId).map((item) => item.sessionId),
        otherSessionHasReport: Boolean(otherSession?.conversationTurns[0]?.response?.researchReport),
        foreignClaimSessionStatus: foreignClaimSessionResponse.status,
        foreignClaimHasReport: Boolean(foreignClaimSession?.conversationTurns[0]?.response?.researchReport),
        foreignClaimFacts: foreignClaimSession?.conversationTurns[0]?.response?.facts ?? [],
        foreignClaimConclusion: foreignClaimSession?.conversationTurns[0]?.response?.conclusionKo ?? null,
      }), "utf8");
    }, 30_000);
  } else {
    it("reloads the owner session, linked Search job, and report through authenticated APIs after writer exit", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-report-restart-"));
      roots.push(root);
      const sessionsRoot = path.join(root, "sessions");
      const resultPath = path.join(root, "writer-fixture.json");
      fs.mkdirSync(sessionsRoot, { recursive: true });
      const clientSessionId = "agent_restartreport123";
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");

      async function runChild(testName: string) {
        const child = spawn(
          process.execPath,
          [vitestBin, "run", "tests/AgentResearchReportProcessRestart.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", testName],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
              REXTORA_DATA_DIR: root,
              REXTORA_AGENT_SESSIONS_DIR: sessionsRoot,
              REXTORA_AGENT_REPORT_RESTART_CHILD: "1",
              REXTORA_AGENT_REPORT_CLIENT_SESSION: clientSessionId,
              REXTORA_AGENT_REPORT_RESTART_RESULT: resultPath,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        const output: string[] = [];
        child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        const exitCode = await new Promise<number>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", (code) => resolve(code ?? -1));
        });
        expect(exitCode, output.join("")).toBe(0);
      }

      await runChild("writer process");
      await runChild("fresh reader process");
      const restored = JSON.parse(fs.readFileSync(path.join(root, "reader-result.json"), "utf8")) as {
        ownerSessionStatus: number;
        repeatedOwnerSessionStatus: number;
        repeatedReportStable: boolean;
        repeatedFactsStable: boolean;
        repeatedTurnCount: number | null;
        eventCountAfterFirstRead: number;
        eventCountAfterRepeatedRead: number;
        otherSessionStatus: number;
        sessionId: string | null;
        otherSessionId: string | null;
        responseFact: string | null;
        responseConclusion: string | null;
        report?: {
          objectiveKo?: string;
          outcomeKo?: string;
          researchHypotheses?: Array<{
            titleKo?: string;
            origin?: string;
            patternSpaceId?: string | null;
            patternSpaceLabelKo?: string | null;
            searchSpaceStatusKo?: string;
            searchEvaluatedCount?: number | null;
            searchSpaceEvidence?: { coverage?: string };
            outcomeEvaluation?: unknown;
          }>;
          experiments?: {
            persistedTrialCount?: number;
            evaluatedCount?: number | null;
            gatePassedCount?: number;
          unverifiedIdentityCount?: number;
          incompleteEvaluationCount?: number;
            rejectedTrialCount?: number;
            unclassifiedFailureCount?: number;
          };
        settingProvenance?: {
          status?: string;
          unresolvedRequirements?: string[];
          explicitRequirements?: Array<{
            key: string;
            requestedValueKo: string;
            appliedValueKo: string | null;
            status: string;
          }>;
        };
          candidates?: Array<{ name?: string; metrics?: { totalReturn?: number | null } }>;
          scope?: { symbols?: string[]; timeframe?: string };
          rejectedTrials?: Array<unknown>;
          validation?: { statusKo?: string };
          candidateReviewPolicy?: { eligibleCandidateCount?: number };
          recommendationDecision?: { kind?: string; candidateRank?: number | null };
        };
        reportValidationStatusKo: string | null;
        reportEligibleCandidateCount: number | null;
        sessionJobId: string | null;
        persistedObjective: string | null;
        persistedSpaceIds: string[];
        ownerSearchStatus: number;
        ownerSearchId: string | null;
        ownerSearchOwner: string | null;
        ownerSearchState: string | null;
        ownerListIds: string[];
        ownerListStatus: number;
        otherSearchStatus: number;
        otherSearchCode: string | null;
        otherListStatus: number;
        otherListIds: string[];
        ownerList: string[];
        otherList: string[];
        otherSessionHasReport: boolean;
        foreignClaimSessionStatus: number;
        foreignClaimHasReport: boolean;
        foreignClaimFacts: Array<{ source?: string; value?: string }>;
        foreignClaimConclusion: string | null;
      };
      const fixture = JSON.parse(fs.readFileSync(resultPath, "utf8")) as { ownerUserId: string; otherUserId: string; jobId: string; mappedSpaceId: string };
      const ownerSessionId = resolveOwnedAgentSessionId(clientSessionId, fixture.ownerUserId);
      const otherSessionId = resolveOwnedAgentSessionId(clientSessionId, fixture.otherUserId);
      expect(restored.ownerSessionStatus).toBe(200);
      expect(restored.repeatedOwnerSessionStatus).toBe(200);
      expect(restored.repeatedReportStable).toBe(true);
      expect(restored.repeatedFactsStable).toBe(true);
      expect(restored.repeatedTurnCount).toBe(1);
      expect(restored.eventCountAfterRepeatedRead).toBe(restored.eventCountAfterFirstRead);
      expect(restored.otherSessionStatus).toBe(200);
      expect(restored.sessionId).toBe(ownerSessionId);
      expect(restored.responseFact).not.toContain("999");
      expect(restored.responseConclusion).not.toBe("조작된 완료 보고서");
      expect(restored.sessionJobId).toBe(fixture.jobId);
      expect(restored.persistedObjective).toBe("BTCUSDT 15분봉에서 최대 낙폭 12% 이하, 샤프 비율 1.5 이상으로 조사해 주세요.");
      expect(restored.persistedSpaceIds).toContain(fixture.mappedSpaceId);
      expect(restored.report).toMatchObject({
        objectiveKo: "BTCUSDT 15분봉에서 최대 낙폭 12% 이하, 샤프 비율 1.5 이상으로 조사해 주세요.",
        scope: { symbols: ["BTCUSDT"], timeframe: "15m" },
        experiments: {
          persistedTrialCount: 1,
          evaluatedCount: null,
          gatePassedCount: 0,
          unverifiedIdentityCount: 1,
          incompleteEvaluationCount: 0,
          rejectedTrialCount: 1,
          unclassifiedFailureCount: 1,
        },
        candidates: [],
        rejectedTrials: [],
      });
      expect(restored.report?.outcomeKo).not.toBe("조작된 완료 보고서");
      expect(restored.report?.researchHypotheses).toEqual(expect.arrayContaining([
        expect.objectContaining({
          titleKo: "모멘텀 지속 가설",
          origin: "provider_model",
          patternSpaceLabelKo: "EMA 추세",
        }),
        expect.objectContaining({
          titleKo: "미연결 변동성 가설",
          origin: "provider_model",
          patternSpaceLabelKo: "탐색 영역 연결 없음",
          searchSpaceStatusKo: "탐색 영역 미연결",
          searchEvaluatedCount: null,
          searchSpaceEvidence: expect.objectContaining({ coverage: "not_mapped" }),
        }),
      ]));
      const unlinkedHypothesis = restored.report?.researchHypotheses?.find(
        (hypothesis) => hypothesis.titleKo === "미연결 변동성 가설",
      );
      expect(unlinkedHypothesis).not.toHaveProperty("outcomeEvaluation");
      expect(restored.report?.recommendationDecision).toEqual({
        kind: "NO_RECOMMENDATION",
        candidateRank: null,
      });
      expect(restored.reportValidationStatusKo).toBe("근거 부족");
      expect(restored.reportEligibleCandidateCount).toBe(0);
      expect(restored.report?.validation?.statusKo).toBe("근거 부족");
      expect(restored.report?.candidateReviewPolicy?.eligibleCandidateCount).toBe(0);
      expect(restored.report?.candidates?.some((item) => item.name === "조작 후보")).toBe(false);
      expect(restored.report?.settingProvenance).toMatchObject({
        status: "partial",
        unresolvedRequirements: expect.arrayContaining(["샤프 비율 조건"]),
        explicitRequirements: expect.arrayContaining([
          expect.objectContaining({ key: "symbol", requestedValueKo: "BTCUSDT", appliedValueKo: "BTCUSDT", status: "applied" }),
          expect.objectContaining({ key: "timeframe", requestedValueKo: "15m", appliedValueKo: "15m", status: "applied" }),
          expect.objectContaining({ key: "maxMdd", requestedValueKo: "12%", appliedValueKo: "12%", status: "applied" }),
        ]),
      });
      expect(restored.responseFact).not.toContain("999");
      expect(restored.ownerSearchStatus).toBe(200);
      expect(restored.ownerSearchId).toBe(fixture.jobId);
      expect(restored.ownerSearchOwner).toBe(fixture.ownerUserId);
      expect(restored.ownerSearchState).toBe("queued");
      expect(restored.ownerListStatus).toBe(200);
      expect(restored.ownerListIds.filter((id) => id === fixture.jobId)).toHaveLength(1);
      expect(restored.otherSearchStatus).toBe(404);
      expect(restored.otherSearchCode).toBe("JOB_NOT_FOUND");
      expect(restored.otherListStatus).toBe(200);
      expect(restored.otherListIds).not.toContain(fixture.jobId);
      expect(restored.ownerList).toContain(ownerSessionId);
      expect(restored.ownerList).not.toContain(otherSessionId);
      expect(restored.otherList).toContain(otherSessionId);
      expect(restored.otherList).toContain(
        resolveOwnedAgentSessionId(fixture.otherClientSessionId, fixture.otherUserId),
      );
      expect(restored.otherList).toHaveLength(2);
      expect(restored.otherSessionHasReport).toBe(false);
      expect(restored.foreignClaimSessionStatus).toBe(200);
      expect(restored.foreignClaimHasReport).toBe(false);
      expect(restored.foreignClaimFacts).toEqual([]);
      expect(restored.foreignClaimConclusion).toBe("연결된 저장 탐색 작업을 확인할 수 없습니다.");
      expect(fs.existsSync(path.join(sessionsRoot, `${ownerSessionId}.write-lock`))).toBe(false);
    }, 60_000);
  }
});
