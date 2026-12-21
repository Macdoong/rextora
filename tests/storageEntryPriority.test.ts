import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.resetModules(); });

describe("direct storage scheduling", () => {
  it("only gates direct storage entries and releases on completion", async () => {
    vi.useFakeTimers();
    const location = { pathname: "/results", search: "?tab=advanced" };
    vi.stubGlobal("window", { location, setTimeout, clearTimeout });
    const gate = await import("../src/lib/rextora/client/storageEntryPriority");
    expect(gate.isDirectStorageEntry("/results", "?tab=summary")).toBe(false);
    const waiting = gate.waitForStorageEntry();
    expect(gate.waitForStorageEntry()).toBe(waiting);
    location.search = "?tab=summary";
    gate.finishStorageEntry();
    await waiting;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never strands work if Storage cannot complete", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { location: { pathname: "/results", search: "?tab=advanced" }, setTimeout, clearTimeout });
    const gate = await import("../src/lib/rextora/client/storageEntryPriority");
    const waiting = gate.waitForStorageEntry();
    await vi.advanceTimersByTimeAsync(5000);
    await waiting;
  });
});
