import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import { claimArenaLiveProtectionRecovery, persistArenaLiveProtectionIntent, runArenaLiveActionOnce, startArenaLiveSession } from "../src/lib/rextora/scalpArena/liveSessionStore";

const childMode = process.env.REXTORA_PROTECTION_RECOVERY_CHILD === "1";

if (childMode) {
  describe("Arena protection recovery process claim child", () => {
    it("claims the same durable intent at most once", () => {
      const result = claimArenaLiveProtectionRecovery({
        ownerUserId: process.env.REXTORA_PROTECTION_RECOVERY_OWNER!,
        sessionId: process.env.REXTORA_PROTECTION_RECOVERY_SESSION!,
        accountBindingHash: process.env.REXTORA_PROTECTION_RECOVERY_BINDING!,
      });
      fs.writeFileSync(process.env.REXTORA_PROTECTION_RECOVERY_RESULT!, result ? "claimed" : "busy", "utf8");
    });
  });
} else {
  describe("Arena Live multi-process protection recovery lock", () => {
    it("allows only one process to claim the same revision", async () => {
      const previousRoot = process.env.REXTORA_DATA_DIR;
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "arena-protection-multi-instance-"));
      const ownerUserId = "multi-process-protection-owner";
      const accountBindingHash = "multi-process-protection-binding";
      const actionId = "multi_process_action_001";
      process.env.REXTORA_DATA_DIR = root;
      const session = startArenaLiveSession({ ownerUserId, authorizedBy: ownerUserId, accountBindingHash, approvedRiskConfiguration: { maxPositionNotionalUsdt: 100 } });
      await runArenaLiveActionOnce({
        ownerUserId, sessionId: session.id, actionId, action: "long", symbol: "BTCUSDT",
        work: async () => {
          persistArenaLiveProtectionIntent({
            ownerUserId, sessionId: session.id, accountBindingHash, actionId, entryClientOrderId: "rxtentry-multi-process-001",
            symbol: "BTCUSDT", direction: "LONG", positionSide: "BOTH", quantity: 1, entryPrice: 100,
            source: "percentage", atr: null, takeProfitPrice: 101, stopLossPrice: 99,
            takeProfitPct: 1, stopLossPct: 1, useAtrBasedTpSl: false, atrTpMultiplier: 4.5, atrSlMultiplier: 1.9,
            pricePrecision: 1, triggerPriceType: "MARK_PRICE", tpClientAlgoId: `rxt${actionId.slice(-27)}tp`,
            slClientAlgoId: `rxt${actionId.slice(-27)}sl`, tpSide: "SELL", slSide: "SELL",
          });
          return { ok: false, execution: { symbol: "BTCUSDT", direction: "LONG", clientOrderId: "rxtentry-multi-process-001", status: "FILLED", quantity: 1, averagePrice: 100, protection: "unverified" } };
        },
      });
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const results = ["one", "two"].map((worker) => path.join(root, `${worker}.result`));
      const children = ["one", "two"].map((worker, index) => spawn(process.execPath, [vitestBin, "run", "tests/arenaLiveProtectionRecoveryMultiInstance.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "claims the same durable intent"], {
        cwd: process.cwd(), stdio: "ignore",
        env: {
          ...process.env,
          NODE_ENV: "test", VITEST: "true", REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_PROTECTION_RECOVERY_CHILD: "1", REXTORA_PROTECTION_RECOVERY_OWNER: ownerUserId,
          REXTORA_PROTECTION_RECOVERY_SESSION: session.id, REXTORA_PROTECTION_RECOVERY_BINDING: accountBindingHash,
          REXTORA_PROTECTION_RECOVERY_RESULT: results[index]!,
        },
      }));
      try {
        const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
          const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("protection recovery child timed out")); }, 20_000);
          child.once("error", (error) => { clearTimeout(timeout); reject(error); });
          child.once("exit", (code) => { clearTimeout(timeout); resolve(code ?? -1); });
        })));
        expect(exits).toEqual([0, 0]);
        const outcomes = results.map((file) => fs.readFileSync(file, "utf8")).sort();
        expect(outcomes).toEqual(["busy", "claimed"]);
      } finally {
        for (const child of children) if (child.exitCode == null) child.kill("SIGKILL");
        if (previousRoot === undefined) delete process.env.REXTORA_DATA_DIR;
        else process.env.REXTORA_DATA_DIR = previousRoot;
        fs.rmSync(root, { recursive: true, force: true });
      }
    }, 30_000);
  });
}
