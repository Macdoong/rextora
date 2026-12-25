import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GET as listPaperGet,
  POST as createPaperPost,
} from "../app/api/rextora/paper/session/route";
import {
  GET as paperDetailGet,
  POST as paperActionPost,
} from "../app/api/rextora/paper/session/[id]/route";
import { GET as tradesGet } from "../app/api/rextora/trades/route";
import { authedRequest, ensureTestUser } from "./helpers/authSession";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import {
  PAPER_SESSION_SCHEMA_VERSION,
  getPaperSession,
  getPaperSessionIndexOwner,
} from "../src/lib/rextora/paper/paperSessionStore";
import {
  canActorAccessPaperSession,
  classifyPaperSessionAccess,
  resolvePaperSessionOwnership,
} from "../src/lib/rextora/paper/paperSessionOwnership";
import {
  countUnverifiedLegacyPaperSessions,
  getActivePaperSessionService,
  getPaperSessionById,
  listPaperSessionsService,
  preparePaperSessionService,
  recoverPaperSessionsAfterRestart,
  stopPaperSessionService,
} from "../src/lib/rextora/paper/paperSessionService";
import { evaluatePaperRuntimeRecovery } from "../src/lib/rextora/paper/paperRuntimeRecovery";
import { classifyFirstRunStatus } from "../src/lib/rextora/firstRun/firstRunStatus";
import {
  formatOptionalCountKo,
  formatOptionalUsdtKo,
  resolveCollectionState,
  resolveNumericMetricState,
} from "../src/lib/rextora/ui/dataState";
import { DashboardActivitySummary } from "../components/rextora/dashboard/DashboardActivitySummary";
import { JobList } from "../components/rextora/strategySearch/JobList";

const LEGACY_ID_1 = "paper_d7b237b2-1c12-40c7-aa2a-d1a44fbea748";
const LEGACY_ID_2 = "paper_e7a5cf41-9de5-4567-8bf9-0ab794ef285b";

function writeLegacyFixture(rootDir: string, id: string, opts?: {
  status?: "stopped" | "active";
  ownerUserId?: string | null;
  indexOwnerUserId?: string | null;
  strategyId?: string;
}) {
  const status = opts?.status ?? "stopped";
  const strategyId = opts?.strategyId ?? "custom_legacy_fixture";
  const now = "2026-09-09T01:11:13.353Z";
  const record: Record<string, unknown> = {
    schemaVersion: PAPER_SESSION_SCHEMA_VERSION,
    sessionId: id,
    id,
    strategyId,
    strategyHash: "hash_legacy_fixture",
    paramsHash: "params_legacy_fixture",
    sourceParamsHash: null,
    sourceResearchJobId: null,
    sourceTrialIteration: null,
    backtestRunId: null,
    backtestResultId: null,
    linkedJobId: null,
    strategyName: "Legacy Paper Fixture",
    displayAliasSnapshot: null,
    displayNameSnapshot: null,
    status,
    mode: "paper",
    exchangeCalled: false,
    symbol: "BTCUSDT",
    timeframe: "15m",
    createdAt: "2026-09-08T06:55:54.918Z",
    startedAt: "2026-09-08T06:56:00.904Z",
    pausedAt: null,
    resumedAt: null,
    stoppedAt: status === "stopped" ? now : null,
    updatedAt: now,
    heartbeatAt: now,
    stopReason: status === "stopped" ? "legacy_stop" : null,
    lastError: null,
    version: 1,
    virtualBalance: 10000,
    realizedPnl: 0,
    unrealizedPnl: 0,
    tradeCount: 0,
    signalCount: 0,
    drawdown: 0,
  };
  if (opts && "ownerUserId" in opts) {
    record.ownerUserId = opts.ownerUserId;
  }
  const filePath = path.join(rootDir, `${id}.json`);
  const content = JSON.stringify(record, null, 2);
  fs.writeFileSync(filePath, content);

  const indexFile = path.join(rootDir, "index.json");
  const index = fs.existsSync(indexFile)
    ? (JSON.parse(fs.readFileSync(indexFile, "utf8")) as {
        version: 1;
        updatedAt: string;
        sessions: Array<Record<string, unknown>>;
      })
    : { version: 1 as const, updatedAt: now, sessions: [] };
  const row: Record<string, unknown> = {
    id,
    strategyId,
    status,
    updatedAt: now,
  };
  if (opts && "indexOwnerUserId" in opts) {
    row.ownerUserId = opts.indexOwnerUserId;
  }
  index.sessions.push(row);
  fs.writeFileSync(indexFile, JSON.stringify(index, null, 2));
  return { filePath, originalContent: content };
}

