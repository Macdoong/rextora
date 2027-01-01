import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../app/api/rextora/backtest/jobs/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { createBacktestExecutionJob, claimBacktestExecutionJob, requestBacktestExecutionJobCancellation } from "../src/lib/rextora/backtest/backtestExecutionJobStore";
import { inspectBacktestJobs } from "../src/lib/rextora/backtest/backtestJobInspection";
import { classifyRuntimeStateFreshness } from "../src/lib/rextora/runtimeObservability";
import type { BacktestConfig } from "../src/lib/rextora/backtest/backtestTypes";

let root: string;
let store: string;
const config = (n = 0): BacktestConfig => ({ strategyId: "strategy_test", symbols: ["BTCUSDT"], timeframe: "15m",
  fromOpenTime: Date.UTC(2025, 0, 1) + n, toOpenTime: Date.UTC(2025, 0, 2) + n, balance: 10000,
  feeRate: 0.0004, slippageRate: 0.0002, fundingRate: 0, applyFunding: false, applySpread: false,
  spreadRate: 0, costStressMultipliers: [1], costGuardK: 3, dataMode: "synthetic-test" });
const create = (key: string, n = 0, ownerUserId = "owner_a") => createBacktestExecutionJob({
  ownerUserId, idempotencyKey: key, strategyHash: "a".repeat(64), config: config(n),
});
const jobFile = (id: string) => path.join(store, "execution-jobs", `${id}.json`);
function rewrite(id: string, patch: Record<string, unknown>) {
  const file = jobFile(id);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), ...patch }));
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-step27a-test-"));
  store = path.join(root, "backtests");
  fs.mkdirSync(store);
  vi.stubEnv("REXTORA_DATA_DIR", root);
  vi.stubEnv("REXTORA_BACKTESTS_DIR", store);
  vi.stubEnv("REXTORA_TEST_USE_EXPLICIT_STORE_ROOT", "1");
});
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

