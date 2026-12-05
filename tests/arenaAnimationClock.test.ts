import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { animateArenaProgress } from "../components/rextora/scalpArena/arenaAnimationClock";

describe("shared Arena animation clock", () => {
  let now = 0;
  let nextFrameId = 0;
  let callbacks = new Map<number, FrameRequestCallback>();

  beforeEach(() => {
    now = 0;
    nextFrameId = 0;
    callbacks = new Map();
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      const id = ++nextFrameId;
      callbacks.set(id, callback);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => callbacks.delete(id));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function advance(time: number) {
    now = time;
    const [id, callback] = [...callbacks.entries()][0] ?? [];
    if (callback) {
      callbacks.delete(id!);
      callback(time);
    }
  }

  it("shares one RAF callback across concurrent bounded effects and sleeps when idle", () => {
    const first: number[] = [];
    const second: number[] = [];
    const cancelFirst = animateArenaProgress(100, (progress) => first.push(progress));
    const cancelSecond = animateArenaProgress(200, (progress) => second.push(progress));
    expect(callbacks.size).toBe(1);
    advance(50);
    expect(first.at(-1)).toBe(0.5);
    expect(second.at(-1)).toBe(0.25);
    expect(callbacks.size).toBe(1);
    advance(100);
    expect(first.at(-1)).toBe(1);
    expect(callbacks.size).toBe(1);
    advance(200);
    expect(second.at(-1)).toBe(1);
    expect(callbacks.size).toBe(0);
    cancelFirst();
    cancelSecond();
  });

  it("settles active transitions immediately when the document becomes hidden", () => {
    const listeners = new Map<string, () => void>();
    const documentMock = {
      visibilityState: "visible",
      addEventListener: (name: string, callback: () => void) => listeners.set(name, callback),
      removeEventListener: (name: string) => listeners.delete(name),
    };
    vi.stubGlobal("document", documentMock);
    const values: number[] = [];
    animateArenaProgress(500, (progress) => values.push(progress));
    expect(callbacks.size).toBe(1);
    documentMock.visibilityState = "hidden";
    listeners.get("visibilitychange")?.();
    expect(values.at(-1)).toBe(1);
    expect(callbacks.size).toBe(0);
    expect(listeners.has("visibilitychange")).toBe(false);
  });
});
