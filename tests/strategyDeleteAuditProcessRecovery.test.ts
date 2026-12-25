import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { POST as mutateStrategy } from "../app/api/rextora/strategies/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { hashSessionToken, resolveSessionToken } from "../src/lib/rextora/auth/sessionStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { createStrategy, getStrategyById } from "../src/lib/rextora/strategy/strategyStore";
import {
  deleteStrategyWithSafety,
  StrategyDeletionNotFoundError,
  StrategyDeletionRequestConflictError,
} from "../src/lib/rextora/strategySearch/strategyDeletionSafety";

const childMode = process.env.REXTORA_STRATEGY_DELETE_CRASH_CHILD === "1";

function deleteRequest(token: string, strategyId: string, key: string): Request {
  return new Request("http://localhost/api/rextora/strategies", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": key,
      Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
      Origin: "http://localhost",
    },
    body: JSON.stringify({ action: "delete", id: strategyId }),
  });
}

if (childMode) {
  test("child exits after unlink and before deletion completion/audit receipt", async () => {
    const strategyId = process.env.REXTORA_STRATEGY_DELETE_CRASH_TARGET;
    const token = process.env.REXTORA_STRATEGY_DELETE_CRASH_TOKEN;
    const key = process.env.REXTORA_STRATEGY_DELETE_CRASH_KEY;
    const tracePath = process.env.REXTORA_STRATEGY_DELETE_CRASH_TRACE;
    const strategiesRoot = process.env.REXTORA_STRATEGIES_DIR;
    if (!strategyId || !token || !key || !tracePath || !strategiesRoot) {
      throw new Error("Isolated delete-crash inputs are missing.");
    }
    const sessionResolves = Boolean(resolveSessionToken(token));
    const authSessionFile = process.env.REXTORA_DATA_DIR
      ? path.join(process.env.REXTORA_DATA_DIR, "auth-sessions.json")
      : "";
    const sessionFileContainsToken = authSessionFile && fs.existsSync(authSessionFile)
      ? ((JSON.parse(fs.readFileSync(authSessionFile, "utf8")) as { sessions?: Array<{ tokenHash?: string }> })
          .sessions ?? []).some((record) => record.tokenHash === hashSessionToken(token))
      : false;
    const targetPath = path.join(fs.realpathSync(strategiesRoot), `${strategyId}.json`);
    const realUnlink = fs.unlinkSync.bind(fs);
    vi.spyOn(fs, "unlinkSync").mockImplementation((target) => {
      const result = realUnlink(target as never);
      if (String(target) === targetPath) {
        fs.writeFileSync(tracePath, JSON.stringify({ strategyId, targetExists: fs.existsSync(targetPath) }));
        process.reallyExit(86);
      }
      return result;
    });
    const response = await mutateStrategy(deleteRequest(token, strategyId, key));
    const body = await response.text();
    fs.writeFileSync(tracePath, JSON.stringify({
      responseStatus: response.status,
      responseBody: body,
      targetExists: fs.existsSync(targetPath),
      sessionResolves,
      sessionFileContainsToken,
      dataRootSet: Boolean(process.env.REXTORA_DATA_DIR),
    }));
    throw new Error(`Child did not terminate after delete response: ${response.status} ${body}`);
  });
} else {
  const tempRoots: string[] = [];
  let previous: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    previous = {};
    invalidateJsonStoreCache();
    while (tempRoots.length) {
      const root = tempRoots.pop();
      if (root) fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("owner retries after process loss between strategy unlink and audit append", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-delete-audit-process-recovery-"));
    tempRoots.push(root);
    previous = {
      dataRoot: process.env.REXTORA_DATA_DIR,
      strategiesRoot: process.env.REXTORA_STRATEGIES_DIR,
      searchRoot: process.env.REXTORA_STRATEGY_SEARCH_DIR,
    };
    process.env.REXTORA_DATA_DIR = root;
    process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
    process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(root, "strategy-search");
    invalidateJsonStoreCache();

    const owner = await createUser({
      username: "delete_crash_owner",
      displayName: "Delete Crash Owner",
      role: "operator",
      password: "delete-crash-owner-pass-9f3a",
    });
    const token = createSession(owner.userId).token;
    const sessionFile = path.join(root, "auth-sessions.json");
    const storedSessions = JSON.parse(fs.readFileSync(sessionFile, "utf8")) as {
      sessions?: Array<{ tokenHash?: string }>;
    };
    expect(storedSessions.sessions?.some((record) => record.tokenHash === hashSessionToken(token))).toBe(true);
    const strategy = createStrategy({
      ownerUserId: owner.userId,
      name: "Process-loss deletion target",
      strategyType: "safe_params",
    });
    const key = "process-loss-delete-audit-key";
    const tracePath = path.join(root, "delete-crash-trace.json");
    const child = spawnSync(process.execPath, [
      path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
      "run",
      "tests/strategyDeleteAuditProcessRecovery.test.ts",
      "--maxWorkers=1",
      "--no-file-parallelism",
      "-t",
      "child exits after unlink",
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 30_000,
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITEST: "true",
        REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
        REXTORA_STRATEGY_DELETE_CRASH_CHILD: "1",
        REXTORA_STRATEGY_DELETE_CRASH_TARGET: strategy.id,
        REXTORA_STRATEGY_DELETE_CRASH_TOKEN: token,
        REXTORA_STRATEGY_DELETE_CRASH_KEY: key,
        REXTORA_STRATEGY_DELETE_CRASH_TRACE: tracePath,
      },
    });
    const childTrace = fs.existsSync(tracePath) ? fs.readFileSync(tracePath, "utf8") : "missing trace";
    expect(child.status, `${child.stdout}\n${child.stderr}\n${childTrace}`).toBe(1);
    expect(`${child.stdout}\n${child.stderr}\n${childTrace}`).toMatch(/Worker (?:forks|threads) emitted error/);
    expect(JSON.parse(fs.readFileSync(tracePath, "utf8"))).toEqual({
      strategyId: strategy.id,
      targetExists: false,
    });
    expect(getStrategyById(strategy.id)).toBeUndefined();

    const receiptDir = path.join(root, "strategy-search", ".strategy-delete-receipts");
    const receiptFile = fs.readdirSync(receiptDir).find((name) => name.endsWith(".json"));
    expect(receiptFile).toBeTruthy();
    const interruptedReceipt = JSON.parse(fs.readFileSync(path.join(receiptDir, receiptFile!), "utf8")) as {
      state?: string; ownerUserId?: string; strategyId?: string; idempotencyKeyHash?: string;
    };
    expect(interruptedReceipt).toMatchObject({
      state: "intent",
      ownerUserId: owner.userId,
      strategyId: strategy.id,
    });

    const recovered = await mutateStrategy(deleteRequest(token, strategy.id, key));
    expect(recovered.status).toBe(200);
    const repeated = await mutateStrategy(deleteRequest(token, strategy.id, key));
    expect(repeated.status).toBe(200);
    const index = JSON.parse(fs.readFileSync(path.join(process.env.REXTORA_STRATEGIES_DIR!, "index.json"), "utf8")) as {
      strategies?: Array<{ id: string }>;
    };
    expect(index.strategies?.some((row) => row.id === strategy.id)).toBe(false);
    const auditFile = path.join(root, "strategy-search", "deletion-audit.jsonl");
    const events = fs.readFileSync(auditFile, "utf8").trim().split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events.filter((event) => event.action === "delete_strategy" && event.strategyId === strategy.id))
      .toHaveLength(1);
  }, 45_000);

  test("delete receipts reject foreign owners, changed targets, and changed options", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-delete-receipt-scope-"));
    tempRoots.push(root);
    previous = {
      dataRoot: process.env.REXTORA_DATA_DIR,
      strategiesRoot: process.env.REXTORA_STRATEGIES_DIR,
      searchRoot: process.env.REXTORA_STRATEGY_SEARCH_DIR,
    };
    process.env.REXTORA_DATA_DIR = root;
    process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
    process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(root, "strategy-search");
    invalidateJsonStoreCache();

    const target = createStrategy({
      ownerUserId: "delete-receipt-owner",
      name: "Receipt target A",
      strategyType: "safe_params",
    });
    const other = createStrategy({
      ownerUserId: "delete-receipt-owner",
      name: "Receipt target B",
      strategyType: "safe_params",
    });
    const actor = { userId: "delete-receipt-owner", role: "operator" as const };
    const key = "owner-target-options-bound-key";

    expect(deleteStrategyWithSafety(target.id, { actor, idempotencyKey: key }).deleted).toBe(true);
    expect(deleteStrategyWithSafety(target.id, { actor, idempotencyKey: key }).deleted).toBe(true);
    expect(() => deleteStrategyWithSafety(target.id, {
      actor,
      idempotencyKey: key,
      includeRelatedRecords: true,
    })).toThrow(StrategyDeletionRequestConflictError);
    expect(() => deleteStrategyWithSafety(other.id, { actor, idempotencyKey: key }))
      .toThrow(StrategyDeletionRequestConflictError);
    expect(() => deleteStrategyWithSafety(target.id, {
      actor: { userId: "another-user", role: "operator" },
      idempotencyKey: key,
    })).toThrow(StrategyDeletionNotFoundError);

    expect(getStrategyById(target.id)).toBeUndefined();
    expect(getStrategyById(other.id)?.strategyHash).toBe(other.strategyHash);
    const auditFile = path.join(root, "strategy-search", "deletion-audit.jsonl");
    const events = fs.readFileSync(auditFile, "utf8").trim().split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events.filter((event) => event.action === "delete_strategy" && event.strategyId === target.id))
      .toHaveLength(1);
  });
}
