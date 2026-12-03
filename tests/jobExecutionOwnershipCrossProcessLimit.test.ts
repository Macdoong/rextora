import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  acquireJobExecutionOwnership,
  JobExecutionOwnershipError,
} from "../src/lib/rextora/strategySearch/jobExecutionOwnership";

const CHILD_MODE = process.env.REXTORA_EXEC_OWNER_CAPACITY_CHILD === "1";

if (CHILD_MODE) {
  describe("Search execution capacity child", () => {
    it("worker acquires or rejects under the shared cross-process capacity lock", () => {
      const root = process.env.REXTORA_STRATEGY_SEARCH_DIR;
      const jobId = process.env.REXTORA_EXEC_OWNER_CAPACITY_JOB_ID;
      const resultPath = process.env.REXTORA_EXEC_OWNER_CAPACITY_RESULT;
      if (!root || !jobId || !resultPath) throw new Error("Missing isolated worker inputs.");

      let acquired = false;
      try {
        acquireJobExecutionOwnership(jobId, `capacity_worker_${process.pid}`, { rootDir: root });
        acquired = true;
      } catch (error) {
        if (!(error instanceof JobExecutionOwnershipError) || error.code !== "CAPACITY_REACHED") {
          throw error;
        }
      }
      fs.writeFileSync(resultPath, JSON.stringify({ jobId, acquired }));
    });
  });
} else {
  describe("cross-process Search execution capacity", () => {
    it("admits at most one concurrent worker at a global limit of one", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-execution-capacity-processes-"));
      const resultsDir = path.join(root, "results");
      fs.mkdirSync(resultsDir, { recursive: true });
      const jobs = [
        "search_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        "search_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      ];

      try {
        const children = jobs.map((jobId, index) => spawn(
          process.execPath,
          [
            path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
            "run",
            "tests/jobExecutionOwnershipCrossProcessLimit.test.ts",
            "--maxWorkers=1",
            "--no-file-parallelism",
            "-t",
            "worker acquires or rejects",
          ],
          {
            cwd: process.cwd(),
            env: {
              PATH: process.env.PATH ?? "",
              NODE_ENV: "test",
              REXTORA_DATA_DIR: path.join(root, `data-${index}`),
              REXTORA_STRATEGY_SEARCH_DIR: root,
              REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY: "1",
              REXTORA_EXEC_OWNER_CAPACITY_CHILD: "1",
              REXTORA_EXEC_OWNER_CAPACITY_JOB_ID: jobId,
              REXTORA_EXEC_OWNER_CAPACITY_RESULT: path.join(resultsDir, `${index}.json`),
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        ));

        const output: string[] = [];
        for (const child of children) {
          child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
          child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        }
        const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", (code) => resolve(code ?? -1));
        })));
        expect(exits, output.join("")).toEqual([0, 0]);

        const outcomes = fs.readdirSync(resultsDir).map((name) => JSON.parse(
          fs.readFileSync(path.join(resultsDir, name), "utf8"),
        ) as { jobId: string; acquired: boolean });
        expect(outcomes).toHaveLength(2);
        expect(outcomes.filter((item) => item.acquired)).toHaveLength(1);
        expect(outcomes.filter((item) => !item.acquired)).toHaveLength(1);
        expect(outcomes.map((item) => item.jobId).sort()).toEqual([...jobs].sort());
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    }, 60_000);
  });
}
