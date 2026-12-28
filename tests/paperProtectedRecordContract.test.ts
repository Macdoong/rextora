import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStrategy } from "../src/lib/rextora/strategy/strategyStore";
import {
  listPaperSessionsService,
  preparePaperSessionService,
  stopPaperSessionService,
} from "../src/lib/rextora/paper/paperSessionService";
import { getPaperSession, getPaperSessionIndexOwner } from "../src/lib/rextora/paper/paperSessionStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";

const ownerA = { userId: "fixture-owner-a", role: "operator" as const };
const ownerB = { userId: "fixture-owner-b", role: "operator" as const };
const admin = { userId: "fixture-admin", role: "admin" as const };
let root: string;
let paperRoot: string;

function hash(file: string) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function fixtureStrategy(owner: typeof ownerA) {
  return createStrategy({
    name: `Protected record ${owner.userId}`,
    ownerUserId: owner.userId,
    strategyType: "safe_params",
    timeframe: "15m",
  });
}

function prepare(owner: typeof ownerA, strategy = fixtureStrategy(owner)) {
  return preparePaperSessionService(
    { strategyId: strategy.id, requireApproval: true, ownerUserId: "untrusted-input" },
    { actor: owner, manageExecutor: false },
  );
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-contract-")));
  paperRoot = path.join(root, "paper-sessions");
  vi.stubEnv("REXTORA_DATA_DIR", root);
  vi.stubEnv("REXTORA_STRATEGIES_DIR", path.join(root, "strategies"));
  vi.stubEnv("REXTORA_PAPER_SESSIONS_DIR", paperRoot);
  vi.stubEnv("REXTORA_ISOLATED_RUNTIME", "1");
  invalidateJsonStoreCache();
});

afterEach(() => {
  invalidateJsonStoreCache();
  vi.unstubAllEnvs();
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

describe("Paper protected-record persistence contract", () => {
  it("preserves unrelated records and index ownership across authorized and denied operations", async () => {
    const unrelated = prepare(ownerB);
    expect(unrelated.status).toBe("pending_approval");
    await stopPaperSessionService({ sessionId: unrelated.id }, { actor: ownerB, manageExecutor: false });
    const unrelatedPath = path.join(paperRoot, `${unrelated.id}.json`);
    const indexPath = path.join(paperRoot, "index.json");
    const unrelatedHash = hash(unrelatedPath);
    const indexRow = () => (JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
      sessions: Array<{ id: string; ownerUserId: string }>;
    }).sessions.find((row) => row.id === unrelated.id);
    const unrelatedIndex = indexRow();
    expect(unrelatedIndex?.ownerUserId).toBe(ownerB.userId);

    // Seed other stores at their real isolated paths, not in a disconnected fixture.
    const selectedStrategy = fixtureStrategy(ownerA);
    const strategyIndex = path.join(root, "strategies", "index.json");
    const strategyRows = () => (JSON.parse(fs.readFileSync(strategyIndex, "utf8")) as {
      strategies: Array<{ id: string; paperActive: boolean }>;
    }).strategies.map((row) => ({ ...row, paperActive: undefined })).sort((a, b) => a.id.localeCompare(b.id));
    const protectedStrategyRows = strategyRows();
    const protectedFiles: string[] = [];
    for (const [relative, value] of [
      ["strategy-search/index.json", { version: 1, updatedAt: new Date().toISOString(), jobs: [] }],
      ["backtests/index.json", []],
      ["positions.json", []],
    ] as const) {
      const file = path.join(root, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(value), { flag: "wx" });
      protectedFiles.push(file);
    }
    const protectedHashes = protectedFiles.map(hash);
    const selected = prepare(ownerA, selectedStrategy);
    // Preparing a session may synchronize paperActive; other index fields must not change.
    expect(strategyRows()).toEqual(protectedStrategyRows);
    expect(protectedFiles.map(hash)).toEqual(protectedHashes);
    expect(strategyRows()).toEqual(protectedStrategyRows);
    expect(selected.ownerUserId).toBe(ownerA.userId);
    expect(selected.status).toBe("pending_approval");
    expect(getPaperSessionIndexOwner(selected.id)).toBe(ownerA.userId);
    expect(hash(unrelatedPath)).toBe(unrelatedHash);
    expect(indexRow()).toEqual(unrelatedIndex);
    expect(listPaperSessionsService({ actor: ownerA }).map((s) => s.id)).toEqual([selected.id]);
    expect(listPaperSessionsService({ actor: ownerB }).map((s) => s.id)).toEqual([unrelated.id]);

    const selectedPath = path.join(paperRoot, `${selected.id}.json`);
    const selectedHash = hash(selectedPath);
    const indexHash = hash(indexPath);
    await expect(stopPaperSessionService({ sessionId: selected.id }, {
      actor: ownerB, manageExecutor: false,
    })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(hash(selectedPath)).toBe(selectedHash);
    expect(hash(indexPath)).toBe(indexHash);
    expect(hash(unrelatedPath)).toBe(unrelatedHash);
    expect(protectedFiles.map(hash)).toEqual(protectedHashes);
    expect(getPaperSession(selected.id)?.status).toBe("pending_approval");

    // Positive control: a mutation at the real isolated persistence path is detected.
    fs.appendFileSync(unrelatedPath, "\n");
    expect(hash(unrelatedPath)).not.toBe(unrelatedHash);
    fs.appendFileSync(indexPath, "\n");
    expect(hash(indexPath)).not.toBe(indexHash);
  });

  it("quarantines an ownerless legacy record without rewriting its record or index", async () => {
    const owned = prepare(ownerA);
    const legacyId = "paper_legacy_contract_fixture";
    const legacyPath = path.join(paperRoot, `${legacyId}.json`);
    const indexPath = path.join(paperRoot, "index.json");
    // Construct a separate historical-schema fixture; never rewrite an existing owner.
    const legacy = { ...owned, id: legacyId, sessionId: legacyId, ownerUserId: null, status: "stopped" };
    fs.writeFileSync(legacyPath, JSON.stringify(legacy));
    const index = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
      sessions: Array<{ id: string; ownerUserId: string | null; strategyId: string; status: string; updatedAt: string }>;
    };
    index.sessions.push({ id: legacyId, ownerUserId: null, strategyId: owned.strategyId,
      status: "stopped", updatedAt: owned.updatedAt });
    fs.writeFileSync(indexPath, JSON.stringify(index));
    const before = [hash(legacyPath), hash(indexPath)];
    for (const actor of [ownerA, ownerB, admin]) {
      expect(listPaperSessionsService({ actor }).some((s) => s.id === legacyId)).toBe(false);
      await expect(stopPaperSessionService({ sessionId: legacyId }, { actor, manageExecutor: false }))
        .rejects.toMatchObject({ code: "OWNERSHIP_UNVERIFIED" });
    }
    expect(getPaperSessionIndexOwner(legacyId)).toBeNull();
    expect([hash(legacyPath), hash(indexPath)]).toEqual(before);
  });
});
