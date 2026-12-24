import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  admitAndTrackExecution,
  checkNewExecutionAdmission,
  getCrossProcessDrainStatus,
  resolveMaintenancePaths,
  setMaintenanceGate,
  trackMaintenanceSafeWork,
} from "@/src/lib/rextora/runtimeMaintenanceGate";
import { readRuntimeObservations } from "@/src/lib/rextora/runtimeObservability";
import { cancelAllScheduledTasks, scheduleInterval } from "@/src/lib/rextora/scheduler";
import { runBacktestExecutionJobWorkerTick } from "@/src/lib/rextora/backtest/backtestExecutionJobWorker";
import { runArenaMaintenanceOnce } from "@/src/lib/rextora/scalpArena/supervisor";
import { restartBotRuntime } from "@/src/lib/rextora/botRuntime";
import { GET as maintenanceGet, POST as maintenancePost } from "@/app/api/rextora/runtime/maintenance/route";
import { POST as botRestartPost } from "@/app/api/bot/restart/route";
import { startSearchJobExecution } from "@/src/lib/rextora/strategySearch/jobExecutionRegistry";

function spawnChildScript(code: string, env: Record<string, string>) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => { stdout += d.toString(); });
  child.stderr.on("data", (d) => { stderr += d.toString(); });
  const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    child.on("close", (exitCode) => resolve({ code: exitCode, stdout, stderr }));
  });
  return { child, done };
}