describe("RELEASE-01-STEP_02_B Paper ownership quarantine and unknown-value semantics", () => {
  let cleanupStrategies: (() => void) | undefined;
  let paperRoot = "";
  let dataRoot = "";
  let prevPaperRoot: string | undefined;
  let prevDataRoot: string | undefined;

  beforeEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = installIsolatedStrategyStore().cleanup;
    ensureStrategyStore();
    prevPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    prevDataRoot = process.env.REXTORA_DATA_DIR;
    paperRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-step02b-paper-"));
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-step02b-data-"));
    process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
    process.env.REXTORA_DATA_DIR = dataRoot;
    invalidateJsonStoreCache();
  });

  afterEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = undefined;
    fs.rmSync(paperRoot, { recursive: true, force: true });
    fs.rmSync(dataRoot, { recursive: true, force: true });
    if (prevPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
    else process.env.REXTORA_PAPER_SESSIONS_DIR = prevPaperRoot;
    if (prevDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = prevDataRoot;
    invalidateJsonStoreCache();
  });

  it("quarantines ownerless legacy Paper records (including exact legacy IDs) for every role without mutating disk", async () => {
    const ceo = await ensureTestUser("ceo");
    const operator = await ensureTestUser("operator");
    const viewer = await ensureTestUser("viewer");

    const f1 = writeLegacyFixture(paperRoot, LEGACY_ID_1, { status: "stopped" });
    const f2 = writeLegacyFixture(paperRoot, LEGACY_ID_2, { status: "stopped" });

    expect(resolvePaperSessionOwnership({ id: LEGACY_ID_1, ownerUserId: null })).toEqual({
      status: "ownership_unverified",
      ownerUserId: null,
      reason: "missing_owner_and_flat_storage",
    });
    expect(classifyPaperSessionAccess(ceo.user, { id: LEGACY_ID_1, ownerUserId: null })).toBe(
      "ownership_unverified",
    );
    expect(canActorAccessPaperSession(ceo.user, { id: LEGACY_ID_1, ownerUserId: null })).toBe(false);
    expect(countUnverifiedLegacyPaperSessions({ rootDir: paperRoot })).toBe(2);
    expect(getPaperSessionById(LEGACY_ID_1, { actor: ceo.user, rootDir: paperRoot })).toBeNull();
    expect(listPaperSessionsService({ actor: ceo.user, rootDir: paperRoot })).toEqual([]);
    expect(listPaperSessionsService({ actor: operator.user, rootDir: paperRoot })).toEqual([]);
    expect(listPaperSessionsService({ actor: viewer.user, rootDir: paperRoot })).toEqual([]);

    // CEO sees ownership_unverified summary count, zero leaked sessions
    const ceoListRes = await listPaperGet(
      await authedRequest("http://localhost/api/rextora/paper/session", {}, "ceo"),
    );
    expect(ceoListRes.status).toBe(200);
    const ceoListJson = (await ceoListRes.json()) as {
      data?: {
        sessions?: unknown[];
        active?: unknown;
        ownershipSummary?: { status?: string; unverifiedRecordCount?: number };
      };
    };
    expect(ceoListJson.data?.sessions).toEqual([]);
    expect(ceoListJson.data?.active).toBeNull();
    expect(ceoListJson.data?.ownershipSummary).toMatchObject({
      status: "ownership_unverified",
      unverifiedRecordCount: 2,
    });

    // Non-admin does not see quarantined legacy records or their count
    const opListRes = await listPaperGet(
      await authedRequest("http://localhost/api/rextora/paper/session", {}, "operator"),
    );
    expect(opListRes.status).toBe(200);
    const opListJson = (await opListRes.json()) as {
      data?: {
        sessions?: unknown[];
        ownershipSummary?: { status?: string; unverifiedRecordCount?: number };
      };
    };
    expect(opListJson.data?.sessions).toEqual([]);
    expect(opListJson.data?.ownershipSummary).toMatchObject({
      status: "verified",
      unverifiedRecordCount: 0,
    });

    // Direct detail read: CEO gets read-only maintenance inspection (200) explicitly marked ownership_unverified; operator/viewer get 404
    const ceoDetail = await paperDetailGet(
      await authedRequest(`http://localhost/api/rextora/paper/session/${LEGACY_ID_1}`, {}, "ceo"),
      { params: Promise.resolve({ id: LEGACY_ID_1 }) },
    );
    expect(ceoDetail.status).toBe(200);
    const ceoDetailJson = (await ceoDetail.json()) as {
      data?: {
        ownershipStatus?: string;
        legacyUnspecifiedOwner?: boolean;
        readOnlyMaintenanceInspection?: boolean;
        backtestBaseline?: { status?: string };
        session?: { ownerUserId?: string | null; ownershipStatus?: string };
      };
    };
    expect(ceoDetailJson.data?.ownershipStatus).toBe("ownership_unverified");
    expect(ceoDetailJson.data?.legacyUnspecifiedOwner).toBe(true);
    expect(ceoDetailJson.data?.readOnlyMaintenanceInspection).toBe(true);
    expect(ceoDetailJson.data?.session?.ownerUserId).toBeNull();
    expect(ceoDetailJson.data?.session?.ownershipStatus).toBe("ownership_unverified");
    expect(ceoDetailJson.data?.backtestBaseline?.status).toBe("unavailable");

    const opDetail = await paperDetailGet(
      await authedRequest(`http://localhost/api/rextora/paper/session/${LEGACY_ID_2}`, {}, "operator"),
      { params: Promise.resolve({ id: LEGACY_ID_2 }) },
    );
    expect(opDetail.status).toBe(404);

    // Mutations rejected for every role
    const ceoStop = await paperActionPost(
      await authedRequest(
        `http://localhost/api/rextora/paper/session/${LEGACY_ID_1}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "stop", idempotencyKey: "legacy-stop-blocked" }),
        },
        "ceo",
      ),
      { params: Promise.resolve({ id: LEGACY_ID_1 }) },
    );
    expect(ceoStop.status).toBe(404);

    // Trades API & firstRunStatus exclude unverified legacy records
    const tradesRes = await tradesGet(
      await authedRequest("http://localhost/api/rextora/trades", {}, "ceo"),
    );
    expect(tradesRes.status).toBe(200);
    const tradesJson = (await tradesRes.json()) as { data?: { trades?: unknown[] } };
    expect(tradesJson.data?.trades).toEqual([]);

    const firstRun = classifyFirstRunStatus(ceo.user);
    expect(firstRun.counts.paperSessions).toBe(0);

    // Persisted files untouched byte-for-byte
    expect(fs.readFileSync(f1.filePath, "utf8")).toBe(f1.originalContent);
    expect(fs.readFileSync(f2.filePath, "utf8")).toBe(f2.originalContent);
  });

  it("resolves a legacy record when index.json contains an explicit ownerUserId without rewriting disk", async () => {
    const owner = await ensureTestUser("operator");
    const other = await ensureTestUser("ceo");
    const id = "paper_11111111-2222-3333-4444-555555555555";
    const fixture = writeLegacyFixture(paperRoot, id, {
      status: "stopped",
      indexOwnerUserId: owner.user.userId,
    });

    expect(getPaperSessionIndexOwner(id, { rootDir: paperRoot })).toBe(owner.user.userId);
    const ownerList = listPaperSessionsService({ actor: owner.user, rootDir: paperRoot });
    expect(ownerList.map((s) => s.id)).toEqual([id]);
    expect(ownerList[0]?.ownerUserId).toBe(owner.user.userId);
    expect(listPaperSessionsService({ actor: other.user, rootDir: paperRoot })).toEqual([]);
    expect(getPaperSessionById(id, { actor: other.user, rootDir: paperRoot })).toBeNull();
    expect(fs.readFileSync(fixture.filePath, "utf8")).toBe(fixture.originalContent);
  });

  it("fails closed when session ownerUserId and index.json ownerUserId conflict", async () => {
    const userA = await ensureTestUser("operator");
    const userB = await ensureTestUser("viewer");
    const ceo = await ensureTestUser("ceo");
    const id = "paper_22222222-3333-4444-5555-666666666666";
    const fixture = writeLegacyFixture(paperRoot, id, {
      status: "stopped",
      ownerUserId: userA.user.userId,
      indexOwnerUserId: userB.user.userId,
    });

    expect(
      resolvePaperSessionOwnership(
        { id, ownerUserId: userA.user.userId },
        { indexOwnerUserId: userB.user.userId },
      ),
    ).toEqual({
      status: "ownership_unverified",
      ownerUserId: null,
      reason: "conflicting_owner_binding",
    });

    expect(listPaperSessionsService({ actor: userA.user, rootDir: paperRoot })).toEqual([]);
    expect(listPaperSessionsService({ actor: userB.user, rootDir: paperRoot })).toEqual([]);
    expect(listPaperSessionsService({ actor: ceo.user, rootDir: paperRoot })).toEqual([]);

    const aDetail = await paperDetailGet(
      await authedRequest(`http://localhost/api/rextora/paper/session/${id}`, {}, "operator"),
      { params: Promise.resolve({ id }) },
    );
    expect(aDetail.status).toBe(404);

    const bDetail = await paperDetailGet(
      await authedRequest(`http://localhost/api/rextora/paper/session/${id}`, {}, "viewer"),
      { params: Promise.resolve({ id }) },
    );
    expect(bDetail.status).toBe(404);

    const ceoDetail = await paperDetailGet(
      await authedRequest(`http://localhost/api/rextora/paper/session/${id}`, {}, "ceo"),
      { params: Promise.resolve({ id }) },
    );
    expect(ceoDetail.status).toBe(200);
    const ceoBody = (await ceoDetail.json()) as {
      data?: { ownershipStatus?: string; readOnlyMaintenanceInspection?: boolean };
    };
    expect(ceoBody.data?.ownershipStatus).toBe("ownership_unverified");
    expect(ceoBody.data?.readOnlyMaintenanceInspection).toBe(true);

    const aStop = await paperActionPost(
      await authedRequest(
        `http://localhost/api/rextora/paper/session/${id}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "stop", idempotencyKey: "conflict-stop-a" }),
        },
        "operator",
      ),
      { params: Promise.resolve({ id }) },
    );
    expect(aStop.status).toBe(404);

    expect(fs.readFileSync(fixture.filePath, "utf8")).toBe(fixture.originalContent);
  });

  it("persists ownerUserId on new sessions, preserves ownership and ID across stop and recovery, and blocks foreign access", async () => {
    const owner = await ensureTestUser("operator");
    const other = await ensureTestUser("viewer");
    const strategy = createStrategy({
      name: "STEP02B Owned Strategy",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });

    const createRes = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            strategyId: strategy.id,
            idempotencyKey: "step02b-new-session-owner",
          }),
        },
        "operator",
      ),
    );
    expect(createRes.status).toBe(201);
    const createdJson = (await createRes.json()) as {
      data?: { session?: { id?: string; ownerUserId?: string; ownershipStatus?: string } };
    };
    const sessionId = createdJson.data?.session?.id!;
    expect(createdJson.data?.session?.ownerUserId).toBe(owner.user.userId);
    expect(createdJson.data?.session?.ownershipStatus).toBe("verified");
    expect(getPaperSession(sessionId, { rootDir: paperRoot })?.ownerUserId).toBe(owner.user.userId);
    expect(getPaperSessionIndexOwner(sessionId, { rootDir: paperRoot })).toBe(owner.user.userId);

    // Cross-account rejection
    expect(getActivePaperSessionService({ actor: other.user, rootDir: paperRoot })).toBeNull();
    expect(getPaperSessionById(sessionId, { actor: other.user, rootDir: paperRoot })).toBeNull();

    // Missing actor owner rejected on creation
    expect(() =>
      preparePaperSessionService(
        { strategyId: strategy.id, idempotencyKey: "missing-owner" },
        { actor: { userId: "   ", role: "operator" }, rootDir: paperRoot },
      ),
    ).toThrow(/소유자/);

    // Stop preserves session ID and ownerUserId
    const stopped = await stopPaperSessionService(
      { sessionId, strategyId: strategy.id, idempotencyKey: "step02b-stop" },
      { actor: owner.user, manageExecutor: false, rootDir: paperRoot },
    );
    expect(stopped.id).toBe(sessionId);
    expect(stopped.ownerUserId).toBe(owner.user.userId);
    expect(stopped.status).toBe("stopped");

    // Recovery preserves ownership and ID
    const recovery = recoverPaperSessionsAfterRestart({ rootDir: paperRoot });
    const recoveredRecord = recovery.recovered.find((s) => s.id === sessionId);
    expect(recoveredRecord?.ownerUserId).toBe(owner.user.userId);
    expect(recoveredRecord?.status).toBe("stopped");

    // Runtime recovery rejects ownerless legacy active session
    const legacyActiveId = "paper_99999999-8888-7777-6666-555555555555";
    const isolatedActiveRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-step02b-active-"));
    try {
      writeLegacyFixture(isolatedActiveRoot, legacyActiveId, {
        status: "active",
        strategyId: strategy.id,
      });
      const evalResult = evaluatePaperRuntimeRecovery(
        { rootDir: isolatedActiveRoot },
        {
          getBootMode: () => "PAPER",
          getSettings: () => ({
            trading: { liveTradingEnabled: false, allowLiveTrading: false },
          }),
          isRuntimeActive: () => false,
          getStrategy: () => ({
            id: strategy.id,
            ownerUserId: owner.user.userId,
            strategyHash: "hash_legacy_fixture",
          }),
        },
      );
      expect(evalResult.action).toBe("skipped");
      expect(evalResult.reason).toBe("session_owner_unverified");
    } finally {
      fs.rmSync(isolatedActiveRoot, { recursive: true, force: true });
    }
  });

  it("distinguishes LOADING, AVAILABLE, EMPTY, UNAVAILABLE, and UNKNOWN instead of coercing to zero or empty", () => {
    expect(resolveCollectionState({ loading: true, error: null, items: null })).toBe("LOADING");
    expect(resolveCollectionState({ loading: false, error: "failed", items: [] })).toBe("UNAVAILABLE");
    expect(resolveCollectionState({ loading: false, error: null, items: undefined })).toBe("UNKNOWN");
    expect(resolveCollectionState({ loading: false, error: null, items: [] })).toBe("EMPTY");
    expect(resolveCollectionState({ loading: false, error: null, items: [1] })).toBe("AVAILABLE");

    expect(resolveNumericMetricState({ value: 0 })).toEqual({
      state: "AVAILABLE",
      value: 0,
      display: "0",
    });
    expect(resolveNumericMetricState({ value: null })).toEqual({
      state: "UNKNOWN",
      value: null,
      display: "미확인",
    });
    expect(resolveNumericMetricState({ value: undefined, error: "boom" })).toEqual({
      state: "UNAVAILABLE",
      value: null,
      display: "확인 불가",
    });
    expect(formatOptionalCountKo(0, { unit: "건" })).toBe("0건");
    expect(formatOptionalCountKo(null, { unit: "건" })).toBe("미확인");
    expect(formatOptionalUsdtKo(0)).toBe("0 USDT");
    expect(formatOptionalUsdtKo(undefined)).toBe("미확인");
    expect(formatOptionalUsdtKo(undefined, { error: "err" })).toBe("확인 불가");

    // DashboardActivitySummary renders 미확인 when counts are missing, 0 when explicitly zero
    const unknownHtml = renderToStaticMarkup(
      React.createElement(DashboardActivitySummary, {
        initialLoading: false,
        researchSelection: {
          currentResearch: {
            id: "job_unknown",
            status: "running",
            searchName: "미확인 테스트",
            symbols: ["BTCUSDT"],
            timeframe: "15m",
            uniqueEvaluatedCount: null,
            qualifiedCount: undefined,
          },
          executingResearch: null,
          pausedResearch: null,
        } as Parameters<typeof DashboardActivitySummary>[0]["researchSelection"],
        completedRecent: undefined,
        generationHint: null,
        paperName: null,
        paperSessionStatus: null,
        status: null,
      }),
    );
    expect(unknownHtml).toContain("미확인");

    const zeroHtml = renderToStaticMarkup(
      React.createElement(DashboardActivitySummary, {
        initialLoading: false,
        researchSelection: {
          currentResearch: {
            id: "job_zero",
            status: "completed",
            searchName: "영건 테스트",
            symbols: ["BTCUSDT"],
            timeframe: "15m",
            uniqueEvaluatedCount: 0,
            qualifiedCount: 0,
          },
          executingResearch: null,
          pausedResearch: null,
        } as Parameters<typeof DashboardActivitySummary>[0]["researchSelection"],
        completedRecent: undefined,
        generationHint: null,
        paperName: null,
        paperSessionStatus: null,
        status: null,
      }),
    );
    expect(zeroHtml).not.toContain("미확인");
    expect(zeroHtml).toContain(">0<");

    // JobList renders 미확인 for missing qualifiedCount and 0 for explicit zero
    const jobListHtml = renderToStaticMarkup(
      React.createElement(JobList, {
        jobs: [
          {
            id: "job_a",
            searchName: "Job Missing",
            status: "completed",
            symbols: ["BTCUSDT"],
            timeframe: "15m",
            completedIterations: 10,
            createdAt: "2026-09-27T00:00:00.000Z",
          } as Parameters<typeof JobList>[0]["jobs"][number],
          {
            id: "job_b",
            searchName: "Job Zero",
            status: "completed",
            symbols: ["BTCUSDT"],
            timeframe: "15m",
            completedIterations: 10,
            qualifiedCount: 0,
            createdAt: "2026-09-27T00:00:00.000Z",
          } as Parameters<typeof JobList>[0]["jobs"][number],
        ],
        selectedId: null,
        loading: false,
        error: null,
        onSelect: () => undefined,
      }),
    );
    expect(jobListHtml).toContain("미확인");
    expect(jobListHtml).toContain(">0<");

    // paper-trading page source must not coerce failed /api/rextora/paper/session to []
    const paperPageSource = fs.readFileSync(
      path.join(process.cwd(), "app/paper-trading/page.tsx"),
      "utf8",
    );
    expect(paperPageSource).toContain("fetchPaperPageJson");
    expect(paperPageSource).toContain("paper-sessions-unavailable");
    expect(paperPageSource).toContain("paper-ownership-unverified-notice");
    expect(paperPageSource).not.toContain("(sessionRes.data?.sessions ?? [])");
  });
});
