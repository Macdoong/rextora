import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/backtests/run/route";
import { authedRequest } from "./helpers/authSession";

const { runBacktest } = vi.hoisted(() => ({
  runBacktest: vi.fn(),
}));

vi.mock("../src/lib/rextora/backtestEngine", () => ({ runBacktest }));

describe("legacy Backtest route boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    runBacktest.mockResolvedValue({
      ok: true,
      mode: "BACKTEST",
      serviceState: "simulated",
      message: "fixture only",
    });
  });

  it("rejects the legacy simulated Backtest response instead of presenting it as an execution", async () => {
    const response = await POST(await authedRequest(
      "http://localhost/api/backtests/run",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ strategyId: "isolated-strategy" }),
      },
      "ceo",
    ));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: expect.stringContaining("전용 백테스트 실행 경로"),
    });
    expect(runBacktest).not.toHaveBeenCalled();
  });

  it("retains the existing Backtest permission gate before rejecting the legacy route", async () => {
    const response = await POST(await authedRequest(
      "http://localhost/api/backtests/run",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ strategyId: "isolated-strategy" }),
      },
      "viewer",
    ));

    expect(response.status).toBe(403);
    expect(runBacktest).not.toHaveBeenCalled();
  });
});
