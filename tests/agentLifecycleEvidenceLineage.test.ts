import { beforeEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({
  strategies: vi.fn(),
  backtests: vi.fn(),
  activePaper: vi.fn(),
}));

vi.mock("../src/lib/rextora/strategy/strategyStore", () => ({
  ensureStrategyStore: vi.fn(),
  listStrategies: reads.strategies,
}));
vi.mock("../src/lib/rextora/backtest/backtestStore", () => ({
  listSavedBacktests: reads.backtests,
}));
vi.mock("../src/lib/rextora/paper/paperSessionService", () => ({
  getActivePaperSessionService: reads.activePaper,
}));

import {
  fetchPaperStartFacts,
  fetchStrategyFacts,
} from "../src/lib/rextora/agent/agentDataFetcher";
import { inferLifecycleStage } from "../src/lib/rextora/agent/lifecycleStage";
import { buildLocalInterpretation } from "../src/lib/rextora/agent/agentResponseBuilder";
import { buildMissionTimeline } from "../src/lib/rextora/agent/missionTimeline";
import { parseIntent } from "../src/lib/rextora/agent/intentParser";
import type { FactItem } from "../src/lib/rextora/agent/types";
import type { ResearchWorkspaceSummary } from "../src/lib/rextora/agent/researchWorkspace";

const owner = { userId: "lineage-owner", role: "operator" as const };
const strategyA = {
  id: "strategy-a",
  name: "Strategy A",
  ownerUserId: owner.userId,
  locked: false,
  paperActive: true,
  liveEligible: true,
  strategyType: "safe_params" as const,
  strategyHash: "hash-a",
  definition: { symbols: ["BTCUSDT"] },
};

function backtest(strategyId: string, strategyHash: string) {
  return {
    id: `run-${strategyId}`,
    ownerUserId: owner.userId,
    status: "completed",
    strategyId,
    strategyHash,
    report: {
      strategyId,
      strategyHash,
      mdd: -0.1,
      tradeCount: 30,
    },
  };
}

function fact(labelKo: string, value: string): FactItem {
  return {
    labelKo,
    value,
    source: "system_status",
    fetchedAt: "2026-10-17T00:00:00.000Z",
  };
}

beforeEach(() => {
  reads.strategies.mockReset().mockReturnValue([strategyA]);
  reads.backtests.mockReset().mockReturnValue([]);
  reads.activePaper.mockReset().mockReturnValue(null);
});

