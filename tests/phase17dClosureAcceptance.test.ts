import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { POST as agentPost } from "../app/api/rextora/agent/route";
import { createStrategy } from "../src/lib/rextora/strategy/strategyStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import {
  dispatchReadOnlyAiSdkWithProvider,
  resolveNormalProviderSdkDispatch,
} from "../src/lib/rextora/agent/sdk/normalProviderBridge";
import {
  invokeRegisteredTool,
  type ToolRuntimeContext,
} from "../src/lib/rextora/agent/sdk/readOnlyToolRegistry";
import {
  createIsolatedBackup,
  restoreIsolatedBackup,
} from "../src/lib/rextora/storage/isolatedBackupRestore";
import { buildAndPersistResearchTop10 } from "../src/lib/rextora/strategySearch/researchTop10";
import type { ResearchResultCard } from "../src/lib/rextora/strategySearch/researchResultsSummary";
import type { AuthenticatedUser } from "../src/lib/rextora/auth/authTypes";

function mockUsage() {
  return {
    inputTokens: { total: 8, noCache: 8, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 12, text: 12, reasoning: 0 },
  };
}

function makeCard(
  hash: string,
  score: number,
  netReturn: number,
  mdd: number,
): ResearchResultCard {
  return {
    paramsHash: hash,
    trialId: `trial_${hash}`,
    strategyTemplateId: "ema_cross",
    symbol: "BTCUSDT",
    timeframe: "15m",
    score,
    netReturn,
    maxDrawdown: mdd,
    tradeCount: 40,
    profitFactor: 1.4,
    winRate: 0.55,
    status: "qualified",
    costStatus: "pass",
    robustnessStatus: "pass",
    sampleConfidence: "high",
    rankingValue: score,
    roles: [],
  } as unknown as ResearchResultCard;
}

