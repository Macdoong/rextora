import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStrategy, ensureStrategyStore, getStrategiesRoot, listStrategies } from "../src/lib/rextora/strategy/strategyStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

describe("strategy generated-ID collision with an unindexed record", () => {
  let cleanup: (() => void) | undefined;

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup?.();
    cleanup = undefined;
  });

  it("retries a generated ID occupied by an unindexed file without overwriting it", () => {
    const isolated = installIsolatedStrategyStore();
    cleanup = isolated.cleanup;
    ensureStrategyStore();

    const fixedNow = 1_760_000_123_456;
    const timestamp = fixedNow.toString(36);
    vi.spyOn(Date, "now").mockReturnValue(fixedNow);
    let generatedIds = 0;
    vi.spyOn(crypto, "randomBytes").mockImplementation(((size: number) => {
      if (size === 6) {
        generatedIds += 1;
        return Buffer.from(generatedIds <= 2 ? "000000000001" : "000000000002", "hex");
      }
      return Buffer.alloc(size, 0x5a);
    }) as typeof crypto.randomBytes);

    const orphan = createStrategy({ name: "Valid unindexed interrupted record" });
    expect(orphan.id).toBe(`custom_${timestamp}_000000000001`);
    const orphanFile = path.join(getStrategiesRoot(), `${orphan.id}.json`);
    const orphanBytes = fs.readFileSync(orphanFile, "utf8");
    const indexFile = path.join(getStrategiesRoot(), "index.json");
    const index = JSON.parse(fs.readFileSync(indexFile, "utf8")) as {
      strategies: Array<{ id: string }>;
    };
    fs.writeFileSync(indexFile, JSON.stringify({
      version: 1,
      updatedAt: new Date().toISOString(),
      strategies: index.strategies.filter((row) => row.id !== orphan.id),
    }), "utf8");
    expect(listStrategies()).toEqual([]);

    const created = createStrategy({ name: "Must skip an unindexed collision" });

    expect(generatedIds).toBe(3);
    expect(created.id).toBe(`custom_${timestamp}_000000000002`);
    expect(fs.readFileSync(orphanFile, "utf8")).toBe(orphanBytes);
    expect(listStrategies().map((strategy) => strategy.id)).toEqual([created.id]);
  });
});
