import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const liveStartMocks = vi.hoisted(() => {
  let resolveDiagnostics: ((report: null) => void) | undefined;
  return {
    runBinanceDiagnostics: vi.fn(() => new Promise<null>((resolve) => {
      resolveDiagnostics = resolve;
    })),
    resolveDiagnostics: () => resolveDiagnostics?.(null),
    evaluateLiveSafetyGate: vi.fn(() => ({
      passed: false,
      blockedReasons: ["controlled test diagnostics block"],
      checklist: {},
      status: "LIVE_BLOCKED",
    })),
    scheduleInterval: vi.fn(),
  };
});

vi.mock("../src/lib/rextora/binance/binanceDiagnosticsService", () => ({
  runBinanceDiagnostics: liveStartMocks.runBinanceDiagnostics,
}));

vi.mock("../src/lib/rextora/liveSafetyGate", () => ({
  evaluateLiveSafetyGate: liveStartMocks.evaluateLiveSafetyGate,
}));

vi.mock("../src/lib/rextora/liveExecutionEngine", () => ({
  preflightLiveExecution: vi.fn(() => ({
    ok: true,
    mode: "LIVE",
    serviceState: "live-ready",
    message: "test preflight passed",
    blockedReasons: [],
  })),
}));

vi.mock("../src/lib/rextora/scheduler", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/rextora/scheduler")>();
  return {
    ...actual,
    cancelAllScheduledTasks: vi.fn(),
    scheduleInterval: liveStartMocks.scheduleInterval,
  };
});

import { startLiveBotRuntime } from "../src/lib/rextora/botRuntime";
import { getRuntimeState, setRuntimeState } from "../src/lib/rextora/runtimeState";
import {
  createStrategy,
  getLiveActiveStrategy,
  setLiveActiveStrategy,
} from "../src/lib/rextora/strategy/strategyStore";
import { buildPatternSearchDefinition } from "../src/lib/rextora/strategySearch/patternEventSequence";
import { ORDER_BLOCK_BASE_PARAMS } from "../src/lib/rextora/strategySearch/patternSearchSpaces";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

function createEventSequenceStrategy(name: string) {
  return createStrategy({
    name,
    strategyType: "condition_builder",
    definition: buildPatternSearchDefinition({
      candidateId: "pending",
      strategyName: name,
      timeframe: "15m",
      params: { ...ORDER_BLOCK_BASE_PARAMS, minImpulseAtrMult: 1.7 },
      family: "order_block",
    })!,
    sourceParamsHash: "live_start_reservation_test",
  });
}

describe("Live startup target reservation", () => {
  let cleanup: (() => void) | undefined;
  let previousRuntime: ReturnType<typeof getRuntimeState>;

  beforeEach(() => {
    cleanup?.();
    cleanup = installIsolatedStrategyStore().cleanup;
    previousRuntime = { ...getRuntimeState() };
    setRuntimeState({ running: false, mode: "PAPER" });
    liveStartMocks.runBinanceDiagnostics.mockClear();
    liveStartMocks.evaluateLiveSafetyGate.mockClear();
    liveStartMocks.scheduleInterval.mockClear();
  });

  afterEach(() => {
    setRuntimeState(previousRuntime);
    cleanup?.();
    cleanup = undefined;
  });

  it("blocks target replacement during asynchronous startup and releases reservation on a blocked exit", async () => {
    const active = createEventSequenceStrategy("startup target");
    const replacement = createEventSequenceStrategy("startup replacement");
    setLiveActiveStrategy(active.id);

    const startup = startLiveBotRuntime();
    await vi.waitFor(() => expect(liveStartMocks.runBinanceDiagnostics).toHaveBeenCalledOnce());

    expect(() => setLiveActiveStrategy(replacement.id)).toThrow(/실전 시작 확인 중/);
    expect(getLiveActiveStrategy()?.id).toBe(active.id);

    liveStartMocks.resolveDiagnostics();
    const result = await startup;

    expect(result.ok).toBe(false);
    expect(result.blockedReasons).toContain("controlled test diagnostics block");
    expect(getRuntimeState()).toMatchObject({ running: false, mode: "PAPER" });
    expect(liveStartMocks.scheduleInterval).not.toHaveBeenCalled();
    expect(getLiveActiveStrategy()?.id).toBe(active.id);

    expect(setLiveActiveStrategy(replacement.id).id).toBe(replacement.id);
  });
});