describe("bounded read-only Backtest inspection", () => {
  it("projects owned lifecycle states, paginates, and never repairs or writes", () => {
    const queued = create("q", 1).job;
    const running = create("r", 2).job;
    claimBacktestExecutionJob(running.id, "owner_a");
    const completed = create("c", 3).job;
    rewrite(completed.id, { status: "completed", savedRunId: "bt_missing" });
    const failed = create("f", 4).job;
    rewrite(failed.id, { status: "failed" });
    const interrupted = create("i", 5).job;
    rewrite(interrupted.id, { status: "interrupted" });
    const cancelled = create("x", 6).job;
    requestBacktestExecutionJobCancellation(cancelled.id, "owner_a");
    create("other", 7, "owner_b");
    const original = fs.readdirSync(path.join(store, "execution-jobs")).map(n => [n, fs.readFileSync(path.join(store, "execution-jobs", n), "utf8")]);
    const all = inspectBacktestJobs({ actorId: "owner_a", scope: "owner", limit: 2 });
    expect(all.completeness).toBe("PARTIAL");
    expect(all.matchedInInspectedScope).toBe(6);
    const items = [...all.items];
    let cursor = all.nextCursor;
    while (cursor) {
      const page = inspectBacktestJobs({ actorId: "owner_a", scope: "owner", limit: 2, cursor });
      items.push(...page.items); cursor = page.nextCursor;
    }
    expect(items.map(x => x.status).sort()).toEqual(["cancelled", "completed", "failed", "interrupted", "queued", "running"]);
    expect(items.find(x => x.id === completed.id)?.resultPresence).toBe("MISSING");
    expect(items.find(x => x.id === queued.id)?.resultPresence).toBe("NOT_LINKED");
    expect(fs.readdirSync(path.join(store, "execution-jobs")).map(n => [n, fs.readFileSync(path.join(store, "execution-jobs", n), "utf8")])).toEqual(original);
    expect(inspectBacktestJobs({ actorId: "owner_a", scope: "owner", filters: { status: "queued", strategyId: "strategy_test" } }).items).toHaveLength(1);
    expect(() => inspectBacktestJobs({ actorId: "owner_b", scope: "owner", cursor: all.nextCursor })).toThrow("STALE_OR_INVALID_CURSOR");
    rewrite(queued.id, { status: "failed" });
    expect(() => inspectBacktestJobs({ actorId: "owner_a", scope: "owner", cursor: all.nextCursor })).toThrow("STALE_OR_INVALID_CURSOR");
  });

  it("reports malformed, legacy, missing storage and bounded scans without recovery", () => {
    const job = create("legacy", 1).job;
    rewrite(job.id, { ownerUserId: null, requestHash: null, status: "unknown_legacy" });
    fs.writeFileSync(path.join(store, "execution-jobs", "unknown-legacy.json"), "{}");
    expect(inspectBacktestJobs({ actorId: "owner_a", scope: "owner" }).quality.unreadable).toBe(true);
    const broken = path.join(store, "execution-jobs", "btx_abc_000000000001.json");
    fs.writeFileSync(broken, "{broken");
    fs.writeFileSync(`${broken}.bak`, JSON.stringify({ restored: true }));
    const owned = inspectBacktestJobs({ actorId: "owner_a", scope: "owner" });
    expect(owned.completeness).toBe("PARTIAL");
    expect(owned.items).toEqual([]);
    expect(owned.quality).toMatchObject({ unreadable: true, legacyIncomplete: true });
    const legacy = inspectBacktestJobs({ actorId: "admin", scope: "legacy" });
    expect(legacy.items[0]).toMatchObject({ id: job.id, status: null, requestHash: null, legacyMetadataIncomplete: true });
    expect(fs.readFileSync(broken, "utf8")).toBe("{broken");
    expect(fs.existsSync(`${broken}.bak`)).toBe(true);
    vi.stubEnv("REXTORA_BACKTESTS_DIR", path.join(root, "missing"));
    expect(inspectBacktestJobs({ actorId: "owner_a", scope: "owner" }).completeness).toBe("UNAVAILABLE");
    expect(fs.existsSync(path.join(root, "missing"))).toBe(false);
    vi.stubEnv("REXTORA_BACKTESTS_DIR", store);
    for (let i = 0; i < 501; i++) fs.writeFileSync(path.join(store, "execution-jobs", `btx_cap_${i.toString(16).padStart(12, "0")}.json`), "{}");
    expect(inspectBacktestJobs({ actorId: "owner_a", scope: "owner" }).quality.scanLimited).toBe(true);
  });

  it("enforces actual authenticated owner and existing admin-only legacy scope", async () => {
    const owner = await createUser({ username: "inspection_owner", displayName: "owner", role: "operator", password: "fixture-owner-password" });
    const other = await createUser({ username: "inspection_other", displayName: "other", role: "operator", password: "fixture-other-password" });
    const admin = await createUser({ username: "inspection_admin", displayName: "admin", role: "admin", password: "fixture-admin-password" });
    const cookie = (id: string) => `${AUTH_SESSION_COOKIE}=${createSession(id).token}`;
    const cookies = [cookie(owner.userId), cookie(other.userId), cookie(admin.userId)];
    const ownJob = create("owned", 10, owner.userId).job;
    create("other", 11, other.userId);
    const legacy = create("legacy", 12, admin.userId).job;
    rewrite(legacy.id, { ownerUserId: null });
    const snapshot = () => fs.readdirSync(root, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile()).map(entry => {
        const file = path.join(entry.parentPath, entry.name);
        return [path.relative(root, file), fs.readFileSync(file).toString("base64")];
      }).sort(([a], [b]) => a.localeCompare(b));
    const before = snapshot();
    const req = (query = "", c = "") => new Request(`http://localhost/api/rextora/backtest/jobs${query}`, { headers: { Cookie: c } });
    expect(GET(req()).status).toBe(401);
    expect(GET(req("?scope=legacy", cookies[0])).status).toBe(403);
    expect(GET(req("?ownerUserId=someone", cookies[0])).status).toBe(400);
    expect(GET(req("?limit=101", cookies[0])).status).toBe(400);
    const body = await GET(req("", cookies[0])).json();
    expect(body.data.items.map((x: { id: string }) => x.id)).toEqual([ownJob.id]);
    const otherBody = await GET(req("", cookies[1])).json();
    expect(otherBody.data.items.some((x: { id: string }) => x.id === ownJob.id)).toBe(false);
    const adminBody = await GET(req("?scope=legacy", cookies[2])).json();
    expect(adminBody.data.items.map((x: { id: string }) => x.id)).toEqual([legacy.id]);
    expect(snapshot()).toEqual(before);
  });
});

