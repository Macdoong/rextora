/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRelatedBacktestRuns } from "../components/rextora/results/useRelatedBacktestRuns";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("related backtest lookup", () => {
  it("distinguishes failure from an empty result and retries", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ ok: false }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ ok: true, data: [] }));
    vi.stubGlobal("fetch", fetcher);
    const { result } = renderHook(useRelatedBacktestRuns);
    await act(async () => { await result.current.load("a/b"); });
    expect(fetcher).toHaveBeenCalledWith("/api/rextora/backtest/run?strategyId=a%2Fb&allSymbols=1", { cache: "no-store" });
    expect(result.current.error).toBeTruthy();
    await act(async () => { await result.current.load("a/b", true); });
    expect(result.current.error).toBeNull();
    expect(result.current.runs).toEqual([]);
  });

  it("ignores stale responses after switching or closing the panel", async () => {
    let release!: (value: Response) => void;
    vi.stubGlobal("fetch", vi.fn()
      .mockReturnValueOnce(new Promise<Response>(resolve => { release = resolve; }))
      .mockResolvedValueOnce(Response.json({ ok: true, data: [{ id: "new" }] })));
    const { result } = renderHook(useRelatedBacktestRuns);
    let pending!: Promise<void>;
    act(() => { pending = result.current.load("old"); });
    await act(async () => { await result.current.load("new"); });
    await act(async () => { release(Response.json({ ok: true, data: [{ id: "old" }] })); await pending; });
    expect(result.current.strategyId).toBe("new");
    expect(result.current.runs.map(run => run.id)).toEqual(["new"]);
    await act(async () => { await result.current.load("new"); });
    expect(result.current.strategyId).toBeNull();
    expect(result.current.runs).toEqual([]);
  });

  it("treats malformed and network responses as errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ ok: true, data: null })).mockRejectedValueOnce(new Error("offline")));
    const { result } = renderHook(useRelatedBacktestRuns);
    await act(async () => { await result.current.load("a"); });
    expect(result.current.error).toBeTruthy();
    await act(async () => { await result.current.load("a", true); });
    expect(result.current.error).toBeTruthy();
    expect(result.current.busy).toBe(false);
  });
});
