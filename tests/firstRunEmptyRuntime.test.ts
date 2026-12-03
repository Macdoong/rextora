/**
 * First-run / demo fixture lifecycle — isolated empty runtime.
 * Never touches the operator's real data/rextora directory.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEMO_JOB_ID,
  DEMO_JOB_NAME,
  DEMO_STRATEGY_ID,
  DEMO_STRATEGY_NAME,
  isDemoBacktestRecord,
  isDemoStrategyRecord,
} from "../src/lib/rextora/firstRun/demoIdentity";
import {
  initializeDemoWorkspace,
  resetDemoWorkspace,
  dismissFirstRunSetup,
} from "../src/lib/rextora/firstRun/demoFixture";
import { classifyFirstRunStatus } from "../src/lib/rextora/firstRun/firstRunStatus";
import {
  createSearchJob,
  getSearchJob,
  listSearchJobs,
  type StrategySearchConfig,
} from "../src/lib/rextora/strategySearch/jobStore";
import {
  createStrategy,
  ensureStrategyStore,
  getStrategyById,
  listStrategies,
  setLiveActiveStrategy,
} from "../src/lib/rextora/strategy/strategyStore";
import { listSavedBacktests } from "../src/lib/rextora/backtest/backtestStore";
import { listPaperSessions, preparePaperSession } from "../src/lib/rextora/paper/paperSessionStore";

import { parseIntent } from "../src/lib/rextora/agent/intentParser";
import { fetchFactsForIntent, fetchFirstRunFacts } from "../src/lib/rextora/agent/agentDataFetcher";
import { GET as getFirstRunStatusApi } from "../app/api/rextora/first-run/route";
import { authedRequest, ensureTestUser } from "./helpers/authSession";
import {
  buildAgentResponse,
  buildLocalInterpretation,
} from "../src/lib/rextora/agent/agentResponseBuilder";
import { RETIRED_SAFE_STRATEGY_ID } from "../src/lib/rextora/strategy/retiredSafeBaseline";


const REAL_DATA_DIR = path.join(process.cwd(), "data", "rextora");
const REAL_SAFE = path.join(process.cwd(), "data", "strategies", "SAFE_v44_i4060.json");

function snapshotSafeAbsent(): boolean {
  return !fs.existsSync(REAL_SAFE);
}

describe("first-run empty-runtime lifecycle", () => {
  let tmpRoot = "";
  let prior: {
    DATA?: string;
    STRAT?: string;
    PAPER?: string;
    SEARCH?: string;
    BT?: string;
  } = {};
  let safeAbsentBefore = true;
  let realDataListingBefore: string[] = [];

  beforeEach(() => {
    prior = {
      DATA: process.env.REXTORA_DATA_DIR,
      STRAT: process.env.REXTORA_STRATEGIES_DIR,
      PAPER: process.env.REXTORA_PAPER_SESSIONS_DIR,
      SEARCH: process.env.REXTORA_STRATEGY_SEARCH_DIR,
      BT: process.env.REXTORA_BACKTESTS_DIR,
    };
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-firstrun-"));
    process.env.REXTORA_DATA_DIR = tmpRoot;
    process.env.REXTORA_STRATEGIES_DIR = path.join(tmpRoot, "strategies");
    process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(tmpRoot, "paper-sessions");
    process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(tmpRoot, "strategy-search");
    process.env.REXTORA_BACKTESTS_DIR = path.join(tmpRoot, "backtests");
    fs.mkdirSync(process.env.REXTORA_STRATEGIES_DIR, { recursive: true });
    safeAbsentBefore = snapshotSafeAbsent();
    realDataListingBefore = fs.existsSync(REAL_DATA_DIR)
      ? fs.readdirSync(REAL_DATA_DIR).sort()
      : [];
  });

  afterEach(() => {
    const restore = (key: keyof typeof prior, envKey: string) => {
      if (prior[key] === undefined) delete process.env[envKey];
      else process.env[envKey] = prior[key];
    };
    restore("DATA", "REXTORA_DATA_DIR");
    restore("STRAT", "REXTORA_STRATEGIES_DIR");
    restore("PAPER", "REXTORA_PAPER_SESSIONS_DIR");
    restore("SEARCH", "REXTORA_STRATEGY_SEARCH_DIR");
    restore("BT", "REXTORA_BACKTESTS_DIR");
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("detects EMPTY on isolated runtime and shows onboarding action", () => {
    const status = classifyFirstRunStatus();
    expect(status.mode).toBe("EMPTY");
    expect(status.recommendedAction).toBe("show_onboarding");
    expect(status.hasRealSearchJobs).toBe(false);
    expect(status.hasDemoSearchJobs).toBe(false);
    expect(status.counts.searchJobs).toBe(0);
    expect(listSearchJobs()).toEqual([]);
    expect(listSavedBacktests(10)).toEqual([]);
    expect(listPaperSessions()).toEqual([]);
  });

  it("does not invent strategies on empty runtime", () => {
    ensureStrategyStore();
    const nonSafe = listStrategies().filter((s) => s.id !== RETIRED_SAFE_STRATEGY_ID);
    expect(nonSafe).toHaveLength(0);
  });

  it("requires explicit confirmation path for demo — init is idempotent", () => {
    const first = initializeDemoWorkspace();
    expect(first.created).toBe(true);
    expect(first.jobId).toBe(DEMO_JOB_ID);
    expect(first.strategyId).toBe(DEMO_STRATEGY_ID);
    expect(first.paperDeepLink).toContain("demo=1");
    expect(first.paperDeepLink).toContain(DEMO_STRATEGY_ID);

    const second = initializeDemoWorkspace();
    expect(second.alreadyPresent).toBe(true);
    expect(second.created).toBe(false);
    expect(second.strategyId).toBe(first.strategyId);
    expect(second.runId).toBe(first.runId);

    const jobs = listSearchJobs();
    expect(jobs.filter((j) => j.id === DEMO_JOB_ID)).toHaveLength(1);
    expect(listStrategies().filter((s) => isDemoStrategyRecord(s))).toHaveLength(1);
    expect(listSavedBacktests(50).filter((r) => isDemoBacktestRecord(r))).toHaveLength(1);
    expect(listPaperSessions()).toHaveLength(0);

    const status = classifyFirstRunStatus();
    expect(status.mode).toBe("DEMO_ACTIVE");
    expect(status.hasDemoSearchJobs).toBe(true);
  });

  it("marks demo records and blocks live eligibility", () => {
    initializeDemoWorkspace();
    const strat = getStrategyById(DEMO_STRATEGY_ID);
    expect(strat).toBeTruthy();
    expect(strat!.name).toBe(DEMO_STRATEGY_NAME);
    expect(strat!.liveEligible).toBe(false);
    expect(isDemoStrategyRecord(strat!)).toBe(true);
    expect(() => setLiveActiveStrategy(DEMO_STRATEGY_ID)).toThrow(/데모/);

    const job = getSearchJob(DEMO_JOB_ID);
    expect(job).toBeTruthy();
    expect(job!.config.strategyTemplateId).toBe(DEMO_JOB_NAME);

    const run = listSavedBacktests(10).find((r) => isDemoBacktestRecord(r));
    expect(run).toBeTruthy();
    expect(run!.report.strategyName).toBe(DEMO_STRATEGY_NAME);
  });

  it("classifies MIXED when real + demo coexist and reset removes only demo", () => {
    initializeDemoWorkspace();
    const real = createStrategy({
      name: "Real User Strategy",
      description: "operator real research",
      timeframe: "15m",
    });
    expect(isDemoStrategyRecord(real)).toBe(false);

    const mixed = classifyFirstRunStatus();
    expect(mixed.mode).toBe("MIXED");
    expect(mixed.hasRealStrategies).toBe(true);
    expect(mixed.hasDemoStrategies).toBe(true);

    const removed = resetDemoWorkspace();
    expect(removed.removedJob).toBe(true);
    expect(removed.removedStrategies).toBeGreaterThanOrEqual(1);

    expect(getSearchJob(DEMO_JOB_ID)).toBeNull();
    expect(getStrategyById(DEMO_STRATEGY_ID)).toBeFalsy();
    expect(getStrategyById(real.id)?.name).toBe("Real User Strategy");
    expect(listSavedBacktests(50).every((r) => !isDemoBacktestRecord(r))).toBe(true);

    const after = classifyFirstRunStatus();
    expect(after.hasDemoSearchJobs).toBe(false);
    expect(after.hasRealStrategies).toBe(true);
  });

  it("does not recreate retired SAFE during isolated first-run lifecycle", () => {
    initializeDemoWorkspace();
    resetDemoWorkspace();
    initializeDemoWorkspace();

    expect(safeAbsentBefore).toBe(true);
    expect(snapshotSafeAbsent()).toBe(true);

    const listingAfter = fs.existsSync(REAL_DATA_DIR)
      ? fs.readdirSync(REAL_DATA_DIR).sort()
      : [];
    expect(listingAfter).toEqual(realDataListingBefore);

    // Isolated paths used by this test
    expect(tmpRoot.includes("rextora-firstrun-")).toBe(true);
    expect(path.resolve(process.env.REXTORA_DATA_DIR!)).toBe(path.resolve(tmpRoot));
  });

  it("dismiss moves EMPTY toward DEMO_AVAILABLE without inventing data", () => {
    dismissFirstRunSetup();
    const status = classifyFirstRunStatus();
    expect(status.mode).toBe("DEMO_AVAILABLE");
    expect(status.setupDismissed).toBe(true);
    expect(listSearchJobs()).toHaveLength(0);
  });

  it("agent first-run prompts return facts + one recommended action without creating demo", async () => {
    const prompts = [
      "지금 뭘 해야 해?",
      "결과가 왜 없어?",
      "처음에는 어떻게 시작해?",
      "데모 보여줘",
    ];
    for (const q of prompts) {
      const intent = parseIntent(q);
      // Working-session phrasing maps to recommend_next; empty runtime still
      // surfaces first-run facts via lifecycle-aware recommend path.
      expect(["first_run_help", "demo_overview", "recommend_next"]).toContain(
        intent.type,
      );
      const facts = await fetchFactsForIntent(intent.type, intent.params);
      expect(facts.some((f) => f.labelKo === "최초 실행 모드")).toBe(true);
      expect(facts.some((f) => f.labelKo === "데모 자동 생성")).toBe(true);
      const auto = facts.find((f) => f.labelKo === "데모 자동 생성")?.value ?? "";
      expect(auto).toMatch(/아니오/);
      const response = buildAgentResponse(intent, facts);
      expect(response.recommendedActionKo).toBeTruthy();
      expect(response.actions.length).toBeGreaterThanOrEqual(1);
      expect(response.actions.length).toBeLessThanOrEqual(2);
      expect(response.safetyBlocked).toBe(false);
      expect(
        `${response.conclusionKo} ${response.explanationKo} ${buildLocalInterpretation(intent, facts)}`,
      ).toMatch(/데모|최초|예시|데이터|탐색/);
    }
    expect(listSearchJobs()).toHaveLength(0);
    expect(listStrategies().filter((s) => isDemoStrategyRecord(s))).toHaveLength(0);
  });

  it("restart classification preserves DEMO_ACTIVE after init", () => {
    initializeDemoWorkspace();
    const a = classifyFirstRunStatus();
    expect(a.mode).toBe("DEMO_ACTIVE");
    const b = classifyFirstRunStatus();
    expect(b.mode).toBe("DEMO_ACTIVE");
    expect(b.demoJobId).toBe(DEMO_JOB_ID);
    expect(b.demoStrategyId).toBe(DEMO_STRATEGY_ID);
  });

  it("recommends explicit demo review for a demo-only workspace", async () => {
    initializeDemoWorkspace();

    const viewer = { userId: "fixture-owner", role: "operator" as const };
    const facts = await fetchFactsForIntent("recommend_next", {}, null, viewer);
    const nextAction = facts.find((item) => item.labelKo === "권장 다음 작업")?.value;
    const reason = facts.find((item) => item.labelKo === "권장 사유")?.value ?? "";

    expect(nextAction).toBe("데모 결과 검토");
    expect(reason).toMatch(/데모|예시/);
    expect(facts.find((item) => item.labelKo === "최초 실행 모드")?.value).toBe("DEMO_ACTIVE");
  });

  it("does not expose demo-only search evidence through a customer-scoped research read", async () => {
    initializeDemoWorkspace();

    const facts = await fetchFactsForIntent(
      "research_analysis",
      {},
      null,
      { userId: "fixture-owner", role: "operator" },
    );

    expect(facts).toContainEqual(expect.objectContaining({
      labelKo: "연구 분석",
      value: "분석할 저장 탐색이 없습니다.",
    }));
    expect(facts.some((item) => item.value.includes("저장된 상위 결과 1개"))).toBe(false);
  });

  it("classifies first-run research counts only from the requesting user's owned records", () => {
    createStrategy({
      name: "Owner A Strategy",
      ownerUserId: "owner-a",
      description: "private to owner a",
    });
    createStrategy({
      name: "Owner B Strategy",
      ownerUserId: "owner-b",
      description: "private to owner b",
    });
    const backtestsDir = process.env.REXTORA_BACKTESTS_DIR!;
    fs.mkdirSync(backtestsDir, { recursive: true });
    const backtestRows = ["owner-a", "owner-b"].map((ownerUserId) => {
      const id = `bt_${ownerUserId}_first_run_scope`;
      fs.writeFileSync(path.join(backtestsDir, `${id}.json`), JSON.stringify({
        id,
        createdAt: "2026-10-22T00:00:00.000Z",
        ownerUserId,
        strategyId: `strategy_${ownerUserId}`,
        report: { strategyName: `Private ${ownerUserId} Backtest` },
        config: {},
        trades: [],
      }));
      return { id, strategyId: `strategy_${ownerUserId}`, createdAt: "2026-10-22T00:00:00.000Z" };
    });
    fs.writeFileSync(path.join(backtestsDir, "index.json"), JSON.stringify(backtestRows));

    const ownerA = classifyFirstRunStatus({ userId: "owner-a", role: "operator" });
    const ownerB = classifyFirstRunStatus({ userId: "owner-b", role: "operator" });
    const unrelated = classifyFirstRunStatus({ userId: "owner-c", role: "operator" });
    const legacyGlobal = classifyFirstRunStatus();

    expect(ownerA.hasRealStrategies).toBe(true);
    expect(ownerB.hasRealStrategies).toBe(true);
    expect(ownerA.hasRealBacktests).toBe(true);
    expect(ownerB.hasRealBacktests).toBe(true);
    expect(unrelated.hasRealStrategies).toBe(false);
    expect(unrelated.counts.strategies).toBe(0);
    expect(unrelated.hasRealBacktests).toBe(false);
    expect(unrelated.counts.backtests).toBe(0);
    expect(legacyGlobal.counts.strategies).toBe(2);

    return fetchFirstRunFacts("first_run_help", {
      viewer: { userId: "owner-c", role: "operator" },
    }).then((facts) => {
      expect(facts).toContainEqual(expect.objectContaining({
        labelKo: "실제 전략",
        value: "없음",
      }));
    });
  });

  it("scopes persisted Search jobs to their owner in first-run counts", () => {
    const config: StrategySearchConfig = {
      searchVersion: "1",
      strategyTemplateId: "owner_scope_fixture",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      dataVersion: "isolated-test-v1",
      seed: 1,
      generatorType: "random",
      maxIterations: 1,
      parameterRanges: [],
      evaluationWindows: [{ id: "full", label: "full", fromOpenTime: 0, toOpenTime: 1 }],
      passCriteria: {},
      costStress: { enabled: false, multipliers: [] },
      jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
    };
    createSearchJob(config, { ownerUserId: "owner-a" });
    createSearchJob(config, { ownerUserId: "owner-b" });

    const ownerA = classifyFirstRunStatus({ userId: "owner-a", role: "operator" });
    const ownerB = classifyFirstRunStatus({ userId: "owner-b", role: "operator" });
    const unrelated = classifyFirstRunStatus({ userId: "owner-c", role: "operator" });

    expect(ownerA.counts.searchJobs).toBe(1);
    expect(ownerB.counts.searchJobs).toBe(1);
    expect(unrelated.counts.searchJobs).toBe(0);
    expect(unrelated.hasRealSearchJobs).toBe(false);
  });

  it("scopes a prepared, non-executing Paper session to its owner", () => {
    const strategy = createStrategy({
      name: "Paper owner A",
      ownerUserId: "owner-a",
      strategyType: "safe_params",
    });
    const prepared = preparePaperSession({
      strategyId: strategy.id,
      ownerUserId: "owner-a",
      requireApproval: true,
      requireEmptySlot: true,
    });

    const ownerA = classifyFirstRunStatus({ userId: "owner-a", role: "operator" });
    const ownerB = classifyFirstRunStatus({ userId: "owner-b", role: "operator" });

    expect(prepared.status).toBe("pending_approval");
    expect(prepared.exchangeCalled).toBe(false);
    expect(ownerA.hasPaperSessions).toBe(true);
    expect(ownerB.hasPaperSessions).toBe(false);
    expect(ownerA.counts.paperSessions).toBe(1);
    expect(ownerB.counts.paperSessions).toBe(0);
  });

  it("returns first-run status scoped to the authenticated API user", async () => {
    const ownerA = await ensureTestUser("operator");
    const ownerB = await ensureTestUser("viewer");
    createStrategy({ name: "API owner A", ownerUserId: ownerA.user.userId });
    createStrategy({ name: "API owner B", ownerUserId: ownerB.user.userId });

    const responseA = await getFirstRunStatusApi(
      await authedRequest("http://localhost/api/rextora/first-run", {}, "operator"),
    );
    const responseB = await getFirstRunStatusApi(
      await authedRequest("http://localhost/api/rextora/first-run", {}, "viewer"),
    );
    const bodyA = await responseA.json();
    const bodyB = await responseB.json();

    expect(responseA.status).toBe(200);
    expect(responseB.status).toBe(200);
    expect(bodyA.data.status.counts.strategies).toBe(1);
    expect(bodyB.data.status.counts.strategies).toBe(1);
  });
});
