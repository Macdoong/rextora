import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createSessionOnDisk,
  listOwnedAgentSessions,
  loadSessionRecord,
  resolveOwnedAgentSessionId,
  saveSessionRecord,
  sessionExists,
} from "../src/lib/rextora/agent/v2/session/sessionPersistence";
import {
  getAgentSession,
  ensureAgentSession,
  patchAgentSession,
  persistAgentSessionPendingPlan,
  resetAgentSession,
} from "../src/lib/rextora/agent/v2/session/sessionStore";
import type { PersistedConversationTurn } from "../src/lib/rextora/agent/v2/session/sessionTypes";

describe("AgentSessionPersistence", () => {
  const childMode = process.env.REXTORA_AGENT_SESSION_CHILD === "1";
  const roots: string[] = [];
  let tmpDir: string;

  beforeEach(() => {
    if (childMode) {
      const configuredRoot = process.env.REXTORA_AGENT_SESSIONS_DIR;
      if (!configuredRoot) throw new Error("Agent session worker root is missing.");
      tmpDir = configuredRoot;
      return;
    }
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-session-"));
    roots.push(tmpDir);
    process.env.REXTORA_AGENT_SESSIONS_DIR = tmpDir;
  });

  afterEach(() => {
    if (childMode) return;
    delete process.env.REXTORA_AGENT_SESSIONS_DIR;
    while (roots.length) {
      const root = roots.pop();
      if (root) fs.rmSync(root, { recursive: true, force: true });
    }
  });

  if (childMode) {
    it("cross-process child writer", async () => {
      const barrier = process.env.REXTORA_AGENT_SESSION_BARRIER;
      const worker = process.env.REXTORA_AGENT_SESSION_WORKER;
      const sessionId = process.env.REXTORA_AGENT_SESSION_ID;
      if (!barrier || !worker || !sessionId) throw new Error("Agent session worker fixture is incomplete.");
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
      const deadline = Date.now() + 15_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Agent session write barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      const payload = "x".repeat(8 * 1024 * 1024);
      const result = patchAgentSession({
        sessionId,
        updatedAt: new Date(Date.now() + 60_000).toISOString(),
        workspace: {
          currentPage: worker,
          currentBlockers: [worker, payload],
        },
        conversationTurns: [{
          id: `turn-${worker}`,
          query: worker,
          response: null,
          error: null,
          timestamp: new Date().toISOString(),
        }],
      });
      expect(result.applied).toBe(true);
    });
  } else {

  it("creates session directory layout with required files", () => {
    const sessionId = "agent_testlayout01";
    createSessionOnDisk(sessionId);
    const dir = path.join(tmpDir, sessionId);
    expect(fs.existsSync(path.join(dir, "metadata.json"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "workspace.json"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "turns.jsonl"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "events.jsonl"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "plans"))).toBe(true);
  });

  it("persists and reloads conversation turns via jsonl", () => {
    const sessionId = "agent_testturns001";
    const record = createSessionOnDisk(sessionId);
    const turns: PersistedConversationTurn[] = [
      {
        id: "turn-1",
        query: "오늘 무엇을 해야 하지?",
        response: null,
        error: null,
        timestamp: new Date().toISOString(),
      },
      {
        id: "turn-2",
        query: "좋은 전략을 찾아줘.",
        response: null,
        error: null,
        timestamp: new Date().toISOString(),
      },
    ];
    saveSessionRecord({ ...record, conversationTurns: turns, updatedAt: new Date().toISOString() });
    const loaded = loadSessionRecord(sessionId);
    expect(loaded?.conversationTurns).toHaveLength(2);
    expect(loaded?.conversationTurns[0]?.query).toContain("오늘");
  });

  it("persists bounded untested research hypotheses with the owning conversation turn", () => {
    const sessionId = "agent_testhypothesis01";
    const record = createSessionOnDisk(sessionId);
    const response = {
      intentType: "research_analysis",
      researchHypotheses: [{
        titleKo: "검증 전 가설",
        hypothesisKo: "저장된 대화에 함께 보존됩니다.",
        rationaleKo: "사전 가정입니다.",
        testablePredictionKo: "결과를 기록합니다.",
        falsificationCriteriaKo: "기준 미달이면 기각합니다.",
        assumptionsKo: [],
        status: "untested",
      }],
    } as unknown as PersistedConversationTurn["response"];
    saveSessionRecord({
      ...record,
      conversationTurns: [{
        id: "turn-hypothesis",
        query: "연구 가설을 세워줘",
        response,
        error: null,
        timestamp: new Date().toISOString(),
      }],
      updatedAt: new Date().toISOString(),
    });

    expect(loadSessionRecord(sessionId)?.conversationTurns[0]?.response?.researchHypotheses).toEqual(
      response?.researchHypotheses,
    );
  });

  it("patchAgentSession stores pending plan under plans/", () => {
    const sessionId = "agent_testplan001";
    createSessionOnDisk(sessionId);
    const result = patchAgentSession({
      sessionId,
      // Client clock must be strictly newer than server create timestamp.
      updatedAt: new Date(Date.now() + 5_000).toISOString(),
      pendingPlan: {
        kind: "search_plan",
        titleKo: "탐색 계획",
        summaryKo: "테스트",
        fields: [],
        estimatedScopeKo: "BTCUSDT",
        executionStarted: false,
        requiresApproval: true,
        validationOk: true,
        validationIssues: [],
        proposedAction: {
          actionId: "act-1",
          actionType: "prepare_search_plan",
          summary: "plan",
          reason: "test",
          targetRoute: "/strategy-search",
          strategyId: null,
          jobId: null,
          runId: null,
          symbol: "BTCUSDT",
          timeframe: "15m",
          parameters: {},
          requiresApproval: true,
          riskLevel: "medium",
          blockedReason: null,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60000).toISOString(),
        },
        reviewRoute: "/strategy-search",
        openRoute: "/strategy-search",
      },
    });
    expect(result.applied).toBe(true);
    expect(sessionExists(sessionId)).toBe(true);
    const loaded = getAgentSession(sessionId);
    expect(loaded?.pendingPlan?.kind).toBe("search_plan");
  });

  it("persists a server-created pending plan before the next turn reads the session", () => {
    const sessionId = "agent_serverplan01";
    createSessionOnDisk(sessionId);
    const plan = {
      kind: "search_plan" as const,
      titleKo: "탐색 계획",
      summaryKo: "BTCUSDT 15분봉",
      fields: [],
      estimatedScopeKo: "BTCUSDT 15m",
      executionStarted: false,
      requiresApproval: true,
      validationOk: true,
      validationIssues: [],
      proposedAction: {
        actionId: "act-server-plan-1",
        actionType: "prepare_search_plan" as const,
        summary: "탐색 계획 검토",
        reason: "사용자 승인 대기",
        targetRoute: "/strategy-search",
        strategyId: null,
        jobId: null,
        runId: null,
        symbol: "BTCUSDT",
        timeframe: "15m",
        parameters: {},
        requiresApproval: true,
        riskLevel: "medium" as const,
        blockedReason: null,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      reviewRoute: "/strategy-search",
      openRoute: "/strategy-search",
    };

    persistAgentSessionPendingPlan(sessionId, plan);

    const reloaded = getAgentSession(sessionId);
    expect(reloaded?.pendingPlan).toEqual(plan);
    expect(reloaded?.pendingApproval?.actionId).toBe("act-server-plan-1");
    expect(reloaded?.entityMemory?.pendingPlan).toEqual(plan);
    expect(reloaded?.entityMemory?.pendingProposedAction?.actionId).toBe("act-server-plan-1");
  });

  it("keeps session metadata, workspace, and conversation turn from one concurrent cross-process patch", async () => {
    const sessionId = "agent_crossprocess01";
    createSessionOnDisk(sessionId);
    const barrier = path.join(tmpDir, "write-barrier");
    fs.mkdirSync(barrier, { recursive: true });
    const workerCount = 8;
    const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
    const children = Array.from({ length: workerCount }, (_, workerIndex) => {
      const worker = `writer-${workerIndex}`;
      return spawn(
        process.execPath,
        [vitestBin, "run", "tests/AgentSessionPersistence.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "cross-process child writer"],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            NODE_ENV: "test",
            VITEST: "true",
            REXTORA_AGENT_SESSIONS_DIR: tmpDir,
            REXTORA_AGENT_SESSION_CHILD: "1",
            REXTORA_AGENT_SESSION_BARRIER: barrier,
            REXTORA_AGENT_SESSION_ID: sessionId,
            REXTORA_AGENT_SESSION_WORKER: worker,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
    });
    const output: string[] = [];
    for (const child of children) {
      child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
      child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
    }
    const readyDeadline = Date.now() + 30_000;
    while (fs.readdirSync(barrier).filter((name) => name.endsWith(".ready")).length < workerCount) {
      if (Date.now() >= readyDeadline) {
        for (const child of children) child.kill();
        throw new Error(`Agent session writers did not reach the barrier. ${output.join("")}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
    const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolve(code ?? -1));
    })));
    expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));

    const loaded = loadSessionRecord(sessionId);
    const finalWriter = loaded?.conversationTurns.at(-1)?.query;
    expect(finalWriter).toMatch(/^writer-\d$/);
    expect(loaded?.workspace.currentPage).toBe(finalWriter);
    expect(loaded?.workspace.currentBlockers[0]).toBe(finalWriter);
    expect(loaded?.workspace.currentBlockers[1]).toHaveLength(8 * 1024 * 1024);
    expect(fs.existsSync(path.join(tmpDir, `${sessionId}.write-lock`))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, `${sessionId}.write-lock.recovery`))).toBe(false);
  }, 60_000);

  it("recovers a session write lock left by a dead process", () => {
    const sessionId = "agent_stalesession01";
    const lockPath = path.join(tmpDir, `${sessionId}.write-lock`);
    fs.mkdirSync(lockPath, { recursive: true });
    fs.writeFileSync(
      path.join(lockPath, "owner.json"),
      JSON.stringify({ pid: 2_147_483_647, token: "stale-session-owner" }),
      "utf8",
    );

    const result = patchAgentSession({
      sessionId,
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
      conversationTurns: [{
        id: "turn-after-stale-lock",
        query: "recovered",
        response: null,
        error: null,
        timestamp: new Date().toISOString(),
      }],
    });

    expect(result.applied).toBe(true);
    expect(loadSessionRecord(sessionId)?.conversationTurns[0]?.query).toBe("recovered");
    expect(fs.existsSync(lockPath)).toBe(false);
    expect(fs.existsSync(`${lockPath}.recovery`)).toBe(false);
  });

  it("does not replace an existing session whose metadata is malformed", () => {
    const sessionId = "agent_corruptmeta01";
    const dir = path.join(tmpDir, sessionId);
    fs.mkdirSync(path.join(dir, "plans"), { recursive: true });
    const metadataPath = path.join(dir, "metadata.json");
    const original = "{truncated-session-metadata";
    fs.writeFileSync(metadataPath, original, "utf8");

    expect(() => ensureAgentSession(sessionId)).toThrow();
    expect(fs.readFileSync(metadataPath, "utf8")).toBe(original);
  });

  it("does not bootstrap over session data when metadata is missing", () => {
    const sessionId = "agent_partialmeta01";
    const dir = path.join(tmpDir, sessionId);
    fs.mkdirSync(path.join(dir, "plans"), { recursive: true });
    const turnsPath = path.join(dir, "turns.jsonl");
    const original = `${JSON.stringify({
      id: "turn-existing",
      query: "preserve this conversation",
      response: null,
      error: null,
      timestamp: new Date().toISOString(),
    })}\n`;
    fs.writeFileSync(turnsPath, original, "utf8");

    expect(() => ensureAgentSession(sessionId)).toThrow();
    expect(fs.readFileSync(turnsPath, "utf8")).toBe(original);
    expect(fs.existsSync(path.join(dir, "metadata.json"))).toBe(false);
  });

  it("does not silently omit an owner conversation with corrupt metadata", () => {
    const ownerUserId = "owner-with-corrupt-session";
    const sessionId = resolveOwnedAgentSessionId("agent_corruptlist01", ownerUserId);
    const dir = path.join(tmpDir, sessionId);
    fs.mkdirSync(path.join(dir, "plans"), { recursive: true });
    fs.writeFileSync(path.join(dir, "metadata.json"), "{truncated-list-metadata", "utf8");

    expect(() => listOwnedAgentSessions(ownerUserId)).toThrow(
      "AGENT_SESSION_CORRUPT_METADATA",
    );
  });

  it("returns an empty list only when the session root does not exist and surfaces storage errors", () => {
    const ownerUserId = "owner-with-unavailable-session-storage";
    process.env.REXTORA_AGENT_SESSIONS_DIR = path.join(tmpDir, "missing-session-root");
    expect(listOwnedAgentSessions(ownerUserId)).toEqual([]);

    const notDirectory = path.join(tmpDir, "session-root-is-a-file");
    fs.writeFileSync(notDirectory, "not a directory", "utf8");
    process.env.REXTORA_AGENT_SESSIONS_DIR = notDirectory;
    expect(() => listOwnedAgentSessions(ownerUserId)).toThrow();
  });

  it("does not overwrite a malformed persisted turn when applying a patch", () => {
    const sessionId = "agent_corruptturn01";
    createSessionOnDisk(sessionId);
    const turnsPath = path.join(tmpDir, sessionId, "turns.jsonl");
    const original = "{truncated-turn\n";
    fs.writeFileSync(turnsPath, original, "utf8");

    expect(() => patchAgentSession({
      sessionId,
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
      conversationTurns: [{
        id: "turn-new",
        query: "new message",
        response: null,
        error: null,
        timestamp: new Date().toISOString(),
      }],
    })).toThrow();
    expect(fs.readFileSync(turnsPath, "utf8")).toBe(original);
  });

  it("does not overwrite a malformed workspace snapshot when applying a patch", () => {
    const sessionId = "agent_corruptwork01";
    createSessionOnDisk(sessionId);
    const workspacePath = path.join(tmpDir, sessionId, "workspace.json");
    const original = "{truncated-workspace";
    fs.writeFileSync(workspacePath, original, "utf8");

    expect(() => patchAgentSession({
      sessionId,
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
      workspace: { currentPage: "/ai-desk" },
    })).toThrow();
    expect(fs.readFileSync(workspacePath, "utf8")).toBe(original);
  });
  }
});
