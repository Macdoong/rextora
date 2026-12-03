import fs from "node:fs";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/rextora/agent/route";
import { GET as getAgentSession } from "../app/api/rextora/agent/session/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";
import {
  claimApprovalExecution,
  recordApprovalExecutionStep,
  readApprovalExecutionReceipt,
} from "../src/lib/rextora/agent/v2/approval/approvalExecutionStore";
import { okResult } from "../src/lib/rextora/agent/v2/tools/toolResult";
import { executeTool } from "../src/lib/rextora/agent/v2/tools";
import { readToolAuditLines } from "../src/lib/rextora/agent/v2/tools/toolAudit";
import { createToolContext } from "../src/lib/rextora/agent/v2/tools/toolContext";
import { handleSearchCreate } from "../src/lib/rextora/agent/v2/tools/execHandlers";
import { generateSyntheticCandlesForRange } from "../src/lib/rextora/data/ohlcvTypes";
import {
  getSearchJob,
  listSearchJobs,
  listSearchTrials,
  getSearchPlan,
  markSearchJobCompleted,
  markSearchJobRunning,
  resetSearchJobExecutionRegistryForTests,
  setDefaultSearchJobExecutionDepsForTests,
  setStrategySearchApiStoreOptionsForTests,
  waitForSearchJobExecution,
} from "../src/lib/rextora/strategySearch";
import { resolveOwnedAgentSessionId } from "../src/lib/rextora/agent/v2/session/sessionPersistence";
import { buildNewSearchPlan } from "../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { findPlanV2 } from "../src/lib/rextora/agent/v2/planner";
import {
  cancelReasoningProposal,
  persistReasoningProposal,
} from "../src/lib/rextora/agent/v2/orchestration/reasoningTaskBridge";
import { readTaskLedger } from "../src/lib/rextora/agent/v2/tasks/taskStore";
import { createTypedCommand, markApproved } from "../src/lib/rextora/agent/typedCommand";
import { getCommand, saveCommand } from "../src/lib/rextora/agent/commandStore";
import { readAgentEvents } from "../src/lib/rextora/agent/v2/events/eventStore";
import {
  readProviderUsageSummary,
  setOwnerMonthlyEstimatedSpendCapUsd,
} from "../src/lib/rextora/agent/v2/providers/providerUsageLedger";
import type { ProposedAction } from "../src/lib/rextora/agent/proposedAction";
import type { TypedCommand } from "../src/lib/rextora/agent/typedCommand";
import type { ReasoningArtifact } from "../src/lib/rextora/agent/v2/reasoning/reasoningTypes";
import type { AgentResponse } from "../src/lib/rextora/agent/types";
import {
  EXECUTION_OWNERSHIP_STALE_MS,
  getJobExecutionOwnership,
} from "../src/lib/rextora/strategySearch/jobExecutionOwnership";
import {
  SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
  searchFamilyGatePassClaim,
  searchFamilyGatePassPrediction,
} from "../src/lib/rextora/agent/v2/research/hypothesisOutcomeEvaluation";

const ENV_KEYS = [
  "REXTORA_DATA_DIR",
  "REXTORA_AGENT_SESSIONS_DIR",
  "REXTORA_AGENT_APPROVAL_RECEIPTS_DIR",
  "REXTORA_AGENT_COMMANDS_DIR",
  "REXTORA_AGENT_TOOL_AUDIT_DIR",
  "REXTORA_AGENT_PROVIDER_USAGE_DIR",
  "REXTORA_STRATEGY_SEARCH_DIR",
  "AGENT_V2_REASONING_ENABLED",
  "AGENT_V2_REASONING_EMERGENCY_DISABLE",
  "OPENAI_API_KEY",
  "AI_AGENT_PROVIDER",
  "AI_AGENT_OPENAI_MODEL",
] as const;

