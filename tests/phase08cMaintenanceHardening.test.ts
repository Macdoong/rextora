import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import {
  admitAndTrackExecution,
  checkNewExecutionAdmission,
  getCrossProcessDrainStatus,
  resetTrackingDegradedForTests,
  resolveMaintenancePaths,
  setMaintenanceGate,
  trackMaintenanceSafeWork,
  withAdmittedExecution,
  withMaintenanceSafeWork,
} from "../src/lib/rextora/runtimeMaintenanceGate";

function runChild(script: string, env: Record<string, string>): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(
      process.platform === "win32" ? "npx.cmd" : "npx",
      ["--no-install", "tsx", "-e", script],
      { cwd: process.cwd(), env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d.toString(); });
    child.stderr.on("data", (d) => { stderr += d.toString(); });
    child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

describe("PHASE 08-C D7-D10 Maintenance Hardening (14 scenarios)", () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rx-08c-"));
    resetTrackingDegradedForTests(tmpRoot);
  });

  afterEach(() => {
    resetTrackingDegradedForTests(tmpRoot);
    try { fs.chmodSync(tmpRoot, 0o755); } catch {}
    const paths = resolveMaintenancePaths(tmpRoot);
    try { fs.chmodSync(paths.inflightDir, 0o755); } catch {}
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("S01 (D7): missing inflight dir after initialization fails closed (quiescent=false, MISSING)", () => {
    setMaintenanceGate({ active: true, reason: "test-s01", rootDir: tmpRoot });
    const paths = resolveMaintenancePaths(tmpRoot);
    fs.rmSync(paths.inflightDir, { recursive: true, force: true });
    const st = getCrossProcessDrainStatus({ rootDir: tmpRoot });
    expect(st.registryIntegrity).toBe("MISSING");
    expect(st.admittedWorkDrained).toBe(false);
    expect(st.quiescent).toBe(false);
    expect(st.safeOperatingTransition).toBe(false);
  });

  it("S02 (D7): unreadable / non-dir inflight path fails closed (CORRUPT/UNREADABLE)", () => {
    setMaintenanceGate({ active: true, reason: "test-s02", rootDir: tmpRoot });
    const paths = resolveMaintenancePaths(tmpRoot);
    fs.rmSync(paths.inflightDir, { recursive: true, force: true });
    fs.writeFileSync(paths.inflightDir, "not-a-directory");
    const st = getCrossProcessDrainStatus({ rootDir: tmpRoot });
    expect(st.registryIntegrity).toBe("CORRUPT");
    expect(st.admittedWorkDrained).toBe(false);
    expect(st.quiescent).toBe(false);
  });

  it("S03 (D7): corrupt lease file fails closed (CORRUPT, corruptLeaseCount=1)", () => {
    setMaintenanceGate({ active: true, reason: "test-s03", rootDir: tmpRoot });
    const paths = resolveMaintenancePaths(tmpRoot);
    fs.writeFileSync(path.join(paths.inflightDir, "bad.json"), "{broken-json");
    const st = getCrossProcessDrainStatus({ rootDir: tmpRoot });
    expect(st.registryIntegrity).toBe("CORRUPT");
    expect(st.corruptLeaseCount).toBe(1);
    expect(st.admittedWorkDrained).toBe(false);
    expect(st.quiescent).toBe(false);
  });

  it("S04 (D7/D10): bounded registry entry limit exceeded marks TRUNCATED and quiescent=false", () => {
    setMaintenanceGate({ active: true, reason: "test-s04", rootDir: tmpRoot });
    const paths = resolveMaintenancePaths(tmpRoot);
    for (let i = 0; i < 6; i += 1) {
      fs.writeFileSync(
        path.join(paths.inflightDir, `item_${i}.json`),
        JSON.stringify({ version: 1, owner: "test", workId: `w${i}`, operationId: `op${i}`, kind: "risk_increasing", pid: process.pid, startedAt: new Date().toISOString() }),
      );
    }
    const st = getCrossProcessDrainStatus({ rootDir: tmpRoot, maxEntries: 3 });
    expect(st.registryIntegrity).toBe("TRUNCATED");
    expect(st.registryTruncated).toBe(true);
    expect(st.admittedWorkDrained).toBe(false);
    expect(st.quiescent).toBe(false);
  });

  it("S05 (D8): non-empty existing Arena session work continues without throwing on coordination FS failure", async () => {
    // Place a regular file where inflightDir belongs so mkdir/write fails reliably even as same user
    const paths = resolveMaintenancePaths(tmpRoot);
    fs.writeFileSync(paths.inflightDir, "coord-failure-obstacle");
    let sessionManaged = false;
    const result = await withMaintenanceSafeWork("arena-supervisor", "session-non-empty-1", async (h) => {
      expect(h.degraded).toBe(true);
      expect(h.leasePath).toBeNull();
      sessionManaged = true;
      return { scanned: 1, activeSessionPreserved: true };
    }, { rootDir: tmpRoot });
    expect(sessionManaged).toBe(true);
    expect(result.activeSessionPreserved).toBe(true);
    const st = getCrossProcessDrainStatus({ rootDir: tmpRoot });
    expect(st.trackingDegraded).toBe(true);
    expect(st.safeOperatingTransition).toBe(false);
    expect(st.quiescent).toBe(false);
  });

  it("S06 (D8): protective scheduler, serverTpSlManager, close/stop succeed without throwing on coordination failure", () => {
    const paths = resolveMaintenancePaths(tmpRoot);
    fs.writeFileSync(paths.inflightDir, "coord-failure-obstacle");
    for (const owner of ["scheduler-protective", "server-tpsl-manager", "position-close"]) {
      const h = trackMaintenanceSafeWork(owner, "protect-1", { rootDir: tmpRoot });
      expect(h.degraded).toBe(true);
      expect(() => h.finish()).not.toThrow();
    }
    const st = getCrossProcessDrainStatus({ rootDir: tmpRoot });
    expect(st.trackingDegraded).toBe(true);
    expect(st.safeOperatingTransition).toBe(false);
  });

  it("S07 (D8): risk-increasing work under coordination FS failure is strictly blocked", () => {
    const paths = resolveMaintenancePaths(tmpRoot);
    fs.writeFileSync(paths.inflightDir, "coord-failure-obstacle");
    const h = admitAndTrackExecution("paper-entry", "order-1", { rootDir: tmpRoot });
    expect(h.allowed).toBe(false);
    if (!h.allowed) {
      expect(h.code).toBe("MAINTENANCE_COORDINATION_UNAVAILABLE");
    }
  });

  it("S08 (D9): concurrent cross-process lease registration + drain inspection stays lock-synchronized", async () => {
    const { pathToFileURL } = await import("node:url");
    const gateUrl = pathToFileURL(path.resolve(process.cwd(), "src/lib/rextora/runtimeMaintenanceGate.ts")).href;
    setMaintenanceGate({ active: false, reason: "open-for-s08", rootDir: tmpRoot });
    const childScript = `
      import { admitAndTrackExecution, getCrossProcessDrainStatus } from ${JSON.stringify(gateUrl)};
      const root = process.env.RX_ROOT;
      const h = admitAndTrackExecution("child-proc", "concurrent-work", { rootDir: root });
      if (!h.allowed) { console.log("BLOCKED"); process.exit(2); }
      const st = getCrossProcessDrainStatus({ rootDir: root });
      console.log(JSON.stringify({ op: h.operationId, active: st.riskIncreasingActiveCount, drained: st.admittedWorkDrained }));
      h.finish();
    `;
    const [c1, c2] = await Promise.all([
      runChild(childScript, { RX_ROOT: tmpRoot }),
      runChild(childScript, { RX_ROOT: tmpRoot }),
    ]);
    expect(c1.code).toBe(0);
    expect(c2.code).toBe(0);
    const p1 = JSON.parse(c1.stdout.trim());
    const p2 = JSON.parse(c2.stdout.trim());
    expect(p1.op).not.toBe(p2.op);
    expect(p1.active).toBeGreaterThanOrEqual(1);
    expect(p1.drained).toBe(false);
  });

  it("S09 (D9): drain status explicitly separates admissionBlocked, admittedWorkDrained, protectiveWorkActive, safeOperatingTransition=false", () => {
    setMaintenanceGate({ active: true, reason: "maint-s09", rootDir: tmpRoot });
    const prot = trackMaintenanceSafeWork("arena-supervisor", "keep-alive", { rootDir: tmpRoot });
    try {
      const st = getCrossProcessDrainStatus({ rootDir: tmpRoot });
      expect(st.admissionBlocked).toBe(true);
      expect(st.admittedWorkDrained).toBe(true);
      expect(st.protectiveWorkActive).toBe(true);
      expect(st.protectiveWorkCount).toBe(1);
      expect(st.riskIncreasingActiveCount).toBe(0);
      expect(st.quiescent).toBe(false);
      expect(st.safeOperatingTransition).toBe(false);
      expect(st.processCoverage.coversLegacyUnpatchedProcesses).toBe(false);
    } finally {
      prot.finish();
    }
    const after = getCrossProcessDrainStatus({ rootDir: tmpRoot });
    expect(after.protectiveWorkActive).toBe(false);
    expect(after.quiescent).toBe(true);
    expect(after.safeOperatingTransition).toBe(false);
  });

  it("S10 (D10): nested async leases use unique tokens so inner completion never releases outer lease", async () => {
    setMaintenanceGate({ active: false, reason: "open-s10", rootDir: tmpRoot });
    await withAdmittedExecution("outer", "job-1", async (outerOpId) => {
      await withAdmittedExecution("inner", "job-1", async (innerOpId) => {
        expect(innerOpId).not.toBe(outerOpId);
        const mid = getCrossProcessDrainStatus({ rootDir: tmpRoot });
        expect(mid.riskIncreasingActiveCount).toBe(2);
      }, { rootDir: tmpRoot, parentOperationId: outerOpId });
      // Inner finished — outer MUST still be tracked!
      const afterInner = getCrossProcessDrainStatus({ rootDir: tmpRoot });
      expect(afterInner.riskIncreasingActiveCount).toBe(1);
      expect(afterInner.leases[0]?.operationId).toBe(outerOpId);
    }, { rootDir: tmpRoot });
    const afterOuter = getCrossProcessDrainStatus({ rootDir: tmpRoot });
    expect(afterOuter.riskIncreasingActiveCount).toBe(0);
  });

  it("S11 (D10): error / cancellation inside async work always cleans up its lease in finally", async () => {
    await expect(
      withAdmittedExecution("failing-worker", "job-err", async () => {
        throw new Error("simulated-cancel");
      }, { rootDir: tmpRoot }),
    ).rejects.toThrow("simulated-cancel");
    const st = getCrossProcessDrainStatus({ rootDir: tmpRoot });
    expect(st.activeCount).toBe(0);
  });

  it("S12 (D10): authoritative execution identity remains distinct per concurrent call (no overwrite)", () => {
    const a = admitAndTrackExecution("dup-owner", "same-work-id", { rootDir: tmpRoot });
    const b = admitAndTrackExecution("dup-owner", "same-work-id", { rootDir: tmpRoot });
    expect(a.allowed).toBe(true);
    expect(b.allowed).toBe(true);
    if (a.allowed && b.allowed) {
      expect(a.operationId).not.toBe(b.operationId);
      expect(a.leasePath).not.toBe(b.leasePath);
      a.finish();
      const mid = getCrossProcessDrainStatus({ rootDir: tmpRoot });
      expect(mid.riskIncreasingActiveCount).toBe(1);
      b.finish();
    }
  });

  it("S13 (D7): dead-PID crash orphan lease is preserved and blocks quiescent=true", async () => {
    setMaintenanceGate({ active: true, reason: "maint-s13", rootDir: tmpRoot });
    const paths = resolveMaintenancePaths(tmpRoot);
    fs.writeFileSync(
      path.join(paths.inflightDir, "orphan__dead.json"),
      JSON.stringify({ version: 1, owner: "crashed-worker", workId: "w-dead", operationId: "op-dead", kind: "risk_increasing", pid: 999999, startedAt: new Date().toISOString() }),
    );
    const st = getCrossProcessDrainStatus({ rootDir: tmpRoot });
    expect(st.crashedOrphanCount).toBe(1);
    expect(st.admittedWorkDrained).toBe(false);
    expect(st.quiescent).toBe(false);
  });

  it("S14 (D7-D9): full clean cross-process lifecycle + missing gate after init fails closed", async () => {
    setMaintenanceGate({ active: false, reason: "init-open", rootDir: tmpRoot });
    const paths = resolveMaintenancePaths(tmpRoot);
    fs.unlinkSync(paths.gateFile);
    const decision = checkNewExecutionAdmission("entry-s14", { rootDir: tmpRoot });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.code).toBe("MAINTENANCE_COORDINATION_MISSING_AFTER_INIT");
    }
    setMaintenanceGate({ active: true, reason: "window-open", rootDir: tmpRoot });
    const st = getCrossProcessDrainStatus({ rootDir: tmpRoot });
    expect(st.registryIntegrity).toBe("INTACT");
    expect(st.admissionBlocked).toBe(true);
    expect(st.admittedWorkDrained).toBe(true);
    expect(st.quiescent).toBe(true);
    expect(st.safeOperatingTransition).toBe(false);
  });
});