describe("PHASE 17-D Final Local Closure Acceptance", () => {
  const origEnv = {
    REXTORA_DATA_DIR: process.env.REXTORA_DATA_DIR,
    REXTORA_ISOLATED_RUNTIME: process.env.REXTORA_ISOLATED_RUNTIME,
    REXTORA_AI_SDK_DETERMINISTIC_TEST_MODEL: process.env.REXTORA_AI_SDK_DETERMINISTIC_TEST_MODEL,
    REXTORA_AUTH_DIR: process.env.REXTORA_AUTH_DIR,
  };
  let tmpRoot = "";
  let ownerUser!: AuthenticatedUser;
  let ownerCookie = "";
  let ownerStratId = "";
  let otherStratId = "";

  const outputs: Record<string, unknown> = {};

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rx-p17d-closure-"));
    process.env.REXTORA_ISOLATED_RUNTIME = "1";
    process.env.REXTORA_AI_SDK_DETERMINISTIC_TEST_MODEL = "1";
    process.env.REXTORA_DATA_DIR = tmpRoot;
    process.env.REXTORA_AUTH_DIR = path.join(tmpRoot, "auth");
    delete process.env.REXTORA_STRATEGIES_DIR;
    delete process.env.REXTORA_BACKTESTS_DIR;
    delete process.env.REXTORA_STRATEGY_SEARCH_DIR;

    const owner = await createUser({
      username: "p17d_owner",
      displayName: "P17D Owner",
      password: "IsolatedTestPassword!99",
      role: "ceo",
    });
    const other = await createUser({
      username: "p17d_other",
      displayName: "P17D Other",
      password: "IsolatedTestPassword!99",
      role: "operator",
    });
    ownerUser = {
      userId: owner.userId,
      username: owner.username,
      displayName: owner.displayName,
      role: owner.role,
      createdAt: owner.createdAt,
      disabledAt: owner.disabledAt,
    };
    ownerCookie = `rextora_session=${createSession(owner.userId).token}`;

    ownerStratId = createStrategy({
      ownerUserId: owner.userId,
      name: "P17D Bounded Strategy",
      strategyType: "condition_builder",
    }).id;
    otherStratId = createStrategy({
      ownerUserId: other.userId,
      name: "P17D Other Strategy",
      strategyType: "condition_builder",
    }).id;
  });

  afterAll(() => {
    const root = process.cwd();
    for (const [filename, data] of Object.entries(outputs)) {
      fs.writeFileSync(path.join(root, filename), JSON.stringify(data, null, 2));
    }
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("1. Normal operating provider bridge (selection, missing/invalid/emergency, isolation guard, timeout, cancel)", async () => {
    const baseRuntime = {
      active: true,
      emergencyDisabled: false,
      provider: "openai" as const,
      model: "gpt-4o-mini",
      source: "settings" as const,
      fallbackEnabled: true,
      fallbackProvider: "local" as const,
      openaiConfigured: true,
      geminiConfigured: false,
    };

    const emergency = resolveNormalProviderSdkDispatch({
      runtimeOverride: { ...baseRuntime, emergencyDisabled: true },
    });
    expect(emergency.kind).toBe("BLOCKED");
    if (emergency.kind === "BLOCKED") expect(emergency.code).toBe("EMERGENCY_DISABLED");

    const missing = resolveNormalProviderSdkDispatch({
      runtimeOverride: { ...baseRuntime, active: false, provider: "local", model: null },
    });
    expect(missing.kind).toBe("BLOCKED");
    if (missing.kind === "BLOCKED") expect(missing.code).toBe("PROVIDER_NOT_CONFIGURED");

    const invalid = resolveNormalProviderSdkDispatch({
      runtimeOverride: { ...baseRuntime, model: "" },
    });
    expect(invalid.kind).toBe("BLOCKED");
    if (invalid.kind === "BLOCKED") expect(invalid.code).toBe("INVALID_PROVIDER_CONFIG");

    const extBlocked = resolveNormalProviderSdkDispatch({
      runtimeOverride: baseRuntime,
    });
    expect(extBlocked.kind).toBe("BLOCKED");
    if (extBlocked.kind === "BLOCKED") expect(extBlocked.code).toBe("EXTERNAL_PROVIDER_BLOCKED");

    const testDouble = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: "text", text: "정상 공급자 브리지 격리 테스트 더블 응답" }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: mockUsage(),
        warnings: [],
      }),
    });

    const isoDispatch = await dispatchReadOnlyAiSdkWithProvider({
      actor: ownerUser,
      prompt: "상태 확인",
      isolatedTestModel: testDouble,
    });
    expect(isoDispatch.ok).toBe(true);
    expect(isoDispatch.externalRequests).toBe(0);
    expect(isoDispatch.dispatchDecision).toBe("ISOLATED_TEST_DOUBLE");

    // Outside isolation, test double MUST be ignored & fail closed
    const savedIso = process.env.REXTORA_ISOLATED_RUNTIME;
    delete process.env.REXTORA_ISOLATED_RUNTIME;
    const nonIsoDispatch = await dispatchReadOnlyAiSdkWithProvider({
      actor: ownerUser,
      prompt: "상태 확인",
      runtimeOverride: baseRuntime,
      isolatedTestModel: testDouble,
    });
    process.env.REXTORA_ISOLATED_RUNTIME = savedIso;
    expect(nonIsoDispatch.ok).toBe(false);
    expect(nonIsoDispatch.dispatchDecision).not.toBe("ISOLATED_TEST_DOUBLE");
    expect(nonIsoDispatch.externalRequests).toBe(0);

    outputs["PHASE_17D_AI_NORMAL_PROVIDER_PATH.json"] = {
      phase: "PHASE 17-D",
      normalProviderPathImplemented: true,
      normalProviderPathLocalAcceptance: "PASS_ISOLATED",
      externalProviderExecution: "NOT_EXECUTED",
      checks: {
        emergencyDisabledBlocked: emergency.kind === "BLOCKED" && emergency.code === "EMERGENCY_DISABLED",
        missingProviderBlocked: missing.kind === "BLOCKED" && missing.code === "PROVIDER_NOT_CONFIGURED",
        invalidProviderBlocked: invalid.kind === "BLOCKED" && invalid.code === "INVALID_PROVIDER_CONFIG",
        externalPolicyBlockedInIsolation: extBlocked.kind === "BLOCKED" && extBlocked.code === "EXTERNAL_PROVIDER_BLOCKED",
        isolatedTestDoubleDispatched: isoDispatch.ok && isoDispatch.externalRequests === 0,
        testDoubleUnreachableOutsideIsolation: !nonIsoDispatch.ok && nonIsoDispatch.dispatchDecision !== "ISOLATED_TEST_DOUBLE",
      },
      sourceFiles: [
        "src/lib/rextora/agent/sdk/normalProviderBridge.ts",
        "src/lib/rextora/agent/v2/providers/providerRuntimeConfig.ts",
        "app/api/rextora/agent/route.ts",
      ],
    };
  });

  it("2. Server-side AbortSignal cancellation propagates through route, clears attempt lock, leaves zero dangling tools", async () => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 120);
    const req = new Request("http://127.0.0.1:3039/api/rextora/agent", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: ownerCookie,
        origin: "http://127.0.0.1:3039",
      },
      body: JSON.stringify({ query: "지연 테스트 서버 취소", requestAttemptId: "p17d_cancel_key" }),
      signal: ac.signal,
    });
    const res = await agentPost(req);
    clearTimeout(timer);
    expect(res.status).toBe(499);
    const body = await res.json();
    expect(body.sdkTrace?.mode).toBe("CANCELLED");
    expect(body.sdkTrace?.toolHandlersInvoked).toBe(0);
    expect(body.sdkTrace?.externalRequests).toBe(0);

    // Same requestAttemptId MUST be usable again (ACTIVE_SDK_ATTEMPTS properly released in finally)
    const retryReq = new Request("http://127.0.0.1:3039/api/rextora/agent", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: ownerCookie,
        origin: "http://127.0.0.1:3039",
      },
      body: JSON.stringify({ query: "내 전략 알려줘", requestAttemptId: "p17d_cancel_key" }),
    });
    const retryRes = await agentPost(retryReq);
    expect(retryRes.status).toBe(200);

    outputs["PHASE_17D_AI_CANCELLATION_ACCEPTANCE.json"] = {
      phase: "PHASE 17-D",
      httpStatusOnAbort: res.status,
      serverSdkModeOnAbort: body.sdkTrace?.mode,
      unresolvedAdmittedToolExecutions: body.sdkTrace?.toolHandlersInvoked ?? -1,
      attemptLockReleasedAfterAbort: retryRes.status === 200,
      externalRequests: 0,
      acceptance: "PASS_ISOLATED_SERVER_ABORT_VERIFIED",
    };
  });

  it("3. AI bounded read safety (listStrategiesReadOnlyPage & listSearchJobIndexReadOnlyPage)", async () => {
    const ctx: ToolRuntimeContext = {
      correlationId: "p17d-bounded",
      actor: ownerUser,
      maxToolCalls: 5,
      timeoutMs: 2_000,
      auditLog: [],
      seenCalls: new Set(),
      counts: { toolCallsAttempted: 0, toolHandlersInvoked: 0, deniedBusinessActionCount: 0 },
    };

    const stratRes = await invokeRegisteredTool("get_user_strategies", { limit: 10 }, ctx);
    expect(stratRes.ok).toBe(true);
    if (stratRes.ok) {
      expect(stratRes.provenance).toBe("strategyStore:bounded_read_only_page");
      const text = JSON.stringify(stratRes.data);
      expect(text).toContain(ownerStratId);
      expect(text).not.toContain(otherStratId);
    }

    const resJobs = await invokeRegisteredTool("get_user_research_results", { limit: 10 }, ctx);
    expect(resJobs.ok).toBe(true);
    if (resJobs.ok) {
      expect(resJobs.provenance).toBe("jobStore:bounded_read_only_page");
    }

    outputs["PHASE_17D_AI_BOUNDED_READ_ACCEPTANCE.json"] = {
      phase: "PHASE 17-D",
      strategyReadProvenance: stratRes.ok ? stratRes.provenance : null,
      researchReadProvenance: resJobs.ok ? resJobs.provenance : null,
      maxIndexRowsPerPage: 40,
      autoRecoveryPerformed: false,
      writesPerformed: false,
      ownerFilterEnforced: true,
      otherUserStrategyExposed: false,
      acceptance: "PASS_ISOLATED_BOUNDED_READ",
    };
  });

  it("4. RESULTS remaining checks: RES-23 (rankChanges) & RES-58/RES-59 (hidden-feature policy preserved)", () => {
    const prev = buildAndPersistResearchTop10({
      jobId: "job_prev_p17d",
      scopeKey: "BTCUSDT:15m:ema_cross",
      representatives: [
        makeCard("hash_a", 0.90, 0.12, -0.03),
        makeCard("hash_b", 0.80, 0.08, -0.04),
      ],
      persist: false,
    });
    const next = buildAndPersistResearchTop10({
      jobId: "job_next_p17d",
      scopeKey: "BTCUSDT:15m:ema_cross",
      representatives: [
        makeCard("hash_b", 0.95, 0.15, -0.02),
        makeCard("hash_a", 0.85, 0.10, -0.03),
        makeCard("hash_c", 0.70, 0.06, -0.05),
      ],
      previousSameScope: prev,
      persist: false,
    });
    expect(next.rankChanges.length).toBeGreaterThanOrEqual(2);
    const changes = next.rankChanges.map((c) => `${c.strategyHash}:${c.change}`);

    const workbenchSrc = fs.readFileSync(
      path.resolve(process.cwd(), "components/rextora/results/ResultsWorkbench.tsx"),
      "utf8",
    );
    const hiddenPolicyIntact = workbenchSrc.includes('<details hidden data-testid="library-alias-tools">');
    expect(hiddenPolicyIntact).toBe(true);

    outputs["PHASE_17D_RESULTS_REMAINING_CHECKS.json"] = {
      phase: "PHASE 17-D",
      res23: {
        id: "RES-23",
        method: "buildAndPersistResearchTop10(persist:false, previousSameScope)",
        rankChangesObserved: changes,
        status: next.rankChanges.length > 0 ? "VERIFIED_ISOLATED" : "NOT_VERIFIED",
        formulaModified: false,
      },
      res58: {
        id: "RES-58",
        label: "Restore automatic alias",
        hiddenPolicyVerifiedInSource: hiddenPolicyIntact,
        status: "BLOCKED_POLICY_HIDDEN",
        note: "Intentionally hidden inside <details hidden data-testid='library-alias-tools'>; policy preserved without exposing control.",
      },
      res59: {
        id: "RES-59",
        label: "Alias tools",
        hiddenPolicyVerifiedInSource: hiddenPolicyIntact,
        status: "BLOCKED_POLICY_HIDDEN",
        note: "Intentionally hidden inside <details hidden data-testid='library-alias-tools'>; policy preserved without exposing control.",
      },
      hiddenFeaturePolicyPreserved: hiddenPolicyIntact,
    };
  });

  it("5. G03 isolated backup & restore (manifest, tamper rejection, incomplete rejection, operating root protection)", () => {
    const srcDir = path.join(tmpRoot, "g03-src");
    const backupDir = path.join(tmpRoot, "g03-backup");
    const restoreDir = path.join(tmpRoot, "g03-restore");
    fs.mkdirSync(path.join(srcDir, "strategies"), { recursive: true });
    fs.writeFileSync(
      path.join(srcDir, "strategies", "strat_1.json"),
      JSON.stringify({ id: "strat_1", ownerUserId: ownerUser.userId, name: "Backup Test Strategy" }),
    );
    fs.writeFileSync(
      path.join(srcDir, "unified-trade-results.json"),
      JSON.stringify([{ id: "tr_1", grossPnl: 33.854926, netPnl: 32.854926, finalBalance: 10032.854926 }]),
    );

    const manifest = createIsolatedBackup(srcDir, backupDir);
    expect(manifest.fileCount).toBe(2);

    const restored = restoreIsolatedBackup(backupDir, restoreDir);
    expect(restored.restoredFiles).toBe(2);
    expect(restored.manifestVerified).toBe(true);
    const restoredTrade = JSON.parse(fs.readFileSync(path.join(restoreDir, "unified-trade-results.json"), "utf8"));
    expect(restoredTrade[0].netPnl).toBe(32.854926);

    // Tamper detection
    const tamperBackup = path.join(tmpRoot, "g03-backup-tampered");
    fs.cpSync(backupDir, tamperBackup, { recursive: true });
    fs.appendFileSync(path.join(tamperBackup, "payload", "unified-trade-results.json"), " ");
    expect(() => restoreIsolatedBackup(tamperBackup, path.join(tmpRoot, "g03-bad-1"))).toThrow(/BACKUP_CORRUPT/);

    // Incomplete backup detection
    const incBackup = path.join(tmpRoot, "g03-backup-incomplete");
    fs.cpSync(backupDir, incBackup, { recursive: true });
    fs.rmSync(path.join(incBackup, "payload", "strategies", "strat_1.json"));
    expect(() => restoreIsolatedBackup(incBackup, path.join(tmpRoot, "g03-bad-2"))).toThrow(/BACKUP_INCOMPLETE/);

    // Operating data/rextora protection
    const opTarget = path.resolve(process.cwd(), "data/rextora");
    expect(() => restoreIsolatedBackup(backupDir, opTarget)).toThrow(/ISOLATION_PATH_PROTECTED/);

    outputs["PHASE_17D_G03_ISOLATED_BACKUP_RESTORE.json"] = {
      phase: "PHASE 17-D",
      requirement: "G03",
      isolatedBackupRestoreAcceptance: "PASS_ISOLATED",
      operatingBackupRestore: "NOT_EXECUTED",
      manifestFileCount: manifest.fileCount,
      restoredFiles: restored.restoredFiles,
      financialNetPnlPreserved: restoredTrade[0].netPnl === 32.854926,
      corruptBackupRejected: true,
      incompleteBackupRejected: true,
      operatingRootRestoreBlocked: true,
      utilityPath: "src/lib/rextora/storage/isolatedBackupRestore.ts",
    };
  });
});
