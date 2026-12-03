import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import {
  createSessionOnDisk,
  listOwnedAgentSessions,
  loadSessionRecord,
  resolveOwnedAgentSessionId,
  saveSessionRecord,
} from "../src/lib/rextora/agent/v2/session/sessionPersistence";
import type { PersistedConversationTurn } from "../src/lib/rextora/agent/v2/session/sessionTypes";

const childMode = process.env.REXTORA_AGENT_SESSION_CRASH_CHILD === "1";

if (childMode) {
  test("child exits after transcript replacement before workspace and metadata commit", () => {
    const root = process.env.REXTORA_AGENT_SESSIONS_DIR;
    const sessionId = process.env.REXTORA_AGENT_SESSION_CRASH_ID;
    const crashAfterFile = process.env.REXTORA_AGENT_SESSION_CRASH_AFTER_FILE;
    if (!root || !sessionId || !["turns.jsonl", "workspace.json"].includes(crashAfterFile ?? "")) {
      throw new Error("Agent session crash fixture is incomplete.");
    }

    const current = loadSessionRecord(sessionId);
    if (!current) throw new Error("Agent session crash fixture is missing its prior record.");
    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      const target = String(newPath);
      if (path.basename(target) === crashAfterFile) {
        originalRename(oldPath, newPath);
        process.reallyExit(86);
      }
      return originalRename(oldPath, newPath);
    });

    const changedTurn: PersistedConversationTurn = {
      id: "turn-after-interruption",
      query: "새 대화 내용은 이전 작업공간과 짝지어지면 안 됩니다.",
      response: null,
      error: null,
      timestamp: new Date().toISOString(),
    };
    saveSessionRecord({
      ...current,
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
      conversationTurns: [changedTurn],
      workspace: { currentPage: "/new-workspace" },
    });
    renameSpy.mockRestore();
  });
} else {
  test.each(["turns.jsonl", "workspace.json"])(
    "fails closed rather than returning a mixed Agent session after process loss at %s",
    (crashAfterFile) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-session-crash-consistency-"));
    const ownerUserId = "agent-session-crash-owner";
    const sessionId = resolveOwnedAgentSessionId("agent_crashconsistency01", ownerUserId);
    const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
    const previousRoot = process.env.REXTORA_AGENT_SESSIONS_DIR;

    try {
      process.env.REXTORA_AGENT_SESSIONS_DIR = root;
      const initial = createSessionOnDisk(sessionId);
      const originalTurn: PersistedConversationTurn = {
        id: "turn-before-interruption",
        query: "원래 대화 기록",
        response: null,
        error: null,
        timestamp: new Date().toISOString(),
      };
      saveSessionRecord({
        ...initial,
        updatedAt: new Date(Date.now() + 5_000).toISOString(),
        conversationTurns: [originalTurn],
        workspace: { currentPage: "/old-workspace" },
      });

      const child = spawnSync(process.execPath, [
        vitestBin,
        "run",
        "tests/agentSessionProcessLossConsistency.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child exits after transcript replacement before workspace and metadata commit",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_AGENT_SESSION_CRASH_CHILD: "1",
          REXTORA_AGENT_SESSION_CRASH_ID: sessionId,
          REXTORA_AGENT_SESSION_CRASH_AFTER_FILE: crashAfterFile,
          REXTORA_AGENT_SESSIONS_DIR: root,
        },
      });

      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

      expect(() => loadSessionRecord(sessionId)).toThrow("AGENT_SESSION_INCONSISTENT_SNAPSHOT");
      expect(() => listOwnedAgentSessions(ownerUserId)).toThrow("AGENT_SESSION_INCONSISTENT_SNAPSHOT");
      const turnsPath = path.join(root, sessionId, "turns.jsonl");
      expect(fs.readFileSync(turnsPath, "utf8")).toContain("turn-after-interruption");
      const workspacePath = path.join(root, sessionId, "workspace.json");
      expect(JSON.parse(fs.readFileSync(workspacePath, "utf8"))).toMatchObject({
        currentPage: crashAfterFile === "workspace.json" ? "/new-workspace" : "/old-workspace",
      });
    } finally {
      if (previousRoot === undefined) delete process.env.REXTORA_AGENT_SESSIONS_DIR;
      else process.env.REXTORA_AGENT_SESSIONS_DIR = previousRoot;
      fs.rmSync(root, { recursive: true, force: true });
    }
    },
  );
}
