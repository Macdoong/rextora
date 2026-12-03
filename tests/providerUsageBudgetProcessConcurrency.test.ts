import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";
import { buildReasoningInput, runReasoningEngine } from "../src/lib/rextora/agent/v2/reasoning/reasoningEngine";
import {
  readProviderMonthlySpendBudgetStatus,
  readProviderUsageSummary,
  reserveProviderSpend,
  setOwnerMonthlyEstimatedSpendCapUsd,
} from "../src/lib/rextora/agent/v2/providers/providerUsageLedger";

vi.mock("@/src/lib/rextora/agent/providerConfig", () => ({
  getProviderConfig: () => ({
    provider: "openai",
    openaiConfigured: true,
    geminiConfigured: false,
    openaiModel: "gpt-5-mini",
    geminiModel: "gemini-2.5-flash",
  }),
  getProviderKey: () => "isolated-test-key-never-sent",
}));

vi.mock("@/src/lib/rextora/agent/v2/providers/providerCatalog", () => ({
  listProviderModels: async () => [{
    id: "gpt-5-mini",
    labelKo: "격리 테스트 모델",
    provider: "openai",
    supportsStructuredOutput: true,
    supportsGenerateContent: true,
    profile: "conversation",
  }],
  isModelInCatalog: (_provider: string, modelId: string) => modelId === "gpt-5-mini",
}));

