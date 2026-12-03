import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendAgentResearchReportTurn } from "../src/lib/rextora/agent/v2/session/sessionStore";
import { createSessionOnDisk, loadSessionRecord } from "../src/lib/rextora/agent/v2/session/sessionPersistence";
import type { PersistedConversationTurn } from "../src/lib/rextora/agent/v2/session/sessionTypes";

const childMode = process.env.REXTORA_REPORT_TURN_CONCURRENCY_CHILD === "1";
const roots: string[] = [];

afterEach(() => {
  if (childMode) return;
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

function reportTurn(_worker: string): PersistedConversationTurn {
  const timestamp = new Date().toISOString();
  return {
    id: "research-report-snapshot-same-report",
    query: "중단된 탐색의 부분 증거 보고서",
    response: {
      intentType: "research_analysis",
      conclusionKo: "근거 부족",
      explanationKo: "추가 검증이 필요합니다.",
      interpretationKo: "근거 부족",
      interpretationSource: "local",
      facts: [],
      actions: [],
      safetyBlocked: false,
      respondedAt: timestamp,
      scope: { route: "/strategy-search", jobId: "job_concurrent_report" },
      researchReport: {} as never,
    } as never,
    error: null,
    timestamp,
  };
}

describe("cross-process research report turn idempotency", () => {
  if (childMode) {
    it("child report appender", async () => {
      const sessionId = process.env.REXTORA_REPORT_TURN_SESSION;
      const barrier = process.env.REXTORA_REPORT_TURN_BARRIER;
      const worker = process.env.REXTORA_REPORT_TURN_WORKER;
      const resultRoot = process.env.REXTORA_REPORT_TURN_RESULT_ROOT;
      if (!sessionId || !barrier || !worker || !resultRoot) {
        throw new Error("Research report appender fixture is incomplete.");
      }
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
      const deadline = Date.now() + 20_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Research report append barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 3));
      }
      const result = appendAgentResearchReportTurn(
        sessionId,
        "job_concurrent_report",
        reportTurn(worker),
      );
      fs.writeFileSync(
        path.join(resultRoot, `${worker}.json`),
        JSON.stringify({ appended: result.appended }),
        "utf8",
      );
    });
  } else {
    it("stores exactly one report when independent processes append the same Search concurrently", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-report-turn-race-"));
      roots.push(root);
      const sessionsRoot = path.join(root, "sessions");
      const barrier = path.join(root, "barrier");
      const resultRoot = path.join(root, "results");
      for (const directory of [sessionsRoot, barrier, resultRoot]) {
        fs.mkdirSync(directory, { recursive: true });
      }

      const sessionId = "agent_reportrace001";
      const previousSessionsRoot = process.env.REXTORA_AGENT_SESSIONS_DIR;
      process.env.REXTORA_AGENT_SESSIONS_DIR = sessionsRoot;
      try {
        createSessionOnDisk(sessionId);
      } finally {
        if (previousSessionsRoot === undefined) delete process.env.REXTORA_AGENT_SESSIONS_DIR;
        else process.env.REXTORA_AGENT_SESSIONS_DIR = previousSessionsRoot;
      }

      const workerCount = 8;
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = Array.from({ length: workerCount }, (_, index) => {
        const worker = `worker-${index}`;
        return spawn(
          process.execPath,
          [vitestBin, "run", "tests/AgentResearchReportTurnConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child report appender"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_AGENT_SESSIONS_DIR: sessionsRoot,
              REXTORA_REPORT_TURN_CONCURRENCY_CHILD: "1",
              REXTORA_REPORT_TURN_SESSION: sessionId,
              REXTORA_REPORT_TURN_BARRIER: barrier,
              REXTORA_REPORT_TURN_RESULT_ROOT: resultRoot,
              REXTORA_REPORT_TURN_WORKER: worker,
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
          throw new Error(`Research report writers did not reach the barrier. ${output.join("")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
      const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      })));
      expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));

      const appendResults = fs.readdirSync(resultRoot).map((file) =>
        JSON.parse(fs.readFileSync(path.join(resultRoot, file), "utf8")) as { appended: boolean },
      );
      expect(appendResults).toHaveLength(workerCount);
      expect(appendResults.filter((result) => result.appended)).toHaveLength(1);
      process.env.REXTORA_AGENT_SESSIONS_DIR = sessionsRoot;
      try {
        expect(loadSessionRecord(sessionId)?.conversationTurns.filter((turn) =>
          turn.response?.scope?.jobId === "job_concurrent_report" && turn.response.researchReport,
        )).toHaveLength(1);
      } finally {
        if (previousSessionsRoot === undefined) delete process.env.REXTORA_AGENT_SESSIONS_DIR;
        else process.env.REXTORA_AGENT_SESSIONS_DIR = previousSessionsRoot;
      }
    }, 60_000);
  }
});
