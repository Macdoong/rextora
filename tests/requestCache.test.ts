import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchJsonCached,
  invalidateJsonCache,
  invalidateUserJsonCache,
  readJsonCacheSnapshot,
} from "../src/lib/rextora/client/requestCache";

afterEach(() => {
  invalidateJsonCache();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("client JSON request cache", () => {
  it("deduplicates concurrent reads and reuses settled data within the TTL", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ value: 1 }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const [first, second] = await Promise.all([
      fetchJsonCached<{ value: number }>("/api/example", { ttlMs: 5_000, scope:"owner-a" }),
      fetchJsonCached<{ value: number }>("/api/example", { ttlMs: 5_000, scope:"owner-a" }),
    ]);
    const third = await fetchJsonCached<{ value: number }>("/api/example", {
      ttlMs: 5_000, scope:"owner-a",
    });

    expect(first).toEqual({ value: 1 });
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refetches after invalidation and does not cache failed responses", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValue({
        ok: true,
        json: async () => ({ value: 2 }),
      });
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchJsonCached("/api/example",{scope:"owner-a"})).rejects.toThrow(
      "요청 실패 (503)",
    );
    await expect(fetchJsonCached("/api/example",{scope:"owner-a"})).resolves.toEqual({ value: 2 });
    invalidateJsonCache("/api/example");
    await expect(fetchJsonCached("/api/example",{scope:"owner-a"})).resolves.toEqual({ value: 2 });

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("isolates payloads by user and does not retain zero-TTL financial reads",async()=>{
    const fetchMock=vi.fn()
      .mockResolvedValueOnce({ok:true,json:async()=>({owner:"a"})})
      .mockResolvedValueOnce({ok:true,json:async()=>({owner:"b"})})
      .mockResolvedValueOnce({ok:true,json:async()=>({balance:1})})
      .mockResolvedValueOnce({ok:true,json:async()=>({balance:2})})
      .mockResolvedValue({ok:true,json:async()=>({owner:"a"})});
    vi.stubGlobal("fetch",fetchMock);
    expect(await fetchJsonCached("/api/rextora/strategies",{scope:"a",ttlMs:5000})).toEqual({owner:"a"});
    expect(await fetchJsonCached("/api/rextora/strategies",{scope:"b",ttlMs:5000})).toEqual({owner:"b"});
    await fetchJsonCached("/api/rextora/trading/dashboard",{scope:"a",ttlMs:0});
    await fetchJsonCached("/api/rextora/trading/dashboard",{scope:"a",ttlMs:0});
    expect(fetchMock).toHaveBeenCalledTimes(4);
    invalidateUserJsonCache("a");
    await fetchJsonCached("/api/rextora/strategies",{scope:"a",ttlMs:5000});
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("rejects unscoped caching of authenticated application API responses",async()=>{
    await expect(fetchJsonCached("/api/rextora/strategies")).rejects.toThrow("사용자 범위");
  });

  it("allows an explicitly stale, user-scoped research snapshot for display only", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-15T00:00:00.000Z"));
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, data: [{ id: "job-1" }] }),
    })));
    const url = "/api/rextora/strategy-search?limit=40";
    await fetchJsonCached(url, { scope: "owner-a", ttlMs: 2_000 });
    expect(readJsonCacheSnapshot(url, "owner-b", 120_000)).toBeNull();
    expect(readJsonCacheSnapshot(url, "owner-a", 120_000)?.fresh).toBe(true);

    vi.advanceTimersByTime(10_000);
    const stale = readJsonCacheSnapshot<{ data: Array<{ id: string }> }>(url, "owner-a", 120_000);
    expect(stale?.fresh).toBe(false);
    expect(stale?.value.data[0]?.id).toBe("job-1");
    expect(readJsonCacheSnapshot(url, "owner-a", 5_000)).toBeNull();
  });

  it("never permits stale display caching for account or execution state", async () => {
    await expect(fetchJsonCached("/api/rextora/trading/dashboard", {
      scope: "owner-a",
      ttlMs: 5_000,
    })).rejects.toThrow("권위 상태 API는 캐시할 수 없습니다");
  });
});
