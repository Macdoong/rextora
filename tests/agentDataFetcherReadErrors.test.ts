import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { listJobs, getSearchJob, getStoredJob, listTrials, listSavedBacktests, getSavedBacktest, useMockBacktestStore } = vi.hoisted(() => ({
  listJobs: vi.fn(),
  getSearchJob: vi.fn(),
  getStoredJob: vi.fn(),
  listTrials: vi.fn(),
  listSavedBacktests: vi.fn(),
  getSavedBacktest: vi.fn(),
  useMockBacktestStore: { value: false },
}));

vi.mock("../src/lib/rextora/strategySearch/jobApiService", () => ({
  resolveStrategySearchApiStoreOptions: (options: unknown) => options,
  listStrategySearchJobsApi: listJobs,
  getStrategySearchJobApi: getSearchJob,
}));

vi.mock("../src/lib/rextora/strategySearch/jobStore", () => ({
  getSearchJob: getStoredJob,
  listSearchTrials: listTrials,
}));

vi.mock("../src/lib/rextora/backtest/backtestStore", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/rextora/backtest/backtestStore")>(
    "../src/lib/rextora/backtest/backtestStore",
  );
  return {
    ...actual,
    listSavedBacktests: (...args: Parameters<typeof actual.listSavedBacktests>) =>
      useMockBacktestStore.value
        ? listSavedBacktests(...args)
        : actual.listSavedBacktests(...args),
    getSavedBacktest: (...args: Parameters<typeof actual.getSavedBacktest>) =>
      useMockBacktestStore.value
        ? getSavedBacktest(...args)
        : actual.getSavedBacktest(...args),
  };
});

vi.mock("../src/lib/rextora/strategy/strategyStore", () => ({
  getStrategyById: vi.fn(() => ({ id: "strategy-1", ownerUserId: "owner" })),
}));

import {
  fetchBacktestFacts,
  fetchFactsForIntent,
  fetchSearchFailureFacts,
  fetchSearchStatusFacts,
} from "../src/lib/rextora/agent/agentDataFetcher";

let backtestsRoot: string;
let priorBacktestsDir: string | undefined;

