import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildFixtureMarkets } from "../src/lib/rextora/scalpArena/fixtures";
import { enterArena, tickArena } from "../src/lib/rextora/scalpArena/sessionEngine";
import { createArenaSession } from "../src/lib/rextora/scalpArena/sessionEngine";
import { readArenaSession, writeArenaSession } from "../src/lib/rextora/scalpArena/store";
import { runArenaMaintenanceOnce } from "../src/lib/rextora/scalpArena/supervisor";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots) {
    fs.rmSync(root, { recursive: true, force: true });
  }
  delete process.env.REXTORA_DATA_DIR;
});

describe("session recovery without duplicate closes", () => {
  it("reloads a running session and closes once after fixture stop", async () => {
    const now = 1_703_000_000_000;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "arena-recovery-"));
    roots.push(root);
    process.env.REXTORA_DATA_DIR = root;
    const session = createArenaSession({ ownerUserId: "recovery-user", mode: "virtual", now });
    const entry = buildFixtureMarkets("long", ["BTCUSDT"], now)[0]!;
    tickArena(session, now, [entry], null);
    expect(enterArena(session, { side: "long", actionId: "save", now, symbol: "BTCUSDT" }).ok).toBe(true);
    session.fixture = "stop";
    writeArenaSession(session);
    const reloaded = readArenaSession("recovery-user", "virtual");
    expect(reloaded?.positions).toHaveLength(1);
    expect(reloaded?.trailActivationPct).toBeGreaterThanOrEqual(0);
    const first = await runArenaMaintenanceOnce(now + 500);
    expect(first.closed).toBe(1);
    const after = readArenaSession("recovery-user", "virtual");
    expect(after?.positions).toHaveLength(0);
    expect(after?.closed).toHaveLength(1);
    expect(after?.closed[0]?.reason).toBe("stop_loss");
    const second = await runArenaMaintenanceOnce(now + 1500);
    expect(second.closed).toBe(0);
    expect(readArenaSession("recovery-user", "virtual")?.closed).toHaveLength(1);
  });
});