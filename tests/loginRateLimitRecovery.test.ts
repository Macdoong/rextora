import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTH_LOGIN_ATTEMPTS_FILE,
} from "../src/lib/rextora/auth/authTypes";
import {
  getLoginLock,
  recordLoginFailure,
} from "../src/lib/rextora/auth/loginRateLimit";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";

describe("login rate-limit persistence recovery", () => {
  let root = "";
  let previousDataRoot: string | undefined;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-login-limit-recovery-"));
    previousDataRoot = process.env.REXTORA_DATA_DIR;
    process.env.REXTORA_DATA_DIR = root;
    invalidateJsonStoreCache();
  });

  afterEach(() => {
    invalidateJsonStoreCache();
    if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataRoot;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("preserves the prior failure count when a later replacement write is interrupted", () => {
    const username = "isolated-rate-limit-user";
    const now = Date.parse("2026-11-10T00:00:00.000Z");
    for (let index = 0; index < 7; index += 1) recordLoginFailure(username, now + index);
    const file = path.join(root, AUTH_LOGIN_ATTEMPTS_FILE);
    const before = fs.readFileSync(file, "utf8");
    const temporary = `${file}.tmp`;
    const originalWrite = fs.writeFileSync.bind(fs);
    const originalOpen = fs.openSync.bind(fs);
    let temporaryFd: number | null = null;
    vi.spyOn(fs, "openSync").mockImplementation((...args) => {
      const fd = originalOpen(...args);
      if (args[0] === temporary) temporaryFd = fd;
      return fd;
    });
    vi.spyOn(fs, "writeFileSync").mockImplementation((...args) => {
      const [target] = args;
      if (target === file) {
        originalWrite(file, "", "utf8");
        throw new Error("simulated interrupted login-limit write");
      }
      if (typeof target === "number" && target === temporaryFd) {
        fs.ftruncateSync(target, 0);
        throw new Error("simulated interrupted login-limit write");
      }
      return originalWrite(...args);
    });

    try {
      expect(() => recordLoginFailure(username, now + 7))
        .toThrow("simulated interrupted login-limit write");
    } finally {
      vi.restoreAllMocks();
      invalidateJsonStoreCache(AUTH_LOGIN_ATTEMPTS_FILE);
    }

    expect(fs.readFileSync(file, "utf8")).toBe(before);
    expect(getLoginLock(username, now + 8).locked).toBe(false);
    expect(recordLoginFailure(username, now + 8).locked).toBe(true);
    expect(getLoginLock(username, now + 9).locked).toBe(true);
  });
});