describe("agent data-fetcher read error reporting", () => {
  beforeEach(() => {
    listJobs.mockReset();
    getSearchJob.mockReset();
    getStoredJob.mockReset().mockReturnValue(null);
    listTrials.mockReset();
    listSavedBacktests.mockReset().mockReturnValue([]);
    getSavedBacktest.mockReset().mockReturnValue(null);
    useMockBacktestStore.value = false;
    priorBacktestsDir = process.env.REXTORA_BACKTESTS_DIR;
    backtestsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-backtests-"));
    process.env.REXTORA_BACKTESTS_DIR = backtestsRoot;
  });

  afterEach(() => {
    if (priorBacktestsDir === undefined) delete process.env.REXTORA_BACKTESTS_DIR;
    else process.env.REXTORA_BACKTESTS_DIR = priorBacktestsDir;
    fs.rmSync(backtestsRoot, { recursive: true, force: true });
  });

  it("preserves the legacy empty-facts fallback for existing callers", async () => {
    listJobs.mockImplementation(() => {
      throw new Error("isolated search-store failure");
    });

    await expect(fetchSearchStatusFacts({ userId: "owner", role: "operator" })).resolves.toEqual([]);
  });

  it("propagates storage failures when the research workspace requests read health", async () => {
    const failure = new Error("isolated search-store failure");
    listJobs.mockImplementation(() => {
      throw failure;
    });

    await expect(
      fetchSearchStatusFacts(
        { userId: "owner", role: "operator" },
        null,
        { propagateReadErrors: true },
      ),
    ).rejects.toBe(failure);
  });

  it("projects persisted Search lifecycle states into customer-safe labels", async () => {
    listJobs.mockReturnValue([
      { id: "newer-job", status: "cancel_requested", symbols: ["ETHUSDT"] },
      { id: "selected-job", status: "paused", symbols: ["BTCUSDT"] },
    ]);

    const facts = await fetchSearchStatusFacts(
      { userId: "owner", role: "operator" },
      "selected-job",
    );

    expect(facts).toContainEqual(expect.objectContaining({
      labelKo: "최근 작업 상태",
      value: "취소 요청 중",
    }));
    expect(facts).toContainEqual(expect.objectContaining({
      labelKo: "선택 작업 상태",
      value: "일시 정지",
    }));
    expect(facts.map((item) => item.value)).not.toContain("cancel_requested");
    expect(facts.map((item) => item.value)).not.toContain("paused");
  });

  it("labels only the requested completed Backtest as task-linked completion evidence", async () => {
    useMockBacktestStore.value = true;
    const run = {
      id: "bt_task_linked_run",
      ownerUserId: "owner",
      status: "completed",
      strategyId: "strategy-1",
      report: { strategyId: "strategy-1", symbol: "BTCUSDT", totalReturn: 0.12 },
    };
    getSavedBacktest.mockReturnValue(run);

    const facts = await fetchBacktestFacts(undefined, {
      userId: "owner",
      role: "operator",
    }, { requestedRunId: run.id });

    expect(facts).toContainEqual(expect.objectContaining({
      labelKo: "선택 완료 백테스트 ID",
      value: run.id,
    }));
    expect(facts).not.toContainEqual(expect.objectContaining({
      labelKo: "최근 완료 백테스트 ID",
    }));
  });

  it("does not expose a running task Backtest as completed evidence", async () => {
    useMockBacktestStore.value = true;
    getSavedBacktest.mockReturnValue({
      id: "bt_running_task_run",
      status: "running",
      strategyId: "strategy-1",
      report: { strategyId: "strategy-1", symbol: "BTCUSDT" },
    });

    const facts = await fetchBacktestFacts(undefined, {
      userId: "owner",
      role: "operator",
    }, { requestedRunId: "bt_running_task_run" });

    expect(facts.some((fact) => fact.labelKo.includes("완료 백테스트 ID"))).toBe(false);
  });

  it("does not attach an unrelated completed Search artifact to a selected running Search", async () => {
    listJobs.mockReturnValue([
      { id: "current-running-job", status: "running", symbols: ["BTCUSDT"] },
      { id: "older-completed-job", status: "completed", symbols: ["ETHUSDT"] },
    ]);

    const facts = await fetchSearchStatusFacts(
      { userId: "owner", role: "operator" },
      "current-running-job",
    );

    expect(facts).toContainEqual(expect.objectContaining({
      labelKo: "선택 작업 ID",
      value: "current-running-job",
    }));
    expect(facts).not.toContainEqual(expect.objectContaining({
      labelKo: "최근 완료 탐색 ID",
      value: "older-completed-job",
    }));
  });

  it("keeps the full multi-market scope in AI Desk Search status facts", async () => {
    listJobs.mockReturnValue([
      { id: "multi-market-job", status: "completed", symbols: ["BTCUSDT", "ETHUSDT"] },
    ]);

    const facts = await fetchSearchStatusFacts(
      { userId: "owner", role: "operator" },
      "multi-market-job",
    );

    expect(facts).toContainEqual(expect.objectContaining({
      labelKo: "최근 작업 시장",
      value: "BTCUSDT · ETHUSDT",
    }));
    expect(facts).toContainEqual(expect.objectContaining({
      labelKo: "선택 작업 시장",
      value: "BTCUSDT · ETHUSDT",
    }));
    expect(facts).not.toContainEqual(expect.objectContaining({
      labelKo: "최근 작업 심볼",
      value: "BTCUSDT",
    }));
  });

  it("does not substitute another job for an unavailable selected job", async () => {
    const id = "search_00000000-0000-4000-8000-000000000001";
    listJobs.mockReturnValue([{ id: "other-job", status: "failed" }]);
    getStoredJob.mockReturnValue({ id, ownerUserId: "another-owner" });
    const facts = await fetchSearchFailureFacts({ jobId: id }, { userId: "owner", role: "operator" });
    expect(facts).toContainEqual(expect.objectContaining({ labelKo: "실패 탐색 작업", value: "선택한 저장 연구를 확인할 수 없습니다." }));
    expect(getSearchJob).not.toHaveBeenCalled();
    expect(listTrials).not.toHaveBeenCalled();
  });

  it("reads an owned selected job outside the recent list without recovery", async () => {
    const id = "search_00000000-0000-4000-8000-000000000002";
    listJobs.mockReturnValue([{ id: "other-job", status: "failed" }]);
    getStoredJob.mockReturnValue({ id, ownerUserId: "owner" });
    getSearchJob.mockReturnValue({ id, status: "failed", config: { symbols: [] } });
    listTrials.mockReturnValue([]);
    const facts = await fetchSearchFailureFacts({ jobId: id }, { userId: "owner", role: "operator" });
    expect(getSearchJob).toHaveBeenCalledWith(id, { readOnly: true });
    expect(listTrials).toHaveBeenCalledWith(id, { readOnly: true });
    expect(facts).toContainEqual(expect.objectContaining({ labelKo: "탐색 작업 ID", value: id }));
  });

  it("keeps the full multi-market scope in AI Desk failure facts", async () => {
    listJobs.mockReturnValue([
      { id: "multi-market-failed-job", status: "failed", symbols: ["BTCUSDT", "ETHUSDT"] },
    ]);
    getSearchJob.mockReturnValue({
      id: "multi-market-failed-job",
      status: "failed",
      failureMessage: "격리된 실패 사유",
      config: { symbols: ["BTCUSDT", "ETHUSDT"], timeframe: "15m" },
      checkpoint: { completedIterations: 2 },
    });
    listTrials.mockReturnValue([]);

    const facts = await fetchSearchFailureFacts(
      { jobId: "multi-market-failed-job" },
      { userId: "owner", role: "operator" },
    );

    expect(facts).toContainEqual(expect.objectContaining({
      labelKo: "시장 범위",
      value: "BTCUSDT · ETHUSDT",
    }));
    expect(facts).not.toContainEqual(expect.objectContaining({
      labelKo: "심볼",
      value: "BTCUSDT",
    }));
  });

  it("reports a corrupt Backtest index as unavailable to health-aware readers", async () => {
    fs.writeFileSync(path.join(backtestsRoot, "index.json"), "{ not valid json");

    await expect(
      fetchBacktestFacts(undefined, { userId: "owner", role: "operator" }, {
        propagateReadErrors: true,
      }),
    ).rejects.toThrow();

    // Non-health-aware callers still report the storage failure instead of inventing an empty store.
    await expect(fetchBacktestFacts()).resolves.toEqual([
      expect.objectContaining({ labelKo: "저장된 백테스트", value: "백테스트 저장소를 읽을 수 없습니다." }),
    ]);
  });

  it("distinguishes a valid empty Backtest store from a damaged one", async () => {
    fs.writeFileSync(path.join(backtestsRoot, "index.json"), "[]");

    await expect(
      fetchBacktestFacts(undefined, { userId: "owner", role: "operator" }, {
        propagateReadErrors: true,
      }),
    ).resolves.toEqual([
      expect.objectContaining({ labelKo: "저장된 백테스트", value: "없음" }),
    ]);
  });

  it("uses the exact owner-authorized Backtest selected on the page instead of the newest same-symbol run", async () => {
    const rows = [
      { id: "bt_newer_run", strategyId: "strategy-1", createdAt: "2026-10-20T00:00:00.000Z" },
      { id: "bt_selected_run", strategyId: "strategy-1", createdAt: "2026-10-19T00:00:00.000Z" },
    ];
    fs.writeFileSync(path.join(backtestsRoot, "index.json"), JSON.stringify(rows));
    fs.writeFileSync(path.join(backtestsRoot, "bt_newer_run.json"), JSON.stringify({
      id: "bt_newer_run",
      ownerUserId: "owner",
      strategyId: "strategy-1",
      status: "completed",
      report: { strategyId: "strategy-1", symbol: "BTCUSDT", timeframe: "15m", totalReturn: 0.91 },
    }));
    fs.writeFileSync(path.join(backtestsRoot, "bt_selected_run.json"), JSON.stringify({
      id: "bt_selected_run",
      ownerUserId: "owner",
      strategyId: "strategy-1",
      status: "completed",
      report: { strategyId: "strategy-1", symbol: "BTCUSDT", timeframe: "15m", totalReturn: 0.12 },
    }));

    const facts = await fetchFactsForIntent(
      "backtest_summary",
      {},
      {
        route: "/backtest",
        strategyId: "strategy-1",
        runId: "bt_selected_run",
        symbol: "BTCUSDT",
      },
      { userId: "owner", role: "operator" },
    );

    expect(facts).toContainEqual(expect.objectContaining({
      labelKo: "선택 백테스트 ID",
      value: "bt_selected_run",
    }));
    expect(facts).toContainEqual(expect.objectContaining({
      labelKo: "총 수익률",
      value: "12.00%",
    }));
    expect(facts).not.toContainEqual(expect.objectContaining({ value: "91.00%" }));
  });

  it("does not expose a selected Backtest owned by another user", async () => {
    fs.writeFileSync(
      path.join(backtestsRoot, "index.json"),
      JSON.stringify([{ id: "bt_other_owner", strategyId: "strategy-1", createdAt: "2026-10-20T00:00:00.000Z" }]),
    );
    fs.writeFileSync(path.join(backtestsRoot, "bt_other_owner.json"), JSON.stringify({
      id: "bt_other_owner",
      ownerUserId: "other-user",
      strategyId: "strategy-1",
      status: "completed",
      report: { strategyId: "strategy-1", symbol: "BTCUSDT", totalReturn: 0.99 },
    }));

    const facts = await fetchBacktestFacts(undefined, { userId: "owner", role: "operator" }, {
      requestedRunId: "bt_other_owner",
    });

    expect(facts).toEqual([
      expect.objectContaining({ labelKo: "선택 백테스트", value: "없음" }),
    ]);
  });

  it.each([
    ["missing", false],
    ["malformed", true],
  ])("reports an indexed %s Backtest record as unreadable", async (kind, writeRecord) => {
    fs.writeFileSync(
      path.join(backtestsRoot, "index.json"),
      JSON.stringify([{ id: "bt_isolated_record", strategyId: "strategy-1", createdAt: "" }]),
    );
    if (writeRecord) {
      fs.writeFileSync(path.join(backtestsRoot, "bt_isolated_record.json"), "{ invalid");
    }

    await expect(
      fetchBacktestFacts(undefined, { userId: "owner", role: "operator" }, {
        propagateReadErrors: true,
      }),
    ).rejects.toThrow(writeRecord ? "BACKTEST_STORE_RECORD_INVALID" : "BACKTEST_STORE_RECORD_MISSING");
  });
});
