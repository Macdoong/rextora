import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildSearchPlanDraft,
  resolveSearchPlanResearchObjective,
  searchPlanDraftToFacts,
} from "@/src/lib/rextora/agent/searchPlanDraft";
import { searchPlanToAgentPlan } from "@/src/lib/rextora/agent/planDrafts";
import { buildNewSearchPlan } from "@/src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import {
  createStrategySearchJobApi,
  resumeStrategySearchJobApi,
  startStrategySearchJobApi,
  setStrategySearchApiStoreOptionsForTests,
} from "@/src/lib/rextora/strategySearch/jobApiService";
import { getSearchJob } from "@/src/lib/rextora/strategySearch/jobStore";
import { getSearchPlan, saveSearchPlan } from "@/src/lib/rextora/strategySearch/searchPlan";
import { getJobExecutionProfile } from "@/src/lib/rextora/strategySearch/jobExecutionProfile";
import { isSearchObjectiveProvenanceCurrent } from "@/src/lib/rextora/strategySearch/searchObjectiveProvenance";
import { hasVerifiedObjectiveConstraints } from "@/src/lib/rextora/agent/v2/research/candidateReviewPolicy";
import {
  markSearchJobCompleted,
  markSearchJobPaused,
  markSearchJobRunning,
  requestPauseSearchJob,
} from "@/src/lib/rextora/strategySearch/jobStore";
import { getReusableCompletedSearch } from "@/src/lib/rextora/agent/completedSearchReuse";
import { executeTool } from "@/src/lib/rextora/agent/v2/tools";
import { handleSearchCreate } from "@/src/lib/rextora/agent/v2/tools/execHandlers";
import { applyReusableSearchContext } from "@/src/lib/rextora/agent/reusableSearchContext";
import { parseStrategySearchDraftQuery } from "@/components/rextora/strategySearch/draftQuery";
import { buildEvaluationWindowPlans } from "@/src/lib/rextora/strategySearch/windowPlanner";

