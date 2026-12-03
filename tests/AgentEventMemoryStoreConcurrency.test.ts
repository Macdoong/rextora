import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendAgentEvent } from "../src/lib/rextora/agent/v2/events/eventStore";
import { appendVerifiedMemory } from "../src/lib/rextora/agent/v2/memory/memoryStore";

const childMode = process.env.REXTORA_AGENT_EVIDENCE_CHILD === "1";
const roots: string[] = [];

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("cross-process Agent event and memory deduplication", () => {
  if (childMode) {
    it("child appender", async () => {
      const sessionId = process.env.REXTORA_AGENT_EVIDENCE_SESSION;
      const barrier = process.env.REXTORA_AGENT_EVIDENCE_BARRIER;
      const worker = process.env.REXTORA_AGENT_EVIDENCE_WORKER;
      if (!sessionId || !barrier || !worker) throw new Error("Agent evidence worker fixture is incomplete.");
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
      const deadline = Date.now() + 15_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Agent evidence barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      appendAgentEvent({
        eventId: "event-shared-id",
        type: "search.progress",
        sessionId,
        entityId: "search-shared",
        taskId: "task-shared",
        at: new Date().toISOString(),
        source: "engine_store",
        payload: { phase: "evaluation" },
      });
      appendVerifiedMemory({
        memoryId: "memory-shared-id",
        sessionId,
        kind: "verified_lesson",
        statementKo: "검증된 동일한 연구 교훈",
        evidenceRefs: [{ type: "event", id: "event-shared-id" }],
        verifiedAt: new Date().toISOString(),
        sourceEventId: "event-shared-id",
        metadata: {},
      });
    });
  } else {
    it("persists one copy of an idempotent event and memory record across concurrent processes", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-evidence-concurrency-"));
      roots.push(root);
      const eventsRoot = path.join(root, "events");
      const memoryRoot = path.join(root, "memory");
      const sessionsRoot = path.join(root, "sessions");
      const barrier = path.join(root, "barrier");
      for (const directory of [eventsRoot, memoryRoot, sessionsRoot, barrier]) {
        fs.mkdirSync(directory, { recursive: true });
      }
      const sessionId = "agent_evidencerace01";
      const workerCount = 8;
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = Array.from({ length: workerCount }, (_, workerIndex) => {
        const worker = `worker-${workerIndex}`;
        return spawn(
          process.execPath,
          [vitestBin, "run", "tests/AgentEventMemoryStoreConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child appender"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_AGENT_EVENTS_DIR: eventsRoot,
              REXTORA_AGENT_MEMORY_DIR: memoryRoot,
              REXTORA_AGENT_SESSIONS_DIR: sessionsRoot,
              REXTORA_AGENT_EVIDENCE_CHILD: "1",
              REXTORA_AGENT_EVIDENCE_SESSION: sessionId,
              REXTORA_AGENT_EVIDENCE_BARRIER: barrier,
              REXTORA_AGENT_EVIDENCE_WORKER: worker,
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
          throw new Error(`Agent evidence workers did not reach the barrier. ${output.join("")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
      const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      })));
      expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));
      const events = fs.readFileSync(path.join(eventsRoot, `${sessionId}.jsonl`), "utf8")
        .trim().split("\n").map((line) => JSON.parse(line) as { eventId: string });
      const memories = fs.readFileSync(path.join(memoryRoot, `${sessionId}.jsonl`), "utf8")
        .trim().split("\n").map((line) => JSON.parse(line) as { memoryId: string });
      expect(events.filter((event) => event.eventId === "event-shared-id")).toHaveLength(1);
      expect(memories.filter((record) => record.memoryId === "memory-shared-id")).toHaveLength(1);
      expect(fs.existsSync(path.join(eventsRoot, `${sessionId}.write-lock`))).toBe(false);
      expect(fs.existsSync(path.join(memoryRoot, `${sessionId}.write-lock`))).toBe(false);
    }, 60_000);
  }
});
