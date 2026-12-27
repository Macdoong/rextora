import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { runTypeScriptChildSync } from "./helpers/runTypeScriptChild";
import {
  StorageIsolationError,
  assertIsolatedPathSafe,
  assertIsolatedStorageConfig,
  resolveRealCanonicalPath,
} from "../src/lib/rextora/storage/isolationGuard";
import {
  productionRextoraDataRootCanonical,
  strategiesRootDefault,
} from "../src/lib/rextora/storage/runtimePaths";
import {
  createStrategy,
  getStrategyById,
  saveStrategy,
  computeStrategyRevision,
  UNSAFE_TEST_STRATEGY_STORE,
} from "../src/lib/rextora/strategy/strategyStore";

const ENV_KEYS = [
  "REXTORA_ISOLATED_RUNTIME",
  "REXTORA_DATA_DIR",
  "REXTORA_STRATEGIES_DIR",
  "REXTORA_BACKTESTS_DIR",
  "REXTORA_PAPER_SESSIONS_DIR",
  "REXTORA_STRATEGY_SEARCH_DIR",
  "VITEST",
  "VITEST_WORKER_ID",
  "NODE_ENV",
] as const;

describe("PHASE 10-E Data Isolation Acceptance (ISO-01..ISO-13)", () => {
  let tmpRoot: string;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rx-iso-"));
    savedEnv = {};
    for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("ISO-01: complete valid isolated configuration passes preflight", () => {
    process.env.REXTORA_ISOLATED_RUNTIME = "1";
    process.env.REXTORA_DATA_DIR = tmpRoot;
    process.env.REXTORA_STRATEGIES_DIR = path.join(tmpRoot, "strategies");
    process.env.REXTORA_BACKTESTS_DIR = path.join(tmpRoot, "backtests");
    process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(tmpRoot, "paper-sessions");
    process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(tmpRoot, "strategy-search");
    const res = assertIsolatedStorageConfig();
    expect(res.isolated).toBe(true);
    if (res.isolated) {
      expect(res.strategiesDir).toBe(resolveRealCanonicalPath(path.join(tmpRoot, "strategies")).resolved);
    }
  });

  it("ISO-02: only REXTORA_DATA_DIR configured routes strategies under REXTORA_DATA_DIR (never operating root)", () => {
    process.env.REXTORA_ISOLATED_RUNTIME = "1";
    process.env.REXTORA_DATA_DIR = tmpRoot;
    delete process.env.REXTORA_STRATEGIES_DIR;
    const res = assertIsolatedStorageConfig();
    expect(res.isolated).toBe(true);
    if (res.isolated) {
      expect(res.strategiesDir).toBe(resolveRealCanonicalPath(strategiesRootDefault()).resolved);
      expect(res.strategiesDir.startsWith(resolveRealCanonicalPath(tmpRoot).resolved)).toBe(true);
    }
  });

  it("ISO-03: missing REXTORA_STRATEGIES_DIR under test runtime without explicit flag fails closed", () => {
    delete process.env.REXTORA_ISOLATED_RUNTIME;
    delete process.env.REXTORA_STRATEGIES_DIR;
    process.env.REXTORA_DATA_DIR = tmpRoot;
    expect(() => createStrategy({ ownerUserId: "u1", name: "fail", strategyType: "safe_params", timeframe: "15m" }))
      .toThrow(UNSAFE_TEST_STRATEGY_STORE);
  });

  it("ISO-04: conflicting storage overrides outside REXTORA_DATA_DIR are rejected", () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "rx-other-"));
    try {
      process.env.REXTORA_ISOLATED_RUNTIME = "1";
      process.env.REXTORA_DATA_DIR = tmpRoot;
      process.env.REXTORA_STRATEGIES_DIR = path.join(other, "strategies");
      expect(() => assertIsolatedStorageConfig()).toThrow(StorageIsolationError);
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it("ISO-05: path resolving into operating root is rejected", () => {
    process.env.REXTORA_ISOLATED_RUNTIME = "1";
    process.env.REXTORA_DATA_DIR = productionRextoraDataRootCanonical();
    expect(() => assertIsolatedStorageConfig()).toThrow(StorageIsolationError);
  });

  it("ISO-06: symlink escaping isolated root into operating root is rejected", () => {
    const linkPath = path.join(tmpRoot, "escape-link");
    fs.symlinkSync(productionRextoraDataRootCanonical(), linkPath);
    process.env.REXTORA_ISOLATED_RUNTIME = "1";
    process.env.REXTORA_DATA_DIR = tmpRoot;
    process.env.REXTORA_STRATEGIES_DIR = linkPath;
    expect(() => assertIsolatedPathSafe(linkPath, "REXTORA_STRATEGIES_DIR")).toThrow(StorageIsolationError);
  });

  it("ISO-07: real strategy create and save writes strictly inside isolated root", () => {
    process.env.REXTORA_ISOLATED_RUNTIME = "1";
    process.env.REXTORA_DATA_DIR = tmpRoot;
    delete process.env.REXTORA_STRATEGIES_DIR;
    const s = createStrategy({ ownerUserId: "u_iso", name: "ISO-07 Test", strategyType: "safe_params", timeframe: "15m" });
    const rev = computeStrategyRevision(s);
    saveStrategy(s.id, { name: "ISO-07 Saved" }, rev);
    const reloaded = getStrategyById(s.id);
    expect(reloaded?.name).toBe("ISO-07 Saved");
    expect(fs.existsSync(path.join(tmpRoot, "strategies", `${s.id}.json`))).toBe(true);
  });

  it("ISO-08: actual child OS process in isolated production mode routes strategy writes strictly to isolated root", () => {
    const script = `
      import { createStrategy } from "./src/lib/rextora/strategy/strategyStore";
      const s = createStrategy({ ownerUserId: "u_child", name: "Child ISO-08", strategyType: "safe_params", timeframe: "15m" });
      console.log(JSON.stringify({ id: s.id }));
    `;
    const r = runTypeScriptChildSync(script, {
      cwd: process.cwd(),
      env: {
        NODE_ENV: "production",
        REXTORA_ISOLATED_RUNTIME: "1",
        REXTORA_DATA_DIR: tmpRoot,
      },
    });
    expect(r.status).toBe(0);
    const parsed = JSON.parse(r.stdout.trim());
    expect(fs.existsSync(path.join(tmpRoot, "strategies", `${parsed.id}.json`))).toBe(true);
  });

  it("ISO-09: child OS process with REXTORA_ISOLATED_RUNTIME=1 and missing REXTORA_DATA_DIR fails closed", () => {
    const script = `
      import { assertIsolatedStorageConfig } from "./src/lib/rextora/storage/isolationGuard";
      assertIsolatedStorageConfig();
    `;
    const r = runTypeScriptChildSync(script, {
      cwd: process.cwd(),
      env: {
        NODE_ENV: "production",
        REXTORA_ISOLATED_RUNTIME: "1",
      },
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("ISOLATION_DATA_DIR_MISSING");
  });

  it("executes TypeScript child imports without npm or PATH-based resolution", () => {
    const script = `
      import { assertIsolatedStorageConfig } from "./src/lib/rextora/storage/isolationGuard";
      assertIsolatedStorageConfig();
      console.log("LOCAL_TYPESCRIPT_CHILD_OK");
    `;
    const r = runTypeScriptChildSync(script, {
      cwd: process.cwd(),
      env: {
        PATH: "",
        NODE_ENV: "production",
        REXTORA_ISOLATED_RUNTIME: "1",
        REXTORA_DATA_DIR: tmpRoot,
      },
    });

    expect(r.error).toBeUndefined();
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("LOCAL_TYPESCRIPT_CHILD_OK");
  });

  it("ISO-10: derived backtests/paper-sessions/strategy-search/strategies roots all stay inside isolated REXTORA_DATA_DIR", () => {
    process.env.REXTORA_ISOLATED_RUNTIME = "1";
    process.env.REXTORA_DATA_DIR = tmpRoot;
    delete process.env.REXTORA_STRATEGIES_DIR;
    delete process.env.REXTORA_BACKTESTS_DIR;
    delete process.env.REXTORA_PAPER_SESSIONS_DIR;
    delete process.env.REXTORA_STRATEGY_SEARCH_DIR;
    const res = assertIsolatedStorageConfig();
    expect(res.isolated).toBe(true);
    if (res.isolated) {
      const rootReal = resolveRealCanonicalPath(tmpRoot).resolved;
      for (const p of [res.strategiesDir, res.backtestsDir, res.paperSessionsDir, res.strategySearchDir]) {
        expect(p.startsWith(rootReal + path.sep)).toBe(true);
      }
    }
  });

  it("ISO-11: unwritable/file-obstacle isolated root fails closed", () => {
    const obstacle = path.join(tmpRoot, "file-obstacle");
    fs.writeFileSync(obstacle, "not-a-dir");
    process.env.REXTORA_ISOLATED_RUNTIME = "1";
    process.env.REXTORA_DATA_DIR = obstacle;
    expect(() => assertIsolatedStorageConfig()).toThrow(StorageIsolationError);
  });

  it("ISO-12: legitimate production path-resolution compatibility without isolation flags or writes", () => {
    delete process.env.REXTORA_ISOLATED_RUNTIME;
    delete process.env.REXTORA_DATA_DIR;
    delete process.env.REXTORA_STRATEGIES_DIR;
    const res = assertIsolatedStorageConfig();
    expect(res.isolated).toBe(false);
    expect(res.dataDir).toBeNull();
  });

  it("ISO-13: bounded operating strategy directory receives zero writes during test suite", () => {
    const stratProd = path.join(productionRextoraDataRootCanonical(), "strategies");
    const before = fs.existsSync(stratProd) ? fs.readdirSync(stratProd).filter(f => f.startsWith("custom_my0e") || f.startsWith("custom_idem_")).length : 0;
    process.env.REXTORA_ISOLATED_RUNTIME = "1";
    process.env.REXTORA_DATA_DIR = tmpRoot;
    delete process.env.REXTORA_STRATEGIES_DIR;
    createStrategy({ ownerUserId: "u_check", name: "ISO-13", strategyType: "safe_params", timeframe: "15m" });
    const after = fs.existsSync(stratProd) ? fs.readdirSync(stratProd).filter(f => f.startsWith("custom_my0e") || f.startsWith("custom_idem_")).length : 0;
    expect(after).toBe(before);
  });
});