const childMode = process.env.REXTORA_PROVIDER_BUDGET_PROCESS_CHILD === "1";
const roots: string[] = [];

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("provider spend cap across separate processes", () => {
  if (childMode) {
    it("child refuses a provider retry after process loss at the persisted reservation boundary", async () => {
      const resultPath = process.env.REXTORA_PROVIDER_BUDGET_PROCESS_RESULT;
      const ownerUserId = process.env.REXTORA_PROVIDER_BUDGET_PROCESS_OWNER;
      const sessionId = process.env.REXTORA_PROVIDER_BUDGET_PROCESS_SESSION;
      const turnId = process.env.REXTORA_PROVIDER_BUDGET_PROCESS_TURN;
      if (!resultPath || !ownerUserId || !sessionId || !turnId) {
        throw new Error("Provider retry process fixture is incomplete.");
      }
      const fetchMock = vi.fn(async () => {
        throw new Error("network call forbidden in provider reservation recovery test");
      });
      vi.stubGlobal("fetch", fetchMock);
      const result = await runReasoningEngine(buildReasoningInput({
        userId: ownerUserId,
        query: "격리된 provider 재시도 예약 복구 확인",
        sessionId,
        intentType: "unknown",
        goal: null,
        facts: [],
        history: [],
        context: null,
        entities: emptyEntityMemory(),
        conversationMode: "DIRECT_ANSWER",
      }), {
        turnId,
        requestAttemptId: "fresh-process-retry-attempt",
      });
      fs.writeFileSync(resultPath, JSON.stringify({
        providerAttempted: result.providerAttempted,
        providerErrorCategory: result.providerErrorCategory,
        fetchCalls: fetchMock.mock.calls.length,
      }), "utf8");
    });

    it("child spend reservation", async () => {
      const barrier = process.env.REXTORA_PROVIDER_BUDGET_PROCESS_BARRIER;
      const worker = process.env.REXTORA_PROVIDER_BUDGET_PROCESS_WORKER;
      if (!barrier || !worker) throw new Error("Provider budget worker fixture is incomplete.");
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
      const deadline = Date.now() + 15_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Provider budget barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }

      const result = reserveProviderSpend({
        ownerUserId: "provider-budget-process-owner",
        reasoningRequestId: `provider-budget-${worker}`,
        turnId: null,
        provider: "openai",
        model: "gpt-5-mini",
        maximumInputTokens: 20_000,
        maximumOutputTokens: 1_000,
        now: new Date("2026-10-22T00:00:00.000Z"),
      });
      fs.writeFileSync(path.join(barrier, `${worker}.result.json`), JSON.stringify(result), "utf8");
    });

    it("child persisted research scope", () => {
      const result = reserveProviderSpend({
        ownerUserId: "provider-budget-restart-owner",
        reasoningRequestId: "provider-budget-restart-followup",
        turnId: null,
        researchSpendScopeId: "provider-budget-restart-plan",
        provider: "openai",
        model: "gpt-5-mini",
        maximumInputTokens: 20_000,
        maximumOutputTokens: 1_000,
        now: new Date("2026-10-22T00:00:00.000Z"),
      });
      const resultPath = process.env.REXTORA_PROVIDER_BUDGET_PROCESS_RESULT;
      if (!resultPath) throw new Error("Provider budget result fixture is incomplete.");
      fs.writeFileSync(resultPath, JSON.stringify(result), "utf8");
    });
  } else {
    it("keeps a dispatched timeout reservation charged and blocks retry in a fresh process", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-timeout-process-loss-"));
      roots.push(root);
      const usageRoot = path.join(root, "usage");
      const resultPath = path.join(root, "child-timeout-retry-result.json");
      const ownerUserId = "provider-timeout-process-boundary-owner";
      const sessionId = "provider-timeout-process-boundary-session";
      const turnId = "provider-timeout-process-boundary-turn";
      const envKeys = [
        "REXTORA_AGENT_PROVIDER_USAGE_DIR",
        "REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD",
      ] as const;
      const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
      process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = usageRoot;
      process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.10";

      try {
        const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
          expect(init?.signal).toBeTruthy();
          const error = new Error("simulated timeout after provider dispatch");
          error.name = "AbortError";
          throw error;
        });
        vi.stubGlobal("fetch", fetchMock);
        const result = await runReasoningEngine(buildReasoningInput({
          userId: ownerUserId,
          query: "격리된 요청 시간 초과 비용 복구 확인",
          sessionId,
          intentType: "unknown",
          goal: null,
          facts: [],
          history: [],
          context: null,
          entities: emptyEntityMemory(),
          conversationMode: "DIRECT_ANSWER",
        }), {
          turnId,
          requestAttemptId: "provider-timeout-process-attempt-1",
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({
          providerAttempted: true,
          providerErrorCategory: "provider_timeout",
          usageRecordStatus: "recorded",
          providerUsage: null,
        });
        expect(readProviderUsageSummary(ownerUserId)).toMatchObject({
          requestCount: 1,
          usageReportedCount: 0,
          usageUnavailableCount: 1,
        });
        expect(readProviderMonthlySpendBudgetStatus(ownerUserId).reservedUsd).toBeGreaterThan(0);

        const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
        const child = spawn(
          process.execPath,
          [vitestBin, "run", "tests/providerUsageBudgetProcessConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child refuses a provider retry"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
              REXTORA_AGENT_PROVIDER_USAGE_DIR: usageRoot,
              REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD: "0.10",
              REXTORA_PROVIDER_BUDGET_PROCESS_CHILD: "1",
              REXTORA_PROVIDER_BUDGET_PROCESS_RESULT: resultPath,
              REXTORA_PROVIDER_BUDGET_PROCESS_OWNER: ownerUserId,
              REXTORA_PROVIDER_BUDGET_PROCESS_SESSION: sessionId,
              REXTORA_PROVIDER_BUDGET_PROCESS_TURN: turnId,
              OPENAI_API_KEY: "isolated-test-key-never-sent",
              GEMINI_API_KEY: "",
              GOOGLE_API_KEY: "",
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        const output: string[] = [];
        child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        const exitCode = await new Promise<number>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", (code) => resolve(code ?? -1));
        });
        expect(exitCode, output.join("")).toBe(0);
        expect(JSON.parse(fs.readFileSync(resultPath, "utf8"))).toMatchObject({
          providerAttempted: false,
          providerErrorCategory: "provider_usage_unavailable",
          fetchCalls: 0,
        });
        expect(readProviderMonthlySpendBudgetStatus(ownerUserId).reservedUsd).toBeGreaterThan(0);
      } finally {
        for (const [key, value] of previousEnv) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }, 30_000);

    it("blocks a fresh-process same-turn provider retry while the previous reservation is unsettled", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-retry-process-loss-"));
      roots.push(root);
      const usageRoot = path.join(root, "usage");
      const resultPath = path.join(root, "child-retry-result.json");
      const ownerUserId = "provider-retry-process-boundary-owner";
      const sessionId = "provider-retry-process-boundary-session";
      const turnId = "provider-retry-process-boundary-turn";
      const envKeys = [
        "REXTORA_AGENT_PROVIDER_USAGE_DIR",
        "REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD",
      ] as const;
      const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
      process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = usageRoot;
      process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.10";

      try {
        expect(reserveProviderSpend({
          ownerUserId,
          reasoningRequestId: "provider-retry-process-boundary-attempt-1",
          turnId,
          sessionId,
          provider: "openai",
          model: "gpt-5-mini",
          maximumInputTokens: 20_000,
          maximumOutputTokens: 1_000,
          now: new Date("2026-10-29T00:00:00.000Z"),
        })).toMatchObject({ allowed: true, reservedUsd: 0.007 });

        const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
        const child = spawn(
          process.execPath,
          [vitestBin, "run", "tests/providerUsageBudgetProcessConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child refuses a provider retry"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
              REXTORA_AGENT_PROVIDER_USAGE_DIR: usageRoot,
              REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD: "0.10",
              REXTORA_PROVIDER_BUDGET_PROCESS_CHILD: "1",
              REXTORA_PROVIDER_BUDGET_PROCESS_RESULT: resultPath,
              REXTORA_PROVIDER_BUDGET_PROCESS_OWNER: ownerUserId,
              REXTORA_PROVIDER_BUDGET_PROCESS_SESSION: sessionId,
              REXTORA_PROVIDER_BUDGET_PROCESS_TURN: turnId,
              OPENAI_API_KEY: "isolated-test-key-never-sent",
              GEMINI_API_KEY: "",
              GOOGLE_API_KEY: "",
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        const output: string[] = [];
        child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        const exitCode = await new Promise<number>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", (code) => resolve(code ?? -1));
        });
        expect(exitCode, output.join("")).toBe(0);
        expect(JSON.parse(fs.readFileSync(resultPath, "utf8"))).toMatchObject({
          providerAttempted: false,
          providerErrorCategory: "provider_usage_unavailable",
          fetchCalls: 0,
        });
        expect(readProviderMonthlySpendBudgetStatus(
          ownerUserId,
          new Date("2026-10-29T00:00:00.000Z"),
        )).toMatchObject({ reservedUsd: 0.007, status: "available" });
      } finally {
        for (const [key, value] of previousEnv) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }, 30_000);

    it("never over-reserves a shared owner cap when independent processes race", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-budget-process-race-"));
      roots.push(root);
      const usageRoot = path.join(root, "usage");
      const barrier = path.join(root, "barrier");
      fs.mkdirSync(barrier, { recursive: true });

      const envKeys = [
        "REXTORA_AGENT_PROVIDER_USAGE_DIR",
        "REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD",
      ] as const;
      const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
      process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = usageRoot;
      process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.01";

      const workers = ["worker-a", "worker-b"] as const;
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = workers.map((worker) => spawn(
        process.execPath,
        [vitestBin, "run", "tests/providerUsageBudgetProcessConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child spend reservation"],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            NODE_ENV: "test",
            VITEST: "true",
            REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
            REXTORA_AGENT_PROVIDER_USAGE_DIR: usageRoot,
            REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD: "0.01",
            REXTORA_PROVIDER_BUDGET_PROCESS_CHILD: "1",
            REXTORA_PROVIDER_BUDGET_PROCESS_BARRIER: barrier,
            REXTORA_PROVIDER_BUDGET_PROCESS_WORKER: worker,
            OPENAI_API_KEY: "",
            GEMINI_API_KEY: "",
            GOOGLE_API_KEY: "",
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      ));
      const output: string[] = [];
      for (const child of children) {
        child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
      }

      try {
        const readyDeadline = Date.now() + 30_000;
        while (fs.readdirSync(barrier).filter((name) => name.endsWith(".ready")).length < workers.length) {
          if (Date.now() >= readyDeadline) throw new Error(`Provider budget workers did not synchronize. ${output.join("")}`);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
        const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", (code) => resolve(code ?? -1));
        })));
        expect(exits, output.join("")).toEqual([0, 0]);

        const results = workers.map((worker) => JSON.parse(
          fs.readFileSync(path.join(barrier, `${worker}.result.json`), "utf8"),
        ) as { allowed?: boolean; reason?: string; reservedUsd?: number });
        expect(results.filter((result) => result.allowed)).toHaveLength(1);
        expect(results.filter((result) => result.reason === "budget_exceeded")).toHaveLength(1);

        const ownerDigest = crypto.createHash("sha256")
          .update("provider-budget-process-owner")
          .digest("hex");
        const ledgerPath = path.join(usageRoot, `${ownerDigest}.json`);
        const ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as {
          records?: Array<{ reservationState?: string; reservedUsd?: number }>;
        };
        expect(ledger.records).toHaveLength(1);
        expect(ledger.records?.[0]).toMatchObject({ reservationState: "pending", reservedUsd: 0.007 });
        expect(readProviderMonthlySpendBudgetStatus(
          "provider-budget-process-owner",
          new Date("2026-10-22T00:00:00.000Z"),
        )).toMatchObject({ reservedUsd: 0.007, estimatedRemainingUsd: 0.003, status: "available" });
      } finally {
        for (const child of children) {
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
        }
        for (const [key, value] of previousEnv) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }, 30_000);

    it("keeps a persisted research-run cap across a settings change and process restart", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-provider-budget-scope-restart-"));
      roots.push(root);
      const usageRoot = path.join(root, "usage");
      const resultPath = path.join(root, "child-result.json");
      const envKeys = [
        "REXTORA_AGENT_PROVIDER_USAGE_DIR",
        "REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD",
      ] as const;
      const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
      process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = usageRoot;
      process.env.REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD = "0.10";

      try {
        const ownerUserId = "provider-budget-restart-owner";
        const now = new Date("2026-10-22T00:00:00.000Z");
        setOwnerMonthlyEstimatedSpendCapUsd(ownerUserId, 0.10, 0.01);
        expect(reserveProviderSpend({
          ownerUserId,
          reasoningRequestId: "provider-budget-restart-initial",
          turnId: null,
          researchSpendScopeId: "provider-budget-restart-plan",
          provider: "openai",
          model: "gpt-5-mini",
          maximumInputTokens: 20_000,
          maximumOutputTokens: 1_000,
          now,
        })).toMatchObject({ allowed: true, reservedUsd: 0.007 });

        // A settings change raises the limit for new research, not this persisted run.
        setOwnerMonthlyEstimatedSpendCapUsd(ownerUserId, 0.10, 0.05);
        const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
        const child = spawn(
          process.execPath,
          [vitestBin, "run", "tests/providerUsageBudgetProcessConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child persisted research scope"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
              REXTORA_AGENT_PROVIDER_USAGE_DIR: usageRoot,
              REXTORA_AGENT_MONTHLY_ESTIMATED_SPEND_CAP_USD: "0.10",
              REXTORA_PROVIDER_BUDGET_PROCESS_CHILD: "1",
              REXTORA_PROVIDER_BUDGET_PROCESS_RESULT: resultPath,
              OPENAI_API_KEY: "",
              GEMINI_API_KEY: "",
              GOOGLE_API_KEY: "",
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        const output: string[] = [];
        child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        const exitCode = await new Promise<number>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", (code) => resolve(code ?? -1));
        });
        expect(exitCode, output.join("")).toBe(0);
        expect(JSON.parse(fs.readFileSync(resultPath, "utf8"))).toMatchObject({
          allowed: false,
          reason: "research_budget_exceeded",
          budgetEstimate: {
            researchRunLimitUsd: 0.01,
            researchRunCommittedUsd: 0.007,
            researchRunMinimumLimitUsd: 0.014,
          },
        });
      } finally {
        for (const [key, value] of previousEnv) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    }, 30_000);
  }
});
