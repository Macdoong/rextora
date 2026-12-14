import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { createDefaultSettings } from "../src/lib/rextora/settings/defaultSettings";
import { clearSettingsCache } from "../src/lib/rextora/settings/settingsStore";
import { applyArenaLivePreferences, arenaLivePreferencesFromSnapshot } from "../src/lib/rextora/scalpArena/arenaSettings";
import { ensureArenaLivePreferences, readArenaSettings, saveArenaLivePreferences, saveArenaSettingsDefaults } from "../src/lib/rextora/scalpArena/store";
import { getRextoraSettings, updateRextoraSettings } from "../src/lib/rextora/settings/settingsService";

let root: string | undefined;
let previousRoot: string | undefined;

function isolated() {
  previousRoot = process.env.REXTORA_DATA_DIR;
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-arena-live-settings-"));
  process.env.REXTORA_DATA_DIR = root;
  clearSettingsCache();
}

afterEach(() => {
  clearSettingsCache();
  if (root) fs.rmSync(root, { recursive: true, force: true });
  if (previousRoot === undefined) delete process.env.REXTORA_DATA_DIR;
  else process.env.REXTORA_DATA_DIR = previousRoot;
  root = undefined;
});

describe("Arena Live configuration ownership and effective settings", () => {
  it("migrates existing values into owner-scoped storage and saves without changing ordinary Rextora settings", () => {
    isolated();
    const owner = "arena-owner-a";
    const globalBefore = getRextoraSettings();
    const arena = ensureArenaLivePreferences(owner, globalBefore);
    expect(arena.livePreferences?.fixedOrderUsdt).toBe(globalBefore.execution.fixedOrderUsdt);
    const saved = saveArenaLivePreferences({ ownerUserId: owner, expectedRevision: arena.revision, now: 10, current: arena.livePreferences!, patch: {
      positionSizeMode: "FIXED_USDT", fixedOrderUsdt: 111, requestedLeverage: 2,
      takeProfitPct: 1.2, stopLossPct: 0.8,
    } });
    expect(saved.status).toBe("saved");
    expect(readArenaSettings(owner).livePreferences).toMatchObject({ fixedOrderUsdt: 111, requestedLeverage: 2, takeProfitPct: 1.2, stopLossPct: 0.8 });
    expect(getRextoraSettings()).toMatchObject({ execution: { fixedOrderUsdt: globalBefore.execution.fixedOrderUsdt }, tpSl: { takeProfitPct: globalBefore.tpSl.takeProfitPct } });
    const settingsFile = path.join(root!, "scalp-arena", owner, "settings-v1.json");
    const child = spawnSync(process.execPath, ["--eval", `const v=JSON.parse(require('node:fs').readFileSync(process.argv[1],'utf8'));process.stdout.write(JSON.stringify(v.livePreferences))`, settingsFile], { cwd: process.cwd(), encoding: "utf8" });
    expect(child.status, child.stderr).toBe(0);
    expect(JSON.parse(child.stdout)).toMatchObject({ fixedOrderUsdt: 111, requestedLeverage: 2 });
  });

  it("keeps Arena settings and a prior session snapshot unchanged when ordinary preferences change", () => {
    isolated();
    const owner = "arena-owner-b";
    const original = getRextoraSettings();
    const record = ensureArenaLivePreferences(owner, original);
    const snapshot = structuredClone(record.livePreferences);
    const sessionSnapshot = Object.fromEntries(Object.entries(snapshot!).map(([key, value]) => [`arenaLive_${key}`, value]));
    const result = updateRextoraSettings({ execution: { fixedOrderUsdt: 100 } }, "isolated-test");
    expect(result.ok).toBe(true);
    clearSettingsCache();
    expect(getRextoraSettings().execution.fixedOrderUsdt).toBe(100);
    expect(readArenaSettings(owner).livePreferences).toEqual(snapshot);
    expect(arenaLivePreferencesFromSnapshot(sessionSnapshot)).toEqual(snapshot);
  });

  it("applies Arena preferences while clamping every supported risk preference to global hard ceilings", () => {
    const global = createDefaultSettings();
    const arena = {
      positionSizeMode: "FIXED_USDT", fixedOrderUsdt: 900, positionSizePct: 90,
      marginType: "CROSSED", requestedLeverage: 3, takeProfitPct: 2, stopLossPct: 1,
      useAtrBasedTpSl: true, atrTpMultiplier: 2, atrSlMultiplier: 3,
      maxPositionNotionalUsdt: 9_000_000, maxPositionSizePct: 100, maxPositions: 10,
      maxConcurrentPositions: 10, maxDailyLossPct: -50, maxTotalLossPct: -100,
      maxConsecutiveLosses: 100, maxTradesPerDay: 10_000,
    } as const;
    const effective = applyArenaLivePreferences(global, arena);
    expect(effective.execution.fixedOrderUsdt).toBe(900);
    expect(effective.execution.defaultLeverage).toBe(3);
    expect(effective.execution.positionSizePct).toBe(global.risk.maxPositionSizePct);
    expect(effective.execution.balancePositionPct).toBe(global.risk.maxPositionSizePct);
    expect(effective.tpSl).toMatchObject({ takeProfitPct: 2, stopLossPct: 1, useAtrBasedTpSl: true, atrTpMultiplier: 2, atrSlMultiplier: 3 });
    expect(effective.risk.maxPositionNotionalUsdt).toBe(global.risk.maxPositionNotionalUsdt);
    expect(effective.risk.maxPositionSizePct).toBe(global.risk.maxPositionSizePct);
    expect(effective.risk.maxPositions).toBe(1);
    expect(effective.execution.maxConcurrentPositions).toBe(1);
    expect(effective.risk.maxDailyLossPct).toBeGreaterThanOrEqual(global.risk.maxDailyLossPct);
    expect(effective.risk.maxTotalLossPct).toBeGreaterThanOrEqual(global.risk.maxTotalLossPct);
    expect(effective.risk.maxConsecutiveLosses).toBeLessThanOrEqual(global.risk.maxConsecutiveLosses);
    expect(effective.risk.maxTradesPerDay).toBeLessThanOrEqual(global.risk.maxTradesPerDay);
    expect(global.trading.marginType).not.toBe(effective.trading.marginType);
    global.trading.allowLiveTrading = false;
    global.risk.riskSettingsConfirmed = false;
    const authorizationContext = applyArenaLivePreferences(global, arena);
    expect(authorizationContext.trading.allowLiveTrading).toBe(false);
    expect(authorizationContext.risk.riskSettingsConfirmed).toBe(false);
  });

  it("rejects invalid and stale writes without changing saved configuration", () => {
    isolated();
    const owner = "arena-owner-c";
    const initial = ensureArenaLivePreferences(owner, getRextoraSettings());
    const bad = saveArenaLivePreferences({ ownerUserId: owner, expectedRevision: initial.revision, now: 11, current: initial.livePreferences!, patch: { requestedLeverage: 999 } });
    expect(bad.status).toBe("invalid");
    const good = saveArenaLivePreferences({ ownerUserId: owner, expectedRevision: initial.revision, now: 12, current: initial.livePreferences!, patch: { fixedOrderUsdt: 125 } });
    expect(good.status).toBe("saved");
    const stale = saveArenaLivePreferences({ ownerUserId: owner, expectedRevision: initial.revision, now: 13, current: initial.livePreferences!, patch: { fixedOrderUsdt: 250 } });
    expect(stale.status).toBe("conflict");
    expect(readArenaSettings(owner).livePreferences?.fixedOrderUsdt).toBe(125);
  });

  it("keeps Live preference revisions independent from Paper default saves", () => {
    isolated();
    const owner = "arena-owner-independent-revisions";
    const initial = ensureArenaLivePreferences(owner, getRextoraSettings());
    const liveRevision = initial.livePreferencesRevision!;
    const paper = saveArenaSettingsDefaults({
      ownerUserId: owner, mode: "live_paper", expectedRevision: initial.revision, now: 20,
      patch: { orderMargin: 60, leverage: 3, paperExecutionLatencyMs: 500 },
    });
    expect(paper.status).toBe("saved");
    if (paper.status !== "saved") return;

    const live = saveArenaLivePreferences({
      ownerUserId: owner, expectedRevision: liveRevision, now: 21,
      current: initial.livePreferences!, patch: { fixedOrderUsdt: 180 },
    });
    expect(live.status).toBe("saved");
    if (live.status !== "saved") return;
    expect(live.settings.defaults.live_paper).toMatchObject({ orderMargin: 60, leverage: 3, paperExecutionLatencyMs: 500 });
    expect(live.settings.livePreferences).toMatchObject({ fixedOrderUsdt: 180 });
    expect(live.settings.revision).toBeGreaterThan(liveRevision);
    expect(live.settings.livePreferencesRevision).toBe(liveRevision + 1);
  });
});