describe("AI lifecycle evidence lineage", () => {
  it("does not call Paper ready when the only Backtest belongs to another strategy", async () => {
    reads.backtests.mockReturnValue([backtest("strategy-b", "hash-b")]);

    const paperFacts = await fetchPaperStartFacts(undefined, owner);
    const stage = inferLifecycleStage([
      fact("최근 백테스트 수", "1개"),
      ...paperFacts,
    ]);

    expect(paperFacts.find((item) => item.labelKo === "관련 백테스트")?.value)
      .toBe("없음");
    expect(paperFacts.find((item) => item.labelKo === "Paper 후보 준비 근거")?.value)
      .toContain("모두 확인하지 못함");
    expect(stage).toBe("backtest_review");
  });

  it("keeps a selected failed Search in failure review despite older completed jobs", () => {
    const stage = inferLifecycleStage([
      fact("완료됨", "1개"),
      fact("실패", "1개"),
      fact("최근 백테스트 수", "0개"),
      fact("선택 작업 ID", "selected-failed-job"),
      fact("선택 작업 상태", "실패"),
    ]);

    expect(stage).toBe("search_failed");
  });

  it("requires the same strategy ID and current strategy hash for Paper-ready evidence", async () => {
    reads.backtests.mockReturnValue([backtest("strategy-a", "stale-hash")]);

    const paperFacts = await fetchPaperStartFacts(undefined, owner);
    const stage = inferLifecycleStage([
      fact("최근 백테스트 수", "1개"),
      ...paperFacts,
    ]);

    expect(paperFacts.find((item) => item.labelKo === "관련 백테스트")?.value)
      .toBe("없음");
    expect(stage).toBe("backtest_review");
  });

  it("does not treat a non-completed Backtest record as Paper-ready evidence", async () => {
    reads.backtests.mockReturnValue([{
      ...backtest("strategy-a", "hash-a"),
      status: "running",
    }]);

    const paperFacts = await fetchPaperStartFacts(undefined, owner);
    const stage = inferLifecycleStage([
      fact("최근 백테스트 수", "1개"),
      ...paperFacts,
    ]);

    expect(paperFacts.find((item) => item.labelKo === "관련 백테스트")?.value)
      .toBe("없음");
    expect(stage).toBe("backtest_review");
  });

  it("recognizes a Paper-ready candidate only with matching hash and supported execution", async () => {
    reads.backtests.mockReturnValue([backtest("strategy-a", "hash-a")]);

    const paperFacts = await fetchPaperStartFacts(undefined, owner);
    const stage = inferLifecycleStage([
      fact("최근 백테스트 수", "1개"),
      ...paperFacts,
    ]);

    expect(paperFacts.find((item) => item.labelKo === "Paper 후보 준비 근거")?.value)
      .toContain("동일 전략 해시의 저장 백테스트 확인");
    expect(stage).toBe("paper_ready");
  });

  it("does not expose a foreign-owner Backtest as this user's Paper-ready evidence", async () => {
    reads.backtests.mockReturnValue([{
      ...backtest("strategy-a", "hash-a"),
      id: "foreign-owner-run",
      ownerUserId: "another-user",
      report: {
        strategyId: "strategy-a",
        strategyHash: "hash-a",
        mdd: -0.77,
        tradeCount: 999,
      },
    }]);

    const paperFacts = await fetchPaperStartFacts(undefined, owner);
    const stage = inferLifecycleStage([
      fact("최근 백테스트 수", "1개"),
      ...paperFacts,
    ]);

    expect(paperFacts.find((item) => item.labelKo === "관련 백테스트")?.value)
      .toBe("없음");
    expect(paperFacts.find((item) => item.labelKo === "관련 백테스트 MDD"))
      .toBeUndefined();
    expect(paperFacts.find((item) => item.labelKo === "관련 백테스트 거래 수"))
      .toBeUndefined();
    expect(paperFacts.find((item) => item.labelKo === "Paper 후보 준비 근거")?.value)
      .toContain("모두 확인하지 못함");
    expect(stage).not.toBe("paper_ready");
    expect(JSON.stringify(paperFacts)).not.toContain("foreign-owner-run");
    expect(JSON.stringify(paperFacts)).not.toContain("999");
  });

  it("does not treat a Live-candidate count as a passed Live gate", () => {
    const stage = inferLifecycleStage([
      fact("실전 후보 등록 수", "1개"),
      fact("최근 백테스트 수", "1개"),
      fact("Paper 적용 대상 등록 수", "1개"),
    ]);

    expect(stage).toBe("backtest_review");
    expect(stage).not.toBe("live_review");
  });

  it("does not mark unsupported condition-builder execution Paper ready", async () => {
    reads.strategies.mockReturnValue([{
      ...strategyA,
      strategyType: "condition_builder",
      definition: { symbols: ["BTCUSDT"] },
    }]);
    reads.backtests.mockReturnValue([backtest("strategy-a", "hash-a")]);

    const paperFacts = await fetchPaperStartFacts(undefined, owner);
    const stage = inferLifecycleStage([
      fact("최근 백테스트 수", "1개"),
      ...paperFacts,
    ]);

    expect(paperFacts.find((item) => item.labelKo === "후보 Paper 실행 지원")?.value)
      .toBe("미지원");
    expect(stage).toBe("backtest_review");
  });

  it("describes Paper/Live registry flags as registrations, not execution approval", async () => {
    const facts = await fetchStrategyFacts(undefined, owner);
    const copy = buildLocalInterpretation(parseIntent("전략 상태 알려줘"), facts);

    expect(facts.find((item) => item.labelKo === "실전 후보 등록 수")?.value)
      .toBe("1개");
    expect(facts.find((item) => item.labelKo === "Paper 적용 대상 등록 수")?.value)
      .toBe("1개");
    expect(copy).toContain("Paper 적용 대상으로 등록된 전략");
    expect(copy).toContain("실행 가능성, 승인 또는 활성 상태는 보장되지 않습니다");
    expect(copy).not.toContain("모의매매 가능 전략은");
    expect(copy).not.toContain("실전 가능 후보로 분류");
  });

  it("does not infer completed milestones from a lifecycle stage alone", () => {
    const timeline = buildMissionTimeline({
      workspace: {
        stage: "backtest_review",
      } as ResearchWorkspaceSummary,
    });

    expect(timeline.completed).toEqual([]);
  });

  it("prefers a fresh owner-scoped workspace stage over a stale conversation snapshot", () => {
    const timeline = buildMissionTimeline({
      workspace: {
        stage: "search_needed",
      } as ResearchWorkspaceSummary,
      workingState: {
        lifecycleStage: "paper_active",
      } as never,
    });

    expect(timeline.lifecycleStage).toBe("search_needed");
    expect(timeline.lifecycleLabelKo).toBe("탐색 필요");
    expect(timeline.whyWaitingKo).toBeNull();
    expect(timeline.completed).toEqual([]);
  });

  it("shows only concrete persisted Search and Backtest artifacts as completed", () => {
    const timeline = buildMissionTimeline({
      workspace: {
        stage: "backtest_review",
        completedSearchJobId: "owned-completed-search",
        completedBacktestRunId: "owned-completed-backtest",
      } as ResearchWorkspaceSummary,
    });

    expect(timeline.completed.map((item) => item.labelKo)).toEqual([
      "탐색 작업 완료",
      "백테스트 결과 저장",
    ]);
    expect(timeline.completed.map((item) => item.href)).toEqual([
      "/results?jobId=owned-completed-search",
      "/backtest?runId=owned-completed-backtest",
    ]);
    expect(timeline.completed.some((item) => item.labelKo.includes("검토")))
      .toBe(false);
  });
});