describe("PHASE 08-B actual multi-process maintenance safety (D1–D6)", () => {
  let tmpRoot: string;
  const origDataDir = process.env.REXTORA_DATA_DIR;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-p08b-mp-"));
    process.env.REXTORA_DATA_DIR = tmpRoot;
  });

  afterEach(() => {
    cancelAllScheduledTasks();
    if (origDataDir === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = origDataDir;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("D1/D2: actual child OS process calling admitAndTrackExecution is visible to parent drain until release", async () => {
    const readyFile = path.join(tmpRoot, "child.ready");
    const releaseFile = path.join(tmpRoot, "child.release");
    const code = `
      import fs from "node:fs";
      import { createServer } from "vite";
      const srv = await createServer({ root: process.cwd(), configFile: false, logLevel: "silent", server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", resolve: { alias: { "@": process.cwd() } } });
      try {
        const g = await srv.ssrLoadModule("/src/lib/rextora/runtimeMaintenanceGate.ts");
        const h = g.admitAndTrackExecution("backtest-worker", "job-child-1", { rootDir: process.env.REXTORA_DATA_DIR });
        if (!h.allowed) { console.error("NOT_ALLOWED", h.code); process.exit(2); }
        fs.writeFileSync(${JSON.stringify(readyFile)}, String(process.pid));
        while (!fs.existsSync(${JSON.stringify(releaseFile)})) {
          await new Promise(r => setTimeout(r, 20));
        }
        h.finish();
        console.log(JSON.stringify({ ok: true, opId: h.operationId, pid: process.pid }));
      } finally {
        await srv.close();
      }
    `;
    const { done } = spawnChildScript(code, { REXTORA_DATA_DIR: tmpRoot });

    // Barrier 1: wait for child to atomically admit and write its lease file
    const deadline = Date.now() + 10_000;
    while (!fs.existsSync(readyFile) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(fs.existsSync(readyFile)).toBe(true);

    // Activate maintenance WHILE child work is in flight
    setMaintenanceGate({ active: true, reason: "mp-drain-test", updatedBy: "ceo" });
    const midDrain = getCrossProcessDrainStatus({ rootDir: tmpRoot });
    expect(midDrain.activeCount).toBe(1);
    expect(midDrain.quiescent).toBe(false);
    expect(midDrain.byOwner["backtest-worker"]).toBe(1);

    // New admission in parent MUST be blocked while child drains
    expect(admitAndTrackExecution("backtest-direct", "new-work").allowed).toBe(false);

    // Barrier 2: release child and verify clean drain -> quiescent=true
    fs.writeFileSync(releaseFile, "go");
    const res = await done;
    expect(res.code).toBe(0);
    const finalDrain = getCrossProcessDrainStatus({ rootDir: tmpRoot });
    expect(finalDrain.activeCount).toBe(0);
    expect(finalDrain.crashedOrphanCount).toBe(0);
    expect(finalDrain.quiescent).toBe(true);
  });

  it("D6: actual child OS process calling runBacktestExecutionJobWorkerTick is blocked by parent maintenance gate", async () => {
    setMaintenanceGate({ active: true, reason: "worker-block", updatedBy: "ceo" });
    const code = `
      import { createServer } from "vite";
      const srv = await createServer({ root: process.cwd(), configFile: false, logLevel: "silent", server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", resolve: { alias: { "@": process.cwd() } } });
      try {
        const w = await srv.ssrLoadModule("/src/lib/rextora/backtest/backtestExecutionJobWorker.ts");
        const tick = await w.runBacktestExecutionJobWorkerTick({});
        console.log(JSON.stringify(tick));
      } finally {
        await srv.close();
      }
    `;
    const { done } = spawnChildScript(code, { REXTORA_DATA_DIR: tmpRoot });
    const res = await done;
    expect(res.code).toBe(0);
    const parsed = JSON.parse(res.stdout.trim().split("\n").at(-1)!);
    expect(parsed.skippedForMaintenance).toBe(true);
    expect(parsed.gateCode).toBe("MAINTENANCE_GATE_ACTIVE");
    expect(parsed.scanned).toBe(0);
  });

  it("D3: duplicate (owner, workId) registrations create distinct UUID leases and never hide active work", () => {
    const a = admitAndTrackExecution("backtest-runner", "same-job-id");
    const b = admitAndTrackExecution("backtest-runner", "same-job-id");
    expect(a.allowed && b.allowed).toBe(true);
    if (!a.allowed || !b.allowed) return;
    expect(a.operationId).not.toBe(b.operationId);
    expect(getCrossProcessDrainStatus().activeCount).toBe(2);

    a.finish();
    a.finish(); // idempotent
    expect(getCrossProcessDrainStatus().activeCount).toBe(1);

    setMaintenanceGate({ active: true, reason: "drain" });
    expect(getCrossProcessDrainStatus().quiescent).toBe(false);

    b.finish();
    expect(getCrossProcessDrainStatus().activeCount).toBe(0);
    expect(getCrossProcessDrainStatus().quiescent).toBe(true);
  });

  it("crash safety: dead child PID lease remains CRASHED_ORPHAN_UNVERIFIED (quiescent=false)", async () => {
    const code = `
      import { createServer } from "vite";
      const srv = await createServer({ root: process.cwd(), configFile: false, logLevel: "silent", server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", resolve: { alias: { "@": process.cwd() } } });
      const g = await srv.ssrLoadModule("/src/lib/rextora/runtimeMaintenanceGate.ts");
      const h = g.admitAndTrackExecution("paper-start", "crash-job", { rootDir: process.env.REXTORA_DATA_DIR });
      if (!h.allowed) process.exit(2);
      // Crash intentionally without calling h.finish()
      process.exit(9);
    `;
    const { done } = spawnChildScript(code, { REXTORA_DATA_DIR: tmpRoot });
    const res = await done;
    expect(res.code).toBe(9);

    setMaintenanceGate({ active: true, reason: "post-crash-check" });
    const drain = getCrossProcessDrainStatus({ rootDir: tmpRoot });
    expect(drain.crashedOrphanCount).toBe(1);
    expect(drain.quiescent).toBe(false);
    expect(drain.leases[0]?.status).toBe("CRASHED_ORPHAN_UNVERIFIED");
  });

  it("missing-after-init sentinel, corrupt JSON, symlink, and stale state all fail closed", () => {
    const paths = resolveMaintenancePaths(tmpRoot);
    setMaintenanceGate({ active: true, reason: "init" });
    // Remove gate file while init marker stays -> MUST fail closed!
    fs.rmSync(paths.gateFile);
    const missing = checkNewExecutionAdmission("test:missing-after-init");
    expect(missing.allowed).toBe(false);
    if (!missing.allowed) expect(missing.code).toBe("MAINTENANCE_COORDINATION_MISSING_AFTER_INIT");

    fs.writeFileSync(paths.gateFile, "{ bad json");
    expect(checkNewExecutionAdmission("test:corrupt").allowed).toBe(false);

    const real = path.join(tmpRoot, "real.json");
    fs.writeFileSync(real, JSON.stringify({ version: 1, active: false, reason: null, updatedAt: new Date().toISOString(), updatedBy: null, pid: 1, nonce: "n" }));
    fs.rmSync(paths.gateFile);
    fs.symlinkSync(real, paths.gateFile);
    expect(checkNewExecutionAdmission("test:symlink").allowed).toBe(false);
    fs.rmSync(paths.gateFile);

    fs.writeFileSync(paths.gateFile, JSON.stringify({ version: 1, active: true, reason: "old", updatedAt: new Date(Date.now() - 48 * 3600_000).toISOString(), updatedBy: "ceo", pid: 1, nonce: "n2" }));
    const stale = checkNewExecutionAdmission("test:stale");
    expect(stale.allowed).toBe(false);
    if (!stale.allowed) expect(stale.code).toBe("MAINTENANCE_COORDINATION_STALE");
  });

  it("D4/D5: protective scheduler callbacks, maintenance-safe tracking, and Arena existing-session sweep remain active during maintenance", async () => {
    vi.useFakeTimers();
    try {
      let risk = 0;
      let protect = 0;
      scheduleInterval("risk", 100, () => { risk += 1; });
      scheduleInterval("protect", 100, () => { protect += 1; }, { protective: true });
      await vi.advanceTimersByTimeAsync(110);
      expect(risk).toBe(1);
      expect(protect).toBe(1);

      setMaintenanceGate({ active: true, reason: "maint" });
      await vi.advanceTimersByTimeAsync(220);
      expect(risk).toBe(1);
      expect(protect).toBe(3);
    } finally {
      vi.useRealTimers();
    }

    // D5: Arena supervisor sweep runs (not suppressed wholesale) during maintenance
    const sweep = await runArenaMaintenanceOnce();
    expect(sweep.scanned).toBe(0);
    expect("skippedForMaintenance" in sweep).toBe(false);

    // Maintenance-safe tracking still tracks and releases cleanly
    const safe = trackMaintenanceSafeWork("server-tpsl", "protect-check");
    expect(getCrossProcessDrainStatus().activeCount).toBe(1);
    safe.finish();
    expect(getCrossProcessDrainStatus().activeCount).toBe(0);
  });

  it("blocks bot restart before stop side effects, blocks search start, blocks worker tick, and denies unauthorized 401 maintenance control", async () => {
    // Check observability BEFORE calling restartBotRuntime (which reads runtimeState).
    const obsBefore = readRuntimeObservations();
    const rtBefore = obsBefore.records.find((r) => r.owner === "runtime-state");
    expect(rtBefore?.values?.initialized ?? false).toBe(false);

    setMaintenanceGate({ active: true, reason: "maint" });
    const botRes = await restartBotRuntime();
    expect(botRes.ok).toBe(false);
    expect(botRes.blockedReasons).toContain("MAINTENANCE_GATE_ACTIVE");

    expect(() => startSearchJobExecution("search_p08b")).toThrow(/Blocked during active maintenance/);

    const tick = await runBacktestExecutionJobWorkerTick({});
    expect(tick.skippedForMaintenance).toBe(true);

    expect((await maintenanceGet(new Request("http://127.0.0.1:3000/api/rextora/runtime/maintenance"))).status).toBe(401);
    expect((await maintenancePost(new Request("http://127.0.0.1:3000/api/rextora/runtime/maintenance", { method: "POST", body: JSON.stringify({ active: true }) }))).status).toBe(401);
    expect((await botRestartPost(new Request("http://127.0.0.1:3000/api/bot/restart", { method: "POST", body: "{}" }))).status).toBe(401);

    expect(getCrossProcessDrainStatus().autoResumeRealTrading).toBe(false);
  });
});
