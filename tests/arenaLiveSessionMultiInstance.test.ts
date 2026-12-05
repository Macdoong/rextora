import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { getArenaLiveSession, resetArenaLiveSessionStoreForTests, runArenaLiveActionOnce, startArenaLiveSession } from "../src/lib/rextora/scalpArena/liveSessionStore";

const childMode = process.env.REXTORA_ARENA_LIVE_MULTI_CHILD === "1";

function delay(ms: number) { return new Promise((resolve) => setTimeout(resolve, ms)); }

describe("Arena Live durable multi-instance action claims", () => {
  if (childMode) {
    it("child live action claim", async () => {
      const barrier = process.env.REXTORA_ARENA_LIVE_MULTI_BARRIER!;
      const worker = process.env.REXTORA_ARENA_LIVE_MULTI_WORKER!;
      const ownerUserId = process.env.REXTORA_ARENA_LIVE_MULTI_OWNER!;
      const sessionId = process.env.REXTORA_ARENA_LIVE_MULTI_SESSION!;
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready");
      const deadline = Date.now() + 15_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("live multi-instance barrier timeout");
        await delay(5);
      }
      try {
        const result = await runArenaLiveActionOnce({
          ownerUserId,
          sessionId,
          actionId: "same-concurrent-live-action",
          action: "long",
          symbol: "BTCUSDT",
          work: async () => {
            fs.writeFileSync(path.join(barrier, `${worker}.work-started`), "one");
            await delay(300);
            return { ok: true, execution: { symbol: "BTCUSDT", direction: "LONG", clientOrderId: "rxtm-test-only", status: "FILLED", quantity: 0.01, averagePrice: 50_000, protection: "verified", protectionOrderIds: [11, 12] } };
          },
        });
        fs.writeFileSync(path.join(barrier, `${worker}.result`), JSON.stringify({ state: "returned", result }));
      } catch (error) {
        fs.writeFileSync(path.join(barrier, `${worker}.result`), JSON.stringify({ state: "rejected", name: error instanceof Error ? error.name : "unknown" }));
      }
    });
    return;
  }

  it("serializes duplicate claims across two Node processes sharing durable storage", async () => {
    const previousRoot = process.env.REXTORA_DATA_DIR;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "arena-live-multi-instance-"));
    const barrier = path.join(root, "barrier");
    fs.mkdirSync(barrier);
    process.env.REXTORA_DATA_DIR = root;
    resetArenaLiveSessionStoreForTests();
    const ownerUserId = "arena-live-multi-instance-owner";
    const session = startArenaLiveSession({ ownerUserId, authorizedBy: ownerUserId, accountBindingHash: "isolated-binding" });
    const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
    const children = ["a", "b"].map((worker) => spawn(process.execPath, [vitestBin, "run", "tests/arenaLiveSessionMultiInstance.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child live action claim"], {
      cwd: process.cwd(),
      stdio: "ignore",
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITEST: "true",
        REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
        REXTORA_ARENA_LIVE_MULTI_CHILD: "1",
        REXTORA_ARENA_LIVE_MULTI_BARRIER: barrier,
        REXTORA_ARENA_LIVE_MULTI_WORKER: worker,
        REXTORA_ARENA_LIVE_MULTI_OWNER: ownerUserId,
        REXTORA_ARENA_LIVE_MULTI_SESSION: session.id,
      },
    }));
    const exited = children.map((child) => new Promise<number>((resolve, reject) => {
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("Live multi-instance child timed out")); }, 20_000);
      child.once("error", (error) => { clearTimeout(timeout); reject(error); });
      child.once("exit", (code) => { clearTimeout(timeout); resolve(code ?? -1); });
    }));
    try {
      const deadline = Date.now() + 15_000;
      while (!fs.existsSync(path.join(barrier, "a.ready")) || !fs.existsSync(path.join(barrier, "b.ready"))) {
        if (Date.now() >= deadline) throw new Error("Live multi-instance workers did not become ready");
        await delay(10);
      }
      fs.writeFileSync(path.join(barrier, "release"), "go");
      const codes = await Promise.all(exited);
      expect(codes).toEqual([0, 0]);
      const outcomes = ["a", "b"].map((worker) => JSON.parse(fs.readFileSync(path.join(barrier, `${worker}.result`), "utf8")) as { state: string; name?: string });
      expect(outcomes.filter((item) => item.state === "returned").length).toBeGreaterThanOrEqual(1);
      expect(outcomes.filter((item) => item.state === "returned" || item.state === "rejected")).toHaveLength(2);
      expect(["a", "b"].filter((worker) => fs.existsSync(path.join(barrier, `${worker}.work-started`)))).toHaveLength(1);
      expect(getArenaLiveSession(ownerUserId)?.confirmedExecutionReferences).toHaveLength(1);
      const storeFile = fs.readdirSync(path.join(root, "scalp-arena", "live-sessions"))[0]!;
      const saved = JSON.parse(fs.readFileSync(path.join(root, "scalp-arena", "live-sessions", storeFile), "utf8"));
      expect(saved.actions).toMatchObject([{ actionId: "same-concurrent-live-action", state: "completed" }]);
    } finally {
      for (const child of children) if (child.exitCode == null) child.kill("SIGKILL");
      if (previousRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previousRoot;
      resetArenaLiveSessionStoreForTests();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});
