import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { executeTool } from "../src/lib/rextora/agent/v2/tools/toolExecutor";
import { getToolById } from "../src/lib/rextora/agent/v2/tools/registry";
import { buildNewSearchPlan } from "../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { getStrategySearchJobApi, setStrategySearchApiStoreOptionsForTests } from "../src/lib/rextora/strategySearch/jobApiService";
import { claimToolIdempotency } from "../src/lib/rextora/agent/v2/tools/toolIdempotency";
import type { AnyToolDefinition } from "../src/lib/rextora/agent/v2/tools/toolTypes";

const ENV_KEYS = [
  "REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR",
  "REXTORA_AGENT_TOOL_AUDIT_DIR",
] as const;

describe("durable tool idempotency claims", () => {
  let root = "";
  let previousEnv: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};

  afterEach(() => {
    setStrategySearchApiStoreOptionsForTests(null);
    for (const key of ENV_KEYS) {
      const value = previousEnv[key];
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it("executes one concurrent write, reports unknown in-flight outcome, then replays its result", async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-tool-idempotency-"));
    previousEnv = Object.fromEntries(
      ENV_KEYS.flatMap((key) => process.env[key] == null ? [] : [[key, process.env[key]!]]),
    );
    process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR = path.join(root, "idempotency");
    process.env.REXTORA_AGENT_TOOL_AUDIT_DIR = path.join(root, "audit");

    let calls = 0;
    let markStarted!: () => void;
    let releaseHandler!: () => void;
    const handlerStarted = new Promise<void>((resolve) => { markStarted = resolve; });
    const handlerGate = new Promise<void>((resolve) => { releaseHandler = resolve; });
    const tool: AnyToolDefinition = {
      id: "strategy.rename",
      name: "isolated write",
      description: "test-only handler",
      category: "strategy",
      inputSchema: {
        type: "object",
        properties: {
          idempotencyKey: { type: "string" },
          value: { type: "string" },
        },
        required: ["idempotencyKey", "value"],
        additionalProperties: false,
      },
      outputSchema: { type: "object", additionalProperties: true },
      requiresApproval: true,
      executionMode: "write",
      capabilities: ["rename"],
      handler: async () => {
        calls += 1;
        markStarted();
        await handlerGate;
        return { persisted: true };
      },
    };
    const request = () => executeTool({
      toolId: tool.id,
      input: { idempotencyKey: "same-key", value: "same-payload" },
      context: {
        sessionId: "session_idempotency_concurrency",
        userId: "test-owner",
        userRole: "operator",
        approved: true,
        approvalId: "approval_idempotency_concurrency",
      },
      resolveTool: (id) => id === tool.id ? tool : null,
    });

    const firstRequest = request();
    const firstRequestState = await Promise.race([
      handlerStarted.then(() => "handler-started"),
      firstRequest.then(
        (result) => `finished-early:${result.status}:${result.errorMessage ?? ""}`,
        (error) => `rejected-early:${String(error)}`,
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve("handler-start-timeout"), 500)),
    ]);
    expect(firstRequestState).toBe("handler-started");
    const concurrentDuplicateRequest = request();
    await new Promise((resolve) => setTimeout(resolve, 25));
    const callsBeforeRelease = calls;
    releaseHandler();
    const first = await firstRequest;
    const concurrentDuplicate = await concurrentDuplicateRequest;
    expect(callsBeforeRelease).toBe(1);
    expect(first.ok).toBe(true);
    expect(concurrentDuplicate.ok).toBe(false);
    expect(concurrentDuplicate.errorMessage).toContain("IDEMPOTENCY_OUTCOME_UNKNOWN");
    expect(calls).toBe(1);

    const terminalReplay = await request();
    expect(terminalReplay.ok).toBe(true);
    expect(terminalReplay.data).toEqual({ persisted: true });
    expect(calls).toBe(1);

    const idempotencyRoot = process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR!;
    const receiptName = fs.readdirSync(idempotencyRoot).find((name) => name.endsWith(".json"));
    expect(receiptName).toBeTruthy();
    const receiptFile = path.join(idempotencyRoot, receiptName!);
    expect(fs.existsSync(`${receiptFile}.lock`)).toBe(true);
    fs.unlinkSync(receiptFile);

    const missingReceiptReplay = await request();
    expect(missingReceiptReplay.ok).toBe(false);
    expect(missingReceiptReplay.errorMessage).toContain("IDEMPOTENCY_OUTCOME_UNKNOWN");
    expect(calls).toBe(1);
  });

  it("uses the approved-plan receipt key when a write schema has no key field", async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-tool-idempotency-context-"));
    previousEnv = Object.fromEntries(
      ENV_KEYS.flatMap((key) => process.env[key] == null ? [] : [[key, process.env[key]!]]),
    );
    process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR = path.join(root, "idempotency");
    process.env.REXTORA_AGENT_TOOL_AUDIT_DIR = path.join(root, "audit");

    let calls = 0;
    const tool: AnyToolDefinition = {
      id: "search.start",
      name: "isolated write without public key field",
      description: "test-only handler",
      category: "search",
      inputSchema: {
        type: "object",
        properties: { jobId: { type: "string" } },
        required: ["jobId"],
        additionalProperties: false,
      },
      outputSchema: { type: "object", additionalProperties: true },
      requiresApproval: true,
      executionMode: "write",
      capabilities: ["start"],
      handler: async () => ({ status: "started", call: ++calls }),
    };
    const request = () => executeTool({
      toolId: tool.id,
      input: { jobId: "isolated_search_job" },
      context: {
        sessionId: "session_context_key",
        userId: "test-owner",
        userRole: "operator",
        approved: true,
        approvalId: "approval_context_key",
        toolIdempotencyKey: "approval_step_digest",
      },
      resolveTool: (id) => id === tool.id ? tool : null,
    });

    const first = await request();
    const replay = await request();
    expect(first.ok).toBe(true);
    expect(replay.ok).toBe(true);
    expect(replay.data).toEqual(first.data);
    expect(calls).toBe(1);
  });

  it("recovers an already-persisted Search create without replaying the write handler", async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-create-recovery-"));
    previousEnv = Object.fromEntries(
      ENV_KEYS.flatMap((key) => process.env[key] == null ? [] : [[key, process.env[key]!]]),
    );
    process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR = path.join(root, "idempotency");
    process.env.REXTORA_AGENT_TOOL_AUDIT_DIR = path.join(root, "audit");
    setStrategySearchApiStoreOptionsForTests({ rootDir: path.join(root, "strategy-search") });

    const registeredTool = getToolById("search.create");
    expect(registeredTool).toBeTruthy();
    if (!registeredTool) throw new Error("search.create tool is not registered");
    const input = {
      createBody: buildNewSearchPlan({ symbol: "BTCUSDT", timeframe: "15m" }).draft.createBody,
    };
    const context = {
      sessionId: "session_search_create_recovery",
      userId: "owner_search_create_recovery",
      userRole: "operator",
      approved: true,
      approvalId: "approval_search_create_recovery",
      toolIdempotencyKey: "tool_receipt_search_create_recovery",
    };
    let handlerCalls = 0;
    const tool: AnyToolDefinition = {
      ...registeredTool,
      handler: async (args, ctx) => {
        handlerCalls += 1;
        return registeredTool.handler(args, ctx);
      },
    };

    expect(claimToolIdempotency({
      toolId: tool.id,
      sessionId: context.sessionId,
      idempotencyKey: context.toolIdempotencyKey,
      arguments: input,
    })).toEqual({ kind: "claimed" });

    const persistedCreate = await tool.handler(input, context) as {
      jobId?: string;
      status?: string;
      name?: string;
    };
    expect(persistedCreate.jobId).toBeTruthy();
    expect(handlerCalls).toBe(1);

    const foreignRecovery = await executeTool({
      toolId: tool.id,
      input,
      context: { ...context, userId: "different_owner" },
      resolveTool: (id) => id === tool.id ? tool : null,
    });
    expect(foreignRecovery.ok).toBe(false);
    expect(foreignRecovery.errorMessage).toContain("IDEMPOTENCY_OUTCOME_UNKNOWN");
    expect(handlerCalls).toBe(1);

    // Simulate process loss after the Search API persisted its side effect but
    // before ToolExecutor could mark the durable tool receipt completed.
    const recovered = await executeTool({
      toolId: tool.id,
      input,
      context,
      resolveTool: (id) => id === tool.id ? tool : null,
    });
    expect(recovered.ok).toBe(true);
    expect(recovered.data).toMatchObject({
      jobId: persistedCreate.jobId,
      status: "queued",
      name: persistedCreate.name,
      symbol: "BTCUSDT",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
    });
    expect(handlerCalls).toBe(1);
    expect(getStrategySearchJobApi(persistedCreate.jobId!).id).toBe(persistedCreate.jobId);
  });

  it("keeps an in-flight Search create unknown and never retries when no persisted job exists", async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-create-no-outcome-"));
    previousEnv = Object.fromEntries(
      ENV_KEYS.flatMap((key) => process.env[key] == null ? [] : [[key, process.env[key]!]]),
    );
    process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR = path.join(root, "idempotency");
    process.env.REXTORA_AGENT_TOOL_AUDIT_DIR = path.join(root, "audit");
    setStrategySearchApiStoreOptionsForTests({ rootDir: path.join(root, "strategy-search") });

    const registeredTool = getToolById("search.create");
    expect(registeredTool).toBeTruthy();
    if (!registeredTool) throw new Error("search.create tool is not registered");
    const input = {
      createBody: buildNewSearchPlan({ symbol: "BTCUSDT", timeframe: "15m" }).draft.createBody,
    };
    const context = {
      sessionId: "session_search_create_unknown",
      userId: "owner_search_create_unknown",
      userRole: "operator",
      approved: true,
      approvalId: "approval_search_create_unknown",
      toolIdempotencyKey: "tool_receipt_search_create_unknown",
    };
    let handlerCalls = 0;
    const tool: AnyToolDefinition = {
      ...registeredTool,
      handler: async (args, ctx) => {
        handlerCalls += 1;
        return registeredTool.handler(args, ctx);
      },
    };
    claimToolIdempotency({
      toolId: tool.id,
      sessionId: context.sessionId,
      idempotencyKey: context.toolIdempotencyKey,
      arguments: input,
    });

    const result = await executeTool({
      toolId: tool.id,
      input,
      context,
      resolveTool: (id) => id === tool.id ? tool : null,
    });
    expect(result.ok).toBe(false);
    expect(result.errorMessage).toContain("IDEMPOTENCY_OUTCOME_UNKNOWN");
    expect(handlerCalls).toBe(0);
  });
});