describe("explicit AI research objective handoff", () => {
  const objective = "낮은 낙폭을 우선해 BTC 15분봉을 조사해 주세요.";

  it("keeps the user-provided objective visible in the legacy approval draft and command", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTC",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });
    const approval = searchPlanToAgentPlan(draft);
    const facts = searchPlanDraftToFacts(draft);

    expect(draft.researchObjectiveKo).toBe(objective);
    expect(approval.fields.find((field) => field.key === "objective")?.value).toBe(objective);
    expect(approval.typedCommand?.parameters.researchObjectiveKo).toBe(objective);
    expect(facts.find((item) => item.labelKo === "사용자 연구 목표")?.value).toBe(objective);
  });

  it("carries the objective in the V2 create tool arguments without changing the search request hash", () => {
    const withObjective = buildNewSearchPlan({ symbol: "BTCUSDT", timeframe: "15m", researchObjectiveKo: objective });
    const withoutObjective = buildNewSearchPlan({ symbol: "BTCUSDT", timeframe: "15m" });

    expect(withObjective.steps[0]?.arguments.researchObjectiveKo).toBe(objective);
    expect(withObjective.steps[0]?.arguments.createBody).toEqual(withoutObjective.steps[0]?.arguments.createBody);
    expect(withObjective.requestHash).toBe(withoutObjective.requestHash);
  });

  it("maps only explicit numeric guardrails from the objective into the validated pass policy", () => {
    const objective = "최대 낙폭 12% 이하, 최소 거래 30회 이상, 최소 수익률 5% 이상으로 BTC를 조사해 주세요.";
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });
    const body = draft.createBody as {
      passPolicy: { thresholds: { maxMdd: number; minTradeCount: number; minTotalReturn: number } };
    };

    expect(draft.interpretedConstraints).toEqual([
      { key: "maxMdd", value: "12" },
      { key: "minTradeCount", value: "30" },
      { key: "minTotalReturn", value: "5" },
    ]);
    expect(body.passPolicy.thresholds).toMatchObject({
      maxMdd: -0.12,
      minTradeCount: 30,
      minTotalReturn: 0.05,
    });
    expect(draft.unresolvedConstraintTerms).toEqual([]);
    expect(draft.whySettings.filter((item) => ["maxMdd", "minTradeCount", "minTotalReturn"].includes(item.key)))
      .toHaveLength(3);
    expect(draft.validationOk).toBe(true);

    const v2 = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: objective,
    });
    const v2Body = v2.steps[0]?.arguments.createBody as typeof body;
    expect(v2Body.passPolicy.thresholds).toMatchObject(body.passPolicy.thresholds);
    expect(v2.requestHash).not.toBe(buildNewSearchPlan({ symbol: "BTCUSDT", timeframe: "15m" }).requestHash);
  });

  it("accepts stricter persisted numeric guardrails while rejecting more permissive ones", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-objective-strict-thresholds-"));
    try {
      const researchObjectiveKo =
        "BTCUSDT 15분봉 최대 낙폭 12% 이하, 최소 거래 30회 이상, 최소 수익률 5% 이상, 최소 승률 55% 이상으로 조사해 주세요.";
      const createWithThresholds = (thresholds: {
        maxMdd: number;
        minTradeCount: number;
        minTotalReturn: number;
        minWinRate: number;
      }) => {
        const draft = buildSearchPlanDraft({
          requestedSymbol: "BTCUSDT",
          requestedTimeframe: "15m",
          researchObjectiveKo,
        });
        const body = draft.createBody as {
          passPolicy: { thresholds: typeof thresholds };
        };
        body.passPolicy.thresholds = thresholds;
        return createStrategySearchJobApi(draft.createBody, {
          rootDir,
          ownerUserId: "objective-strict-threshold-owner",
          researchObjectiveKo,
          settingSourceSnapshot: draft.whySettings.map((setting) => ({
            key: setting.key,
            value: setting.value,
            reasonKo: setting.reasonKo,
            source: setting.source,
          })),
        });
      };

      const stricter = createWithThresholds({
        maxMdd: -0.08,
        minTradeCount: 40,
        minTotalReturn: 0.06,
        minWinRate: 0.6,
      });
      const stricterPlan = getSearchPlan(stricter.id, { rootDir });
      expect(stricterPlan?.settingProvenance?.explicitRequirements).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: "maxMdd", status: "applied" }),
          expect.objectContaining({ key: "minTradeCount", status: "applied" }),
          expect.objectContaining({ key: "minTotalReturn", status: "applied" }),
          expect.objectContaining({ key: "minWinRate", status: "applied" }),
        ]),
      );
      expect(stricterPlan?.settingProvenance?.settingSources).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: "maxMdd", origin: "user_requirement", status: "applied" }),
          expect.objectContaining({ key: "minTradeCount", origin: "user_requirement", status: "applied" }),
          expect.objectContaining({ key: "minTotalReturn", origin: "user_requirement", status: "applied" }),
          expect.objectContaining({ key: "minWinRate", origin: "user_requirement", status: "applied" }),
        ]),
      );

      const permissive = createWithThresholds({
        maxMdd: -0.2,
        minTradeCount: 20,
        minTotalReturn: 0.04,
        minWinRate: 0.5,
      });
      const permissivePlan = getSearchPlan(permissive.id, { rootDir });
      expect(permissivePlan?.settingProvenance?.explicitRequirements).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: "maxMdd", status: "not_applied" }),
          expect.objectContaining({ key: "minTradeCount", status: "not_applied" }),
          expect.objectContaining({ key: "minTotalReturn", status: "not_applied" }),
          expect.objectContaining({ key: "minWinRate", status: "not_applied" }),
        ]),
      );

      const alteredSnapshotDraft = buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "15m",
        researchObjectiveKo,
      });
      const alteredSnapshotBody = alteredSnapshotDraft.createBody as {
        passPolicy: { thresholds: { maxMdd: number } };
      };
      alteredSnapshotBody.passPolicy.thresholds.maxMdd = -0.08;
      const alteredSnapshotJob = createStrategySearchJobApi(alteredSnapshotDraft.createBody, {
        rootDir,
        ownerUserId: "objective-strict-threshold-owner",
        researchObjectiveKo,
        settingSourceSnapshot: alteredSnapshotDraft.whySettings.map((setting) => ({
          key: setting.key,
          value: setting.key === "maxMdd" ? "8" : setting.value,
          reasonKo: setting.reasonKo,
          source: setting.source,
        })),
      });
      const alteredSnapshotPlan = getSearchPlan(alteredSnapshotJob.id, { rootDir });
      expect(alteredSnapshotPlan?.settingProvenance?.explicitRequirements).toEqual(
        expect.arrayContaining([expect.objectContaining({ key: "maxMdd", status: "applied" })]),
      );
      expect(alteredSnapshotPlan?.settingProvenance?.settingSources).toEqual(
        expect.arrayContaining([expect.objectContaining({
          key: "maxMdd",
          origin: "unknown",
          status: "mismatch",
        })]),
      );
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("rejects an unsupported hard requirement at the Search-create boundary before persisting a job", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-objective-create-gate-"));
    setStrategySearchApiStoreOptionsForTests({ rootDir });
    try {
      const researchObjectiveKo = "BTCUSDT 1시간봉에서 거래당 위험을 최대 1%로 제한해 주세요.";
      const ordinaryDraft = buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "1h",
      });

      await expect(handleSearchCreate({
        createBody: ordinaryDraft.createBody,
        researchObjectiveKo,
      }, {
        sessionId: "objective-create-gate-session",
        userId: "objective-create-gate-owner",
        userRole: "operator",
        approved: true,
        approvalId: "objective-create-gate-approval",
      })).rejects.toThrow(/거래당 위험 한도 조건/);

      expect(fs.existsSync(path.join(rootDir, "jobs"))).toBe(false);
    } finally {
      setStrategySearchApiStoreOptionsForTests(null);
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("rejects an unsupported volatility bound before creating Search work", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-volatility-gate-"));
    setStrategySearchApiStoreOptionsForTests({ rootDir });
    try {
      const objective = "BTCUSDT 1h, keep annualized volatility below 20%.";
      const ordinaryDraft = buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "1h",
      });

      await expect(handleSearchCreate({
        createBody: ordinaryDraft.createBody,
        researchObjectiveKo: objective,
      }, {
        sessionId: "objective-volatility-gate-session",
        userId: "objective-volatility-gate-owner",
        userRole: "operator",
        approved: true,
        approvalId: "objective-volatility-gate-approval",
      })).rejects.toThrow(/변동성 한도 조건/);

      expect(fs.existsSync(path.join(rootDir, "jobs"))).toBe(false);
    } finally {
      setStrategySearchApiStoreOptionsForTests(null);
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("rejects a long-only objective at the AI Search-create boundary before persisting a mixed-direction plan", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-objective-direction-gate-"));
    setStrategySearchApiStoreOptionsForTests({ rootDir });
    try {
      const researchObjectiveKo = "BTCUSDT 1시간봉에서 공매도를 하지 말고 롱 전략만 조사해 주세요.";
      const ordinaryDraft = buildSearchPlanDraft({ requestedSymbol: "BTCUSDT", requestedTimeframe: "1h" });

      await expect(handleSearchCreate({
        createBody: ordinaryDraft.createBody,
        researchObjectiveKo,
      }, {
        sessionId: "objective-direction-gate-session",
        userId: "objective-direction-gate-owner",
        userRole: "operator",
        approved: true,
        approvalId: "objective-direction-gate-approval",
      })).rejects.toThrow(/방향 제한 조건/);
      expect(fs.existsSync(path.join(rootDir, "jobs"))).toBe(false);
    } finally {
      setStrategySearchApiStoreOptionsForTests(null);
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("rejects a Sharpe-maximization request when the ranking score has no Sharpe objective weight", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-objective-ranking-gate-"));
    setStrategySearchApiStoreOptionsForTests({ rootDir });
    try {
      const researchObjectiveKo = "BTCUSDT 1시간봉에서 샤프 비율을 최대화해 주세요.";
      const ordinaryDraft = buildSearchPlanDraft({ requestedSymbol: "BTCUSDT", requestedTimeframe: "1h" });

      await expect(handleSearchCreate({
        createBody: ordinaryDraft.createBody,
        researchObjectiveKo,
      }, {
        sessionId: "objective-ranking-gate-session",
        userId: "objective-ranking-gate-owner",
        userRole: "operator",
        approved: true,
        approvalId: "objective-ranking-gate-approval",
      })).rejects.toThrow(/최적화 목표 미지원/);
      expect(fs.existsSync(path.join(rootDir, "jobs"))).toBe(false);
    } finally {
      setStrategySearchApiStoreOptionsForTests(null);
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("blocks starting a legacy objective-backed job when its persisted provenance has unresolved requirements", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-objective-start-gate-"));
    try {
      const researchObjectiveKo = "샤프 비율 1.5 이상인 전략을 조사해 주세요.";
      const draft = buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "15m",
        researchObjectiveKo,
      });
      const job = createStrategySearchJobApi(draft.createBody, {
        rootDir,
        ownerUserId: "objective-start-gate-owner",
        researchObjectiveKo,
      });

      expect(() => startStrategySearchJobApi(job.id, { storeOptions: { rootDir } }))
        .toThrow(/필수 조건이 저장된 탐색 설정에서 확인되지 않아 실행을 차단/);
      expect(getSearchJob(job.id, { rootDir })?.status).toBe("queued");
      markSearchJobRunning(job.id, { rootDir });
      requestPauseSearchJob(job.id, { rootDir });
      markSearchJobPaused(job.id, { rootDir });
      expect(() => resumeStrategySearchJobApi(job.id, { storeOptions: { rootDir } }))
        .toThrow(/필수 조건이 저장된 탐색 설정에서 확인되지 않아 실행을 차단/);
      expect(getSearchJob(job.id, { rootDir })?.status).toBe("paused");
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("blocks starting an objective-backed job when an explicit numeric setting was not applied", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-objective-unapplied-gate-"));
    try {
      const researchObjectiveKo = "BTCUSDT 15분봉 최대 낙폭 10% 이하로 조사해 주세요.";
      const ordinaryDraft = buildSearchPlanDraft({ requestedSymbol: "BTCUSDT", requestedTimeframe: "15m" });
      const job = createStrategySearchJobApi(ordinaryDraft.createBody, {
        rootDir,
        ownerUserId: "objective-unapplied-gate-owner",
        researchObjectiveKo,
      });
      const plan = getSearchPlan(job.id, { rootDir });
      expect(plan?.settingProvenance?.explicitRequirements).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: "maxMdd", status: "not_applied" }),
      ]));

      expect(() => startStrategySearchJobApi(job.id, { storeOptions: { rootDir } }))
        .toThrow(/필수 조건이 저장된 탐색 설정에서 확인되지 않아 실행을 차단/);
      expect(getSearchJob(job.id, { rootDir })?.status).toBe("queued");
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it.each([
    ["거래당 위험을 최대 1%로 제한해 주세요.", "거래당 위험 한도 조건"],
    ["거래당 위험은 계좌의 1%로 제한해 주세요.", "거래당 위험 한도 조건"],
    ["risk per trade is 1% of account equity.", "거래당 위험 한도 조건"],
    ["최대 거래당 위험 1%로 제한해 주세요.", "거래당 위험 한도 조건"],
    ["risk per trade at most 1%.", "거래당 위험 한도 조건"],
    ["1% 이하 거래당 위험을 적용해 주세요.", "거래당 위험 한도 조건"],
    ["최대 포지션 크기 5%로 조사해 주세요.", "포지션 규모 조건"],
    ["position size at most 5%.", "포지션 규모 조건"],
    ["거래당 손절 2% 이하로 조사해 주세요.", "손절 기준 조건"],
    ["손절을 2 ATR로 제한해 주세요.", "손절 기준 조건"],
    ["2 ATR stop loss.", "손절 기준 조건"],
    ["take profit at least 4%.", "익절 기준 조건"],
    ["take profit target 3 ATR.", "익절 기준 조건"],
    ["4% take profit target.", "익절 기준 조건"],
    ["하루 최대 손실 2%로 제한해 주세요.", "일일 손실 한도 조건"],
    ["daily loss limit 2%.", "일일 손실 한도 조건"],
    ["Daily loss must not exceed 5% for BTCUSDT.", "일일 손실 한도 조건"],
    ["하루 손실은 5%를 넘지 않도록 BTCUSDT를 조사해 주세요.", "일일 손실 한도 조건"],
    ["BTCUSDT strategy with beta below 1.2.", "베타 한도 조건"],
    ["BTCUSDT strategy with beta < 1.2.", "베타 한도 조건"],
    ["Keep correlation to BTCUSDT under 0.7.", "상관관계 한도 조건"],
    ["Keep correlation to BTCUSDT less than 0.7.", "상관관계 한도 조건"],
    ["CVaR no more than 10%.", "꼬리 손실 한도 조건"],
    ["Require a risk/reward ratio of at least 2.", "손익비 조건"],
    ["Maximum portfolio exposure 50%.", "자산 노출 한도 조건"],
  ])("blocks an unsupported explicit risk or execution limit: %s", (request, expectedUnresolved) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "1h",
      researchObjectiveKo: request,
    });

    expect(draft.validationOk).toBe(false);
    expect(draft.unresolvedConstraintTerms).toContain(expectedUnresolved);
    expect(draft.unresolvedConstraintTerms).not.toContain("최대 거래 횟수 상한 조건");
    expect(draft.unresolvedConstraintTerms).not.toContain("최소 거래 조건");
    expect(draft.interpretedConstraints).toEqual([]);
  });

  it("continues to identify an unsupported maximum trade-count limit separately", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "1h",
      researchObjectiveKo: "최대 거래 횟수 20회로 조사해 주세요.",
    });

    expect(draft.validationOk).toBe(false);
    expect(draft.unresolvedConstraintTerms).toContain("최대 거래 횟수 상한 조건");
    expect(draft.unresolvedConstraintTerms).not.toContain("최소 거래 조건");
  });

  it("blocks an unsupported explicit volatility ceiling instead of silently dropping it", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "1h",
      researchObjectiveKo: "BTCUSDT 1h, keep annualized volatility below 20%.",
    });

    expect(draft.validationOk).toBe(false);
    expect(draft.unresolvedConstraintTerms).toContain("변동성 한도 조건");
  });

  it("persists the reviewed thresholds, objective, and owner in an isolated queued job", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-objective-"));
    try {
      const objective = "최대 낙폭 12% 이하, 최소 거래 30회 이상으로 조사해 주세요.";
      const draft = buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "15m",
        researchObjectiveKo: objective,
      });
      const job = createStrategySearchJobApi(draft.createBody, {
        rootDir,
        ownerUserId: "objective-owner",
        researchObjectiveKo: draft.researchObjectiveKo,
      });
      const persistedJob = getSearchJob(job.id, { rootDir });
      const persistedPlan = getSearchPlan(job.id, { rootDir });
      const persistedExecution = getJobExecutionProfile(job.id, { rootDir });

      expect(job.status).toBe("queued");
      expect(persistedJob?.ownerUserId).toBe("objective-owner");
      expect(persistedJob?.config.passCriteria).toMatchObject({
        maxMdd: -0.12,
        minTradeCount: 30,
        minTotalReturn: 0,
      });
      expect(persistedExecution?.passPolicy.thresholds).toMatchObject({
        maxMdd: -0.12,
        minTradeCount: 30,
      });
      expect(persistedPlan?.researchObjectiveKo).toBe(objective);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("recomputes objective provenance instead of trusting a stored requirement status", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-objective-provenance-integrity-"));
    try {
      const objective = "최대 낙폭 12% 이하, 최소 거래 30회 이상으로 조사해 주세요.";
      const draft = buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "15m",
        researchObjectiveKo: objective,
      });
      const job = createStrategySearchJobApi(draft.createBody, {
        rootDir,
        ownerUserId: "provenance-integrity-owner",
        researchObjectiveKo: objective,
      });
      const persistedJob = getSearchJob(job.id, { rootDir });
      const persistedPlan = getSearchPlan(job.id, { rootDir });
      const persistedExecution = getJobExecutionProfile(job.id, { rootDir });
      const provenance = persistedPlan?.settingProvenance;

      expect(provenance?.explicitRequirements.length).toBeGreaterThan(0);
      expect(isSearchObjectiveProvenanceCurrent({
        provenance,
        objective,
        job: {
          symbols: persistedJob?.config.symbols ?? [],
          timeframe: persistedJob?.config.timeframe ?? "",
          evaluationWindows: persistedJob?.config.evaluationWindows,
        },
        plan: persistedPlan,
        executionProfile: persistedExecution,
      })).toBe(true);

      const tampered = {
        ...provenance!,
        explicitRequirements: provenance!.explicitRequirements.map((requirement, index) =>
          index === 0 ? { ...requirement, status: "applied" as const, appliedValueKo: "임의로 적용됨" } : requirement,
        ),
      };
      expect(isSearchObjectiveProvenanceCurrent({
        provenance: tampered,
        objective,
        job: {
          symbols: persistedJob?.config.symbols ?? [],
          timeframe: persistedJob?.config.timeframe ?? "",
          evaluationWindows: persistedJob?.config.evaluationWindows,
        },
        plan: persistedPlan,
        executionProfile: persistedExecution,
      })).toBe(false);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("keeps planner assumptions distinct from verified defaults in persisted objective provenance", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-objective-origin-distinction-"));
    try {
      const objective = "낮은 낙폭을 우선해 조사해 주세요.";
      const draft = buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "15m",
        researchObjectiveKo: objective,
      });
      const job = createStrategySearchJobApi(draft.createBody, {
        rootDir,
        ownerUserId: "objective-origin-owner",
        researchObjectiveKo: objective,
        settingSourceSnapshot: [
          {
            key: "symbol",
            value: "BTCUSDT",
            reasonKo: "플래너가 기본 시장을 선택했습니다.",
            source: "schema",
          },
          {
            key: "timeframe",
            value: "15m",
            reasonKo: "검색 설정의 검증된 기본 주기입니다.",
            source: "automatic",
          },
        ],
      });
      const provenance = getSearchPlan(job.id, { rootDir })?.settingProvenance;

      expect(provenance?.explicitRequirements).toEqual([]);
      expect(provenance?.settingSources).toEqual(expect.arrayContaining([
        expect.objectContaining({
          key: "symbol",
          origin: "planner_assumption",
          status: "applied",
        }),
        expect.objectContaining({
          key: "timeframe",
          origin: "verified_default",
          status: "applied",
        }),
      ]));
      expect(provenance?.knownDefaults).toEqual(expect.arrayContaining([
        expect.objectContaining({
          key: "timeframe",
          valueKo: "15m",
          status: "verified_default",
        }),
      ]));
      expect(provenance?.knownDefaults.some((item) => item.key === "symbol")).toBe(false);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("keeps unresolved explicit requirements out of the review-eligible objective gate", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-objective-unresolved-"));
    try {
      const objective = "샤프 비율 1.5 이상인 전략을 조사해 주세요.";
      const draft = buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "15m",
        researchObjectiveKo: objective,
      });
      const job = createStrategySearchJobApi(draft.createBody, {
        rootDir,
        ownerUserId: "unresolved-objective-owner",
        researchObjectiveKo: objective,
      });
      const persistedJob = getSearchJob(job.id, { rootDir });
      const persistedPlan = getSearchPlan(job.id, { rootDir });
      const persistedExecution = getJobExecutionProfile(job.id, { rootDir });
      const provenance = persistedPlan?.settingProvenance;
      const current = isSearchObjectiveProvenanceCurrent({
        provenance,
        objective,
        job: {
          symbols: persistedJob?.config.symbols ?? [],
          timeframe: persistedJob?.config.timeframe ?? "",
          evaluationWindows: persistedJob?.config.evaluationWindows,
        },
        plan: persistedPlan,
        executionProfile: persistedExecution,
      });

      expect(draft.validationOk).toBe(false);
      expect(provenance?.unresolvedRequirements).toContain("샤프 비율 조건");
      expect(current).toBe(true);
      expect(hasVerifiedObjectiveConstraints({ provenance, provenanceCurrent: current })).toBe(false);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("blocks a plan and provenance when explicit ticker or candle interval differs from Search settings", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-objective-market-mismatch-"));
    try {
      const objective = "BTCUSDT 15분봉에서 낮은 낙폭을 우선해 조사해 주세요.";
      const draft = buildSearchPlanDraft({
        requestedSymbol: "ETHUSDT",
        requestedTimeframe: "1h",
        researchObjectiveKo: objective,
      });
      expect(draft.validationOk).toBe(false);
      expect(draft.validationIssues.join(" ")).toContain("명시된 심볼 BTCUSDT");
      expect(draft.validationIssues.join(" ")).toContain("명시된 타임프레임 15m");
      expect(buildNewSearchPlan({
        symbol: "ETHUSDT",
        timeframe: "1h",
        researchObjectiveKo: objective,
      }).steps).toEqual([]);

      // The storage service remains a lower-level persistence contract; verify
      // that its independent provenance record still marks the mismatch fail-closed.
      const job = createStrategySearchJobApi(draft.createBody, {
        rootDir,
        ownerUserId: "market-mismatch-owner",
        researchObjectiveKo: objective,
      });
      const persistedJob = getSearchJob(job.id, { rootDir });
      const persistedPlan = getSearchPlan(job.id, { rootDir });
      const persistedExecution = getJobExecutionProfile(job.id, { rootDir });
      const provenance = persistedPlan?.settingProvenance;
      const marketRequirements = provenance?.explicitRequirements.filter((item) =>
        item.key === "symbol" || item.key === "timeframe",
      );

      expect(marketRequirements).toEqual([
        expect.objectContaining({ key: "symbol", requestedValueKo: "BTCUSDT", appliedValueKo: "ETHUSDT", status: "not_applied" }),
        expect.objectContaining({ key: "timeframe", requestedValueKo: "15m", appliedValueKo: "1h", status: "not_applied" }),
      ]);
      expect(hasVerifiedObjectiveConstraints({
        provenance,
        provenanceCurrent: isSearchObjectiveProvenanceCurrent({
          provenance,
          objective,
          job: {
            symbols: persistedJob?.config.symbols ?? [],
            timeframe: persistedJob?.config.timeframe ?? "",
            evaluationWindows: persistedJob?.config.evaluationWindows,
          },
          plan: persistedPlan,
          executionProfile: persistedExecution,
        }),
      })).toBe(false);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("preserves both markets in an explicit multi-symbol research objective", () => {
    const objective = "BTCUSDT와 ETHUSDT를 15분봉으로 함께 조사해 주세요.";
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });

    expect(draft.validationOk).toBe(true);
    expect(draft.symbols).toEqual(["BTCUSDT", "ETHUSDT"]);
    expect(draft.createBody.symbols).toEqual(["BTCUSDT", "ETHUSDT"]);
    const plan = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: objective,
    });
    expect(plan.steps.map((step) => step.toolId)).toContain("search.create");
    expect(plan.steps[0]?.arguments).toMatchObject({
      createBody: { symbols: ["BTCUSDT", "ETHUSDT"] },
      researchObjectiveKo: objective,
    });
  });

  it("carries the reviewed constraints through the approved search.create tool into persisted owner-scoped records", async () => {
    const objective = "최대 낙폭 12% 이하, 최소 거래 30회 이상으로 조사해 주세요.";
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });
    const result = await executeTool({
      toolId: "search.create",
      input: { createBody: draft.createBody, researchObjectiveKo: objective },
      context: {
        sessionId: null,
        userId: "approved-objective-owner",
        userRole: "operator",
        approved: true,
        approvalId: "approval-objective-regression",
      },
    });

    expect(result.ok).toBe(true);
    const jobId = (result.data as { jobId: string }).jobId;
    const persistedJob = getSearchJob(jobId);
    const persistedPlan = getSearchPlan(jobId);
    const persistedExecution = getJobExecutionProfile(jobId);
    expect(persistedJob?.status).toBe("queued");
    expect(persistedJob?.ownerUserId).toBe("approved-objective-owner");
    expect(persistedJob?.config.passCriteria).toMatchObject({ maxMdd: -0.12, minTradeCount: 30 });
    expect(persistedExecution?.passPolicy.thresholds).toMatchObject({ maxMdd: -0.12, minTradeCount: 30 });
    expect(persistedPlan?.researchObjectiveKo).toBe(objective);
  });

  it("persists reviewed Search dimensions, windows, patterns, budgets, and costs unchanged", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-reviewed-search-"));
    setStrategySearchApiStoreOptionsForTests({ rootDir });
    try {
      const draft = buildSearchPlanDraft({
        requestedSymbol: "ETHUSDT",
        requestedTimeframe: "1h",
        researchObjectiveKo: "최대 낙폭 12% 이하, 최소 거래 30회 이상으로 조사해 주세요.",
      });
      const body = draft.createBody as Record<string, unknown>;
      const operatorPlan = body.operatorPlan as Record<string, unknown>;
      const passPolicy = body.passPolicy as Record<string, unknown>;
      const thresholds = passPolicy.thresholds as Record<string, unknown>;
      const baseCostConfig = body.baseCostConfig as Record<string, unknown>;
      Object.assign(operatorPlan, {
        candidateBudget: 3,
        maxExperiments: 4,
        maxRuntimeMs: 90_000,
        patternSelectionMode: "manual",
        selectedSpaceIds: ["trendline"],
      });
      Object.assign(thresholds, { maxMdd: -0.12, minTradeCount: 30 });
      Object.assign(baseCostConfig, { feeRate: 0.0007, slippageRate: 0.0003 });

      const result = await executeTool({
        toolId: "search.create",
        input: {
          createBody: body,
          researchObjectiveKo: draft.researchObjectiveKo,
        },
        context: {
          sessionId: "reviewed-search-session",
          userId: "reviewed-search-owner",
          userRole: "operator",
          approved: true,
          approvalId: "reviewed-search-approval",
        },
      });

      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
      const jobId = (result.data as { jobId: string }).jobId;
      const persistedJob = getSearchJob(jobId, { rootDir });
      const persistedPlan = getSearchPlan(jobId, { rootDir });
      const persistedExecution = getJobExecutionProfile(jobId, { rootDir });
      expect(persistedJob).toMatchObject({
        ownerUserId: "reviewed-search-owner",
        config: { symbols: ["ETHUSDT"], timeframe: "1h" },
      });
      expect(persistedJob?.config.evaluationWindows).toEqual(body.evaluationWindows);
      expect(persistedJob?.config.passCriteria).toMatchObject({
        maxMdd: -0.12,
        minTradeCount: 30,
      });
      expect(persistedExecution?.baseCostConfig).toEqual(baseCostConfig);
      expect(persistedExecution?.passPolicy.thresholds).toMatchObject({
        maxMdd: -0.12,
        minTradeCount: 30,
      });
      expect(persistedPlan).toMatchObject({
        researchObjectiveKo: draft.researchObjectiveKo,
        candidateBudget: 3,
        maxExperiments: 4,
        maxRuntimeMs: 90_000,
        spaces: [{ id: "trendline" }],
      });
    } finally {
      setStrategySearchApiStoreOptionsForTests(null);
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("does not guess numeric thresholds from qualitative objectives", () => {
    const draft = buildSearchPlanDraft({ researchObjectiveKo: "낮은 낙폭과 거래비용을 우선해 조사해 주세요." });
    const body = draft.createBody as { passPolicy: { thresholds: { maxMdd: number; minTradeCount: number; minTotalReturn: number } } };

    expect(draft.interpretedConstraints).toEqual([]);
    expect(body.passPolicy.thresholds).toMatchObject({
      maxMdd: -0.25,
      minTradeCount: 10,
      minTotalReturn: 0,
    });
  });

  it("maps explicit categorical and bounded leverage requirements to the Search contract", () => {
    for (const [researchObjectiveKo, expected] of [
      ["BTCUSDT 15분봉에서 레버리지 2배 이하로 조사해 주세요.", { leverageMode: "range", leverageMin: 1, leverageMax: 2 }],
      ["BTCUSDT 15분봉에서 최대 레버리지 3배로 조사해 주세요.", { leverageMode: "range", leverageMin: 1, leverageMax: 3 }],
      ["BTCUSDT 15분봉에서 2x leverage maximum으로 조사해 주세요.", { leverageMode: "range", leverageMin: 1, leverageMax: 2 }],
      ["BTCUSDT 15분봉에서 고정 레버리지 2배로 조사해 주세요.", { leverageMode: "fixed", leverageFixed: 2, leverageMax: 2 }],
      ["BTCUSDT 15분봉에서 레버리지 없이 조사해 주세요.", { leverageMode: "disabled", leverageMin: 1, leverageMax: 1 }],
      ["BTCUSDT 15분봉에서 레버리지 범위 2~4배로 조사해 주세요.", { leverageMode: "range", leverageMin: 2, leverageMax: 4 }],
    ] as const) {
      const draft = buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "15m",
        researchObjectiveKo,
      });
      const plan = buildNewSearchPlan({
        symbol: "BTCUSDT",
        timeframe: "15m",
        researchObjectiveKo,
      });
      const createStep = plan.steps.find((step) => step.toolId === "search.create");
      const args = createStep?.arguments as { createBody?: { operatorPlan?: Record<string, unknown> } } | undefined;
      const leverageFact = searchPlanDraftToFacts(draft).find((item) => item.labelKo === "초안 레버리지");
      const handoff = parseStrategySearchDraftQuery(new URL(draft.proposedAction.targetRoute, "http://localhost").search);

      expect(draft.validationOk).toBe(true);
      expect(draft.unresolvedConstraintTerms).not.toContain("레버리지 조건");
      expect(draft.interpretedLeverage).not.toBeNull();
      expect(draft.whySettings.find((setting) => setting.key === "leverageMode")?.source).toBe("evidence");
      expect(leverageFact?.value).toBe(draft.interpretedLeverage?.valueKo);
      expect(args?.createBody?.operatorPlan).toMatchObject(expected);
      expect(draft.proposedAction.parameters).toMatchObject(expected);
      expect(handoff.issues).toEqual([]);
      expect(handoff.formPatch).toMatchObject({
        symbol: "BTCUSDT",
        timeframe: "15m",
        leverageMode: expected.leverageMode,
      });
      if (expected.leverageMode === "range" || expected.leverageMode === "automatic") {
        expect(handoff.formPatch?.leverageMin).toBe(String(expected.leverageMin));
        expect(handoff.formPatch?.leverageMax).toBe(String(expected.leverageMax));
      }
      if (expected.leverageMode === "fixed") expect(handoff.formPatch?.leverageFixed).toBe(String(expected.leverageFixed));
    }
  });

  it("blocks leverage bounds that cannot be represented without inventing a complementary limit", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "BTCUSDT 15분봉에서 레버리지 최소 2배 이상으로 조사해 주세요.",
    });
    expect(draft.validationOk).toBe(false);
    expect(draft.unresolvedConstraintTerms).toContain("레버리지 조건");
    expect(buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: draft.researchObjectiveKo,
    }).steps).toEqual([]);
  });

  it("blocks conflicting or repeated leverage bounds instead of silently selecting one", () => {
    const researchObjectiveKo = "BTCUSDT 15분봉에서 레버리지 범위 2~4배로 하고 최대 3배로 제한해 주세요.";
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo,
    });

    expect(draft.validationOk).toBe(false);
    expect(draft.interpretedLeverage).toBeNull();
    expect(draft.unresolvedConstraintTerms).toContain("레버리지 조건");
    expect(buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo,
    }).steps).toEqual([]);
  });

  it("persists a recognized leverage constraint and verifies its report provenance", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-objective-leverage-"));
    try {
      const objective = "BTCUSDT 15분봉에서 레버리지 2배 이하로 조사해 주세요.";
      const draft = buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "15m",
        researchObjectiveKo: objective,
      });
      const job = createStrategySearchJobApi(draft.createBody, {
        rootDir,
        ownerUserId: "leverage-objective-owner",
        researchObjectiveKo: objective,
      });
      const persistedJob = getSearchJob(job.id, { rootDir });
      const persistedPlan = getSearchPlan(job.id, { rootDir });
      const persistedExecution = getJobExecutionProfile(job.id, { rootDir });
      const provenance = persistedPlan?.settingProvenance;
      const current = isSearchObjectiveProvenanceCurrent({
        provenance,
        objective,
        job: {
          symbols: persistedJob?.config.symbols ?? [],
          timeframe: persistedJob?.config.timeframe ?? "",
          evaluationWindows: persistedJob?.config.evaluationWindows,
        },
        plan: persistedPlan,
        executionProfile: persistedExecution,
      });

      expect(draft.validationOk).toBe(true);
      expect(persistedPlan).toMatchObject({ leverageMode: "range", leverageMin: 1, leverageMax: 2 });
      expect(provenance?.explicitRequirements).toContainEqual(expect.objectContaining({
        key: "leverage",
        requestedValueKo: "최대 레버리지 2배",
        appliedValueKo: "레버리지 범위 1~2배",
        status: "applied",
      }));
      expect(current).toBe(true);
      expect(hasVerifiedObjectiveConstraints({ provenance, provenanceCurrent: current })).toBe(true);
      const changedPlan = { ...persistedPlan!, leverageMax: 3 };
      const afterDrift = isSearchObjectiveProvenanceCurrent({
        provenance,
        objective,
        job: {
          symbols: persistedJob?.config.symbols ?? [],
          timeframe: persistedJob?.config.timeframe ?? "",
          evaluationWindows: persistedJob?.config.evaluationWindows,
        },
        plan: changedPlan,
        executionProfile: persistedExecution,
      });
      expect(afterDrift).toBe(false);
      expect(hasVerifiedObjectiveConstraints({ provenance, provenanceCurrent: afterDrift })).toBe(false);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("does not treat metric mentions without a comparison operator as hard constraints", () => {
    const draft = buildSearchPlanDraft({ researchObjectiveKo: "MDD 12%, 수익률 5% 목표를 검토해 주세요." });
    expect(draft.interpretedConstraints).toEqual([]);
  });

  it("does not confuse an hourly timeframe with an unsupported analysis-period request", () => {
    const draft = buildSearchPlanDraft({
      requestedTimeframe: "1h",
      researchObjectiveKo: "같은 조건으로 1시간봉 탐색 계획을 준비해 주세요.",
    });

    expect(draft.timeframe).toBe("1h");
    expect(draft.validationOk).toBe(true);
    expect(draft.validationIssues).toEqual([]);
  });

  it("carries persisted hard guardrails into an explicit same-conditions follow-up and honors new overrides", () => {
    const previousObjective = "BTCUSDT 15분봉에서 최대 낙폭 12% 이하, 최소 거래 30회 이상, 최소 수익률 5% 이상으로 탐색 계획을 준비해 주세요.";
    const followed = resolveSearchPlanResearchObjective(
      "같은 조건으로 1시간봉 탐색 계획을 준비해 주세요.",
      previousObjective,
    );
    expect(followed.isFollowUp).toBe(true);
    expect(followed.objective).toContain(previousObjective);
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "1h",
      researchObjectiveKo: followed.objective,
    });
    const thresholds = (draft.createBody as {
      passPolicy: { thresholds: { maxMdd: number; minTradeCount: number; minTotalReturn: number } };
    }).passPolicy.thresholds;
    expect(draft.validationOk).toBe(true);
    expect(thresholds).toMatchObject({ maxMdd: -0.12, minTradeCount: 30, minTotalReturn: 0.05 });

    const override = resolveSearchPlanResearchObjective(
      "같은 조건으로 1시간봉 탐색을 이어가되 최대 낙폭은 8% 이하로 바꿔 주세요.",
      previousObjective,
    );
    const overriddenDraft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "1h",
      researchObjectiveKo: override.objective,
    });
    const overriddenThresholds = (overriddenDraft.createBody as {
      passPolicy: { thresholds: { maxMdd: number; minTradeCount: number; minTotalReturn: number } };
    }).passPolicy.thresholds;
    expect(overriddenThresholds).toMatchObject({ maxMdd: -0.08, minTradeCount: 30, minTotalReturn: 0.05 });
  });

  it("does not mistake ISO date separators for a signed drawdown bound in dated follow-ups", () => {
    const previousObjective = "BTCUSDT 15분봉에서 2026-08-01부터 2026-08-30까지 최대 낙폭 20% 이하로 탐색해 주세요.";
    const followUp = resolveSearchPlanResearchObjective(
      "같은 조건으로 15분봉 탐색 계획을 준비하되 2026-08-01부터 2026-08-02일까지, 후보 최대 1개, 최대 1회 실험, 최대 60초로 제한해 주세요.",
      previousObjective,
    );
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: followUp.objective,
    });
    const thresholds = (draft.createBody as {
      passPolicy: { thresholds: { maxMdd: number | null } };
    }).passPolicy.thresholds;

    expect(followUp.isFollowUp).toBe(true);
    expect(draft.unresolvedConstraintTerms).not.toContain("최대 낙폭 부호·방향 조건");
    expect(draft.interpretedConstraints).toContainEqual({ key: "maxMdd", value: "20" });
    expect(thresholds.maxMdd).toBe(-0.2);
    expect(draft.validationOk).toBe(true);
  });

  it("preserves saved thresholds when a same-conditions follow-up does not override them", () => {
    const previousObjective = "최대 낙폭 12% 이하, 최소 거래 30회 이상, 최소 수익률 5% 이상으로 탐색해 주세요.";
    const followUpRequestKo = "같은 조건으로 1시간봉 탐색 계획을 준비해 주세요.";
    const resolved = resolveSearchPlanResearchObjective(followUpRequestKo, previousObjective);
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "1h",
      researchObjectiveKo: resolved.objective,
    });
    const savedDraft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: previousObjective,
    });
    const sourceBody = structuredClone(savedDraft.createBody) as Record<string, unknown>;
    const sourceThresholds = (sourceBody.passPolicy as { thresholds: Record<string, number> }).thresholds;
    sourceThresholds.maxMdd = -0.08;
    sourceThresholds.minTradeCount = 40;
    sourceThresholds.minTotalReturn = 0.06;

    applyReusableSearchContext({
      draft,
      sourceBody,
      objectiveKo: resolved.objective,
      followUpRequestKo,
      explicitSymbol: null,
      explicitTimeframe: "1h",
    });

    const resultThresholds = (draft.createBody as {
      passPolicy: { thresholds: Record<string, number> };
    }).passPolicy.thresholds;
    expect(resultThresholds).toMatchObject({
      maxMdd: -0.08,
      minTradeCount: 40,
      minTotalReturn: 0.06,
    });
  });

  it("labels Backtest-derived follow-up settings accurately instead of calling them saved Search settings", () => {
    const sourceBody = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
    }).createBody as Record<string, unknown>;
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "이 백테스트 결과로 후속 탐색 계획을 준비해 주세요.",
    });

    applyReusableSearchContext({
      draft,
      sourceBody,
      sourceKind: "backtest",
      sourceLabelKo: "선택한 저장 백테스트",
      objectiveKo: null,
      followUpRequestKo: "후속 탐색 계획을 준비해 주세요.",
      explicitSymbol: null,
      explicitTimeframe: null,
    });

    expect(draft.whySettings.length).toBeGreaterThan(0);
    expect(draft.whySettings.every((setting) => setting.reasonKo.includes("저장 백테스트"))).toBe(true);
    expect(draft.whySettings.some((setting) => setting.reasonKo.includes("완료된 Search"))).toBe(false);
    expect(draft.proposedAction.parameters).not.toHaveProperty("reusedCompletedSearchSettings");
  });

  it("applies only explicit follow-up period, cost, and execution-budget overrides to reused settings", () => {
    const previousObjective = "최대 낙폭 12% 이하로 BTCUSDT 15분봉 탐색 계획을 준비해 주세요.";
    const followUpRequestKo = "같은 조건을 유지하되 2024-01-01부터 2024-12-31까지, 수수료율 0.1%와 스프레드율 0.08%를 적용하고 후보 최대 3개, 최대 4회 실험, 최대 20분 동안 탐색해 주세요.";
    const resolved = resolveSearchPlanResearchObjective(followUpRequestKo, previousObjective);
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: resolved.objective,
    });
    expect(draft.validationOk, draft.validationIssues.join("; ")).toBe(true);
    const previous = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: previousObjective,
    });
    const sourceBody = structuredClone(previous.createBody) as Record<string, unknown>;
    const sourceCost = sourceBody.baseCostConfig as { applySpread: boolean; spreadRate: number };
    sourceCost.applySpread = false;
    sourceCost.spreadRate = 0.0002;
    const originalBody = structuredClone(sourceBody);

    applyReusableSearchContext({
      draft,
      sourceBody,
      objectiveKo: resolved.objective,
      followUpRequestKo,
      explicitSymbol: null,
      explicitTimeframe: null,
    });

    const result = draft.createBody as {
      evaluationWindows: Array<{ fromOpenTime: number; toOpenTime: number }>;
      dataRef: { availableFrom: number; availableTo: number };
      baseCostConfig: { feeRate: number; slippageRate: number; applySpread: boolean; spreadRate: number };
      operatorPlan: { candidateBudget: number; maxExperiments: number; maxRuntimeMs: number };
      passPolicy: { thresholds: { maxMdd: number } };
    };
    const expectedFrom = Date.parse("2024-01-01T00:00:00.000Z");
    const expectedTo = Date.parse("2025-01-01T00:00:00.000Z") - 1;
    expect(result.evaluationWindows[0]).toMatchObject({ fromOpenTime: expectedFrom, toOpenTime: expectedTo });
    expect(result.dataRef).toEqual({
      source: "binance_historical",
      availableFrom: expectedFrom,
      availableTo: expectedTo,
    });
    expect(() => buildEvaluationWindowPlans({
      availableFrom: result.dataRef.availableFrom,
      availableTo: result.dataRef.availableTo,
      windows: result.evaluationWindows.map((window) => ({ ...window, label: "전체 구간" })),
    })).not.toThrow();
    expect(result.baseCostConfig).toMatchObject({ feeRate: 0.001, slippageRate: 0.0002, spreadRate: 0.0008, applySpread: true });
    expect(result.operatorPlan).toMatchObject({ candidateBudget: 3, maxExperiments: 3, maxRuntimeMs: 20 * 60_000 });
    expect(result.passPolicy.thresholds.maxMdd).toBe(-0.12);
    const handoff = parseStrategySearchDraftQuery(new URL(draft.proposedAction.targetRoute, "http://localhost").search);
    expect(handoff.issues).toEqual([]);
    expect(handoff.formPatch).toMatchObject({
      periodPreset: "custom",
      availableFromDate: "2024-01-01",
      availableToDate: "2024-12-31",
      feeRate: "0.001",
      spreadRate: "0.0008",
      applySpread: true,
      maxMdd: "12",
      candidateBudgetOverride: "3",
      maxExperimentsOverride: "3",
      maxRuntimeMinutesOverride: "20",
    });

    const original = originalBody as {
      evaluationWindows: unknown;
      baseCostConfig: unknown;
      operatorPlan: unknown;
    };
    expect(original.evaluationWindows).not.toEqual(result.evaluationWindows);
    expect(original.baseCostConfig).not.toEqual(result.baseCostConfig);
    expect(original.operatorPlan).not.toEqual(result.operatorPlan);
  });

  it("overrides only an explicitly applied follow-up funding rate on reused settings", () => {
    const previousObjective = "BTCUSDT 15분봉 탐색 계획을 준비해 주세요.";
    const followUpRequestKo = "같은 조건을 유지하되 펀딩률 0.03%를 적용해 탐색해 주세요.";
    const resolved = resolveSearchPlanResearchObjective(followUpRequestKo, previousObjective);
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: resolved.objective,
    });
    const previous = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: previousObjective,
    });
    const sourceBody = structuredClone(previous.createBody) as Record<string, unknown>;
    const sourceCost = sourceBody.baseCostConfig as {
      feeRate: number;
      fundingRate: number;
      applyFunding: boolean;
    };
    const preservedFeeRate = sourceCost.feeRate;
    sourceCost.fundingRate = 0.0001;
    sourceCost.applyFunding = false;

    applyReusableSearchContext({
      draft,
      sourceBody,
      objectiveKo: resolved.objective,
      followUpRequestKo,
      explicitSymbol: null,
      explicitTimeframe: null,
    });

    const result = draft.createBody as {
      baseCostConfig: { feeRate: number; fundingRate: number; applyFunding: boolean };
    };
    expect(draft.validationOk, draft.validationIssues.join("; ")).toBe(true);
    expect(result.baseCostConfig).toMatchObject({
      feeRate: preservedFeeRate,
      fundingRate: 0.0003,
      applyFunding: true,
    });
    expect(draft.whySettings.find((setting) => setting.key === "fundingRate")).toMatchObject({
      value: "0.0003",
      source: "evidence",
    });
    const handoff = parseStrategySearchDraftQuery(new URL(draft.proposedAction.targetRoute, "http://localhost").search);
    expect(handoff.issues).toEqual([]);
    expect(handoff.formPatch).toMatchObject({
      fundingRate: "0.0003",
      applyFunding: true,
    });
  });

  it("keeps a preserved held-out window inside the expanded follow-up data range", () => {
    const request = "같은 조건으로 2024-01-01부터 2024-12-31까지 다시 탐색해 주세요.";
    const resolved = resolveSearchPlanResearchObjective(
      request,
      "최대 낙폭 12% 이하로 BTCUSDT 15분봉 탐색 계획을 준비해 주세요.",
    );
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: resolved.objective,
    });
    const previous = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "최대 낙폭 12% 이하로 BTCUSDT 15분봉 탐색 계획을 준비해 주세요.",
    });
    const sourceBody = structuredClone(previous.createBody) as Record<string, unknown>;
    const heldOutFrom = Date.parse("2025-01-01T00:00:00.000Z");
    const heldOutTo = Date.parse("2025-04-01T00:00:00.000Z") - 1;
    sourceBody.heldOutValidationWindow = { fromOpenTime: heldOutFrom, toOpenTime: heldOutTo };

    applyReusableSearchContext({
      draft,
      sourceBody,
      objectiveKo: resolved.objective,
      followUpRequestKo: request,
      explicitSymbol: null,
      explicitTimeframe: null,
    });

    const result = draft.createBody as {
      evaluationWindows: Array<{ id: string; fromOpenTime: number; toOpenTime: number; requiredForPass?: boolean }>;
      heldOutValidationWindow: { fromOpenTime: number; toOpenTime: number };
      dataRef: { availableFrom: number; availableTo: number };
    };
    expect(result.heldOutValidationWindow).toEqual({ fromOpenTime: heldOutFrom, toOpenTime: heldOutTo });
    expect(result.dataRef.availableFrom).toBe(Date.parse("2024-01-01T00:00:00.000Z"));
    expect(result.dataRef.availableTo).toBe(heldOutTo);
    expect(() => buildEvaluationWindowPlans({
      availableFrom: result.dataRef.availableFrom,
      availableTo: result.dataRef.availableTo,
      windows: result.evaluationWindows.map((window) => ({ ...window, label: "전체 구간" })),
    })).not.toThrow();
  });

  it("persists a same-conditions follow-up with current constraint provenance", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-followup-provenance-"));
    try {
      const previousObjective = "최대 낙폭 12% 이하로 BTCUSDT 15분봉 탐색 계획을 준비해 주세요.";
      const followUpRequestKo = "같은 조건을 유지하되 2024-01-01부터 2024-12-31까지, 수수료율 0.1%와 스프레드율 0.08%를 적용하고 후보 최대 3개, 최대 4회 실험, 최대 20분 동안 탐색해 주세요.";
      const resolved = resolveSearchPlanResearchObjective(followUpRequestKo, previousObjective);
      expect(resolved.isFollowUp).toBe(true);
      const draft = buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "15m",
        researchObjectiveKo: resolved.objective,
      });
      const prior = buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "15m",
        researchObjectiveKo: previousObjective,
      });
      applyReusableSearchContext({
        draft,
        sourceBody: structuredClone(prior.createBody) as Record<string, unknown>,
        objectiveKo: resolved.objective,
        followUpRequestKo,
        explicitSymbol: null,
        explicitTimeframe: null,
      });

      const job = createStrategySearchJobApi(draft.createBody, {
        rootDir,
        ownerUserId: "followup-provenance-owner",
        researchObjectiveKo: resolved.objective,
        settingSourceSnapshot: draft.whySettings.map((setting) => ({
          key: setting.key,
          value: setting.value,
          reasonKo: setting.reasonKo,
          source: setting.source,
        })),
      });
      const persistedJob = getSearchJob(job.id, { rootDir });
      const persistedPlan = getSearchPlan(job.id, { rootDir });
      const executionProfile = getJobExecutionProfile(job.id, { rootDir });
      const provenance = persistedPlan?.settingProvenance;

      expect(persistedPlan?.researchObjectiveKo).toBe(resolved.objective);
      expect(persistedPlan?.settingSourceSnapshot).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: "symbol", source: "context" }),
        expect.objectContaining({ key: "timeframe", source: "context" }),
      ]));
      expect(provenance?.settingSources).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: "symbol", origin: "inherited_context", status: "applied" }),
        expect.objectContaining({ key: "timeframe", origin: "inherited_context", status: "applied" }),
      ]));
      expect(persistedJob?.config.timeframe).toBe("15m");
      expect(persistedJob?.config.evaluationWindows[0]).toMatchObject({
        fromOpenTime: Date.parse("2024-01-01T00:00:00.000Z"),
        toOpenTime: Date.parse("2025-01-01T00:00:00.000Z") - 1,
      });
      expect(executionProfile?.passPolicy.thresholds.maxMdd).toBe(-0.12);
      expect(executionProfile?.baseCostConfig).toMatchObject({
        feeRate: 0.001,
        spreadRate: 0.0008,
        applySpread: true,
      });
      expect(persistedPlan).toMatchObject({
        candidateBudget: 3,
        maxExperiments: 3,
        maxRuntimeMs: 20 * 60_000,
      });
      expect(provenance?.explicitRequirements).toEqual(expect.arrayContaining([
        expect.objectContaining({ key: "maxMdd", requestedValueKo: "12%", appliedValueKo: "12%", status: "applied" }),
        expect.objectContaining({ key: "analysisPeriod", status: "applied" }),
        expect.objectContaining({ key: "feeRate", status: "applied" }),
        expect.objectContaining({ key: "spreadRate", status: "applied" }),
        expect.objectContaining({ key: "budget", status: "applied" }),
        expect.objectContaining({ key: "runtimeBudget", status: "applied" }),
      ]));
      expect(isSearchObjectiveProvenanceCurrent({
        provenance,
        objective: persistedPlan?.researchObjectiveKo,
        job: {
          symbols: persistedJob?.config.symbols ?? [],
          timeframe: persistedJob?.config.timeframe ?? "",
          evaluationWindows: persistedJob?.config.evaluationWindows,
        },
        plan: persistedPlan,
        executionProfile,
      })).toBe(true);
      expect(hasVerifiedObjectiveConstraints({ provenance, provenanceCurrent: true })).toBe(true);
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("does not invent prior conditions when an explicit follow-up has no verified objective", () => {
    expect(resolveSearchPlanResearchObjective("같은 조건으로 1시간봉 탐색을 준비해 주세요.", null))
      .toEqual({ isFollowUp: true, objective: null });
  });

  it("reconstructs same-settings follow-ups only from a completed owner-scoped persisted job", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-completed-reuse-"));
    try {
      const objective = "최대 낙폭 12% 이하, 최소 거래 30회 이상으로 탐색해 주세요.";
      const draft = buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "15m",
        researchObjectiveKo: objective,
      });
      const job = createStrategySearchJobApi(draft.createBody, {
        rootDir,
        ownerUserId: "reuse-owner",
        researchObjectiveKo: objective,
      });

      expect(getReusableCompletedSearch({ jobId: job.id, ownerUserId: "reuse-owner", store: { rootDir } })).toBeNull();
      markSearchJobRunning(job.id, { rootDir });
      markSearchJobCompleted(job.id, { rootDir });

      const completedPlan = getSearchPlan(job.id, { rootDir });
      expect(completedPlan).not.toBeNull();
      saveSearchPlan(job.id, {
        ...completedPlan!,
        symbolSelection: {
          mode: "recommended",
          selectedSymbol: "BTCUSDT",
          reasonKo: "충분한 거래량 · 데이터 정상 · 변동성 기준 충족",
          liquidityStatus: "충분",
          volatilityStatus: "기준 충족",
          dataAvailability: "정상",
          excludedAlternatives: [{
            symbol: "ETHUSDT",
            reasonKo: "기본 추천은 유동성·데이터 가용성이 가장 안정적인 BTCUSDT",
          }],
        },
      }, { rootDir });

      const reused = getReusableCompletedSearch({ jobId: job.id, ownerUserId: "reuse-owner", store: { rootDir } });
      expect(reused?.objectiveKo).toBe(objective);
      expect(reused?.body).toMatchObject({
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        baseCostConfig: (draft.createBody as { baseCostConfig: unknown }).baseCostConfig,
        passPolicy: (draft.createBody as { passPolicy: unknown }).passPolicy,
      });
      expect(reused?.body.operatorPlan).toMatchObject({
        depthProfile: "standard",
        qualificationProfile: "balanced",
        selectedSpaceIds: ["order_block", "fvg"],
        // The persisted plan normalizes the omitted API cap to the equivalent system ceiling.
        maxExperiments: 50_000,
      });
      expect(reused?.body.parameterRanges).toEqual(getSearchJob(job.id, { rootDir })?.config.parameterRanges);
      expect(getReusableCompletedSearch({ jobId: job.id, ownerUserId: "another-user", store: { rootDir } })).toBeNull();

      const followUp = createStrategySearchJobApi(reused!.body, {
        rootDir,
        ownerUserId: "reuse-owner",
        researchObjectiveKo: reused!.objectiveKo,
      });
      expect(followUp.symbolSelection).toMatchObject({
        mode: "recommended",
        selectedSymbol: "BTCUSDT",
        reasonKo: "기본 심볼 정책으로 BTCUSDT를 사용하며, 시장 적합성은 평가하지 않았습니다.",
        dataAvailability: "선택 단계에서 미조회",
        excludedAlternatives: [],
      });
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true });
    }
  });

  it("omits credential-like and oversized objectives at the draft boundary", () => {
    expect(buildSearchPlanDraft({ researchObjectiveKo: "API_KEY=do-not-store" }).researchObjectiveKo)
      .toBeUndefined();
    expect(buildSearchPlanDraft({ researchObjectiveKo: "목표".repeat(501) }).researchObjectiveKo)
      .toBeUndefined();
  });

  it("maps explicit Korean and magnitude candidate-count limits to exact bounded Search budgets", () => {
    for (const [researchObjectiveKo, expectedBudget] of [
      ["후보를 최대 스무 개까지 탐색해 주세요.", 20],
      ["최대 백 개 후보를 탐색해 주세요.", 100],
      ["최대 1천 개 후보를 탐색해 주세요.", 1_000],
      ["최대 1만 개 후보를 탐색해 주세요.", 10_000],
    ] as const) {
      const draft = buildSearchPlanDraft({ researchObjectiveKo });
      const body = draft.createBody as { operatorPlan: { candidateBudget: number; maxExperiments: number } };

      expect(draft.validationOk).toBe(true);
      expect(draft.unresolvedBudgetTerms).not.toContain("후보 수 제한");
      expect(draft.formState.candidateBudgetOverride).toBe(String(expectedBudget));
      expect(body.operatorPlan).toMatchObject({
        candidateBudget: expectedBudget,
        maxExperiments: expectedBudget,
      });
    }
  });

  it("blocks Korean candidate counts beyond the supported safety ceiling", () => {
    for (const researchObjectiveKo of [
      "최대 6만 개 후보를 탐색해 주세요.",
      "최대 억 개 후보를 탐색해 주세요.",
      "최대 100,000개 후보를 탐색해 주세요.",
      "후보 최대 2.5개까지 탐색해 주세요.",
    ]) {
      const draft = buildSearchPlanDraft({ researchObjectiveKo });
      expect(draft.validationOk).toBe(false);
      expect(draft.unresolvedBudgetTerms).toContain("후보 수 제한");
    }
  });

  it("applies Korean native counts to experiment and runtime ceilings", () => {
    const experiments = buildSearchPlanDraft({
      researchObjectiveKo: "최대 열한 번 실험으로 탐색해 주세요.",
    });
    const experimentBody = experiments.createBody as {
      operatorPlan: { candidateBudget: number; maxExperiments: number };
    };
    const runtime = buildSearchPlanDraft({
      researchObjectiveKo: "최대 스무 분 동안 탐색해 주세요.",
    });

    expect(experiments.validationOk).toBe(true);
    expect(experimentBody.operatorPlan.maxExperiments).toBe(11);
    expect(runtime.validationOk).toBe(true);
    expect(runtime.formState.maxRuntimeMinutesOverride).toBe("20");
  });
});
