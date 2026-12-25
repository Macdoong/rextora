import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { executeTool } from "../src/lib/rextora/agent/v2/tools/toolExecutor";
import { recoverStrategyRename } from "../src/lib/rextora/agent/v2/tools/execHandlers";
import { createStrategy, getStrategyById } from "../src/lib/rextora/strategy/strategyStore";

const childMode = process.env.REXTORA_AGENT_RENAME_RECOVERY_CHILD === "1";

function renameInput() {
  return {
    strategyId: process.env.REXTORA_AGENT_RENAME_RECOVERY_STRATEGY_ID ?? "",
    name: "Recovery target name",
    idempotencyKey: "rename-after-store-commit",
  };
}

function toolContext() {
  return {
    sessionId: "agent_rename_recovery_owner_session",
    userId: "rename-recovery-owner",
    userRole: "operator" as const,
    approved: true,
    approvalId: "approval_rename_after_store_commit",
  };
}

if (childMode) {
  test("child crashes after strategy index commit but before tool receipt completion", async () => {
    const strategyRoot = process.env.REXTORA_STRATEGIES_DIR;
    if (!strategyRoot || !renameInput().strategyId) {
      throw new Error("Strategy rename recovery child fixture is incomplete.");
    }
    const canonicalStrategyRoot = fs.realpathSync(strategyRoot);
    const indexPath = path.resolve(canonicalStrategyRoot, "index.json");
    const strategyPath = path.resolve(canonicalStrategyRoot, `${renameInput().strategyId}.json`);
    const originalRename = fs.renameSync.bind(fs);
    vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      const result = originalRename(oldPath, newPath);
      const resolvedTarget = path.resolve(String(newPath));
      const canonicalTarget = fs.existsSync(resolvedTarget) ? fs.realpathSync(resolvedTarget) : resolvedTarget;
      if (resolvedTarget === indexPath || canonicalTarget === indexPath) {
        const persisted = JSON.parse(fs.readFileSync(strategyPath, "utf8")) as { name?: string };
        if (persisted.name === "Recovery target name") process.reallyExit(86);
      }
      return result;
    });
    await executeTool({ toolId: "strategy.rename", input: renameInput(), context: toolContext() });
    throw new Error("Expected process loss after strategy index commit.");
  });
} else {
  test("same approved rename recovers after strategy and index commit before tool receipt", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-rename-recovery-")));
    const strategyRoot = path.join(root, "strategies");
    const input = {
      strategyId: "",
      name: "Recovery target name",
      idempotencyKey: "rename-after-store-commit",
    };
    const savedEnv = Object.fromEntries([
      "REXTORA_DATA_DIR",
      "REXTORA_STRATEGIES_DIR",
      "REXTORA_AGENT_TOOL_AUDIT_DIR",
      "REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR",
      "REXTORA_AGENT_EVENTS_DIR",
      "REXTORA_AGENT_TASKS_DIR",
    ].map((key) => [key, process.env[key]]));

    try {
      process.env.REXTORA_DATA_DIR = root;
      process.env.REXTORA_STRATEGIES_DIR = strategyRoot;
      process.env.REXTORA_AGENT_TOOL_AUDIT_DIR = path.join(root, "tool-audit");
      process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR = path.join(root, "tool-idempotency");
      process.env.REXTORA_AGENT_EVENTS_DIR = path.join(root, "agent-events");
      process.env.REXTORA_AGENT_TASKS_DIR = path.join(root, "agent-tasks");
      const strategy = createStrategy({
        name: "Before rename",
        ownerUserId: "rename-recovery-owner",
        strategyType: "safe_params",
      });
      input.strategyId = strategy.id;
      const paramsHash = strategy.paramsHash;
      const strategyHash = strategy.strategyHash;

      const child = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/agentStrategyRenameProcessRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child crashes after strategy index commit but before tool receipt completion",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_DATA_DIR: root,
          REXTORA_STRATEGIES_DIR: strategyRoot,
          REXTORA_AGENT_RENAME_RECOVERY_CHILD: "1",
          REXTORA_AGENT_RENAME_RECOVERY_STRATEGY_ID: strategy.id,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

      const afterCrash = getStrategyById(strategy.id);
      expect(afterCrash).toMatchObject({
        id: strategy.id,
        ownerUserId: "rename-recovery-owner",
        name: "Recovery target name",
        paramsHash,
        strategyHash,
      });
      const durableRenameAudit = afterCrash?.renameAudit?.filter((entry) =>
        entry.field === "name" && entry.to === "Recovery target name",
      );
      expect(durableRenameAudit).toHaveLength(1);
      expect(durableRenameAudit?.[0]?.operationFingerprint).toMatch(/^[a-f0-9]{64}$/);
      const persistedJson = fs.readFileSync(path.join(strategyRoot, `${strategy.id}.json`), "utf8");
      expect(persistedJson).not.toContain(input.idempotencyKey);
      await expect(recoverStrategyRename({ ...input, idempotencyKey: "different-request" }, toolContext()))
        .resolves.toBeNull();

      const recovered = await executeTool({
        toolId: "strategy.rename",
        input,
        context: toolContext(),
      });
      expect(recovered).toMatchObject({
        ok: true,
        data: {
          strategyId: strategy.id,
          name: "Recovery target name",
          paramsHash,
          status: "renamed",
        },
      });
      expect(getStrategyById(strategy.id)?.renameAudit?.filter((entry) =>
        entry.field === "name" && entry.operationFingerprint === durableRenameAudit?.[0]?.operationFingerprint,
      )).toHaveLength(1);
    } finally {
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 45_000);
}
