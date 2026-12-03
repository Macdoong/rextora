import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as legacyPost } from "../app/api/bot/start/route";
import { POST } from "../app/api/rextora/bot/start/route";
import { POST as legacyStopPost } from "../app/api/bot/stop/route";
import { authedRequest } from "./helpers/authSession";

const { startExecution, stopExecution, runBacktest } = vi.hoisted(() => ({
  startExecution: vi.fn(),
  stopExecution: vi.fn(),
  runBacktest: vi.fn(),
}));

vi.mock("../src/lib/rextora/executionEngine", () => ({
  startExecution,
  stopExecution,
}));

vi.mock("../src/lib/rextora/backtestEngine", () => ({
  runBacktest,
}));

describe("Rextora bot-start mode boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    startExecution.mockResolvedValue({ ok: true, mode: "PAPER" });
    runBacktest.mockResolvedValue({ ok: true, mode: "BACKTEST", serviceState: "simulated" });
  });

  it("rejects BACKTEST instead of routing backtest-only authority into the Paper runtime", async () => {
    const response = await POST(
      await authedRequest(
        "http://localhost/api/rextora/bot/start",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "BACKTEST", strategyId: "isolated-strategy" }),
        },
        "operator",
      ),
    );

    expect(response.status).toBe(400);
    expect(startExecution).not.toHaveBeenCalled();
    expect(await response.json()).toMatchObject({
      ok: false,
      error: expect.stringContaining("백테스트"),
    });
  });

  it("rejects unknown modes rather than falling through to Paper runtime", async () => {
    const response = await POST(
      await authedRequest(
        "http://localhost/api/rextora/bot/start",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "UNRECOGNIZED" }),
        },
        "operator",
      ),
    );

    expect(response.status).toBe(400);
    expect(startExecution).not.toHaveBeenCalled();
  });

  it("rejects unknown modes on the legacy bot-start route instead of falling through to Paper", async () => {
    const response = await legacyPost(
      await authedRequest(
        "http://localhost/api/bot/start",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "UNRECOGNIZED" }),
        },
        "operator",
      ),
    );

    expect(response.status).toBe(400);
    expect(startExecution).not.toHaveBeenCalled();
  });

  it("rejects BACKTEST on the legacy bot-start route instead of returning simulated seed data", async () => {
    const response = await legacyPost(
      await authedRequest(
        "http://localhost/api/bot/start",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "BACKTEST", strategyId: "isolated-strategy" }),
        },
        "operator",
      ),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: expect.stringContaining("지원하지 않는 실행 모드"),
    });
    expect(startExecution).not.toHaveBeenCalled();
    expect(runBacktest).not.toHaveBeenCalled();
  });

  it("keeps valid PAPER and LIVE dispatch on the existing execution engine", async () => {
    for (const mode of ["PAPER", "LIVE"] as const) {
      startExecution.mockResolvedValueOnce({ ok: true, mode });
      const response = await POST(
        await authedRequest(
          "http://localhost/api/rextora/bot/start",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ mode }),
          },
          "operator",
        ),
      );

      expect(response.status).toBe(200);
      expect(startExecution).toHaveBeenLastCalledWith(mode);
    }
  });

  it("rejects BACKTEST on the legacy stop route before runtime dispatch", async () => {
    const response = await legacyStopPost(
      await authedRequest(
        "http://localhost/api/bot/stop",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "BACKTEST" }),
        },
        "operator",
      ),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false });
    expect(stopExecution).not.toHaveBeenCalled();
  });
});