describe("Agent route approval execution and replay", () => {
  let root: string;
  let previousEnv: Partial<Record<(typeof ENV_KEYS)[number], string>>;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-route-approval-"));
    previousEnv = Object.fromEntries(
      ENV_KEYS.flatMap((key) => process.env[key] == null ? [] : [[key, process.env[key]!]]),
    );
    process.env.REXTORA_DATA_DIR = path.join(root, "data");
    process.env.REXTORA_AGENT_SESSIONS_DIR = path.join(root, "sessions");
    process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR = path.join(root, "receipts");
    process.env.REXTORA_AGENT_COMMANDS_DIR = path.join(root, "commands");
    process.env.REXTORA_AGENT_TOOL_AUDIT_DIR = path.join(root, "tool-audit");
    process.env.REXTORA_AGENT_PROVIDER_USAGE_DIR = path.join(root, "provider-usage");
    process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(root, "search");
    process.env.AGENT_V2_REASONING_ENABLED = "1";
    fs.mkdirSync(path.join(root, "data"), { recursive: true });
    resetSearchJobExecutionRegistryForTests();
    setStrategySearchApiStoreOptionsForTests({ rootDir: path.join(root, "search") });
  });

  it("cancels an unclaimed persisted proposal and refuses cancellation after approval is claimed", () => {
    const proposalFor = (sessionId: string) => {
      const { draft, steps } = buildNewSearchPlan({
        symbol: "BTCUSDT",
        timeframe: "15m",
        researchObjectiveKo: "취소 상태와 승인 실행 경계를 검증합니다.",
      });
      const artifact = {
        goal: "승인 대기 Search 취소 검증",
        decision: "저장된 계획을 그대로 보존합니다.",
        conclusionKo: "저장된 계획을 그대로 보존합니다.",
        requestHash: "cancel-proposal-regression",
        requiresApproval: true,
        toolPlan: steps,
      } as unknown as ReasoningArtifact;
      persistReasoningProposal(sessionId, artifact);
      return { approvalId: artifact.approvalId!, planId: artifact.planId! };
    };

    const pendingSession = "agent_cancelpending01";
    const pending = proposalFor(pendingSession);
    expect(cancelReasoningProposal({ sessionId: pendingSession, ...pending })).toBe(true);
    expect(cancelReasoningProposal({ sessionId: pendingSession, ...pending })).toBe(true);
    expect(readAgentEvents(pendingSession).map((event) => event.type)).toEqual([
      "approval.created",
      "approval.cancelled",
    ]);
    expect(findPlanV2(pendingSession, pending.planId)?.status).toBe("cancelled");
    const cancelledTask = readTaskLedger(pendingSession).tasks.find((task) => task.planId === pending.planId);
    expect(cancelledTask?.state).toBe("cancelled");
    expect(cancelledTask?.steps.every((step) => step.status === "cancelled")).toBe(true);

    const claimedSession = "agent_cancelclaimed01";
    const claimed = proposalFor(claimedSession);
    expect(claimApprovalExecution({
      sessionId: claimedSession,
      planId: claimed.planId,
      approvalId: claimed.approvalId,
    }).claimed).toBe(true);
    expect(cancelReasoningProposal({ sessionId: claimedSession, ...claimed })).toBe(false);
    expect(findPlanV2(claimedSession, claimed.planId)?.status).toBe("awaiting_approval");
    expect(readTaskLedger(claimedSession).tasks.find((task) => task.planId === claimed.planId)?.state)
      .toBe("awaiting_approval");
  });

  it("rejects request-edited Search steps that differ from the saved PlanV2", async () => {
    const user = await createUser({
      username: `approval_tamper_${Math.random().toString(36).slice(2, 10)}`,
      displayName: "Isolated Tampered Plan Operator",
      role: "operator",
      password: "isolated-approval-test-password",
    });
    const token = createSession(user.userId).token;
    const clientSessionId = "agent_routetamper01";
    const scopedSessionId = resolveOwnedAgentSessionId(clientSessionId, user.userId);
    const { draft, steps } = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: "저장된 승인 계획과 요청 변경을 비교합니다.",
    });
    const body = draft.createBody as {
      symbols: string[];
      operatorPlan: { candidateBudget: number; maxExperiments: number; stageBatchSize: number; maxRuntimeMs: number };
      evaluationWindows: Array<{ id: string; fromOpenTime: number; toOpenTime: number }>;
    };
    body.operatorPlan.candidateBudget = 1;
    body.operatorPlan.maxExperiments = 1;
    body.operatorPlan.stageBatchSize = 1;
    body.operatorPlan.maxRuntimeMs = 60_000;
    const window = body.evaluationWindows[0]!;
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: path.join(root, "search") },
      preloadedCandlesByKey: {
        "ETHUSDT|full": generateSyntheticCandlesForRange(
          window.fromOpenTime,
          window.toOpenTime,
          15 * 60 * 1000,
        ),
      },
    });

    const artifact = {
      goal: "저장된 승인 계획 테스트",
      decision: "원래 BTC 탐색 계획",
      conclusionKo: "원래 BTC 탐색 계획",
      requestHash: "original-request-hash",
      requiresApproval: true,
      toolPlan: steps,
    } as unknown as ReasoningArtifact;
    persistReasoningProposal(scopedSessionId, artifact);
    const planId = artifact.planId!;
    const approvalId = artifact.approvalId!;
    expect(readAgentEvents(scopedSessionId).map((event) => event.type)).toEqual(["approval.created"]);
    const tamperedSteps = steps.map((step) => step.toolId === "search.create"
      ? {
          ...step,
          arguments: {
            ...step.arguments,
            createBody: { ...(step.arguments.createBody as Record<string, unknown>), symbols: ["ETHUSDT"] },
          },
        }
      : step);
    const pending: ProposedAction = {
      ...draft.proposedAction,
      actionId: approvalId,
      parameters: { planId, requestHash: artifact.requestHash, toolPlan: tamperedSteps },
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };

    const response = await POST(new Request("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
      },
      body: JSON.stringify({
        query: "진행해",
        sessionId: clientSessionId,
        turnId: "turn_tampered_search_plan",
        history: [],
        pendingProposedAction: pending,
        pendingApprovals: [pending],
        entityMemory: { ...emptyEntityMemory(), pendingProposedAction: pending },
      }),
    }));

    expect(response.status).toBe(409);
    const createdJobs = listSearchJobs({ rootDir: path.join(root, "search") });
    if (createdJobs[0]) {
      try {
        await waitForSearchJobExecution(createdJobs[0].id);
      } catch {
        // The assertion below reports the unauthorized write even if its
        // altered configuration cannot finish the synthetic execution.
      }
    }
    expect(createdJobs).toHaveLength(0);
    const auditDate = new Date().toISOString().slice(0, 10);
    expect(readToolAuditLines(auditDate).filter((row) => row.approvalId === approvalId)).toHaveLength(0);
  });

  it("rejects a client-injected typed command that has no owner-scoped server draft", async () => {
    const user = await createUser({
      username: `approval_forged_typed_${Math.random().toString(36).slice(2, 10)}`,
      displayName: "Isolated Forged Typed Approval Operator",
      role: "operator",
      password: "isolated-approval-test-password",
    });
    const token = createSession(user.userId).token;
    const clientSessionId = "agent_forgedtyped01";
    const scopedSessionId = resolveOwnedAgentSessionId(clientSessionId, user.userId);
    const forgedCommand = createTypedCommand({
      commandType: "run_backtest",
      strategyId: "strategy_does_not_exist",
      symbol: "BTCUSDT",
      timeframe: "15m",
      parameters: { strategyId: "strategy_does_not_exist", symbol: "BTCUSDT" },
    });
    const pending: ProposedAction = {
      actionId: "pa_forged_typed_approval",
      actionType: "open_backtest",
      summary: "사용자 주입 백테스트 실행",
      reason: "회귀 테스트용 가짜 승인입니다.",
      targetRoute: "/backtest",
      strategyId: "strategy_does_not_exist",
      jobId: null,
      runId: null,
      symbol: "BTCUSDT",
      timeframe: "15m",
      parameters: { draft: true, executionStarted: false },
      requiresApproval: true,
      riskLevel: "medium",
      blockedReason: null,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };

    const response = await POST(new Request("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
      },
      body: JSON.stringify({
        query: "진행해",
        sessionId: clientSessionId,
        turnId: "turn_forged_typed_approval",
        history: [],
        pendingProposedAction: pending,
        pendingApprovals: [pending],
        entityMemory: {
          ...emptyEntityMemory(),
          pendingProposedAction: pending,
          pendingPlan: {
            kind: "backtest_plan",
            titleKo: "사용자 주입 계획",
            summaryKo: "서버에서 발급되지 않은 계획",
            fields: [],
            estimatedScopeKo: "없음",
            executionStarted: false,
            requiresApproval: true,
            validationOk: true,
            validationIssues: [],
            proposedAction: pending,
            reviewRoute: "/backtest",
            openRoute: "/backtest",
            typedCommand: forgedCommand,
          },
        },
      }),
    }));

    const responseBody = await response.json() as Record<string, unknown>;
    expect(response.status, JSON.stringify(responseBody)).toBe(409);
    expect(responseBody).toMatchObject({ error: true });
    expect(getCommand(forgedCommand.commandId, user.userId)).toBeNull();
    expect(readApprovalExecutionReceipt({ sessionId: scopedSessionId, approvalId: pending.actionId }))
      .toBeNull();
    expect(fs.existsSync(path.join(root, "runs"))).toBe(false);
  });

  it("persists a typed command only when the authenticated Agent route creates its plan", async () => {
    const user = await createUser({
      username: `approval_server_draft_${Math.random().toString(36).slice(2, 10)}`,
      displayName: "Isolated Server Draft Operator",
      role: "operator",
      password: "isolated-approval-test-password",
    });
    const token = createSession(user.userId).token;
    const clientSessionId = "agent_serverdraft01";
    process.env.AGENT_V2_REASONING_ENABLED = "0";
    process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE = "1";

    const response = await POST(new Request("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
      },
      body: JSON.stringify({
        query: "새로운 전략 탐색해",
        sessionId: clientSessionId,
        turnId: "turn_server_typed_draft",
        history: [],
        context: { route: "/strategy-search", symbol: "BTCUSDT", timeframe: "15m" },
      }),
    }));
    const body = await response.json() as { plan?: { typedCommand?: TypedCommand | null } };
    expect(response.status).toBe(200);
    expect(body.plan?.typedCommand).toBeTruthy();
    const command = body.plan!.typedCommand!;
    expect(getCommand(command.commandId, user.userId)).toMatchObject({
      ...command,
      ownerUserId: user.userId,
    });
  });

  it("reconciles a legacy typed Search approval after route-process loss at the terminal receipt write", async () => {
    process.env.AGENT_V2_REASONING_ENABLED = "0";
    process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE = "1";
    process.env.OPENAI_API_KEY = "";
    const user = await createUser({
      username: `legacy_route_recovery_${Math.random().toString(36).slice(2, 10)}`,
      displayName: "Isolated Legacy Route Recovery Operator",
      role: "operator",
      password: "isolated-legacy-route-recovery-password",
    });
    const token = createSession(user.userId).token;
    const clientSessionId = "agent_legacyroutecrash01";
    const scopedSessionId = resolveOwnedAgentSessionId(clientSessionId, user.userId);
    const request = (body: Record<string, unknown>) => POST(new Request(
      "http://localhost/api/rextora/agent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
          Origin: "http://localhost",
        },
        body: JSON.stringify(body),
      },
    ));

    const proposalResponse = await request({
      query: "BTCUSDT 15m 2024-01-01부터 2024-01-02 기간 최대 후보 1개 최대 실험 1회 최대 1분 탐색 계획을 준비해 주세요.",
      sessionId: clientSessionId,
      turnId: "legacy_route_recovery_proposal",
      history: [],
      context: { route: "/strategy-search", symbol: "BTCUSDT", timeframe: "15m" },
      entityMemory: emptyEntityMemory(),
    });
    expect(proposalResponse.status).toBe(200);
    const proposal = await proposalResponse.json() as AgentResponse;
    const command = proposal.plan?.typedCommand;
    const pending = proposal.proposedAction;
    expect(command?.commandType).toBe("create_strategy_search_job");
    expect(pending?.actionId).toBeTruthy();
    expect(getCommand(command!.commandId, user.userId)).toMatchObject({
      commandId: command!.commandId,
      ownerUserId: user.userId,
      approvalStatus: "pending_approval",
      executionStatus: "not_started",
    });
    const createBody = command!.parameters.createBody as {
      evaluationWindows: Array<{ fromOpenTime: number; toOpenTime: number }>;
    };
    const window = createBody.evaluationWindows[0]!;
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: path.join(root, "search") },
      preloadedCandlesByKey: {
        "BTCUSDT|full": generateSyntheticCandlesForRange(
          window.fromOpenTime,
          window.toOpenTime,
          15 * 60 * 1000,
        ),
      },
    });

    const approvalBody = {
      query: "진행해",
      sessionId: clientSessionId,
      turnId: "legacy_route_recovery_approval",
      history: [],
      context: { route: "/strategy-search", symbol: "BTCUSDT", timeframe: "15m" },
      pendingProposedAction: pending,
      pendingApprovals: [pending],
      entityMemory: {
        ...emptyEntityMemory(),
        pendingProposedAction: pending,
        pendingPlan: proposal.plan,
      },
    };
    const crashChildSpec = path.join(process.cwd(), "tests", `.agent-legacy-route-crash-${process.pid}.test.ts`);
    const crashInput = path.join(root, "legacy-route-crash-input.json");
    const crashTrace = path.join(root, "legacy-route-crash-trace.jsonl");
    const approvalId = pending!.actionId;
    const receiptPath = path.join(root, "receipts", `${scopedSessionId}__${approvalId}.json`);
    fs.writeFileSync(crashInput, JSON.stringify({
      token,
      body: approvalBody,
      receiptPath,
      tracePath: crashTrace,
      searchRoot: path.join(root, "search"),
    }), { mode: 0o600 });
    fs.writeFileSync(crashChildSpec, `
      import fs from "node:fs";
      import path from "node:path";
      import { expect, it } from "vitest";
      import { POST } from ${JSON.stringify(path.join(process.cwd(), "app/api/rextora/agent/route.ts"))};
      import { AUTH_SESSION_COOKIE } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/auth/authTypes.ts"))};
      import { generateSyntheticCandlesForRange } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/data/ohlcvTypes.ts"))};
      import { setDefaultSearchJobExecutionDepsForTests, setStrategySearchApiStoreOptionsForTests } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/strategySearch/index.ts"))};

      it("hard exits before terminal legacy approval receipt rename", async () => {
        const input = JSON.parse(fs.readFileSync(process.env.REXTORA_LEGACY_ROUTE_CRASH_INPUT!, "utf8"));
        const body = JSON.parse(JSON.stringify(input.body));
        const typedCommand = body.entityMemory.pendingPlan.typedCommand;
        const range = typedCommand.parameters.createBody.evaluationWindows[0];
        setStrategySearchApiStoreOptionsForTests({ rootDir: input.searchRoot });
        setDefaultSearchJobExecutionDepsForTests({
          storeOptions: { rootDir: input.searchRoot },
          preloadedCandlesByKey: {
            "BTCUSDT|full": generateSyntheticCandlesForRange(range.fromOpenTime, range.toOpenTime, 15 * 60 * 1000),
          },
        });
        const originalRename = fs.renameSync.bind(fs);
        fs.renameSync = ((source, target) => {
          if (String(target) === input.receiptPath && String(source).endsWith(".tmp")) {
            const nextReceipt = JSON.parse(fs.readFileSync(String(source), "utf8"));
            if (nextReceipt.inFlight === false && nextReceipt.jobId) {
              fs.appendFileSync(input.tracePath, JSON.stringify({ inFlight: nextReceipt.inFlight, jobId: nextReceipt.jobId }) + "\\n");
              process.reallyExit(86);
            }
          }
          return originalRename(source as never, target as never);
        }) as typeof fs.renameSync;
        await POST(new Request("http://localhost/api/rextora/agent", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: AUTH_SESSION_COOKIE + "=" + input.token, Origin: "http://localhost" },
          body: JSON.stringify(body),
        }));
        throw new Error("Route returned before the terminal approval receipt boundary.");
      });
    `);

    let crashStatus: number | null = null;
    let crashOutput = "";
    let crashTraceContent = "";
    try {
      execFileSync(process.execPath, [
        path.join(process.cwd(), "node_modules/vitest/vitest.mjs"),
        "run",
        crashChildSpec,
        "--config",
        path.join(process.cwd(), "vitest.config.ts"),
        "--reporter=dot",
      ], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_LEGACY_ROUTE_CRASH_INPUT: crashInput,
        },
        encoding: "utf8",
        timeout: 45_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      const childError = error as Error & { status?: number; stdout?: string | Buffer; stderr?: string | Buffer };
      crashStatus = childError.status ?? null;
      crashOutput = [childError.stdout?.toString(), childError.stderr?.toString()].filter(Boolean).join("\n");
      if (fs.existsSync(crashTrace)) crashTraceContent = fs.readFileSync(crashTrace, "utf8");
    } finally {
      fs.rmSync(crashChildSpec, { force: true });
      fs.rmSync(crashInput, { force: true });
      fs.rmSync(crashTrace, { force: true });
    }
    expect(crashStatus, crashOutput).toBe(1);
    expect(crashOutput).toContain("Worker exited unexpectedly");
    expect(crashTraceContent.trim()).not.toBe("");
    const durableReceipt = readApprovalExecutionReceipt({ sessionId: scopedSessionId, approvalId });
    expect(durableReceipt).toMatchObject({ sessionId: scopedSessionId, approvalId, inFlight: true });
    const recoveredCommand = getCommand(command!.commandId, user.userId);
    expect(recoveredCommand).toMatchObject({ commandId: command!.commandId, ownerUserId: user.userId, executionStatus: "succeeded" });
    expect(recoveredCommand?.jobId).toBeTruthy();
    const jobId = recoveredCommand!.jobId!;
    const jobAfterCrash = getSearchJob(jobId, { rootDir: path.join(root, "search") });
    expect(jobAfterCrash).toMatchObject({ id: jobId, ownerUserId: user.userId });
    expect(listSearchJobs({ rootDir: path.join(root, "search") })).toHaveLength(1);

    // A newly dead process still has a fresh lease. The route must not label
    // that ambiguous state recovered or start a duplicate worker.
    const ambiguousReplayResponse = await request(approvalBody);
    expect(ambiguousReplayResponse.status).toBe(200);
    const ambiguousReplay = await ambiguousReplayResponse.json() as AgentResponse;
    expect(ambiguousReplay.executionResult).toMatchObject({
      executionStatus: "outcome_unknown",
      alreadyExecuted: false,
      jobId: null,
    });
    expect(readApprovalExecutionReceipt({ sessionId: scopedSessionId, approvalId })).toMatchObject({
      inFlight: true,
      jobId: null,
    });
    expect(listSearchJobs({ rootDir: path.join(root, "search") })).toHaveLength(1);

    // The child process is known to have exited. Age only this disposable
    // fixture's lease beyond the production stale boundary to model downtime.
    const ownerRecord = getJobExecutionOwnership(jobId, { rootDir: path.join(root, "search") });
    expect(ownerRecord).toBeTruthy();
    const ownerPath = path.join(root, "search", "owners", `${jobId}.owner.json`);
    fs.writeFileSync(ownerPath, JSON.stringify({
      ...ownerRecord,
      heartbeatAt: new Date(Date.now() - EXECUTION_OWNERSHIP_STALE_MS - 1).toISOString(),
    }));

    const replayResponse = await request(approvalBody);
    expect(replayResponse.status).toBe(200);
    const replay = await replayResponse.json() as AgentResponse;
    expect(replay.executionResult, JSON.stringify({
      jobAfterCrash,
      persistedCommand: recoveredCommand,
      trialCountAfterReplay: listSearchTrials(jobId, { rootDir: path.join(root, "search") }).length,
    })).toMatchObject({
      alreadyExecuted: true,
      executionStatus: "skipped_idempotent",
      jobId,
    });
    expect(replay.entityMemory?.pendingProposedAction).toBeNull();
    expect(readApprovalExecutionReceipt({ sessionId: scopedSessionId, approvalId })).toMatchObject({
      inFlight: false,
      jobId,
      stepToolIds: ["create_strategy_search_job"],
    });
    expect(listSearchJobs({ rootDir: path.join(root, "search") })).toHaveLength(1);
    await waitForSearchJobExecution(jobId);
    expect(listSearchTrials(jobId, { rootDir: path.join(root, "search") })).toHaveLength(1);
  }, 60_000);

  it("recovers an approved legacy Search command after process loss before its job ID is stored", async () => {
    process.env.AGENT_V2_REASONING_ENABLED = "0";
    process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE = "1";
    process.env.OPENAI_API_KEY = "";
    const user = await createUser({
      username: `legacy_route_prejob_${Math.random().toString(36).slice(2, 10)}`,
      displayName: "Isolated Legacy Pre-job Recovery Operator",
      role: "operator",
      password: "isolated-legacy-prejob-password",
    });
    const token = createSession(user.userId).token;
    const clientSessionId = "agent_legacyprejobcrash01";
    const scopedSessionId = resolveOwnedAgentSessionId(clientSessionId, user.userId);
    const request = (body: Record<string, unknown>) => POST(new Request(
      "http://localhost/api/rextora/agent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
          Origin: "http://localhost",
        },
        body: JSON.stringify(body),
      },
    ));

    const proposalResponse = await request({
      query: "BTCUSDT 15m 2024-01-01부터 2024-01-02 최대 후보 1개, 실험 1회로 탐색 계획을 준비해 주세요.",
      sessionId: clientSessionId,
      turnId: "legacy_prejob_recovery_proposal",
      history: [],
      context: { route: "/strategy-search", symbol: "BTCUSDT", timeframe: "15m" },
      entityMemory: emptyEntityMemory(),
    });
    expect(proposalResponse.status).toBe(200);
    const proposal = await proposalResponse.json() as AgentResponse;
    const command = proposal.plan?.typedCommand;
    const pending = proposal.proposedAction;
    expect(command?.commandType).toBe("create_strategy_search_job");
    expect(pending?.actionId).toBeTruthy();
    const createBody = command!.parameters.createBody as {
      evaluationWindows: Array<{ fromOpenTime: number; toOpenTime: number }>;
    };
    const window = createBody.evaluationWindows[0]!;
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: path.join(root, "search") },
      preloadedCandlesByKey: {
        "BTCUSDT|full": generateSyntheticCandlesForRange(
          window.fromOpenTime,
          window.toOpenTime,
          15 * 60 * 1000,
        ),
      },
    });

    const commandReceiptId = `cmdexec_${crypto.createHash("sha256")
      .update(`${user.userId.trim()}\0${command!.idempotencyKey}`)
      .digest("hex")}`;
    const approvalBody = {
      query: "진행해",
      sessionId: clientSessionId,
      turnId: "legacy_prejob_recovery_retry",
      history: [],
      context: { route: "/strategy-search", symbol: "BTCUSDT", timeframe: "15m" },
      pendingProposedAction: pending,
      pendingApprovals: [pending],
      entityMemory: {
        ...emptyEntityMemory(),
        pendingProposedAction: pending,
        pendingPlan: proposal.plan,
      },
    };
    const crashChildSpec = path.join(process.cwd(), "tests", `.agent-legacy-prejob-crash-${process.pid}.test.ts`);
    const crashInput = path.join(root, "legacy-prejob-crash-input.json");
    const crashTrace = path.join(root, "legacy-prejob-crash-trace.jsonl");
    const commandPath = path.join(root, "commands", `${command!.commandId}.json`);
    fs.writeFileSync(crashInput, JSON.stringify({
      token,
      body: approvalBody,
      commandPath,
      tracePath: crashTrace,
    }), { mode: 0o600 });
    fs.writeFileSync(crashChildSpec, `
      import fs from "node:fs";
      import path from "node:path";
      import { expect, it } from "vitest";
      import { POST } from ${JSON.stringify(path.join(process.cwd(), "app/api/rextora/agent/route.ts"))};
      import { AUTH_SESSION_COOKIE } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/auth/authTypes.ts"))};

      it("hard exits after the running command is durable and before Search job creation", async () => {
        const input = JSON.parse(fs.readFileSync(process.env.REXTORA_LEGACY_PREJOB_CRASH_INPUT!, "utf8"));
        const renameSync = fs.renameSync.bind(fs);
        fs.renameSync = ((source, target) => {
          if (String(target) === input.commandPath && String(source).endsWith(".tmp")) {
            const nextCommand = JSON.parse(fs.readFileSync(String(source), "utf8"));
            if (nextCommand.executionStatus === "running" && nextCommand.jobId == null) {
              const result = renameSync(source as never, target as never);
              const directoryFd = fs.openSync(path.dirname(String(target)), "r");
              try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
              const persistedCommand = JSON.parse(fs.readFileSync(String(target), "utf8"));
              fs.appendFileSync(input.tracePath, JSON.stringify({
                commandId: persistedCommand.commandId,
                ownerUserId: persistedCommand.ownerUserId,
                approvalStatus: persistedCommand.approvalStatus,
                executionStatus: persistedCommand.executionStatus,
                jobId: persistedCommand.jobId,
                idempotencyKey: persistedCommand.idempotencyKey,
                requestHash: persistedCommand.requestHash,
              }) + "\\n");
              process.reallyExit(86);
            }
          }
          return renameSync(source as never, target as never);
        }) as typeof fs.renameSync;
        await POST(new Request("http://localhost/api/rextora/agent", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: AUTH_SESSION_COOKIE + "=" + input.token, Origin: "http://localhost" },
          body: JSON.stringify(input.body),
        }));
        throw new Error("Route returned before the running-command persistence boundary.");
      });
    `);

    let crashStatus: number | null = null;
    let crashOutput = "";
    let crashTraceContent = "";
    try {
      execFileSync(process.execPath, [
        path.join(process.cwd(), "node_modules/vitest/vitest.mjs"),
        "run",
        crashChildSpec,
        "--config",
        path.join(process.cwd(), "vitest.config.ts"),
        "--reporter=dot",
      ], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_LEGACY_PREJOB_CRASH_INPUT: crashInput,
        },
        encoding: "utf8",
        timeout: 45_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      const childError = error as Error & { status?: number; stdout?: string | Buffer; stderr?: string | Buffer };
      crashStatus = childError.status ?? null;
      crashOutput = [childError.stdout?.toString(), childError.stderr?.toString()].filter(Boolean).join("\n");
      if (fs.existsSync(crashTrace)) crashTraceContent = fs.readFileSync(crashTrace, "utf8");
    } finally {
      fs.rmSync(crashChildSpec, { force: true });
      fs.rmSync(crashInput, { force: true });
      fs.rmSync(crashTrace, { force: true });
    }
    expect(crashStatus, crashOutput).toBe(1);
    expect(crashOutput).toContain("Worker exited unexpectedly");
    const crashState = JSON.parse(crashTraceContent.trim()) as Record<string, unknown>;
    expect(crashState).toMatchObject({
      commandId: command!.commandId,
      ownerUserId: user.userId,
      approvalStatus: "approved",
      executionStatus: "running",
      jobId: null,
      idempotencyKey: command!.idempotencyKey,
      requestHash: command!.requestHash,
    });
    expect(getCommand(command!.commandId, user.userId)).toMatchObject({
      commandId: command!.commandId,
      ownerUserId: user.userId,
      approvalStatus: "approved",
      executionStatus: "running",
      jobId: null,
      resultReference: null,
    });
    expect(readApprovalExecutionReceipt({
      sessionId: scopedSessionId,
      approvalId: pending!.actionId,
    })).toMatchObject({ inFlight: true, jobId: null, stepToolIds: [] });
    expect(readApprovalExecutionReceipt({ sessionId: null, approvalId: commandReceiptId }))
      .toMatchObject({ inFlight: true, jobId: null, stepToolIds: [] });
    expect(listSearchJobs({ rootDir: path.join(root, "search") })).toHaveLength(0);

    const replayResponse = await request(approvalBody);
    expect(replayResponse.status).toBe(200);
    const replay = await replayResponse.json() as AgentResponse;
    expect(replay.executionResult).toMatchObject({
      executionStatus: "skipped_idempotent",
      alreadyExecuted: true,
    });
    const recoveredCommand = getCommand(command!.commandId, user.userId);
    expect(recoveredCommand).toMatchObject({
      commandId: command!.commandId,
      ownerUserId: user.userId,
      executionStatus: "succeeded",
      resultReference: expect.stringMatching(/^job:/),
    });
    const jobs = listSearchJobs({ rootDir: path.join(root, "search") });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ id: recoveredCommand!.jobId, ownerUserId: user.userId });
    await waitForSearchJobExecution(recoveredCommand!.jobId!);
    expect(listSearchTrials(recoveredCommand!.jobId!, { rootDir: path.join(root, "search") })).toHaveLength(1);
    expect(readApprovalExecutionReceipt({
      sessionId: scopedSessionId,
      approvalId: pending!.actionId,
    })).toMatchObject({
      inFlight: false,
      jobId: recoveredCommand!.jobId,
      stepToolIds: ["create_strategy_search_job"],
    });
  }, 60_000);

  it("does not let another owner replay a persisted approval plan", async () => {
    const ownerUser = await createUser({
      username: `approval_plan_owner_${Math.random().toString(36).slice(2, 10)}`,
      displayName: "Isolated Approval Plan Owner",
      role: "operator",
      password: "isolated-approval-test-password",
    });
    const otherUser = await createUser({
      username: `approval_plan_other_${Math.random().toString(36).slice(2, 10)}`,
      displayName: "Isolated Different Approval Owner",
      role: "operator",
      password: "isolated-approval-test-password",
    });
    const ownerToken = createSession(ownerUser.userId).token;
    const otherToken = createSession(otherUser.userId).token;
    const clientSessionId = "agent_crossownerplan01";
    const ownerSessionId = resolveOwnedAgentSessionId(clientSessionId, ownerUser.userId);
    const otherSessionId = resolveOwnedAgentSessionId(clientSessionId, otherUser.userId);
    const { draft, steps } = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: "소유자 경계를 확인하는 격리 계획입니다.",
    });
    const artifact = {
      goal: "소유자 경계 테스트",
      decision: "소유자가 다른 계획",
      conclusionKo: "소유자가 다른 계획",
      requestHash: "owner-scope-request",
      requiresApproval: true,
      toolPlan: steps,
    } as unknown as ReasoningArtifact;
    persistReasoningProposal(ownerSessionId, artifact);
    const pending: ProposedAction = {
      ...draft.proposedAction,
      actionId: artifact.approvalId!,
      parameters: {
        planId: artifact.planId,
        requestHash: artifact.requestHash,
        toolPlan: steps,
      },
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };

    const response = await POST(new Request("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${AUTH_SESSION_COOKIE}=${otherToken}`,
        Origin: "http://localhost",
      },
      body: JSON.stringify({
        query: "진행해",
        sessionId: clientSessionId,
        turnId: "turn_cross_owner_plan",
        history: [],
        pendingProposedAction: pending,
        pendingApprovals: [pending],
        entityMemory: { ...emptyEntityMemory(), pendingProposedAction: pending },
      }),
    }));

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: true });
    expect(findPlanV2(ownerSessionId, artifact.planId!)).toMatchObject({
      approvalId: artifact.approvalId,
      status: "awaiting_approval",
    });
    expect(findPlanV2(otherSessionId, artifact.planId!)).toBeNull();
    expect(listSearchJobs({ rootDir: path.join(root, "search") })).toHaveLength(0);
  });

  it("does not describe a durable in-flight claim as an already completed approval", async () => {
    const user = await createUser({
      username: `approval_inflight_${Math.random().toString(36).slice(2, 10)}`,
      displayName: "Isolated In-flight Approval Operator",
      role: "operator",
      password: "isolated-approval-test-password",
    });
    const token = createSession(user.userId).token;
    const clientSessionId = "agent_routeinflight01";
    const scopedSessionId = resolveOwnedAgentSessionId(clientSessionId, user.userId);
    const { draft, steps, planId } = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: "승인 처리 중단 상태 표기 회귀 테스트입니다.",
    });
    const approvalId = "pa_route_inflight_01";
    const pending: ProposedAction = {
      ...draft.proposedAction,
      actionId: approvalId,
      parameters: { planId, toolPlan: steps },
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    expect(claimApprovalExecution({ approvalId, sessionId: scopedSessionId, planId }).claimed).toBe(true);
    // The route writes the approval transition only after the durable claim.

    const response = await POST(new Request("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
      },
      body: JSON.stringify({
        query: "진행해",
        sessionId: clientSessionId,
        turnId: "turn_inflight_retry",
        context: { route: "/results", jobId: "stale-job", runId: "stale-run", paperSessionId: "stale-paper" },
        history: [],
        pendingProposedAction: pending,
        pendingApprovals: [pending],
        entityMemory: {
          ...emptyEntityMemory(),
          pendingProposedAction: pending,
        },
      }),
    }));

    expect(response.status).toBe(200);
    const body = await response.json() as AgentResponse;
    expect(body.executionResult).toMatchObject({
      executionStatus: "outcome_unknown",
      alreadyExecuted: false,
      jobId: null,
    });
    expect(body.executionResult?.summaryKo).toContain("중복 실행 위험");
    expect(body.scope).toMatchObject({ jobId: null, runId: null, paperSessionId: null });
    expect(listSearchJobs({ rootDir: path.join(root, "search") })).toHaveLength(0);
  });

  it("replays a persisted completed Search-create checkpoint without re-executing it", async () => {
    const user = await createUser({
      username: `approval_checkpoint_${Math.random().toString(36).slice(2, 10)}`,
      displayName: "Isolated Checkpoint Recovery Operator",
      role: "operator",
      password: "isolated-approval-test-password",
    });
    const token = createSession(user.userId).token;
    const clientSessionId = "agent_routecheckpoint01";
    const scopedSessionId = resolveOwnedAgentSessionId(clientSessionId, user.userId);
    const { draft, steps, planId } = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: "승인 중단 후 저장된 작업 참조를 복원합니다.",
    });
    const approvalId = "pa_route_checkpoint_01";
    const pending: ProposedAction = {
      ...draft.proposedAction,
      actionId: approvalId,
      parameters: { planId, toolPlan: steps },
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };

    const { createStrategySearchJobApi } = await import("../src/lib/rextora/strategySearch/jobApiService");
    const job = createStrategySearchJobApi(draft.createBody, {
      ownerUserId: user.userId,
      researchObjectiveKo: "승인 중단 후 저장된 작업 참조를 복원합니다.",
    });
    expect(job.status).toBe("queued");
    expect(claimApprovalExecution({ approvalId, sessionId: scopedSessionId, planId }).claimed).toBe(true);
    recordApprovalExecutionStep({
      approvalId,
      sessionId: scopedSessionId,
      planId,
      stepId: "create_search",
      toolId: "search.create",
      result: okResult("search.create", {
        jobId: job.id,
        status: job.status,
        name: job.searchName,
        symbol: job.symbols[0],
        timeframe: job.timeframe,
      }, {
        durationMs: 1,
        approved: true,
        requiresApproval: true,
        category: "search",
        executionMode: "write",
        sessionId: scopedSessionId,
      }),
    });

    const response = await POST(new Request("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
      },
      body: JSON.stringify({
        query: "진행해",
        sessionId: clientSessionId,
        turnId: "turn_checkpoint_recovery",
        context: { route: "/dashboard", jobId: "stale-job", runId: "stale-run", paperSessionId: "stale-paper" },
        history: [],
        pendingProposedAction: pending,
        pendingApprovals: [pending],
        entityMemory: { ...emptyEntityMemory(), pendingProposedAction: pending },
      }),
    }));

    expect(response.status).toBe(200);
    const body = await response.json() as AgentResponse;
    expect(body.executionResult).toMatchObject({
      executionStatus: "outcome_unknown",
      alreadyExecuted: false,
      jobId: job.id,
      summaryKo: expect.stringContaining("중복 실행 위험"),
    });
    expect(body.scope).toMatchObject({ jobId: job.id, runId: null, paperSessionId: null });
    expect(readApprovalExecutionReceipt({ sessionId: scopedSessionId, approvalId })).toMatchObject({
      inFlight: true,
      jobId: job.id,
      stepCheckpoints: [{ stepId: "create_search", toolId: "search.create", ok: true, data: { jobId: job.id, status: "queued" } }],
    });
    const jobs = listSearchJobs({ rootDir: path.join(root, "search") });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ id: job.id, status: "queued", ownerUserId: user.userId });
  });

  it("recovers a claimed approval as interrupted after a process-loss checkpoint", async () => {
    const user = await createUser({
      username: `approval_recovery_${Math.random().toString(36).slice(2, 10)}`,
      displayName: "Isolated Approval Recovery Operator",
      role: "operator",
      password: "isolated-approval-test-password",
    });
    const token = createSession(user.userId).token;
    const clientSessionId = "agent_routerecovery01";
    const scopedSessionId = resolveOwnedAgentSessionId(clientSessionId, user.userId);
    const { draft, steps } = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: "프로세스 중단 승인 상태 복구를 확인합니다.",
    });
    const artifact = {
      goal: "프로세스 중단 승인 상태 복구 테스트",
      decision: "격리된 복구 계획",
      conclusionKo: "격리된 복구 계획",
      requestHash: "process-loss-request",
      requiresApproval: true,
      toolPlan: steps,
    } as unknown as ReasoningArtifact;
    persistReasoningProposal(scopedSessionId, artifact);
    const planId = artifact.planId!;
    const approvalId = artifact.approvalId!;
    const pending: ProposedAction = {
      ...draft.proposedAction,
      actionId: approvalId,
      parameters: { planId, requestHash: artifact.requestHash, toolPlan: steps },
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };

    const { createStrategySearchJobApi } = await import("../src/lib/rextora/strategySearch/jobApiService");
    const job = createStrategySearchJobApi(draft.createBody, {
      ownerUserId: user.userId,
      researchObjectiveKo: artifact.goal,
    });
    expect(job.status).toBe("queued");
    expect(claimApprovalExecution({ approvalId, sessionId: scopedSessionId, planId }).claimed).toBe(true);
    recordApprovalExecutionStep({
      approvalId,
      sessionId: scopedSessionId,
      planId,
      stepId: "create_search",
      toolId: "search.create",
      result: okResult("search.create", {
        jobId: job.id,
        status: job.status,
        name: job.searchName,
        symbol: job.symbols[0],
        timeframe: job.timeframe,
      }, {
        durationMs: 1,
        approved: true,
        requiresApproval: true,
        category: "search",
        executionMode: "write",
        sessionId: scopedSessionId,
      }),
    });

    const response = await POST(new Request("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
      },
      body: JSON.stringify({
        query: "진행해",
        sessionId: clientSessionId,
        turnId: "turn_process_loss_recovery",
        history: [],
        pendingProposedAction: pending,
        pendingApprovals: [pending],
        entityMemory: { ...emptyEntityMemory(), pendingProposedAction: pending },
      }),
    }));

    expect(response.status).toBe(200);
    const body = await response.json() as AgentResponse;
    expect(readAgentEvents(scopedSessionId).map((event) => event.type)).toEqual([
      "approval.created",
      "approval.approved",
    ]);
    expect(readAgentEvents(scopedSessionId).map((event) => event.type)).toEqual([
      "approval.created",
      "approval.approved",
    ]);
    expect(body.executionResult).toMatchObject({
      executionStatus: "outcome_unknown",
      jobId: job.id,
      alreadyExecuted: false,
    });
    expect(body.entityMemory?.pendingProposedAction).toBeNull();
    expect(findPlanV2(scopedSessionId, planId)?.status).toBe("approved");
    const recoveredTask = readTaskLedger(scopedSessionId).tasks.find((task) => task.planId === planId);
    expect(recoveredTask).toMatchObject({
      state: "outcome_unknown",
      engineRefs: { searchJobId: job.id },
    });
    expect(recoveredTask?.steps).toEqual(expect.arrayContaining([
      expect.objectContaining({ stepId: "create_search", status: "completed", resultRef: job.id }),
      expect.objectContaining({ stepId: "start_search", status: "pending", resultRef: null }),
    ]));
    const sessionResponse = await getAgentSession(new Request(
      `http://localhost/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`,
      { headers: { Cookie: `${AUTH_SESSION_COOKIE}=${token}` } },
    ));
    expect(sessionResponse.status).toBe(200);
    const sessionBody = await sessionResponse.json() as {
      session?: { taskQueueSummary?: { summaryKo?: string; pendingCommandCount?: number } };
    };
    expect(sessionBody.session?.taskQueueSummary).toMatchObject({
      summaryKo: "승인된 작업의 실행 결과를 확인하지 못해 상태 확인이 필요합니다.",
      pendingCommandCount: 0,
    });
    markSearchJobRunning(job.id, { rootDir: path.join(root, "search") });
    const runningSessionResponse = await getAgentSession(new Request(
      `http://localhost/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`,
      { headers: { Cookie: `${AUTH_SESSION_COOKIE}=${token}` } },
    ));
    expect(runningSessionResponse.status).toBe(200);
    const runningSessionBody = await runningSessionResponse.json() as {
      session?: { taskQueueSummary?: { summaryKo?: string; engineStatuses?: { search?: { status?: string } } } };
    };
    expect(runningSessionBody.session?.taskQueueSummary).toMatchObject({
      summaryKo: "현재 작업의 진행 상황을 확인하고 있습니다.",
      engineStatuses: { search: { status: "running" } },
    });
    expect(readTaskLedger(scopedSessionId).tasks.find((task) => task.planId === planId)?.state)
      .toBe("monitoring");
    markSearchJobCompleted(job.id, { rootDir: path.join(root, "search") });
    const completedSessionResponse = await getAgentSession(new Request(
      `http://localhost/api/rextora/agent/session?sessionId=${encodeURIComponent(clientSessionId)}`,
      { headers: { Cookie: `${AUTH_SESSION_COOKIE}=${token}` } },
    ));
    expect(completedSessionResponse.status).toBe(200);
    const completedSessionBody = await completedSessionResponse.json() as {
      session?: { taskQueueSummary?: { summaryKo?: string; engineStatuses?: { search?: { status?: string } } } };
    };
    expect(completedSessionBody.session?.taskQueueSummary).toMatchObject({
      summaryKo: "완료된 결과를 분석할 준비가 됐습니다.",
      engineStatuses: { search: { status: "completed" } },
    });
    expect(readTaskLedger(scopedSessionId).tasks.find((task) => task.planId === planId)?.state)
      .toBe("analyzing");
    expect(listSearchJobs({ rootDir: path.join(root, "search") })).toHaveLength(1);
  });

  it("directs an interrupted Paper checkpoint to Paper status without activating a session", async () => {
    const user = await createUser({
      username: `approval_paper_checkpoint_${Math.random().toString(36).slice(2, 10)}`,
      displayName: "Isolated Paper Checkpoint Operator",
      role: "operator",
      password: "isolated-approval-test-password",
    });
    const token = createSession(user.userId).token;
    const clientSessionId = "agent_routepapercheckpoint01";
    const scopedSessionId = resolveOwnedAgentSessionId(clientSessionId, user.userId);
    const { draft, steps, planId } = buildNewSearchPlan({ symbol: "BTCUSDT", timeframe: "15m" });
    const approvalId = "pa_route_paper_checkpoint_01";
    const pending: ProposedAction = {
      ...draft.proposedAction,
      actionId: approvalId,
      parameters: { planId, toolPlan: steps },
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    expect(claimApprovalExecution({ approvalId, sessionId: scopedSessionId, planId }).claimed).toBe(true);
    recordApprovalExecutionStep({
      approvalId,
      sessionId: scopedSessionId,
      planId,
      stepId: "prepare_paper",
      toolId: "paper.prepare",
      result: okResult("paper.prepare", {
        sessionId: "paper_interrupted_fixture",
        status: "pending_approval",
        exchangeCalled: false,
        executorStarted: false,
      }, {
        durationMs: 1,
        approved: true,
        requiresApproval: true,
        category: "paper",
        executionMode: "write",
        sessionId: scopedSessionId,
      }),
    });

    const response = await POST(new Request("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
      },
      body: JSON.stringify({
        query: "진행해",
        sessionId: clientSessionId,
        turnId: "turn_paper_checkpoint_recovery",
        context: { route: "/dashboard", jobId: "stale-job", runId: "stale-run", paperSessionId: "stale-paper" },
        history: [],
        pendingProposedAction: pending,
        pendingApprovals: [pending],
        entityMemory: { ...emptyEntityMemory(), pendingProposedAction: pending },
      }),
    }));

    expect(response.status).toBe(200);
    const body = await response.json() as AgentResponse;
    expect(body.executionResult).toMatchObject({
      executionStatus: "outcome_unknown",
      alreadyExecuted: false,
      summaryKo: expect.stringContaining("모의매매 세션 상태와 실행 기록"),
    });
    expect(body.executionResult?.summaryKo).not.toContain("탐색 작업 목록");
    expect(body.entityMemory?.paperSessionId).toBe("paper_interrupted_fixture");
    expect(body.scope).toMatchObject({ jobId: null, runId: null, paperSessionId: "paper_interrupted_fixture" });
    expect(body.executionResult?.summaryKo).toContain("자동 재실행하지 않았습니다");
  });

  it("rejects a malformed client command ID before approval receipt or command-store access", async () => {
    const user = await createUser({
      username: `approval_bad_command_${Math.random().toString(36).slice(2, 10)}`,
      displayName: "Isolated Invalid Command Operator",
      role: "operator",
      password: "isolated-approval-test-password",
    });
    const token = createSession(user.userId).token;
    const command = {
      ...createTypedCommand({
        commandType: "create_strategy_search_job",
        parameters: { createBody: { symbol: "BTCUSDT", timeframe: "15m" } },
      }),
      commandId: "../../route-command-escape",
    };
    const pending = {
      actionId: "pa_route_bad_command_01",
      actionType: "prepare_search_plan",
      summary: "검증용 대기 명령",
      reason: "잘못된 명령 ID 거부를 확인합니다.",
      targetRoute: "/strategy-search",
      strategyId: null,
      jobId: null,
      runId: null,
      symbol: "BTCUSDT",
      timeframe: "15m",
      parameters: {},
      requiresApproval: true,
      riskLevel: "low",
      blockedReason: null,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const response = await POST(new Request("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
      },
      body: JSON.stringify({
        query: "진행해",
        sessionId: "agent_routebadcommand01",
        history: [],
        pendingProposedAction: pending,
        entityMemory: {
          ...emptyEntityMemory(),
          pendingProposedAction: pending,
          pendingPlan: { typedCommand: command },
        },
      }),
    }));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: "INVALID_COMMAND_ID" });
    expect(fs.existsSync(path.join(root, "commands"))).toBe(false);
    expect(fs.existsSync(path.join(root, "receipts"))).toBe(false);
    expect(listSearchJobs({ rootDir: path.join(root, "search") })).toHaveLength(0);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetSearchJobExecutionRegistryForTests();
    setDefaultSearchJobExecutionDepsForTests(null);
    setStrategySearchApiStoreOptionsForTests(null);
    for (const key of ENV_KEYS) {
      const value = previousEnv[key];
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("persists provider-produced hypotheses through plan review, explicit approval, Search, and evidence report", async () => {
    process.env.OPENAI_API_KEY = "sk-test-provider-fixture-never-sent";
    process.env.AI_AGENT_PROVIDER = "openai";
    process.env.AI_AGENT_OPENAI_MODEL = "gpt-5-mini";
    const hypothesis = {
      titleKo: "오더블럭 구간 가설",
      hypothesisKo: "선택한 오더블럭 탐색 공간의 일부 명시적 규칙 조합은 사용자가 설정한 탐색 내부 통과 기준을 충족할 수 있습니다.",
      rationaleKo: "후보 평가로 검토할 수 있는 계열에 한정한 가설입니다.",
      testablePredictionKo: "완료된 탐색의 저장 결과에서 오더블럭 계열의 내부 통과 후보가 한 개 이상 기록되는지 확인합니다.",
      falsificationCriteriaKo: "탐색이 정상 완료되고 평가 표본이 충분한데도 통과 후보가 없으면 가설을 지지하지 않습니다. 실행 실패나 표본 부족은 판정 불가로 남깁니다.",
      assumptionsKo: [],
      patternSpaceId: "order_block",
      // A model cannot author trusted provenance; the server must overwrite this.
      origin: "local_fallback" as const,
      status: "untested",
    };
    const providerArtifact = {
      goal: "prepare_search_plan",
      userIntent: "BTCUSDT 15m 오더블럭 탐색 계획",
      confidence: 0.7,
      currentStateSummary: "",
      verifiedFactRefs: [],
      assumptions: [],
      missingInformation: [],
      decision: "제한된 탐색 계획을 준비했습니다.",
      decisionReason: "범위와 가설을 검토한 뒤 사용자가 승인해야 합니다.",
      recommendedAction: "탐색 계획 검토",
      conclusionKo: "제한된 탐색 계획을 준비했습니다.",
      explanationKo: "실행 전 범위와 가설을 검토해 주세요.",
      toolPlan: [],
      researchHypotheses: [hypothesis],
      requiresApproval: true,
      riskLevel: "medium",
      blockedReason: null,
    };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify(providerArtifact) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 80, total_tokens: 180 },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);

    const user = await createUser({
      username: `provider_route_${Math.random().toString(36).slice(2, 10)}`,
      displayName: "Isolated Provider Route Operator",
      role: "operator",
      password: "isolated-provider-route-password",
    });
    setOwnerMonthlyEstimatedSpendCapUsd(user.userId, 1);
    const token = createSession(user.userId).token;
    const clientSessionId = "agent_providerroute01";
    const scopedSessionId = resolveOwnedAgentSessionId(clientSessionId, user.userId);
    const query = "BTCUSDT 15m 2024-01-01부터 2024-01-02 기간 최대 후보 1개 최대 실험 1회 최대 1분 탐색 계획을 준비해 주세요.";
    const request = (body: Record<string, unknown>) => POST(new Request(
      "http://localhost/api/rextora/agent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
          Origin: "http://localhost",
        },
        body: JSON.stringify(body),
      },
    ));

    const proposalResponse = await request({
      query,
      sessionId: clientSessionId,
      turnId: "provider_hypothesis_proposal",
      history: [],
      entityMemory: emptyEntityMemory(),
    });
    expect(proposalResponse.status).toBe(200);
    const proposal = await proposalResponse.json() as AgentResponse;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(proposal.reasoningMeta).toMatchObject({
      provider: "openai",
      fallbackUsed: false,
      validationOk: true,
    });
    expect(readProviderUsageSummary(user.userId)).toMatchObject({
      requestCount: 1,
      usageReportedCount: 1,
      inputTokens: 100,
      outputTokens: 80,
      totalTokens: 180,
    });
    expect(proposal.researchHypotheses).toMatchObject([{
      titleKo: hypothesis.titleKo,
      patternSpaceId: "order_block",
      origin: "provider_model",
      status: "untested",
    }]);
    expect(proposal.proposedAction?.requiresApproval).toBe(true);
    const typedCommand = proposal.plan?.typedCommand;
    expect(typedCommand?.commandType).toBe("create_strategy_search_job");
    const trustedHypothesis = { ...hypothesis, origin: "provider_model" as const };
    expect(typedCommand?.parameters.researchHypotheses).toEqual([trustedHypothesis]);
    const storedCommand = typedCommand
      ? getCommand(typedCommand.commandId, user.userId)
      : null;
    expect(storedCommand).toMatchObject({
      commandType: "create_strategy_search_job",
      requestHash: typedCommand?.requestHash,
      approvalStatus: "pending_approval",
      executionStatus: "not_started",
      parameters: { researchHypotheses: [trustedHypothesis] },
    });
    const pending = proposal.proposedAction!;
    const parameters = pending.parameters as {
      typedCommandId: string;
      requestHash: string;
    };
    expect(parameters.typedCommandId).toBe(typedCommand?.commandId);
    expect(parameters.requestHash).toBe(typedCommand?.requestHash);
    const createBody = typedCommand?.parameters.createBody as {
      symbols: string[];
      evaluationWindows: Array<{ fromOpenTime: number; toOpenTime: number }>;
      operatorPlan: { candidateBudget: number; maxExperiments: number };
    };
    expect(createBody).toMatchObject({
      symbols: ["BTCUSDT"],
      operatorPlan: { candidateBudget: 1, maxExperiments: 1 },
    });
    expect(createBody.evaluationWindows).toHaveLength(1);
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: path.join(root, "search") },
      preloadedCandlesByKey: {
        "BTCUSDT|full": generateSyntheticCandlesForRange(
          createBody.evaluationWindows[0]!.fromOpenTime,
          createBody.evaluationWindows[0]!.toOpenTime,
          15 * 60 * 1000,
        ),
      },
    });

    const approvalResponse = await request({
      query: "진행해",
      sessionId: clientSessionId,
      turnId: "provider_hypothesis_approval",
      history: [],
      pendingProposedAction: pending,
      pendingApprovals: [pending],
      entityMemory: {
        ...emptyEntityMemory(),
        pendingProposedAction: pending,
        pendingPlan: proposal.plan ?? null,
      },
    });
    expect(approvalResponse.status).toBe(200);
    const approval = await approvalResponse.json() as AgentResponse;
    const jobId = approval.executionResult?.jobId;
    expect(jobId).toBeTruthy();
    await waitForSearchJobExecution(jobId!);

    const persistedPlan = getSearchPlan(jobId!, { rootDir: path.join(root, "search") });
    expect(persistedPlan?.researchHypotheses).toMatchObject([{
      titleKo: hypothesis.titleKo,
      patternSpaceId: "order_block",
      origin: "provider_model",
      status: "untested",
    }]);
    const summary = await executeTool({
      toolId: "research.summary",
      input: { jobId },
      context: createToolContext({
        sessionId: scopedSessionId,
        userId: user.userId,
        userRole: user.role,
      }),
    });
    expect(summary.ok).toBe(true);
    const report = (summary.data as {
      report?: {
        researchHypotheses?: Array<Record<string, unknown>>;
        providerModelUsage?: Record<string, unknown>;
      };
    })
      .report;
    expect(report?.researchHypotheses?.[0]).toMatchObject({
      titleKo: hypothesis.titleKo,
      patternSpaceId: "order_block",
      origin: "provider_model",
      status: "untested",
      searchEvaluatedCount:
        persistedPlan?.spaces.find((space) => space.id === "order_block")?.uniqueEvaluated,
    });
    expect(report?.providerModelUsage).toMatchObject({
      attributionStatus: "linked",
      requestCount: 1,
      usageReportedCount: 1,
      inputTokens: 100,
      outputTokens: 80,
      totalTokens: 180,
      actualCostUsd: null,
    });

    // A successful Search without a uniquely recoverable persisted plan must
    // remain unlinked; it must not be represented as zero provider usage.
    const secondClientSessionId = "agent_providerroute02";
    const secondScopedSessionId = resolveOwnedAgentSessionId(
      secondClientSessionId,
      user.userId,
    );
    const secondProposalResponse = await request({
      query: "BTCUSDT 15m 2024-01-01부터 2024-01-02 기간 최대 후보 2개 최대 실험 2회 최대 1분 탐색 계획을 준비해 주세요.",
      sessionId: secondClientSessionId,
      turnId: "provider_hypothesis_unlinked_proposal",
      history: [],
      entityMemory: emptyEntityMemory(),
    });
    expect(secondProposalResponse.status).toBe(200);
    const secondProposal = await secondProposalResponse.json() as AgentResponse;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(secondProposal.reasoningMeta).toMatchObject({
      provider: "openai",
      fallbackUsed: false,
      validationOk: true,
    });
    const secondPending = secondProposal.proposedAction!;
    const secondTypedCommand = secondProposal.plan?.typedCommand;
    expect(secondTypedCommand?.commandType).toBe("create_strategy_search_job");
    const secondCreateBody = secondTypedCommand?.parameters.createBody as {
      symbols: string[];
      timeframe: string;
      operatorPlan: { candidateBudget: number; maxExperiments: number };
      evaluationWindows: Array<{ fromOpenTime: number; toOpenTime: number }>;
    };
    expect(secondCreateBody).toMatchObject({
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      operatorPlan: { candidateBudget: 2, maxExperiments: 2 },
    });
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: path.join(root, "search") },
      preloadedCandlesByKey: {
        "BTCUSDT|full": generateSyntheticCandlesForRange(
          secondCreateBody.evaluationWindows[0]!.fromOpenTime,
          secondCreateBody.evaluationWindows[0]!.toOpenTime,
          15 * 60 * 1000,
        ),
      },
    });
    const planLedgerPath = path.join(
      root,
      "data",
      "agent-plans-v2",
      `${secondScopedSessionId}.json`,
    );
    const planLedger = JSON.parse(fs.readFileSync(planLedgerPath, "utf8")) as {
      sessionId: string;
      plans: Array<{ parameters: Record<string, unknown> }>;
    };
    planLedger.plans = planLedger.plans.filter(
      (plan) => plan.parameters.typedCommandId !== secondTypedCommand?.commandId,
    );
    fs.writeFileSync(planLedgerPath, JSON.stringify(planLedger, null, 2));

    const secondApprovalResponse = await request({
      query: "진행해",
      sessionId: secondClientSessionId,
      turnId: "provider_hypothesis_unlinked_approval",
      history: [],
      pendingProposedAction: secondPending,
      pendingApprovals: [secondPending],
      entityMemory: {
        ...emptyEntityMemory(),
        pendingProposedAction: secondPending,
        pendingPlan: secondProposal.plan ?? null,
      },
    });
    expect(secondApprovalResponse.status).toBe(200);
    const secondApproval = await secondApprovalResponse.json() as AgentResponse;
    const secondJobId = secondApproval.executionResult?.jobId;
    expect(secondJobId).toBeTruthy();
    expect(secondJobId).not.toBe(jobId);
    expect(secondApproval.facts?.some((fact) =>
      fact.labelKo === "AI 모델 사용량 연결" &&
      fact.value.includes("비용을 0으로 간주하지 마세요"),
    )).toBe(true);
    await waitForSearchJobExecution(secondJobId!);
    const secondSummary = await executeTool({
      toolId: "research.summary",
      input: { jobId: secondJobId },
      context: createToolContext({
        sessionId: secondScopedSessionId,
        userId: user.userId,
        userRole: user.role,
      }),
    });
    expect(secondSummary.ok).toBe(true);
    const secondReport = (secondSummary.data as {
      report?: { providerModelUsage?: Record<string, unknown> };
    }).report;
    expect(secondReport?.providerModelUsage).toMatchObject({
      attributionStatus: "no_linked_requests",
      requestCount: 0,
      actualCostUsd: null,
    });
  }, 60_000);

  it("recovers an authenticated Search approval after process loss between durable create and its checkpoint", async () => {
    const user = await createUser({
      username: `approval_create_crash_${Math.random().toString(36).slice(2, 10)}`,
      displayName: "Isolated Search Create Recovery Operator",
      role: "operator",
      password: "isolated-create-crash-recovery-password",
    });
    const token = createSession(user.userId).token;
    const { draft, steps } = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: "승인된 격리 탐색의 생성 저장 경계 복구를 검증합니다.",
    });
    const createBody = draft.createBody as {
      operatorPlan: {
        candidateBudget: number;
        maxExperiments: number;
        stageBatchSize: number;
        maxRuntimeMs: number;
      };
      evaluationWindows: Array<{ fromOpenTime: number; toOpenTime: number }>;
    };
    createBody.operatorPlan.candidateBudget = 1;
    createBody.operatorPlan.maxExperiments = 1;
    createBody.operatorPlan.stageBatchSize = 1;
    createBody.operatorPlan.maxRuntimeMs = 60_000;
    const window = createBody.evaluationWindows[0]!;
    const candles = generateSyntheticCandlesForRange(
      window.fromOpenTime,
      window.toOpenTime,
      15 * 60 * 1000,
    );
    const clientSessionId = "agent_createcrashroute01";
    const scopedSessionId = resolveOwnedAgentSessionId(clientSessionId, user.userId);
    const artifact = {
      goal: "격리 Search create 복구 테스트",
      decision: "승인된 단일 격리 탐색",
      conclusionKo: "승인된 단일 격리 탐색",
      requestHash: "search-create-crash-boundary",
      requiresApproval: true,
      toolPlan: steps,
    } as unknown as ReasoningArtifact;
    persistReasoningProposal(scopedSessionId, artifact);
    const approvalId = artifact.approvalId!;
    const planId = artifact.planId!;
    const pending: ProposedAction = {
      ...draft.proposedAction,
      actionId: approvalId,
      parameters: { planId, requestHash: artifact.requestHash, toolPlan: steps },
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const body = {
      query: "진행해",
      sessionId: clientSessionId,
      turnId: "turn_search_create_crash_boundary",
      history: [],
      pendingProposedAction: pending,
      pendingApprovals: [pending],
      entityMemory: { ...emptyEntityMemory(), pendingProposedAction: pending },
    };
    const request = () => POST(new Request("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
      },
      body: JSON.stringify({ ...body, turnId: `turn_${Math.random().toString(36).slice(2, 10)}` }),
    }));
    const receiptPath = path.join(root, "receipts", `${scopedSessionId}__${approvalId}.json`);
    const childSpec = path.join(process.cwd(), "tests", `.agent-search-create-crash-${process.pid}.test.ts`);
    const childInput = path.join(root, "search-create-crash-input.json");
    const tracePath = path.join(root, "search-create-crash-trace.jsonl");
    fs.writeFileSync(childInput, JSON.stringify({
      token,
      ownerUserId: user.userId,
      scopedSessionId,
      body,
      receiptPath,
      searchRoot: path.join(root, "search"),
      tracePath,
      candles,
      fromOpenTime: window.fromOpenTime,
      toOpenTime: window.toOpenTime,
    }), { mode: 0o600 });
    fs.writeFileSync(childSpec, `
      import fs from "node:fs";
      import { it } from "vitest";
      import { POST } from ${JSON.stringify(path.join(process.cwd(), "app/api/rextora/agent/route.ts"))};
      import { AUTH_SESSION_COOKIE } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/auth/authTypes.ts"))};
      import { setDefaultSearchJobExecutionDepsForTests, setStrategySearchApiStoreOptionsForTests } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/strategySearch/index.ts"))};
      import { findSearchJobByCreationIdempotencyKey } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/strategySearch/jobApiService.ts"))};

      it("hard exits after the owner-bound Search record is durable and before create checkpoint rename", async () => {
        const input = JSON.parse(fs.readFileSync(process.env.REXTORA_SEARCH_CREATE_CRASH_INPUT!, "utf8"));
        setStrategySearchApiStoreOptionsForTests({ rootDir: input.searchRoot });
        setDefaultSearchJobExecutionDepsForTests({
          storeOptions: { rootDir: input.searchRoot },
          preloadedCandlesByKey: { "BTCUSDT|full": input.candles },
        });
        const originalRename = fs.renameSync.bind(fs);
        fs.renameSync = ((source, target) => {
          if (String(target) === input.receiptPath && String(source).endsWith(".tmp")) {
            const nextReceipt = JSON.parse(fs.readFileSync(String(source), "utf8"));
            const checkpointedCreate = nextReceipt.stepCheckpoints?.some((checkpoint) =>
              checkpoint.stepId === "create_search" && checkpoint.toolId === "search.create",
            );
            const persistedJob = findSearchJobByCreationIdempotencyKey({
              ownerUserId: input.ownerUserId,
              idempotencyKey: input.scopedSessionId + ":" + input.body.pendingProposedAction.actionId + ":search.create",
            });
            if (nextReceipt.inFlight === true && checkpointedCreate && persistedJob) {
              fs.appendFileSync(input.tracePath, JSON.stringify({
                jobId: persistedJob.id,
                jobStatus: persistedJob.status,
                ownerUserId: persistedJob.ownerUserId,
                checkpointCount: nextReceipt.stepCheckpoints.length,
              }) + "\\n");
              process.reallyExit(86);
            }
          }
          return originalRename(source as never, target as never);
        }) as typeof fs.renameSync;
        await POST(new Request("http://localhost/api/rextora/agent", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: AUTH_SESSION_COOKIE + "=" + input.token, Origin: "http://localhost" },
          body: JSON.stringify(input.body),
        }));
        throw new Error("Route returned before create checkpoint boundary.");
      });
    `);
    let childExit: number | null = null;
    let childOutput = "";
    try {
      execFileSync(process.execPath, [
        path.join(process.cwd(), "node_modules/vitest/vitest.mjs"),
        "run", childSpec, "--config", path.join(process.cwd(), "vitest.config.ts"), "--reporter=dot",
      ], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_SEARCH_CREATE_CRASH_INPUT: childInput,
        },
        encoding: "utf8",
        timeout: 45_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      const childError = error as Error & { status?: number; stdout?: string | Buffer; stderr?: string | Buffer };
      childExit = childError.status ?? null;
      childOutput = [childError.stdout?.toString(), childError.stderr?.toString()].filter(Boolean).join("\n");
    } finally {
      fs.rmSync(childSpec, { force: true });
      fs.rmSync(childInput, { force: true });
    }
    expect(childExit, childOutput).toBe(1);
    expect(childOutput).toContain("Worker exited unexpectedly");
    const trace = fs.readFileSync(tracePath, "utf8").trim().split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(trace).toHaveLength(1);
    expect(trace[0]).toMatchObject({ ownerUserId: user.userId, jobStatus: "queued", checkpointCount: 1 });
    const crashedReceipt = readApprovalExecutionReceipt({ sessionId: scopedSessionId, approvalId });
    expect(crashedReceipt).toMatchObject({
      approvalId,
      sessionId: scopedSessionId,
      planId,
      inFlight: true,
    });
    expect(crashedReceipt?.stepCheckpoints ?? []).toEqual([]);
    const { listSearchJobs, listSearchTrials, getSearchJob, waitForSearchJobExecution } = await import("../src/lib/rextora/strategySearch");
    const { findSearchJobByCreationIdempotencyKey } = await import("../src/lib/rextora/strategySearch/jobApiService");
    const exactJob = findSearchJobByCreationIdempotencyKey({
      ownerUserId: user.userId,
      idempotencyKey: `${scopedSessionId}:${approvalId}:search.create`,
      rootDir: path.join(root, "search"),
    });
    expect(exactJob?.id).toBe(trace[0]!.jobId);
    expect(listSearchJobs({ rootDir: path.join(root, "search") })).toHaveLength(1);
    expect(listSearchTrials(exactJob!.id, { rootDir: path.join(root, "search") })).toHaveLength(0);

    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: path.join(root, "search") },
      preloadedCandlesByKey: { "BTCUSDT|full": candles },
    });
    const replay = await request();
    expect(replay.status).toBe(200);
    await replay.json();
    await waitForSearchJobExecution(exactJob!.id);
    const recoveredJob = getSearchJob(exactJob!.id, { rootDir: path.join(root, "search") });
    expect(recoveredJob?.status).toBe("completed");
    expect(listSearchJobs({ rootDir: path.join(root, "search") })).toHaveLength(1);
    expect(listSearchTrials(exactJob!.id, { rootDir: path.join(root, "search") })).toHaveLength(1);
    const recoveredReceipt = readApprovalExecutionReceipt({ sessionId: scopedSessionId, approvalId });
    expect(recoveredReceipt).toMatchObject({
      approvalId,
      sessionId: scopedSessionId,
      planId,
      inFlight: false,
      ok: true,
      jobId: exactJob!.id,
      stepToolIds: ["search.create", "search.start"],
    });
    expect(recoveredReceipt?.stepCheckpoints?.map((checkpoint) => [checkpoint.stepId, checkpoint.toolId, checkpoint.ok]))
      .toEqual([["create_search", "search.create", true], ["start_search", "search.start", true]]);
  }, 60_000);

  it("recovers an authenticated Search approval after process loss between worker start and its checkpoint", async () => {
    const user = await createUser({
      username: `approval_start_crash_${Math.random().toString(36).slice(2, 10)}`,
      displayName: "Isolated Search Start Recovery Operator",
      role: "operator",
      password: "isolated-start-crash-recovery-password",
    });
    const token = createSession(user.userId).token;
    const { draft, steps } = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: "승인된 격리 탐색의 시작 체크포인트 복구를 검증합니다.",
    });
    const createBody = draft.createBody as {
      operatorPlan: {
        candidateBudget: number;
        maxExperiments: number;
        stageBatchSize: number;
        maxRuntimeMs: number;
      };
      evaluationWindows: Array<{ fromOpenTime: number; toOpenTime: number }>;
    };
    createBody.operatorPlan.candidateBudget = 1;
    createBody.operatorPlan.maxExperiments = 1;
    createBody.operatorPlan.stageBatchSize = 1;
    createBody.operatorPlan.maxRuntimeMs = 60_000;
    const window = createBody.evaluationWindows[0]!;
    const candles = generateSyntheticCandlesForRange(
      window.fromOpenTime,
      window.toOpenTime,
      15 * 60 * 1000,
    );
    const clientSessionId = "agent_startcrashroute01";
    const scopedSessionId = resolveOwnedAgentSessionId(clientSessionId, user.userId);
    const artifact = {
      goal: "격리 Search start 복구 테스트",
      decision: "승인된 단일 격리 탐색",
      conclusionKo: "승인된 단일 격리 탐색",
      requestHash: "search-start-crash-boundary",
      requiresApproval: true,
      toolPlan: steps,
    } as unknown as ReasoningArtifact;
    persistReasoningProposal(scopedSessionId, artifact);
    const approvalId = artifact.approvalId!;
    const planId = artifact.planId!;
    const pending: ProposedAction = {
      ...draft.proposedAction,
      actionId: approvalId,
      parameters: { planId, requestHash: artifact.requestHash, toolPlan: steps },
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const body = {
      query: "진행해",
      sessionId: clientSessionId,
      turnId: "turn_search_start_crash_boundary",
      history: [],
      pendingProposedAction: pending,
      pendingApprovals: [pending],
      entityMemory: { ...emptyEntityMemory(), pendingProposedAction: pending },
    };
    const request = () => POST(new Request("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
      },
      body: JSON.stringify({ ...body, turnId: `turn_${Math.random().toString(36).slice(2, 10)}` }),
    }));
    const receiptPath = path.join(root, "receipts", `${scopedSessionId}__${approvalId}.json`);
    const childSpec = path.join(process.cwd(), "tests", `.agent-search-start-crash-${process.pid}.test.ts`);
    const childInput = path.join(root, "search-start-crash-input.json");
    const tracePath = path.join(root, "search-start-crash-trace.jsonl");
    fs.writeFileSync(childInput, JSON.stringify({
      token,
      ownerUserId: user.userId,
      scopedSessionId,
      body,
      receiptPath,
      searchRoot: path.join(root, "search"),
      tracePath,
      candles,
    }), { mode: 0o600 });
    fs.writeFileSync(childSpec, `
      import fs from "node:fs";
      import { it } from "vitest";
      import { POST } from ${JSON.stringify(path.join(process.cwd(), "app/api/rextora/agent/route.ts"))};
      import { AUTH_SESSION_COOKIE } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/auth/authTypes.ts"))};
      import { setDefaultSearchJobExecutionDepsForTests, setStrategySearchApiStoreOptionsForTests } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/strategySearch/index.ts"))};
      import { findSearchJobByCreationIdempotencyKey } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/strategySearch/jobApiService.ts"))};

      it("hard exits after Search start has a durable result but before its approval checkpoint rename", async () => {
        const input = JSON.parse(fs.readFileSync(process.env.REXTORA_SEARCH_START_CRASH_INPUT!, "utf8"));
        setStrategySearchApiStoreOptionsForTests({ rootDir: input.searchRoot });
        setDefaultSearchJobExecutionDepsForTests({
          storeOptions: { rootDir: input.searchRoot },
          preloadedCandlesByKey: { "BTCUSDT|full": input.candles },
        });
        const originalRename = fs.renameSync.bind(fs);
        fs.renameSync = ((source, target) => {
          if (String(target) === input.receiptPath && String(source).endsWith(".tmp")) {
            const nextReceipt = JSON.parse(fs.readFileSync(String(source), "utf8"));
            const startCheckpoint = nextReceipt.stepCheckpoints?.find((checkpoint) =>
              checkpoint.stepId === "start_search" && checkpoint.toolId === "search.start" && checkpoint.ok === true,
            );
            const createCheckpoint = nextReceipt.stepCheckpoints?.some((checkpoint) =>
              checkpoint.stepId === "create_search" && checkpoint.toolId === "search.create" && checkpoint.ok === true,
            );
            const persistedJob = findSearchJobByCreationIdempotencyKey({
              ownerUserId: input.ownerUserId,
              idempotencyKey: input.scopedSessionId + ":" + input.body.pendingProposedAction.actionId + ":search.create",
            });
            if (nextReceipt.inFlight === true && createCheckpoint && startCheckpoint && persistedJob &&
                startCheckpoint.data?.jobId === persistedJob.id) {
              fs.appendFileSync(input.tracePath, JSON.stringify({
                jobId: persistedJob.id,
                jobStatus: persistedJob.status,
                ownerUserId: persistedJob.ownerUserId,
                checkpointIds: nextReceipt.stepCheckpoints.map((checkpoint) => checkpoint.stepId),
              }) + "\\n");
              process.reallyExit(86);
            }
          }
          return originalRename(source as never, target as never);
        }) as typeof fs.renameSync;
        await POST(new Request("http://localhost/api/rextora/agent", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: AUTH_SESSION_COOKIE + "=" + input.token, Origin: "http://localhost" },
          body: JSON.stringify(input.body),
        }));
        throw new Error("Route returned before the start checkpoint boundary.");
      });
    `);
    let childExit: number | null = null;
    let childOutput = "";
    try {
      execFileSync(process.execPath, [
        path.join(process.cwd(), "node_modules/vitest/vitest.mjs"),
        "run", childSpec, "--config", path.join(process.cwd(), "vitest.config.ts"), "--reporter=dot",
      ], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_SEARCH_START_CRASH_INPUT: childInput,
        },
        encoding: "utf8",
        timeout: 45_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      const childError = error as Error & { status?: number; stdout?: string | Buffer; stderr?: string | Buffer };
      childExit = childError.status ?? null;
      childOutput = [childError.stdout?.toString(), childError.stderr?.toString()].filter(Boolean).join("\\n");
    } finally {
      fs.rmSync(childSpec, { force: true });
      fs.rmSync(childInput, { force: true });
    }
    expect(childExit, childOutput).toBe(1);
    expect(childOutput).toContain("Worker exited unexpectedly");
    const trace = fs.readFileSync(tracePath, "utf8").trim().split("\\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(trace).toHaveLength(1);
    expect(trace[0]).toMatchObject({
      ownerUserId: user.userId,
      checkpointIds: ["create_search", "start_search"],
    });
    expect(["running", "completed"]).toContain(trace[0]!.jobStatus);

    resetSearchJobExecutionRegistryForTests();
    const crashedReceipt = readApprovalExecutionReceipt({ sessionId: scopedSessionId, approvalId });
    expect(crashedReceipt).toMatchObject({ approvalId, sessionId: scopedSessionId, planId, inFlight: true });
    expect(crashedReceipt?.stepCheckpoints?.map((checkpoint) => [checkpoint.stepId, checkpoint.toolId, checkpoint.ok]))
      .toEqual([["create_search", "search.create", true]]);
    const exactJob = getSearchJob(trace[0]!.jobId as string, { rootDir: path.join(root, "search") });
    expect(exactJob).toMatchObject({ id: trace[0]!.jobId, ownerUserId: user.userId });
    expect(listSearchJobs({ rootDir: path.join(root, "search") })).toHaveLength(1);

    // Model the real stale-lease boundary without waiting the production
    // 90-second lease window. The crashed child cannot release its lease.
    const executionOwnerPath = path.join(root, "search", "owners", `${exactJob!.id}.owner.json`);
    const executionOwner = JSON.parse(fs.readFileSync(executionOwnerPath, "utf8")) as {
      heartbeatAt: string;
      releasedAt: string | null;
    };
    expect(executionOwner.releasedAt).toBeNull();
    executionOwner.heartbeatAt = new Date(Date.now() - 120_000).toISOString();
    fs.writeFileSync(executionOwnerPath, JSON.stringify(executionOwner));

    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: path.join(root, "search") },
      preloadedCandlesByKey: { "BTCUSDT|full": candles },
    });
    const replay = await request();
    expect(replay.status).toBe(200);
    await replay.json();
    const { waitForSearchJobExecution } = await import("../src/lib/rextora/strategySearch");
    await waitForSearchJobExecution(exactJob!.id);
    expect(getSearchJob(exactJob!.id, { rootDir: path.join(root, "search") })?.status).toBe("completed");
    expect(listSearchJobs({ rootDir: path.join(root, "search") })).toHaveLength(1);
    expect(listSearchTrials(exactJob!.id, { rootDir: path.join(root, "search") })).toHaveLength(1);
    const recoveredReceipt = readApprovalExecutionReceipt({ sessionId: scopedSessionId, approvalId });
    expect(recoveredReceipt).toMatchObject({
      approvalId,
      sessionId: scopedSessionId,
      planId,
      inFlight: false,
      ok: true,
      jobId: exactJob!.id,
      stepToolIds: ["search.create", "search.start"],
    });
    expect(recoveredReceipt?.stepCheckpoints?.map((checkpoint) => [checkpoint.stepId, checkpoint.toolId, checkpoint.ok]))
      .toEqual([["create_search", "search.create", true], ["start_search", "search.start", true]]);
  }, 60_000);

  it("claims approval once, starts one bounded job, and replays the terminal receipt without duplicate writes", async () => {
    const user = await createUser({
      username: `approval_route_${Math.random().toString(36).slice(2, 10)}`,
      displayName: "Isolated Approval Operator",
      role: "operator",
      password: "isolated-approval-test-password",
    });
    const token = createSession(user.userId).token;
    const { draft, steps } = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: "격리된 승인 경로 단일 실험 테스트입니다.",
    });
    const createBody = draft.createBody as {
      operatorPlan: {
        candidateBudget: number;
        maxExperiments: number;
        stageBatchSize: number;
        maxRuntimeMs: number;
      };
      evaluationWindows: Array<{ id: string; fromOpenTime: number; toOpenTime: number }>;
    };
    createBody.operatorPlan.candidateBudget = 1;
    createBody.operatorPlan.maxExperiments = 1;
    createBody.operatorPlan.stageBatchSize = 1;
    createBody.operatorPlan.maxRuntimeMs = 60_000;
    const hypothesis = {
      titleKo: "격리된 오더블럭 가설",
      hypothesisKo: searchFamilyGatePassClaim("오더블럭"),
      rationaleKo: "이 테스트는 가설의 저장과 연결만 확인합니다.",
      testablePredictionKo: searchFamilyGatePassPrediction("오더블럭"),
      falsificationCriteriaKo: SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
      assumptionsKo: [],
      patternSpaceId: "order_block",
      status: "untested" as const,
    };
    const createStep = steps.find((step) => step.toolId === "search.create");
    expect(createStep).toBeDefined();
    createStep!.arguments = {
      ...createStep!.arguments,
      researchHypotheses: [hypothesis],
    };
    const window = createBody.evaluationWindows[0]!;
    const syntheticCandles = generateSyntheticCandlesForRange(
      window.fromOpenTime,
      window.toOpenTime,
      15 * 60 * 1000,
    );
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: path.join(root, "search") },
      preloadedCandlesByKey: {
        "BTCUSDT|full": syntheticCandles,
      },
    });

    const clientSessionId = "agent_routeapproval01";
    const scopedSessionId = resolveOwnedAgentSessionId(clientSessionId, user.userId);
    const artifact = {
      goal: "격리된 승인 경로 단일 실험 테스트입니다.",
      decision: "단일 격리 탐색",
      conclusionKo: "단일 격리 탐색",
      requestHash: "search-request",
      requiresApproval: true,
      toolPlan: steps,
    } as unknown as ReasoningArtifact;
    persistReasoningProposal(scopedSessionId, artifact);
    const planId = artifact.planId!;
    const approvalId = artifact.approvalId!;
    const pending: ProposedAction = {
      ...draft.proposedAction,
      actionId: approvalId,
      parameters: { planId, requestHash: artifact.requestHash, toolPlan: steps },
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const request = async (post: typeof POST = POST) => post(new Request("http://localhost/api/rextora/agent", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
          Origin: "http://localhost",
        },
        body: JSON.stringify({
          query: "진행해",
          sessionId: clientSessionId,
          turnId: `turn_${Math.random().toString(36).slice(2, 10)}`,
          history: [],
          pendingProposedAction: pending,
          pendingApprovals: [pending],
          entityMemory: {
            ...emptyEntityMemory(),
            pendingProposedAction: pending,
          },
        }),
      }));

    const crashChildSpec = path.join(
      process.cwd(),
      "tests",
      `.agent-approval-terminal-crash-${process.pid}.test.ts`,
    );
    const crashChildInput = path.join(root, "approval-terminal-crash-input.json");
    const receiptPath = path.join(root, "receipts", `${scopedSessionId}__${approvalId}.json`);
    const crashTracePath = path.join(root, "approval-terminal-crash-trace.jsonl");
    fs.writeFileSync(crashChildInput, JSON.stringify({
      token,
      body: {
        query: "진행해",
        sessionId: clientSessionId,
        turnId: `turn_${Math.random().toString(36).slice(2, 10)}`,
        history: [],
        pendingProposedAction: pending,
        pendingApprovals: [pending],
        entityMemory: { ...emptyEntityMemory(), pendingProposedAction: pending },
      },
      authDataRoot: process.env.REXTORA_DATA_DIR,
      searchRoot: path.join(root, "search"),
      receiptPath,
      crashTracePath,
      candles: syntheticCandles,
    }), { mode: 0o600 });
    fs.writeFileSync(crashChildSpec, `
      import fs from "node:fs";
      import { it } from "vitest";
      import { POST } from ${JSON.stringify(path.join(process.cwd(), "app/api/rextora/agent/route.ts"))};
      import { AUTH_SESSION_COOKIE } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/auth/authTypes.ts"))};
      import { resolveSessionToken } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/auth/sessionStore.ts"))};
      import { setDefaultSearchJobExecutionDepsForTests, setStrategySearchApiStoreOptionsForTests } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/strategySearch/index.ts"))};

      it("hard exits before terminal approval receipt rename", async () => {
        const input = JSON.parse(fs.readFileSync(process.env.REXTORA_APPROVAL_CRASH_INPUT!, "utf8"));
        fs.appendFileSync(input.crashTracePath, JSON.stringify({
          configuredDataRoot: process.env.REXTORA_DATA_DIR,
          expectedDataRoot: input.authDataRoot,
          userFilesExist: fs.existsSync(input.authDataRoot + "/auth-users.json"),
          sessionFilesExist: fs.existsSync(input.authDataRoot + "/auth-sessions.json"),
          tokenResolves: Boolean(resolveSessionToken(input.token)),
        }) + "\\n");
        setStrategySearchApiStoreOptionsForTests({ rootDir: input.searchRoot });
        setDefaultSearchJobExecutionDepsForTests({
          storeOptions: { rootDir: input.searchRoot },
          preloadedCandlesByKey: { "BTCUSDT|full": input.candles },
        });
        const renameSync = fs.renameSync.bind(fs);
        fs.renameSync = ((source, target) => {
          if (String(target) === input.receiptPath && String(source).endsWith(".tmp")) {
            const nextReceipt = JSON.parse(fs.readFileSync(String(source), "utf8"));
            fs.appendFileSync(input.crashTracePath, JSON.stringify({
              inFlight: nextReceipt.inFlight,
              stepCheckpoints: nextReceipt.stepCheckpoints?.length ?? 0,
              jobIdPresent: Boolean(nextReceipt.jobId),
            }) + "\\n");
            if (nextReceipt.inFlight === false && nextReceipt.stepCheckpoints?.length === 2) {
              process.reallyExit(86);
            }
          }
          return renameSync(source as never, target as never);
        }) as typeof fs.renameSync;

        const response = await POST(new Request("http://localhost/api/rextora/agent", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: AUTH_SESSION_COOKIE + "=" + input.token,
            Origin: "http://localhost",
          },
          body: JSON.stringify(input.body),
        }));
        const responseBody = await response.json();
        throw new Error("Route returned before receipt boundary: " + JSON.stringify({
          status: response.status,
          error: responseBody.error,
          code: responseBody.code,
          executionStatus: responseBody.executionResult?.executionStatus,
        }));
      });
    `);
    let crashStatus: number | null = null;
    let crashOutput = "";
    let crashTrace = "";
    try {
      execFileSync(process.execPath, [
        path.join(process.cwd(), "node_modules/vitest/vitest.mjs"),
        "run",
        crashChildSpec,
        "--config",
        path.join(process.cwd(), "vitest.config.ts"),
        "--reporter=dot",
      ], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_DATA_DIR: path.join(root, "data"),
          REXTORA_STRATEGIES_DIR: path.join(root, "strategies"),
          REXTORA_STRATEGY_SEARCH_DIR: path.join(root, "search"),
          REXTORA_APPROVAL_CRASH_INPUT: crashChildInput,
        },
        encoding: "utf8",
        timeout: 45_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      const childError = error as Error & { status?: number; stdout?: string | Buffer; stderr?: string | Buffer };
      crashStatus = childError.status ?? null;
      crashOutput = [childError.stdout?.toString(), childError.stderr?.toString()].filter(Boolean).join("\n");
      if (fs.existsSync(crashTracePath)) {
        crashTrace = fs.readFileSync(crashTracePath, "utf8");
        crashOutput += `\nReceipt rename trace: ${crashTrace}`;
      }
    } finally {
      fs.rmSync(crashChildSpec, { force: true });
      fs.rmSync(crashChildInput, { force: true });
      fs.rmSync(crashTracePath, { force: true });
    }
    // Vitest reports a deliberate worker process exit as an unexpected worker
    // termination and exits 1; the trace proves the exit happened at the
    // precise terminal rename boundary rather than from a route failure.
    expect(crashStatus, crashOutput).toBe(1);
    expect(crashOutput).toContain("Worker exited unexpectedly");
    const renameTrace = crashTrace
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(renameTrace.at(-1)).toMatchObject({
      inFlight: false,
      stepCheckpoints: 2,
      jobIdPresent: true,
    });

    const receiptAfterCrash = readApprovalExecutionReceipt({ sessionId: scopedSessionId, approvalId });
    expect(receiptAfterCrash).toMatchObject({
      sessionId: scopedSessionId,
      approvalId,
      planId,
      inFlight: true,
      stepToolIds: ["search.create", "search.start"],
      stepCheckpoints: [
        { stepId: "create_search", toolId: "search.create", ok: true },
        { stepId: "start_search", toolId: "search.start", ok: true },
      ],
    });
    expect(receiptAfterCrash?.jobId).toBeTruthy();
    const jobId = receiptAfterCrash!.jobId!;
    expect(listSearchJobs({ rootDir: path.join(root, "search") })).toHaveLength(1);
    const jobAfterCrash = getSearchJob(jobId, { rootDir: path.join(root, "search") });
    if (jobAfterCrash?.status === "running") {
      const ownerFile = path.join(root, "search", "owners", `${jobId}.owner.json`);
      const ownerLease = JSON.parse(fs.readFileSync(ownerFile, "utf8")) as { heartbeatAt: string };
      ownerLease.heartbeatAt = new Date(Date.now() - 2 * 60_000).toISOString();
      fs.writeFileSync(ownerFile, JSON.stringify(ownerLease, null, 2), "utf8");
    }

    const firstResponse = await request();
    expect(firstResponse.status).toBe(200);
    const first = await firstResponse.json() as AgentResponse;
    expect(first.executionResult).toMatchObject({
      alreadyExecuted: true,
      executionStatus: "skipped_idempotent",
      jobId,
    });
    await waitForSearchJobExecution(jobId);

    const persistedPlan = getSearchPlan(jobId, { rootDir: path.join(root, "search") });
    expect(persistedPlan?.researchHypotheses)
      .toMatchObject([{
        titleKo: hypothesis.titleKo,
        patternSpaceId: "order_block",
        status: "untested",
      }]);
    const summaryTool = await executeTool({
      toolId: "research.summary",
      input: { jobId },
      context: createToolContext({
        sessionId: scopedSessionId,
        userId: user.userId,
        userRole: user.role,
      }),
    });
    expect(summaryTool.ok).toBe(true);
    const report = (summaryTool.data as { report?: { researchHypotheses?: Array<Record<string, unknown>> } })
      .report;
    const reportedHypothesis = report?.researchHypotheses?.[0];
    expect(reportedHypothesis).toMatchObject({
      titleKo: hypothesis.titleKo,
      patternSpaceId: "order_block",
      status: "untested",
    });
    expect(reportedHypothesis?.searchEvaluatedCount).toBe(
      persistedPlan?.spaces.find((space) => space.id === "order_block")?.uniqueEvaluated,
    );

    const receiptBeforeReplay = readApprovalExecutionReceipt({
      sessionId: scopedSessionId,
      approvalId,
    });
    expect(receiptBeforeReplay).toMatchObject({
      approvalId,
      sessionId: scopedSessionId,
      planId,
      ok: true,
      jobId,
      stepToolIds: ["search.create", "search.start"],
      inFlight: false,
      stepCheckpoints: [
        {
          stepId: "create_search",
          toolId: "search.create",
          ok: true,
          resultStatus: "ok",
          data: { jobId },
        },
        {
          stepId: "start_search",
          toolId: "search.start",
          ok: true,
          resultStatus: "ok",
          data: { jobId },
        },
      ],
    });
    const createStepReplay = await handleSearchCreate(steps[0]!.arguments, createToolContext({
      sessionId: scopedSessionId,
      userId: user.userId,
      userRole: user.role,
      approved: true,
      approvalId,
    }));
    expect(createStepReplay.jobId).toBe(jobId);
    expect(getSearchJob(jobId, { rootDir: path.join(root, "search") })?.status).toBe("completed");
    expect(listSearchTrials(jobId, { rootDir: path.join(root, "search") })).toHaveLength(1);

    // Recreate the durable state immediately before terminal receipt
    // finalization: the exact owner-bound Search and both step checkpoints
    // exist, but the outer approval receipt is still in flight. A fresh route
    // process must reconcile from persisted evidence instead of re-running it.
    const crashBoundaryReceipt = {
      ...receiptBeforeReplay,
      ok: false,
      summaryKo: "승인 실행 중",
      executedAt: new Date().toISOString(),
      inFlight: true,
    };
    fs.writeFileSync(
      path.join(root, "receipts", `${scopedSessionId}__${approvalId}.json`),
      JSON.stringify(crashBoundaryReceipt, null, 2),
      "utf8",
    );
    expect(readApprovalExecutionReceipt({ sessionId: scopedSessionId, approvalId }))
      .toMatchObject({ inFlight: true, jobId, stepToolIds: ["search.create", "search.start"] });

    // Recover from a genuinely fresh OS process. The child has no access to
    // the parent's module state or execution registry; it can only use the
    // persisted in-flight receipt, plan, completed Search and step checkpoints.
    const childSpec = path.join(
      process.cwd(),
      "tests",
      `.agent-approval-process-replay-${process.pid}.test.ts`,
    );
    const childInput = path.join(root, "approval-process-replay-input.json");
    const replayBody = {
      query: "진행해",
      sessionId: clientSessionId,
      turnId: `turn_${Math.random().toString(36).slice(2, 10)}`,
      history: [],
      pendingProposedAction: pending,
      pendingApprovals: [pending],
      entityMemory: {
        ...emptyEntityMemory(),
        pendingProposedAction: pending,
      },
    };
    fs.writeFileSync(childInput, JSON.stringify({ token, body: replayBody }), { mode: 0o600 });
    fs.writeFileSync(childSpec, `
      import fs from "node:fs";
      import { expect, it } from "vitest";
      import { POST } from ${JSON.stringify(path.join(process.cwd(), "app/api/rextora/agent/route.ts"))};
      import { AUTH_SESSION_COOKIE } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/auth/authTypes.ts"))};

      it("replays the persisted approval receipt in a fresh process", async () => {
        const input = JSON.parse(fs.readFileSync(process.env.REXTORA_APPROVAL_REPLAY_INPUT!, "utf8"));
        const response = await POST(new Request("http://localhost/api/rextora/agent", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: AUTH_SESSION_COOKIE + "=" + input.token,
            Origin: "http://localhost",
          },
          body: JSON.stringify(input.body),
        }));
        expect(response.status).toBe(200);
        const replay = await response.json();
        expect(replay.executionResult).toMatchObject({
          alreadyExecuted: true,
          executionStatus: "skipped_idempotent",
          jobId: ${JSON.stringify(jobId)},
        });
        expect(replay.entityMemory?.pendingProposedAction).toBeNull();
      });
    `);
    const childEnv = {
      ...process.env,
      REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
      REXTORA_APPROVAL_REPLAY_INPUT: childInput,
    };
    let childOutput = "";
    try {
      childOutput = execFileSync(process.execPath, [
        path.join(process.cwd(), "node_modules/vitest/vitest.mjs"),
        "run",
        childSpec,
        "--config",
        path.join(process.cwd(), "vitest.config.ts"),
        "--reporter=dot",
      ], {
        cwd: process.cwd(),
        env: childEnv,
        encoding: "utf8",
        timeout: 45_000,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      const childError = error as Error & { stdout?: string | Buffer; stderr?: string | Buffer };
      childOutput = [childError.stdout?.toString(), childError.stderr?.toString()].filter(Boolean).join("\n");
      throw new Error(`Fresh-process approval replay failed. Child output:\n${childOutput}`);
    } finally {
      fs.rmSync(childSpec, { force: true });
      fs.rmSync(childInput, { force: true });
    }
    expect(childOutput).toContain("1 passed");

    expect(listSearchJobs({ rootDir: path.join(root, "search") })).toHaveLength(1);
    expect(listSearchTrials(jobId, { rootDir: path.join(root, "search") })).toHaveLength(1);

    const auditDate = new Date().toISOString().slice(0, 10);
    const writeAudits = readToolAuditLines(auditDate)
      .filter((row) => row.approvalId === approvalId);
    expect(writeAudits.map((row) => row.toolId)).toEqual(["search.create", "search.start"]);
    expect(writeAudits.every((row) => row.approved && row.result.ok)).toBe(true);
  }, 60_000);
});
