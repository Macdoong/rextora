import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { POST as cancelJob } from "../app/api/rextora/strategy-search/[jobId]/cancel/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { setStrategySearchApiStoreOptionsForTests } from "../src/lib/rextora/strategySearch/jobApiService";
import { createSearchJob, getSearchJob } from "../src/lib/rextora/strategySearch/jobStore";

const childMode = process.env.REXTORA_CANCEL_ROUTE_RECOVERY_CHILD === "1";

if (childMode) {
  test("fresh process reads the authenticated cancel route's persisted terminal state", () => {
    const root = process.env.REXTORA_CANCEL_ROUTE_SEARCH_ROOT;
    const jobId = process.env.REXTORA_CANCEL_ROUTE_JOB_ID;
    const resultPath = process.env.REXTORA_CANCEL_ROUTE_RESULT_PATH;
    if (!root || !jobId || !resultPath) throw new Error("Missing isolated cancel-recovery child inputs.");

    const job = getSearchJob(jobId, { rootDir: root });
    const index = JSON.parse(fs.readFileSync(path.join(root, "index.json"), "utf8")) as {
      jobs?: Array<{ id: string; ownerUserId: string | null; status: string }>;
    };
    fs.writeFileSync(resultPath, JSON.stringify({
      job: job ? {
        id: job.id,
        ownerUserId: job.ownerUserId,
        status: job.status,
        finishedAt: job.finishedAt,
        cancellationAcknowledgedAt: job.cancellationAcknowledgedAt,
        resultsPreserved: job.resultsPreserved,
      } : null,
      indexRow: index.jobs?.find((row) => row.id === jobId) ?? null,
    }));
  });
} else {
  test("owner cancel route persists terminal job and index state across a fresh process", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-cancel-route-recovery-"));
    const searchRoot = path.join(root, "strategy-search");
    const resultPath = path.join(root, "fresh-process-state.json");
    const previous = {
      data: process.env.REXTORA_DATA_DIR,
      search: process.env.REXTORA_STRATEGY_SEARCH_DIR,
    };

    try {
      process.env.REXTORA_DATA_DIR = root;
      process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
      invalidateJsonStoreCache();
      setStrategySearchApiStoreOptionsForTests({ rootDir: searchRoot });

      const user = await createUser({
        username: `cancel_route_${process.pid}_${Date.now()}`,
        displayName: "Cancel route recovery owner",
        role: "operator",
        password: "cancel-route-recovery-test-pass",
      });
      const session = createSession(user.userId);
      const job = createSearchJob({
        searchVersion: "1",
        strategyTemplateId: "cancel_route_recovery",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        dataVersion: "isolated-cancel-test",
        seed: 7,
        generatorType: "random",
        maxIterations: 1,
        parameterRanges: [{ key: "ema_fast", min: 10, max: 10, step: 1, valueType: "integer" }],
        evaluationWindows: [{ id: "full", label: "full", fromOpenTime: 0, toOpenTime: 1, requiredForPass: true }],
        passCriteria: {},
        costStress: { enabled: false, multipliers: [] },
        jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
      }, { rootDir: searchRoot, ownerUserId: user.userId });

      const response = await cancelJob(
        new Request(`http://localhost/api/rextora/strategy-search/${job.id}/cancel`, {
          method: "POST",
          headers: {
            Cookie: `${AUTH_SESSION_COOKIE}=${session.token}`,
            Origin: "http://localhost",
          },
        }),
        { params: Promise.resolve({ jobId: job.id }) },
      );
      expect(response.status).toBe(200);
      expect(getSearchJob(job.id, { rootDir: searchRoot })).toMatchObject({
        id: job.id,
        ownerUserId: user.userId,
        status: "cancelled",
        resultsPreserved: true,
      });
      expect(getSearchJob(job.id, { rootDir: searchRoot })?.cancellationAcknowledgedAt).toBeTruthy();

      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const child = spawnSync(process.execPath, [
        vitestBin,
        "run",
        "tests/strategySearchCancelRouteRecovery.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "fresh process reads the authenticated cancel route's persisted terminal state",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_CANCEL_ROUTE_RECOVERY_CHILD: "1",
          REXTORA_CANCEL_ROUTE_SEARCH_ROOT: searchRoot,
          REXTORA_CANCEL_ROUTE_JOB_ID: job.id,
          REXTORA_CANCEL_ROUTE_RESULT_PATH: resultPath,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);
      const fresh = JSON.parse(fs.readFileSync(resultPath, "utf8")) as {
        job: {
          id: string;
          ownerUserId: string;
          status: string;
          finishedAt: string | null;
          cancellationAcknowledgedAt: string | null;
          resultsPreserved: boolean;
        } | null;
        indexRow: { id: string; ownerUserId: string | null; status: string } | null;
      };
      expect(fresh.job).toMatchObject({
        id: job.id,
        ownerUserId: user.userId,
        status: "cancelled",
        resultsPreserved: true,
      });
      expect(fresh.job?.finishedAt).toBeTruthy();
      expect(fresh.job?.cancellationAcknowledgedAt).toBeTruthy();
      expect(fresh.indexRow).toMatchObject({
        id: job.id,
        ownerUserId: user.userId,
        status: "cancelled",
      });
    } finally {
      setStrategySearchApiStoreOptionsForTests(null);
      if (previous.data === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previous.data;
      if (previous.search === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_DIR;
      else process.env.REXTORA_STRATEGY_SEARCH_DIR = previous.search;
      invalidateJsonStoreCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 15_000);
}
