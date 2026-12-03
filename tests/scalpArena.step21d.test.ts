import { describe, expect, it } from "vitest";
import { arenaClockTime, arenaIsoTime, arenaPnlTone, arenaProtectionLevels } from "../components/rextora/scalpArena/arenaDisplay";
import type { ArenaView } from "../src/lib/rextora/scalpArena/sessionEngine";

describe("Scalp Arena STEP 21-D presentation", () => {
  it("uses a neutral tone for zero PnL without changing positive or negative signs", () => {
    expect(arenaPnlTone(0)).toBe("flat");
    expect(arenaPnlTone(0.0001)).toBe("up");
    expect(arenaPnlTone(-0.0001)).toBe("down");
    expect(arenaPnlTone(null)).toBe("wait");
    expect(arenaPnlTone(Number.NaN)).toBe("wait");
  });

  it("formats only real timestamps and leaves missing time unavailable", () => {
    expect(arenaClockTime(0)).toBe("시각 확인 불가");
    expect(arenaClockTime(null)).toBe("시각 확인 불가");
    expect(arenaClockTime(Date.UTC(2026, 0, 2, 3, 4, 5))).toMatch(/\d{2}:\d{2}:\d{2}/);
    expect(arenaClockTime(Number.MAX_VALUE)).toBe("시각 확인 불가");
    expect(arenaIsoTime(Number.MAX_VALUE)).toBeUndefined();
    expect(arenaIsoTime(null)).toBeUndefined();
  });

  it("places protection labels from actual entry, mark, stop, and target prices", () => {
    const levels = arenaProtectionLevels({
      side: "long",
      slPrice: 98,
      entryPrice: 100,
      mark: 101,
      tpPrice: 104,
    } as ArenaView["openPositions"][number]);
    expect(levels.map(({ key }) => key)).toEqual(["stop", "entry", "mark", "target"]);
    expect(levels.map(({ value }) => value)).toEqual([98, 100, 101, 104]);
    expect(levels.map(({ leftPct }) => leftPct)).toEqual([0, 33.33333333333333, 50, 100]);
  });

  it("does not invent a visual range when authoritative price levels are insufficient", () => {
    expect(arenaProtectionLevels({
      side: "short",
      slPrice: null,
      entryPrice: 100,
      mark: 100,
      tpPrice: null,
    } as ArenaView["openPositions"][number])).toEqual([]);
  });
});