describe("unresolved request safety", () => {
  it("serializes competing processes through the existing store transaction", async () => {
    const run = (key: string) => new Promise<string>((resolve, reject) => {
      const script = `const {createJiti}=require('jiti'); const j=createJiti(process.cwd()+'/fixture.cjs');
        const {createBacktestExecutionJob}=j('./src/lib/rextora/backtest/backtestExecutionJobStore.ts');
        try {createBacktestExecutionJob(JSON.parse(process.argv[1])); console.log('CREATED');}
        catch(e){console.log(e.code || 'ERROR');}`;
      const child = spawn(process.execPath, ["-e", script, JSON.stringify({ ownerUserId: "owner_a", idempotencyKey: key,
        strategyHash: "a".repeat(64), config: config(20) })], {
        cwd: process.cwd(), env: { PATH: process.env.PATH, NODE_ENV: "test", REXTORA_DATA_DIR: root,
          REXTORA_BACKTESTS_DIR: store, REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1" },
      });
      let output = "";
      child.stdout.on("data", chunk => { output += String(chunk); });
      child.on("error", reject);
      child.on("exit", code => code === 0 ? resolve(output.trim()) : reject(new Error(`fixture process exited ${code}`)));
    });
    expect((await Promise.all([run("concurrent-a"), run("concurrent-b")])).sort()).toEqual(["CREATED", "UNRESOLVED_MATCHING_BACKTEST"]);
    expect(inspectBacktestJobs({ actorId: "owner_a", scope: "owner" }).matchedInInspectedScope).toBe(1);
  }, 20000);

  it("replays same key, blocks different keys for unresolved inputs, and permits terminal reruns", () => {
    const first = create("key-one").job;
    expect(create("key-one").created).toBe(false);
    expect(() => create("key-two")).toThrowError(expect.objectContaining({ code: "UNRESOLVED_MATCHING_BACKTEST" }));
    claimBacktestExecutionJob(first.id, "owner_a");
    expect(() => create("key-three")).toThrowError(expect.objectContaining({ code: "UNRESOLVED_MATCHING_BACKTEST" }));
    rewrite(first.id, { status: "interrupted" });
    expect(() => create("key-four")).toThrowError(expect.objectContaining({ code: "UNRESOLVED_MATCHING_BACKTEST" }));
    rewrite(first.id, { status: "failed" });
    expect(create("new-authorized-attempt").created).toBe(true);
    expect(create("other-owner", 0, "owner_b").created).toBe(true);
  });

  it("compares the persisted representation of optional undefined fields", () => {
    const input = { ownerUserId: "owner_a", strategyHash: "a".repeat(64), config: { ...config(), maxConcurrent: undefined } };
    createBacktestExecutionJob({ ...input, idempotencyKey: "undefined-a" });
    expect(() => createBacktestExecutionJob({ ...input, idempotencyKey: "undefined-b" })).toThrowError(
      expect.objectContaining({ code: "UNRESOLVED_MATCHING_BACKTEST" }),
    );
  });

  it("classifies state freshness without treating stopped state or old timestamps as worker health", () => {
    const now = Date.UTC(2027, 0, 1);
    const at = (age: number) => new Date(now - age).toISOString();
    expect(classifyRuntimeStateFreshness({ running: false, lastStateUpdateAt: at(999999), observedAtMs: now }).status).toBe("NOT_EXPECTED_WHEN_STOPPED");
    expect(classifyRuntimeStateFreshness({ running: true, lastStateUpdateAt: at(60001), observedAtMs: now }).status).toBe("STALE_STATE_UPDATE");
    expect(classifyRuntimeStateFreshness({ running: true, lastStateUpdateAt: at(1000), observedAtMs: now }).status).toBe("RECENT_STATE_UPDATE");
    expect(classifyRuntimeStateFreshness({ running: true, lastStateUpdateAt: at(-1), observedAtMs: now }).status).toBe("UNKNOWN");
    expect(classifyRuntimeStateFreshness({ running: null, lastStateUpdateAt: null, observedAtMs: now }).status).toBe("UNKNOWN");
  });
});
