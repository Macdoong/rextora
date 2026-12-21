import { describe, expect, it, vi } from "vitest";
import { register } from "../instrumentation";
import { recoverOrphanSearchJobs } from "../src/lib/rextora/strategySearch/orphanJobRecovery";
import { resolveOrphanJobRecoveryForTests } from "../src/lib/rextora/strategySearch/orphanJobRecoveryLoader";

describe("instrumentation orphan recovery boot", () => {
  it("does not schedule operating-store recovery in explicit local verification mode", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("REXTORA_SKIP_STARTUP_RECOVERY", "1");
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    try {
      await register();
      expect(timeoutSpy).not.toHaveBeenCalled();
    } finally {
      timeoutSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("does not schedule recovery against the runtime store in tests", async () => {
    vi.stubEnv("NODE_ENV", "test");
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    try {
      await register();
      expect(timeoutSpy).not.toHaveBeenCalled();
    } finally {
      timeoutSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("starts only the Backtest poller in dedicated worker-only mode", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("REXTORA_BACKTEST_WORKER_ONLY", "1");
    vi.useFakeTimers();
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    try {
      await register();
      expect(timeoutSpy).toHaveBeenCalledTimes(1);
      expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 1_000);
    } finally {
      timeoutSpy.mockRestore();
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it("register completes without module-not-found", async () => {
    await expect(register()).resolves.toBeUndefined();
  });

  it("orphan recovery module resolves through the direct source import path", async () => {
    const mod = await resolveOrphanJobRecoveryForTests();
    expect(typeof mod.recoverOrphanSearchJobs).toBe("function");
  });

  it("orphan recovery function remains available to internal route", () => {
    expect(typeof recoverOrphanSearchJobs).toBe("function");
  });
});
