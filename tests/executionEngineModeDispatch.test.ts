import { beforeEach, describe, expect, it, vi } from "vitest";

const { startBotRuntime, startLiveBotRuntime, stopBotRuntime, preflightLiveExecution } = vi.hoisted(() => ({
  startBotRuntime: vi.fn(),
  startLiveBotRuntime: vi.fn(),
  stopBotRuntime: vi.fn(),
  preflightLiveExecution: vi.fn(),
}));

vi.mock("../src/lib/rextora/botRuntime", () => ({
  startBotRuntime,
  startLiveBotRuntime,
  stopBotRuntime,
  emergencyStopRuntime: vi.fn(),
}));

vi.mock("../src/lib/rextora/liveExecutionEngine", () => ({
  preflightLiveExecution,
}));

vi.mock("../src/lib/rextora/paperExecutionEngine", () => ({
  executePaperEntry: vi.fn(),
  executePaperExit: vi.fn(),
  startPaperBot: vi.fn(),
  stopPaperBot: vi.fn(),
}));

vi.mock("../src/lib/rextora/orderManager", () => ({ emergencyStopAll: vi.fn() }));
vi.mock("../src/lib/rextora/localStore", () => ({ appendEmergencyAction: vi.fn() }));

import { startExecution, stopExecution } from "../src/lib/rextora/executionEngine";

describe("execution-engine start mode boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    startBotRuntime.mockResolvedValue({ ok: true, mode: "PAPER", message: "paper", serviceState: "paper" });
    startLiveBotRuntime.mockResolvedValue({ ok: true, mode: "LIVE", message: "live", serviceState: "live-ready" });
    stopBotRuntime.mockResolvedValue({ ok: true, mode: "PAPER", message: "stopped", serviceState: "paper" });
    preflightLiveExecution.mockReturnValue({ ok: true });
  });

  it("keeps PAPER on the Paper runtime", async () => {
    await expect(startExecution("PAPER")).resolves.toMatchObject({ mode: "PAPER" });
    expect(startBotRuntime).toHaveBeenCalledTimes(1);
    expect(startLiveBotRuntime).not.toHaveBeenCalled();
  });

  it("rejects BACKTEST rather than dispatching it to the Paper runtime", async () => {
    await expect(startExecution("BACKTEST")).rejects.toThrow(/Backtest.*dedicated|dedicated.*Backtest/i);
    expect(startBotRuntime).not.toHaveBeenCalled();
    expect(startLiveBotRuntime).not.toHaveBeenCalled();
    expect(preflightLiveExecution).not.toHaveBeenCalled();
  });

  it("rejects runtime-unsupported values rather than dispatching them to Paper", async () => {
    await expect(startExecution("DRY_RUN" as never)).rejects.toThrow(/unsupported execution mode/i);
    expect(startBotRuntime).not.toHaveBeenCalled();
    expect(startLiveBotRuntime).not.toHaveBeenCalled();
    expect(preflightLiveExecution).not.toHaveBeenCalled();
  });

  it.each(["BACKTEST", "DRY_RUN"])("rejects %s rather than stopping the current runtime", async (mode) => {
    await expect(stopExecution(mode as never)).rejects.toThrow(/unsupported execution mode/i);
    expect(stopBotRuntime).not.toHaveBeenCalled();
  });

  it.each(["PAPER", "LIVE"] as const)("keeps supported %s stop requests on the existing stop runtime", async (mode) => {
    await expect(stopExecution(mode)).resolves.toMatchObject({ ok: true });
    expect(stopBotRuntime).toHaveBeenCalledTimes(1);
  });
});
