import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withAgentSessionWriteLock } from "@/src/lib/rextora/agent/v2/session/sessionPersistence";
import {
  PaperSessionError,
  withPaperSessionStoreWriteLock,
} from "@/src/lib/rextora/paper/paperSessionStore";

const roots: string[] = [];

function tempRoot(prefix: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(root);
  return root;
}

function expireLockDeadlineOnNextClockRead(): () => void {
  let current = Date.now();
  const spy = vi.spyOn(Date, "now").mockImplementation(() => {
    current += 20_000;
    return current;
  });
  return () => spy.mockRestore();
}

function writeDeadOwner(lockPath: string): void {
  fs.mkdirSync(lockPath, { recursive: true });
  fs.writeFileSync(
    path.join(lockPath, "owner.json"),
    JSON.stringify({ pid: 2_147_483_647, token: "dead-owner" }),
    "utf8",
  );
  fs.writeFileSync(
    `${lockPath}.recovery`,
    JSON.stringify({ pid: 2_147_483_647, token: "dead-recovery-owner" }),
    "utf8",
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("orphaned persistence recovery markers", () => {
  it("returns a bounded Agent session lock timeout instead of spinning", () => {
    const root = tempRoot("rextora-agent-stale-recovery-");
    const sessionId = "agent_stalerecovery01";
    writeDeadOwner(path.join(root, `${sessionId}.write-lock`));
    const restoreClock = expireLockDeadlineOnNextClockRead();

    try {
      expect(() => withAgentSessionWriteLock(sessionId, () => "unlocked", root))
        .toThrow("AGENT_SESSION_WRITE_LOCK_TIMEOUT");
    } finally {
      restoreClock();
    }
    expect(fs.existsSync(path.join(root, `${sessionId}.write-lock`))).toBe(true);
    expect(fs.existsSync(path.join(root, `${sessionId}.write-lock.recovery`))).toBe(true);
  });

  it("returns a bounded Paper lock error instead of spinning", () => {
    const root = tempRoot("rextora-paper-stale-recovery-");
    const lockPath = path.join(root, ".paper-session-store.lock");
    writeDeadOwner(lockPath);
    const restoreClock = expireLockDeadlineOnNextClockRead();

    try {
      expect(() => withPaperSessionStoreWriteLock({ rootDir: root }, () => "unlocked"))
        .toThrow(expect.objectContaining<Partial<PaperSessionError>>({ code: "PAPER_STORE_LOCKED" }));
    } finally {
      restoreClock();
    }
    expect(fs.existsSync(lockPath)).toBe(true);
    expect(fs.existsSync(`${lockPath}.recovery`)).toBe(false);
  });
});
