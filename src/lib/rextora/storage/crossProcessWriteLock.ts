/**
 * Filesystem-backed lock for synchronous read/modify/write transactions.
 *
 * The lock is scoped to a shared data directory, recovers only an owner that
 * can be proven dead, and fails closed when ownership is ambiguous. It is
 * intended for processes sharing the same local filesystem; it is not a
 * distributed lock for independent hosts or non-locking network filesystems.
 */
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { assertTestStoreIsNotProduction } from "./testStoreGuard";

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_MS = 20;
const DEFAULT_OWNER_GRACE_MS = 250;
const LOCK_SLEEP = new Int32Array(new SharedArrayBuffer(4));
const lockDepth = new Map<string, number>();

type LockOwner = { pid?: unknown; token?: unknown };

function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export function withCrossProcessWriteLock<T>(input: {
  root: string;
  id: string;
  work: () => T;
  errorPrefix?: string;
  timeoutMs?: number;
  pollMs?: number;
  ownerGraceMs?: number;
}): T {
  const errorPrefix = input.errorPrefix ?? "CROSS_PROCESS_WRITE_LOCK";
  const id = input.id;
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(id)) {
    throw new Error(`${errorPrefix}_INVALID_LOCK_ID`);
  }
  const root = path.resolve(input.root);
  const lockPath = path.join(root, `${id}.write-lock`);
  const recoveryPath = `${lockPath}.recovery`;
  const relativeLock = path.relative(root, lockPath);
  if (relativeLock.startsWith("..") || path.isAbsolute(relativeLock)) {
    throw new Error(`${errorPrefix}_INVALID_LOCK_PATH`);
  }

  const depth = lockDepth.get(lockPath) ?? 0;
  if (depth > 0) {
    lockDepth.set(lockPath, depth + 1);
    try {
      return input.work();
    } finally {
      lockDepth.set(lockPath, depth);
    }
  }

  assertTestStoreIsNotProduction(lockPath);
  fs.mkdirSync(root, { recursive: true });
  const token = crypto.randomBytes(16).toString("hex");
  const deadline = Date.now() + (input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  let acquired = false;

  while (!acquired) {
    try {
      fs.mkdirSync(lockPath);
      acquired = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;

      let owner: LockOwner | null = null;
      try {
        owner = JSON.parse(fs.readFileSync(path.join(lockPath, "owner.json"), "utf8")) as LockOwner;
      } catch {
        // A new owner may not have written its record yet.
      }
      let lockAgeMs = 0;
      try {
        lockAgeMs = Date.now() - fs.statSync(lockPath).mtimeMs;
      } catch {
        continue;
      }
      const ownerPid = typeof owner?.pid === "number" ? owner.pid : null;
      const ownerIsDead = ownerPid !== null && !isProcessAlive(ownerPid);
      const ownerMissingLongEnough = ownerPid === null &&
        lockAgeMs > (input.ownerGraceMs ?? DEFAULT_OWNER_GRACE_MS);
      if (ownerIsDead || ownerMissingLongEnough) {
        let recoveryFd: number | null = null;
        let ownsRecoveryMarker = false;
        try {
          recoveryFd = fs.openSync(recoveryPath, "wx", 0o600);
          ownsRecoveryMarker = true;
          fs.writeSync(recoveryFd, JSON.stringify({ pid: process.pid, token }));
          fs.fsyncSync(recoveryFd);
          fs.closeSync(recoveryFd);
          recoveryFd = null;

          let latestOwner: LockOwner | null = null;
          try {
            latestOwner = JSON.parse(fs.readFileSync(path.join(lockPath, "owner.json"), "utf8")) as LockOwner;
          } catch {
            // The uninitialized-owner case is guarded by the recovery marker.
          }
          const unchangedDeadOwner = ownerIsDead &&
            latestOwner?.pid === ownerPid &&
            latestOwner?.token === owner?.token &&
            !isProcessAlive(ownerPid!);
          const stillUninitialized = ownerMissingLongEnough && !latestOwner;
          if (unchangedDeadOwner || stillUninitialized) {
            fs.rmSync(lockPath, { recursive: true, force: true });
          }
        } catch (recoveryError) {
          if ((recoveryError as NodeJS.ErrnoException).code !== "EEXIST") throw recoveryError;
          if (Date.now() >= deadline) throw new Error(`${errorPrefix}_TIMEOUT`);
          Atomics.wait(LOCK_SLEEP, 0, 0, input.pollMs ?? DEFAULT_POLL_MS);
        } finally {
          if (recoveryFd !== null) fs.closeSync(recoveryFd);
          if (ownsRecoveryMarker) {
            try {
              const marker = JSON.parse(fs.readFileSync(recoveryPath, "utf8")) as { token?: unknown };
              if (marker.token === token) fs.unlinkSync(recoveryPath);
            } catch {
              // Keep ambiguous marker state for the next writer's guarded recovery.
            }
          }
        }
        continue;
      }

      if (Date.now() >= deadline) throw new Error(`${errorPrefix}_TIMEOUT`);
      Atomics.wait(LOCK_SLEEP, 0, 0, input.pollMs ?? DEFAULT_POLL_MS);
    }
  }

  let ownerFd: number | null = null;
  try {
    ownerFd = fs.openSync(path.join(lockPath, "owner.json"), "wx", 0o600);
    fs.writeSync(ownerFd, JSON.stringify({ pid: process.pid, token, acquiredAt: Date.now() }));
    fs.fsyncSync(ownerFd);
    fs.closeSync(ownerFd);
    ownerFd = null;
    lockDepth.set(lockPath, 1);
    try {
      return input.work();
    } finally {
      lockDepth.delete(lockPath);
    }
  } finally {
    if (ownerFd !== null) fs.closeSync(ownerFd);
    let ownerMatches = false;
    try {
      const owner = JSON.parse(fs.readFileSync(path.join(lockPath, "owner.json"), "utf8")) as { token?: unknown };
      ownerMatches = owner.token === token;
    } catch {
      // Preserve ambiguous ownership for explicit recovery.
    }
    if (ownerMatches) fs.rmSync(lockPath, { recursive: true, force: true });
  }
}
