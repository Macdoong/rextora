import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { withAuthStoreLock } from "../src/lib/rextora/auth/authWriteGate";
import { createUser, listUsers } from "../src/lib/rextora/auth/userStore";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { AUTH_LOGIN_ATTEMPTS_FILE } from "../src/lib/rextora/auth/authTypes";
import { getLoginLock, recordLoginFailure } from "../src/lib/rextora/auth/loginRateLimit";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { rextoraDataRoot } from "../src/lib/rextora/storage/runtimePaths";

const childMode = process.env.REXTORA_AUTH_WRITE_CHILD === "1";
const previousDataDir = process.env.REXTORA_DATA_DIR;
const previousExplicitStoreRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;

describe("authentication stores across processes", () => {
  if (childMode) {
    it("cross-process child auth writer", async () => {
      const root = process.env.REXTORA_DATA_DIR;
      const barrier = process.env.REXTORA_AUTH_WRITE_BARRIER;
      const worker = process.env.REXTORA_AUTH_WRITE_WORKER;
      if (!root || !barrier || !worker) throw new Error("Auth writer fixture is incomplete.");
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
      const deadline = Date.now() + 30_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Auth writer barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      const user = await createUser({
        username: `auth_worker_${worker}`,
        displayName: `Auth worker ${worker}`,
        role: "operator",
        password: "isolated-auth-concurrency-fixture",
      });
      const session = createSession(user.userId);
      const loginAttemptNow = Date.parse("2026-11-10T00:00:00.000Z");
      recordLoginFailure("shared-cross-process-login-user", loginAttemptNow);
      recordLoginFailure("shared-cross-process-login-user", loginAttemptNow);
      fs.writeFileSync(
        path.join(barrier, `${worker}.session-created`),
        session.record.sessionId,
        "utf8",
      );
    });
  } else {
    it("fails closed on an ambiguous orphaned auth recovery marker", () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-auth-orphan-lock-"));
      const lockPath = path.join(root, ".auth-store-locks", "auth-users.write-lock");
      fs.mkdirSync(lockPath, { recursive: true });
      fs.writeFileSync(
        path.join(lockPath, "owner.json"),
        JSON.stringify({ pid: 2_147_483_647, token: "dead-auth-owner" }),
        "utf8",
      );
      fs.writeFileSync(
        `${lockPath}.recovery`,
        JSON.stringify({ pid: 2_147_483_647, token: "orphaned-recovery-owner" }),
        "utf8",
      );
      process.env.REXTORA_DATA_DIR = root;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      let now = Date.now();
      vi.spyOn(Date, "now").mockImplementation(() => {
        now += 20_000;
        return now;
      });
      const work = vi.fn(() => "must-not-run");

      try {
        expect(() => withAuthStoreLock("users", work)).toThrow("AUTH_USERS_WRITE_LOCK_TIMEOUT");
        expect(work).not.toHaveBeenCalled();
        expect(fs.existsSync(lockPath)).toBe(true);
        expect(fs.existsSync(`${lockPath}.recovery`)).toBe(true);
      } finally {
        vi.restoreAllMocks();
        if (previousDataDir === undefined) delete process.env.REXTORA_DATA_DIR;
        else process.env.REXTORA_DATA_DIR = previousDataDir;
        if (previousExplicitStoreRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
        else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicitStoreRoot;
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    it("preserves every concurrent user and session write in a shared store", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-auth-cross-process-"));
      const barrier = path.join(root, "barrier");
      fs.mkdirSync(barrier, { recursive: true });
      const workerCount = 6;
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = Array.from({ length: workerCount }, (_, index) => {
        const worker = `writer_${index}`;
        return spawn(
          process.execPath,
          [
            vitestBin,
            "run",
            "tests/authCrossProcessWrites.test.ts",
            "--maxWorkers=1",
            "--no-file-parallelism",
            "-t",
            "cross-process child auth writer",
          ],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
              REXTORA_DATA_DIR: root,
              REXTORA_AUTH_WRITE_CHILD: "1",
              REXTORA_AUTH_WRITE_BARRIER: barrier,
              REXTORA_AUTH_WRITE_WORKER: worker,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
      });
      const output: string[] = [];
      for (const child of children) {
        child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
      }
      try {
        const readyDeadline = Date.now() + 60_000;
        while (fs.readdirSync(barrier).filter((name) => name.endsWith(".ready")).length < workerCount) {
          if (Date.now() >= readyDeadline) {
            for (const child of children) child.kill();
            throw new Error(`Auth writer processes did not reach barrier. ${output.join("")}`);
          }
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
        const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", (code) => resolve(code ?? -1));
        })));
        expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));

        process.env.REXTORA_DATA_DIR = root;
        invalidateJsonStoreCache();
        const users = listUsers();
        const dataRoot = rextoraDataRoot();
        expect(fs.readdirSync(barrier).filter((name) => name.endsWith(".session-created"))).toHaveLength(workerCount);
        const sessionPath = path.join(dataRoot, "auth-sessions.json");
        expect(fs.existsSync(sessionPath), JSON.stringify({
          dataRoot,
          rootFiles: fs.readdirSync(root),
          dataFiles: fs.existsSync(dataRoot) ? fs.readdirSync(dataRoot) : [],
        })).toBe(true);
        const sessionsFile = JSON.parse(
          fs.readFileSync(sessionPath, "utf8"),
        ) as { sessions: Array<{ userId: string; tokenHash: string }> };
        const loginAttemptsFile = JSON.parse(
          fs.readFileSync(path.join(dataRoot, AUTH_LOGIN_ATTEMPTS_FILE), "utf8"),
        ) as { attempts: Array<{ key: string; failures: number }> };
        expect(users).toHaveLength(workerCount);
        expect(new Set(users.map((user) => user.username)).size).toBe(workerCount);
        expect(sessionsFile.sessions).toHaveLength(workerCount);
        expect(new Set(sessionsFile.sessions.map((session) => session.userId)).size).toBe(workerCount);
        expect(sessionsFile.sessions.every((session) => /^[a-f0-9]{64}$/.test(session.tokenHash))).toBe(true);
        expect(loginAttemptsFile.attempts).toContainEqual({
          key: "shared-cross-process-login-user",
          failures: workerCount * 2,
          windowStartedAt: "2026-11-10T00:00:00.000Z",
          lockedUntil: "2026-11-10T00:15:00.000Z",
        });
        expect(getLoginLock("shared-cross-process-login-user", Date.parse("2026-11-10T00:01:00.000Z")).locked).toBe(true);
        expect(fs.readdirSync(path.join(dataRoot, ".auth-store-locks"))).toEqual([]);
      } finally {
        for (const child of children) {
          if (child.exitCode === null) child.kill();
        }
        if (previousDataDir === undefined) delete process.env.REXTORA_DATA_DIR;
        else process.env.REXTORA_DATA_DIR = previousDataDir;
        invalidateJsonStoreCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
    }, 90_000);
  }
});
