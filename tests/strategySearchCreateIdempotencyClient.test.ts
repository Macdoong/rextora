import { afterEach, describe, expect, it, vi } from "vitest";
import type { StrategySearchCreateJobBody } from "../components/rextora/strategySearch/types";

const STORAGE_KEY = "rextora.strategy-search.pending-create-keys.v1";

function createSessionStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear(),
    values,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("Strategy Search create idempotency client", () => {
  it("keeps the same key through an unacknowledged failure, then clears it after acknowledgment", async () => {
    vi.resetModules();
    const sessionStorage = createSessionStorage();
    vi.stubGlobal("window", { sessionStorage });
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error("connection reset"))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true,
        data: { id: "search_acknowledged" },
      }), { status: 201, headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        ok: true,
        data: { id: "search_intentional_repeat" },
      }), { status: 201, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const { createStrategySearchJob } = await import(
      "../components/rextora/strategySearch/apiClient"
    );
    const body = { searchName: "fixture objective" } as unknown as StrategySearchCreateJobBody;

    await expect(createStrategySearchJob(body)).rejects.toThrow("connection reset");
    const firstRequestKey = new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get("Idempotency-Key");
    expect(firstRequestKey).toBeTruthy();
    expect(sessionStorage.getItem(STORAGE_KEY)).toContain(firstRequestKey!);

    vi.resetModules();
    const reloadedClient = await import(
      "../components/rextora/strategySearch/apiClient"
    );
    await expect(reloadedClient.createStrategySearchJob(body)).resolves.toMatchObject({
      id: "search_acknowledged",
    });
    const retryRequestKey = new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get("Idempotency-Key");
    expect(retryRequestKey).toBe(firstRequestKey);
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull();

    await reloadedClient.createStrategySearchJob(body);
    const newIntentKey = new Headers(fetchMock.mock.calls[2]?.[1]?.headers).get("Idempotency-Key");
    expect(newIntentKey).toBeTruthy();
    expect(newIntentKey).not.toBe(firstRequestKey);
  });
});
