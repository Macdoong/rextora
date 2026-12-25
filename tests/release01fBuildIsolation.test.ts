import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  UNSAFE_TEST_REXTORA_STORE,
  assertTestStoreIsNotProduction,
} from "../src/lib/rextora/storage/testStoreGuard";
import { productionRextoraDataRootCanonical } from "../src/lib/rextora/storage/runtimePaths";

const ENV_KEYS = [
  "REXTORA_DATA_DIR",
  "REXTORA_ISOLATED_RUNTIME",
  "REXTORA_BLOCK_EXTERNAL_SIDE_EFFECTS",
  "REXTORA_DEFAULT_MODE",
  "REXTORA_LIVE_APPROVED",
  "BINANCE_TESTNET",
] as const;

const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe("RELEASE-01-F production build isolation and canonical REXTORA_DATA_DIR", () => {
  it("importing bot routes and paperExecutionEngine does not touch or write orders.json", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rx-rel01f-import-"));
    try {
      process.env.REXTORA_DATA_DIR = tmpDir;
      process.env.REXTORA_ISOLATED_RUNTIME = "1";
      await import("../src/lib/rextora/paperExecutionEngine");
      await import("../src/lib/rextora/paperTradingEngine");
      await import("../app/api/bot/start/route");
      await import("../app/api/bot/status/route");
      expect(fs.existsSync(path.join(tmpDir, "orders.json"))).toBe(false);
      expect(fs.existsSync(path.join(tmpDir, "orders.json.bak"))).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("test runtime (Vitest) still refuses writes targeting canonical production store", () => {
    const prodRoot = productionRextoraDataRootCanonical();
    process.env.REXTORA_DATA_DIR = prodRoot;
    delete process.env.REXTORA_ISOLATED_RUNTIME;
    expect(() => assertTestStoreIsNotProduction(path.join(prodRoot, "orders.json"))).toThrow(
      UNSAFE_TEST_REXTORA_STORE,
    );
  });

  it("production child process with REXTORA_ISOLATED_RUNTIME=1 still rejects canonical production path", () => {
    const prodRoot = productionRextoraDataRootCanonical();
    const script = `
      import { assertTestStoreIsNotProduction } from "./src/lib/rextora/storage/testStoreGuard.ts";
      import path from "node:path";
      try {
        assertTestStoreIsNotProduction(path.join(process.env.REXTORA_DATA_DIR, "orders.json"));
        console.log(JSON.stringify({ blocked: false }));
      } catch (err) {
        console.log(JSON.stringify({ blocked: true, msg: err instanceof Error ? err.message : String(err) }));
      }
    `;
    const res = spawnSync("npx", ["--no-install", "tsx", "-e", script], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        NODE_ENV: "production",
        REXTORA_ISOLATED_RUNTIME: "1",
        REXTORA_DATA_DIR: prodRoot,
      },
    });
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout.trim().split("\n").pop()!);
    expect(parsed.blocked).toBe(true);
    expect(parsed.msg).toContain("UNSAFE_TEST_REXTORA_STORE");
  });

  it("production child process with canonical REXTORA_DATA_DIR allows storage while keeping external blocking and PAPER/LIVE safety active", () => {
    const prodRoot = productionRextoraDataRootCanonical();
    const script = `
      import { isExplicitIsolatedRuntime } from "./src/lib/rextora/storage/isolationGuard.ts";
      import { assertTestStoreIsNotProduction } from "./src/lib/rextora/storage/testStoreGuard.ts";
      import { evaluateExternalSideEffectPolicy } from "./src/lib/rextora/storage/externalSideEffectGuard.ts";
      import { getEnv } from "./src/lib/rextora/env.ts";
      import path from "node:path";
      assertTestStoreIsNotProduction(path.join(process.env.REXTORA_DATA_DIR, "orders.json"));
      const env = getEnv();
      console.log(JSON.stringify({
        isolated: isExplicitIsolatedRuntime(),
        tg: evaluateExternalSideEffectPolicy("telegram"),
        ai: evaluateExternalSideEffectPolicy("ai_provider"),
        ex: evaluateExternalSideEffectPolicy("exchange_api"),
        defaultMode: env.REXTORA_DEFAULT_MODE,
        liveApproved: env.REXTORA_LIVE_APPROVED,
        binanceTestnet: env.BINANCE_TESTNET,
      }));
    `;
    const res = spawnSync("npx", ["--no-install", "tsx", "-e", script], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        NODE_ENV: "production",
        REXTORA_DATA_DIR: prodRoot,
        REXTORA_BLOCK_EXTERNAL_SIDE_EFFECTS: "1",
        REXTORA_DEFAULT_MODE: "PAPER",
        REXTORA_LIVE_APPROVED: "false",
        BINANCE_TESTNET: "true",
      },
    });
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout.trim().split("\n").pop()!);
    expect(parsed.isolated).toBe(false);
    expect(parsed.tg).toMatchObject({ allowed: false, code: "EXTERNAL_SIDE_EFFECT_POLICY_DENIED" });
    expect(parsed.ai).toMatchObject({ allowed: false, code: "EXTERNAL_SIDE_EFFECT_POLICY_DENIED" });
    expect(parsed.ex).toMatchObject({ allowed: false, code: "EXTERNAL_SIDE_EFFECT_POLICY_DENIED" });
    expect(parsed.defaultMode).toBe("PAPER");
    expect(parsed.liveApproved).toBe(false);
    expect(parsed.binanceTestnet).toBe(true);
  });

  it("production child process with alternate REXTORA_DATA_DIR still classifies as isolated and refuses production path", () => {
    const prodRoot = productionRextoraDataRootCanonical();
    const altDir = fs.mkdtempSync(path.join(os.tmpdir(), "rx-rel01f-alt-"));
    try {
      const script = `
        import { isExplicitIsolatedRuntime } from "./src/lib/rextora/storage/isolationGuard.ts";
        import { assertTestStoreIsNotProduction } from "./src/lib/rextora/storage/testStoreGuard.ts";
        import path from "node:path";
        let blocked = false;
        try {
          assertTestStoreIsNotProduction(path.join(${JSON.stringify(prodRoot)}, "orders.json"));
        } catch {
          blocked = true;
        }
        console.log(JSON.stringify({ isolated: isExplicitIsolatedRuntime(), blocked }));
      `;
      const res = spawnSync("npx", ["--no-install", "tsx", "-e", script], {
        cwd: process.cwd(),
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          NODE_ENV: "production",
          REXTORA_DATA_DIR: altDir,
        },
      });
      expect(res.status).toBe(0);
      const parsed = JSON.parse(res.stdout.trim().split("\n").pop()!);
      expect(parsed.isolated).toBe(true);
      expect(parsed.blocked).toBe(true);
    } finally {
      fs.rmSync(altDir, { recursive: true, force: true });
    }
  });
});
