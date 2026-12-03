/**
 * Process-local and shared-filesystem serialization for auth stores.
 *
 * JavaScript is single-threaded: a synchronous critical section cannot
 * interleave with another. These gates make that contract explicit and
 * fail closed on accidental re-entry (which would hide a nested RMW).
 *
 * The filesystem lock protects processes sharing the same data directory.
 * It is not a distributed lock for independent hosts or network filesystems
 * that do not provide reliable mkdir/rename semantics.
 */
import path from "node:path";
import { rextoraDataRoot } from "../storage/runtimePaths";
import { withCrossProcessWriteLock } from "../storage/crossProcessWriteLock";

export type ProcessLocalWriteGate = {
  run: <T>(fn: () => T) => T;
};

const AUTH_STORE_LOCK_ROOT = () => path.join(rextoraDataRoot(), ".auth-store-locks");

export function withAuthStoreLock<T>(storeName: "users" | "sessions", fn: () => T): T {
  return withCrossProcessWriteLock({
    root: AUTH_STORE_LOCK_ROOT(),
    id: `auth-${storeName}`,
    work: fn,
    errorPrefix: `AUTH_${storeName.toUpperCase()}_WRITE_LOCK`,
  });
}

export function createProcessLocalWriteGate(storeName: string): ProcessLocalWriteGate {
  let locked = false;

  return {
    run<T>(fn: () => T): T {
      if (locked) {
        throw new Error(
          `auth ${storeName} write gate re-entered — nested mutation is not allowed`,
        );
      }
      locked = true;
      try {
        if (storeName === "users" || storeName === "sessions") {
          return withAuthStoreLock(storeName, fn);
        }
        return fn();
      } finally {
        locked = false;
      }
    },
  };
}

export const userStoreWriteGate = createProcessLocalWriteGate("users");
export const sessionStoreWriteGate = createProcessLocalWriteGate("sessions");
