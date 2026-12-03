import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as listPaperGet, POST as createPaperPost } from "../app/api/rextora/paper/session/route";
import { GET as paperDetailGet } from "../app/api/rextora/paper/session/[id]/route";
import { PaperSessionError, preparePaperSessionService } from "../src/lib/rextora/paper/paperSessionService";
import { createStrategy, getPaperActiveStrategy } from "../src/lib/rextora/strategy/strategyStore";
import { getPaperSession, listPaperSessions, preparePaperSession } from "../src/lib/rextora/paper/paperSessionStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { authedRequest, ensureTestUser } from "./helpers/authSession";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stable(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function digest(value: unknown): string {
  return createHash("sha256").update(stable(value)).digest("hex");
}

describe("Paper prepare request idempotency", () => {
  let cleanupStrategies: (() => void) | undefined;
  let paperRoot = "";
  let previousPaperRoot: string | undefined;
  let strategyId = "";
  let strategyHash = "";
  let ownerUserId = "";

  beforeEach(async () => {
    cleanupStrategies?.();
    cleanupStrategies = installIsolatedStrategyStore().cleanup;
    const owner = await ensureTestUser("operator");
    ownerUserId = owner.user.userId;
    const strategy = createStrategy({
      name: "isolated prepare idempotency fixture",
      ownerUserId: owner.user.userId,
      strategyType: "safe_params",
    });
    strategyId = strategy.id;
    strategyHash = strategy.strategyHash ?? "";
    previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    paperRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-prepare-idempotency-"));
    process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
    invalidateJsonStoreCache();
  });

  afterEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = undefined;
    fs.rmSync(paperRoot, { recursive: true, force: true });
    if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
    else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
    invalidateJsonStoreCache();
  });

  it("returns the same prepared session for a replayed request key", async () => {
    const request = (virtualBalance = 1000) => authedRequest(
      "http://localhost/api/rextora/paper/session",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          strategyId,
          idempotencyKey: "same-prepare-request",
          virtualBalance,
        }),
      },
      "operator",
    );

    const firstResponse = await createPaperPost(await request());
    const firstBody = await firstResponse.json() as { data: { session: { id: string } } };
    const firstId = firstBody.data.session.id;

    const replayResponse = await createPaperPost(await request());
    const replayBody = await replayResponse.json() as { data: { session: { id: string } } };

    expect(firstResponse.status).toBe(201);
    expect(replayResponse.status).toBe(201);
    expect(replayBody.data.session.id).toBe(firstId);
    expect(listPaperSessions().map((session) => session.id)).toEqual([firstId]);
    expect(getPaperSession(firstId)?.status).toBe("ready");

    expect(firstBody.data.session).not.toHaveProperty("preparationRequestIdentity");
    expect(getPaperSession(firstId)?.preparationRequestIdentity).toBeDefined();

    const listResponse = await listPaperGet(await authedRequest(
      "http://localhost/api/rextora/paper/session",
      { method: "GET" },
      "operator",
    ));
    const listBody = await listResponse.json() as {
      data: { sessions: Array<Record<string, unknown>>; active: Record<string, unknown> | null };
    };
    expect(listResponse.status).toBe(200);
    expect(listBody.data.sessions[0]).not.toHaveProperty("preparationRequestIdentity");
    expect(listBody.data.active).not.toHaveProperty("preparationRequestIdentity");

    const detailResponse = await paperDetailGet(
      await authedRequest(`http://localhost/api/rextora/paper/session/${firstId}`, {}, "operator"),
      { params: Promise.resolve({ id: firstId }) },
    );
    const detailBody = await detailResponse.json() as { data: { session: Record<string, unknown> } };
    expect(detailResponse.status).toBe(200);
    expect(detailBody.data.session).not.toHaveProperty("preparationRequestIdentity");

    const recoveryResponse = await listPaperGet(await authedRequest(
      "http://localhost/api/rextora/paper/session?recover=1",
      { method: "GET" },
      "operator",
    ));
    const recoveryBody = await recoveryResponse.json() as {
      data: { recovery: { recovered: Array<Record<string, unknown>> } };
    };
    expect(recoveryResponse.status).toBe(200);
    expect(recoveryBody.data.recovery.recovered[0]).not.toHaveProperty("preparationRequestIdentity");

    const conflictingReplay = await createPaperPost(await request(2000));
    expect(conflictingReplay.status).toBe(409);
    expect(listPaperSessions().map((session) => session.id)).toEqual([firstId]);
    expect(getPaperSession(firstId)?.status).toBe("ready");
  });

  it("rejects a completed receipt when the session request binding no longer matches", async () => {
    const idempotencyKey = "completed-receipt-session-binding-mismatch";
    const request = () => authedRequest(
      "http://localhost/api/rextora/paper/session",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ strategyId, idempotencyKey, virtualBalance: 1000 }),
      },
      "operator",
    );
    const firstResponse = await createPaperPost(await request());
    expect(firstResponse.status).toBe(201);
    const firstBody = await firstResponse.json() as { data: { session: { id: string } } };
    const sessionPath = path.join(paperRoot, `${firstBody.data.session.id}.json`);
    const receiptDirectory = path.join(paperRoot, "direct-prepare-idempotency");
    const receiptPath = fs.readdirSync(receiptDirectory)
      .filter((name) => name.endsWith(".json"))
      .map((name) => path.join(receiptDirectory, name))
      .find((file) => (JSON.parse(fs.readFileSync(file, "utf8")) as { sessionId?: string }).sessionId === firstBody.data.session.id);
    expect(receiptPath).toBeTruthy();

    const persistedSession = JSON.parse(fs.readFileSync(sessionPath, "utf8")) as {
      preparationRequestIdentity?: { keyHash: string; requestHash: string };
    };
    expect(persistedSession.preparationRequestIdentity?.requestHash).toMatch(/^[a-f0-9]{64}$/);
    persistedSession.preparationRequestIdentity = {
      ...persistedSession.preparationRequestIdentity!,
      requestHash: "f".repeat(64),
    };
    fs.writeFileSync(sessionPath, JSON.stringify(persistedSession));
    invalidateJsonStoreCache();
    const tamperedSessionBytes = fs.readFileSync(sessionPath);
    const receiptBytes = fs.readFileSync(receiptPath!);

    const replay = await createPaperPost(await request());

    expect(replay.status).toBe(409);
    expect(fs.readFileSync(sessionPath)).toEqual(tamperedSessionBytes);
    expect(fs.readFileSync(receiptPath!)).toEqual(receiptBytes);
    expect(listPaperSessions()).toHaveLength(1);
  });

  it("recovers the bound session after receipt loss and rejects a changed request", async () => {
    const idempotencyKey = "lost-canonical-prepare-receipt";
    const request = () => authedRequest(
      "http://localhost/api/rextora/paper/session",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ strategyId, idempotencyKey, virtualBalance: 1000 }),
      },
      "operator",
    );

    const firstResponse = await createPaperPost(await request());
    expect(firstResponse.status).toBe(201);
    const firstBody = await firstResponse.json() as {
      data: { session: { id: string; status: string; exchangeCalled: boolean } };
    };
    const originalSessionId = firstBody.data.session.id;
    expect(firstBody.data.session).toMatchObject({ status: "ready", exchangeCalled: false });

    // Explicitly inject loss of the durable canonical receipt. A process exit
    // alone does not create this state because the in-flight receipt is written
    // before the session; this tests fail-closed behavior for storage loss.
    const receiptPath = path.join(
      paperRoot,
      "direct-prepare-idempotency",
      `${digest(["prepare", ownerUserId, idempotencyKey])}.json`,
    );
    expect(fs.existsSync(receiptPath)).toBe(true);
    const receiptDir = path.dirname(receiptPath);
    const sessionPath = path.join(paperRoot, `${originalSessionId}.json`);
    const sessionBytesBeforeRecovery = fs.readFileSync(sessionPath);
    const indexPath = path.join(paperRoot, "index.json");
    const indexBytesBeforeRecovery = fs.readFileSync(indexPath);
    fs.unlinkSync(receiptPath);
    invalidateJsonStoreCache();

    const retryResponse = await createPaperPost(await request());
    expect(retryResponse.status).toBe(201);
    const retryBody = await retryResponse.json() as {
      data: { session: { id: string; status: string; exchangeCalled: boolean } };
    };
    expect(retryBody.data.session).toMatchObject({
      id: originalSessionId,
      status: "ready",
      exchangeCalled: false,
    });
    expect(listPaperSessions().map((session) => session.id)).toEqual([originalSessionId]);
    expect(getPaperSession(originalSessionId)).toMatchObject({
      id: originalSessionId,
      ownerUserId,
      strategyId,
      status: "ready",
      exchangeCalled: false,
    });
    expect(fs.existsSync(receiptPath)).toBe(true);
    expect(fs.readFileSync(sessionPath)).toEqual(sessionBytesBeforeRecovery);
    expect(fs.readFileSync(indexPath)).toEqual(indexBytesBeforeRecovery);
    const recoveredReceipt = JSON.parse(fs.readFileSync(receiptPath, "utf8")) as Record<string, unknown>;
    const persistedIdentity = getPaperSession(originalSessionId)?.preparationRequestIdentity;
    expect(recoveredReceipt).toMatchObject({
      version: 1,
      ownerId: ownerUserId,
      keyHash: digest(["prepare", ownerUserId, idempotencyKey]),
      requestHash: persistedIdentity?.requestHash,
      state: "completed",
      sessionId: originalSessionId,
      createdAt: getPaperSession(originalSessionId)?.createdAt,
    });
    expect(typeof recoveredReceipt.completedAt).toBe("string");
    expect(fs.readdirSync(receiptDir)).toEqual([path.basename(receiptPath)]);

    fs.unlinkSync(receiptPath);
    const conflictingRetry = await createPaperPost(await authedRequest(
      "http://localhost/api/rextora/paper/session",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ strategyId, idempotencyKey, virtualBalance: 2000 }),
      },
      "operator",
    ));
    expect(conflictingRetry.status).toBe(409);
    expect(listPaperSessions().map((session) => session.id)).toEqual([originalSessionId]);
    expect(getPaperSession(originalSessionId)).toMatchObject({
      id: originalSessionId,
      status: "ready",
      virtualBalance: 1000,
      exchangeCalled: false,
    });
  });

  it("fails closed when receipt loss leaves multiple sessions bound to the same request", async () => {
    const idempotencyKey = "ambiguous-bound-prepare-receipt-loss";
    const response = await createPaperPost(await authedRequest(
      "http://localhost/api/rextora/paper/session",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ strategyId, idempotencyKey, virtualBalance: 1000 }),
      },
      "operator",
    ));
    expect(response.status).toBe(201);
    const body = await response.json() as { data: { session: { id: string } } };
    const originalSessionId = body.data.session.id;
    const originalSession = getPaperSession(originalSessionId);
    expect(originalSession?.preparationRequestIdentity).toBeDefined();

    const duplicateSessionId = "paper_22222222-2222-4222-8222-222222222222";
    const originalSessionPath = path.join(paperRoot, `${originalSessionId}.json`);
    const originalBytes = fs.readFileSync(originalSessionPath);
    const duplicateSession = {
      ...JSON.parse(originalBytes.toString("utf8")) as Record<string, unknown>,
      id: duplicateSessionId,
      sessionId: duplicateSessionId,
    };
    fs.writeFileSync(path.join(paperRoot, `${duplicateSessionId}.json`), JSON.stringify(duplicateSession));
    const indexPath = path.join(paperRoot, "index.json");
    const index = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
      sessions: Array<Record<string, unknown>>;
      [key: string]: unknown;
    };
    const originalIndexRow = index.sessions.find((session) => session.id === originalSessionId);
    expect(originalIndexRow).toBeDefined();
    fs.writeFileSync(indexPath, JSON.stringify({
      ...index,
      sessions: [...index.sessions, { ...originalIndexRow, id: duplicateSessionId }],
    }));

    const receiptPath = path.join(
      paperRoot,
      "direct-prepare-idempotency",
      `${digest(["prepare", ownerUserId, idempotencyKey])}.json`,
    );
    expect(fs.existsSync(receiptPath)).toBe(true);
    const duplicateBytes = fs.readFileSync(path.join(paperRoot, `${duplicateSessionId}.json`));
    fs.unlinkSync(receiptPath);
    invalidateJsonStoreCache();

    const retry = await createPaperPost(await authedRequest(
      "http://localhost/api/rextora/paper/session",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ strategyId, idempotencyKey, virtualBalance: 1000 }),
      },
      "operator",
    ));

    expect(retry.status).toBe(409);
    expect(await retry.text()).toContain("여러 개");
    expect(fs.existsSync(receiptPath)).toBe(false);
    expect(fs.readFileSync(originalSessionPath)).toEqual(originalBytes);
    expect(fs.readFileSync(path.join(paperRoot, `${duplicateSessionId}.json`))).toEqual(duplicateBytes);
    expect(listPaperSessions().map((session) => session.id).sort()).toEqual(
      [originalSessionId, duplicateSessionId].sort(),
    );
    expect(getPaperSession(originalSessionId)).toMatchObject({ status: "ready", exchangeCalled: false });
    expect(getPaperSession(duplicateSessionId)).toMatchObject({ status: "ready", exchangeCalled: false });
  });

  it("does not create a duplicate when receipt loss coincides with an omitted persisted-session index row", async () => {
    const idempotencyKey = "lost-receipt-and-missing-index-row";
    const request = () => authedRequest(
      "http://localhost/api/rextora/paper/session",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ strategyId, idempotencyKey, virtualBalance: 1000 }),
      },
      "operator",
    );
    const first = await createPaperPost(await request());
    expect(first.status).toBe(201);
    const firstBody = await first.json() as { data: { session: { id: string } } };
    const originalSessionId = firstBody.data.session.id;
    const receiptPath = path.join(
      paperRoot,
      "direct-prepare-idempotency",
      `${digest(["prepare", ownerUserId, idempotencyKey])}.json`,
    );
    const indexPath = path.join(paperRoot, "index.json");
    const index = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
      sessions: Array<Record<string, unknown>>;
      [key: string]: unknown;
    };
    fs.writeFileSync(indexPath, JSON.stringify({
      ...index,
      sessions: index.sessions.filter((session) => session.id !== originalSessionId),
    }));
    fs.unlinkSync(receiptPath);
    invalidateJsonStoreCache();

    const retry = await createPaperPost(await request());
    const retryBody = await retry.json() as {
      data?: { session?: { id?: string; status?: string; exchangeCalled?: boolean } };
    };
    expect(retry.status).toBe(201);
    expect(retryBody.data?.session).toMatchObject({
      id: originalSessionId,
      status: "ready",
      exchangeCalled: false,
    });
    expect(fs.readdirSync(paperRoot).filter((name) => /^paper_[a-f0-9-]{36}\.json$/i.test(name)))
      .toHaveLength(1);
    expect(listPaperSessions().map((session) => session.id)).toEqual([originalSessionId]);
    expect(getPaperSession(originalSessionId)).toMatchObject({
      id: originalSessionId,
      ownerUserId,
      strategyId,
      status: "ready",
      exchangeCalled: false,
    });
  });

  it("treats the empty-slot requirement as part of the preparation request identity", () => {
    const access = { actor: { userId: ownerUserId, role: "operator" as const } };
    const firstSession = preparePaperSessionService({
      strategyId,
      idempotencyKey: "empty-slot-guard-fingerprint",
      requireEmptySlot: false,
    }, access);

    expect(firstSession.status).toBe("ready");
    expect(() => preparePaperSessionService({
      strategyId,
      idempotencyKey: "empty-slot-guard-fingerprint",
      requireEmptySlot: true,
    }, access)).toThrowError(expect.objectContaining({
      code: "IDEMPOTENCY_KEY_CONFLICT",
    }) satisfies Partial<PaperSessionError>);

    expect(listPaperSessions().map((session) => session.id)).toEqual([firstSession.id]);
    expect(getPaperSession(firstSession.id)).toMatchObject({
      id: firstSession.id,
      status: "ready",
      exchangeCalled: false,
    });
  });

  it("reuses the same session for an exact empty-slot-protected replay", () => {
    const access = { actor: { userId: ownerUserId, role: "operator" as const } };
    const request = {
      strategyId,
      idempotencyKey: "empty-slot-guard-exact-replay",
      requireEmptySlot: true,
    };

    const firstSession = preparePaperSessionService(request, access);
    const replayedSession = preparePaperSessionService(request, access);

    expect(replayedSession.id).toBe(firstSession.id);
    expect(listPaperSessions().map((session) => session.id)).toEqual([firstSession.id]);
    expect(getPaperSession(firstSession.id)).toMatchObject({
      status: "ready",
      exchangeCalled: false,
    });
  });

  it("does not guess from an unbound legacy active session after receipt loss", async () => {
    const idempotencyKey = "legacy-unbound-session-after-receipt-loss";
    const first = await createPaperPost(await authedRequest(
      "http://localhost/api/rextora/paper/session",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ strategyId, idempotencyKey, virtualBalance: 1000 }),
      },
      "operator",
    ));
    expect(first.status).toBe(201);
    const body = await first.json() as { data: { session: { id: string } } };
    const originalSessionId = body.data.session.id;

    // Simulate an older session record written before request identity binding.
    const sessionPath = path.join(paperRoot, `${originalSessionId}.json`);
    const legacySession = JSON.parse(fs.readFileSync(sessionPath, "utf8")) as Record<string, unknown>;
    delete legacySession.preparationRequestIdentity;
    fs.writeFileSync(sessionPath, JSON.stringify(legacySession));
    const receiptPath = path.join(
      paperRoot,
      "direct-prepare-idempotency",
      `${digest(["prepare", ownerUserId, idempotencyKey])}.json`,
    );
    fs.unlinkSync(receiptPath);

    const retry = await createPaperPost(await authedRequest(
      "http://localhost/api/rextora/paper/session",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ strategyId, idempotencyKey, virtualBalance: 1000 }),
      },
      "operator",
    ));
    expect(retry.status).toBe(409);
    expect(await retry.text()).toContain("안전하게 구분할 수 없습니다");
    expect(listPaperSessions().map((session) => session.id)).toEqual([originalSessionId]);
    expect(getPaperSession(originalSessionId)).toMatchObject({
      id: originalSessionId,
      ownerUserId,
      strategyId,
      status: "ready",
      exchangeCalled: false,
    });
  });

  it("scopes the same preparation key independently to different authorized owners", async () => {
    const otherOwner = await ensureTestUser("ceo");
    const otherStrategy = createStrategy({
      name: "isolated other-owner prepare fixture",
      ownerUserId: otherOwner.user.userId,
      strategyType: "safe_params",
    });
    const request = (role: "operator" | "ceo", targetStrategyId: string) => authedRequest(
      "http://localhost/api/rextora/paper/session",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          strategyId: targetStrategyId,
          idempotencyKey: "same-text-key-different-owner",
          virtualBalance: 1000,
        }),
      },
      role,
    );

    const operatorResponse = await createPaperPost(await request("operator", strategyId));
    const operatorBody = await operatorResponse.json() as { data: { session: { id: string } } };
    const ceoResponse = await createPaperPost(await request("ceo", otherStrategy.id));
    const ceoText = await ceoResponse.text();

    expect(operatorResponse.status).toBe(201);
    expect(ceoResponse.status, ceoText).toBe(409);
    expect(ceoText).not.toContain(operatorBody.data.session.id);
    expect(ceoText).not.toContain(ownerUserId);
    expect(ceoText).not.toContain(strategyId);
    expect(listPaperSessions().map((session) => [session.ownerUserId, session.strategyId, session.status]))
      .toEqual([[ownerUserId, strategyId, "ready"]]);
    expect(listPaperSessions().every((session) => session.exchangeCalled === false)).toBe(true);

    const otherOwnerSessions = await listPaperGet(await authedRequest(
      "http://localhost/api/rextora/paper/session",
      { method: "GET" },
      "ceo",
    ));
    expect(otherOwnerSessions.status).toBe(200);
    const otherOwnerBody = await otherOwnerSessions.json() as { data?: { sessions?: Array<{ id?: string }> } };
    expect(otherOwnerBody.data?.sessions ?? []).toEqual([]);
    expect(JSON.stringify(otherOwnerBody)).not.toContain(operatorBody.data.session.id);
  });

  it("rejects a Paper session POST without an idempotency key before persisting a session", async () => {
    const response = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ strategyId, virtualBalance: 1000 }),
        },
        "operator",
      ),
    );

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("idempotency");
    expect(listPaperSessions()).toEqual([]);
  });

  it("fails closed on an in-flight receipt left by process loss", async () => {
    const idempotencyKey = "interrupted-prepare-request";
    const keyHash = digest(["prepare", ownerUserId, idempotencyKey]);
    const request = {
      strategyId,
      strategyHash,
      ownerId: ownerUserId,
      virtualBalance: 1000,
      drawdownDeviationAlertThresholdPct: 5,
      backtestRunId: null,
      sourceResearchJobId: null,
      sourceTrialIteration: null,
      symbol: null,
      timeframe: null,
      requireApproval: false,
    };
    const requestHash = digest({ operation: "prepare", ownerId: ownerUserId, request });
    const receiptFile = path.join(paperRoot, "direct-prepare-idempotency", `${keyHash}.json`);
    fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
    fs.writeFileSync(receiptFile, JSON.stringify({
      version: 1,
      ownerId: ownerUserId,
      keyHash,
      requestHash,
      state: "in_flight",
      sessionId: null,
      createdAt: new Date().toISOString(),
      completedAt: null,
    }));
    expect(listPaperSessions()).toEqual([]);
    const receiptBefore = fs.readFileSync(receiptFile, "utf8");
    const indexFile = path.join(paperRoot, "index.json");
    const indexBefore = fs.existsSync(indexFile) ? fs.readFileSync(indexFile, "utf8") : null;

    const response = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ strategyId, idempotencyKey, virtualBalance: 1000 }),
        },
        "operator",
      ),
    );

    expect(response.status).toBe(409);
    expect(listPaperSessions()).toEqual([]);
    expect(await response.text()).toContain("중복 생성을 차단");
    expect(fs.readFileSync(receiptFile, "utf8")).toBe(receiptBefore);
    expect(fs.existsSync(indexFile)).toBe(indexBefore !== null);
    if (indexBefore !== null) expect(fs.readFileSync(indexFile, "utf8")).toBe(indexBefore);
    expect(fs.readdirSync(paperRoot).filter((file) => /^paper_[a-f0-9-]+\.json(?:\.tmp)?$/i.test(file)))
      .toEqual([]);

    const conflictingRetry = await createPaperPost(await authedRequest(
      "http://localhost/api/rextora/paper/session",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ strategyId, idempotencyKey, virtualBalance: 2000 }),
      },
      "operator",
    ));
    expect(conflictingRetry.status).toBe(409);
    expect(await conflictingRetry.text()).toContain("다른 요청");
    expect(fs.readFileSync(receiptFile, "utf8")).toBe(receiptBefore);
    expect(listPaperSessions()).toEqual([]);
  });

  it("does not recover a ready session for an approval-required in-flight receipt", () => {
    const idempotencyKey = "approval-state-mismatch-after-prepare-loss";
    const requestedSessionId = "paper_22222222-2222-4222-8222-222222222222";
    const keyHash = digest(["prepare", ownerUserId, idempotencyKey]);
    const request = {
      strategyId,
      strategyHash,
      ownerId: ownerUserId,
      virtualBalance: 1000,
      drawdownDeviationAlertThresholdPct: 5,
      backtestRunId: null,
      sourceResearchJobId: null,
      sourceTrialIteration: null,
      symbol: null,
      timeframe: null,
      requireApproval: true,
    };
    const requestHash = digest({ operation: "prepare", ownerId: ownerUserId, request });
    const receiptPath = path.join(paperRoot, "direct-prepare-idempotency", `${keyHash}.json`);
    fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
    fs.writeFileSync(receiptPath, JSON.stringify({
      version: 1,
      ownerId: ownerUserId,
      keyHash,
      requestHash,
      state: "in_flight",
      sessionId: requestedSessionId,
      createdAt: new Date().toISOString(),
      completedAt: null,
    }));

    const mismatchedSession = preparePaperSession({
      strategyId,
      ownerUserId,
      virtualBalance: 1000,
      requireApproval: false,
      requestedSessionId,
      preparationRequestIdentity: { keyHash, requestHash },
    }, { rootDir: paperRoot });
    const sessionPath = path.join(paperRoot, `${requestedSessionId}.json`);
    const sessionBytesBefore = fs.readFileSync(sessionPath);
    const receiptBytesBefore = fs.readFileSync(receiptPath);

    expect(mismatchedSession.status).toBe("ready");
    expect(() => preparePaperSessionService({
      strategyId,
      idempotencyKey,
      virtualBalance: 1000,
      requireApproval: true,
    }, {
      rootDir: paperRoot,
      manageExecutor: false,
      actor: { userId: ownerUserId, role: "operator" },
    })).toThrowError(expect.objectContaining({ code: "IDEMPOTENCY_OUTCOME_UNKNOWN" }));

    expect(fs.readFileSync(sessionPath)).toEqual(sessionBytesBefore);
    expect(fs.readFileSync(receiptPath)).toEqual(receiptBytesBefore);
    expect(listPaperSessions({ rootDir: paperRoot })).toHaveLength(1);
    expect(getPaperSession(requestedSessionId, { rootDir: paperRoot })?.status).toBe("ready");
  });

  it("reserves the Paper session ID in the initial receipt and recovers that exact ID after process loss", async () => {
    const idempotencyKey = "initially-reserved-prepare-request";
    const keyHash = digest(["prepare", ownerUserId, idempotencyKey]);
    const receiptFile = path.join(paperRoot, "direct-prepare-idempotency", `${keyHash}.json`);
    const request = () => authedRequest(
      "http://localhost/api/rextora/paper/session",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ strategyId, idempotencyKey, virtualBalance: 1000 }),
      },
      "operator",
    );
    const realWriteFile = fs.writeFileSync.bind(fs);
    let interruptedSessionWrite = false;
    vi.spyOn(fs, "writeFileSync").mockImplementation(((file, ...args) => {
      if (
        !interruptedSessionWrite &&
        typeof file === "string" &&
        path.dirname(file) === paperRoot &&
        path.basename(file).startsWith("paper_") &&
        file.endsWith(".json.tmp")
      ) {
        interruptedSessionWrite = true;
        throw new Error("simulated process loss before Paper session persistence");
      }
      return realWriteFile(file as never, ...args as never[]);
    }) as typeof fs.writeFileSync);

    const interrupted = await createPaperPost(await request());
    const interruptedText = await interrupted.text();
    vi.restoreAllMocks();
    expect(interruptedSessionWrite, interruptedText).toBe(true);
    expect(interrupted.ok).toBe(false);
    const reservedReceipt = JSON.parse(fs.readFileSync(receiptFile, "utf8")) as {
      state: string;
      sessionId: string | null;
    };
    expect(reservedReceipt.state).toBe("in_flight");
    expect(reservedReceipt.sessionId).toMatch(/^paper_[a-f0-9-]{36}$/i);
    expect(listPaperSessions()).toEqual([]);

    const recovered = await createPaperPost(await request());
    const recoveredBody = await recovered.json() as {
      data?: { session?: { id?: string; status?: string; exchangeCalled?: boolean } };
    };
    expect(recovered.status).toBe(201);
    expect(recoveredBody.data?.session).toMatchObject({
      id: reservedReceipt.sessionId,
      status: "ready",
      exchangeCalled: false,
    });
    expect(listPaperSessions().map((session) => session.id)).toEqual([reservedReceipt.sessionId]);
  });

  it("recovers a receipt-bound preparation when process loss happened before the session file write", async () => {
    const idempotencyKey = "bound-session-not-yet-persisted";
    const requestedSessionId = "paper_11111111-1111-4111-8111-111111111111";
    const keyHash = digest(["prepare", ownerUserId, idempotencyKey]);
    const request = {
      strategyId,
      strategyHash,
      ownerId: ownerUserId,
      virtualBalance: 1000,
      drawdownDeviationAlertThresholdPct: 5,
      backtestRunId: null,
      sourceResearchJobId: null,
      sourceTrialIteration: null,
      symbol: null,
      timeframe: null,
      requireApproval: false,
    };
    const requestHash = digest({ operation: "prepare", ownerId: ownerUserId, request });
    const receiptFile = path.join(paperRoot, "direct-prepare-idempotency", `${keyHash}.json`);
    fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
    fs.writeFileSync(receiptFile, JSON.stringify({
      version: 1,
      ownerId: ownerUserId,
      keyHash,
      requestHash,
      state: "in_flight",
      sessionId: requestedSessionId,
      createdAt: new Date().toISOString(),
      completedAt: null,
    }));

    const response = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ strategyId, idempotencyKey, virtualBalance: 1000 }),
        },
        "operator",
      ),
    );

    expect(response.status).toBe(201);
    const body = await response.json() as { data: { session: { id: string; status: string; exchangeCalled: boolean } } };
    expect(body.data.session).toMatchObject({
      id: requestedSessionId,
      status: "ready",
      exchangeCalled: false,
    });
    expect(listPaperSessions().map((session) => session.id)).toEqual([requestedSessionId]);
    expect(getPaperSession(requestedSessionId)?.status).toBe("ready");
  });

  it("fails closed when the reserved Paper ID is still claimed by a partial index write", async () => {
    const idempotencyKey = "reserved-id-index-ambiguous";
    const requestedSessionId = "paper_22222222-2222-4222-8222-222222222222";
    const keyHash = digest(["prepare", ownerUserId, idempotencyKey]);
    const request = {
      strategyId,
      strategyHash,
      ownerId: ownerUserId,
      virtualBalance: 1000,
      drawdownDeviationAlertThresholdPct: 5,
      backtestRunId: null,
      sourceResearchJobId: null,
      sourceTrialIteration: null,
      symbol: null,
      timeframe: null,
      requireApproval: false,
    };
    const requestHash = digest({ operation: "prepare", ownerId: ownerUserId, request });
    const receiptFile = path.join(paperRoot, "direct-prepare-idempotency", `${keyHash}.json`);
    fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
    fs.writeFileSync(receiptFile, JSON.stringify({
      version: 1,
      ownerId: ownerUserId,
      keyHash,
      requestHash,
      state: "in_flight",
      sessionId: requestedSessionId,
      createdAt: new Date().toISOString(),
      completedAt: null,
    }));
    fs.writeFileSync(path.join(paperRoot, "index.json"), JSON.stringify({
      version: 1,
      updatedAt: new Date().toISOString(),
      sessions: [{
        id: requestedSessionId,
        ownerUserId,
        strategyId,
        status: "ready",
        updatedAt: new Date().toISOString(),
      }],
    }));

    const response = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ strategyId, idempotencyKey, virtualBalance: 1000 }),
        },
        "operator",
      ),
    );

    expect(response.status).toBe(409);
    expect(listPaperSessions()).toEqual([]);
    expect(fs.existsSync(path.join(paperRoot, `${requestedSessionId}.json`))).toBe(false);
  });

  it("does not reuse an older session with matching owner and strategy for another request receipt", async () => {
    const original = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ strategyId, idempotencyKey: "older-session-key", virtualBalance: 1000 }),
        },
        "operator",
      ),
    );
    const originalBody = await original.json() as { data: { session: { id: string; createdAt: string } } };
    const originalSession = originalBody.data.session;
    expect(original.status).toBe(201);
    await new Promise((resolve) => setTimeout(resolve, 20));

    const idempotencyKey = "different-request-key";
    const keyHash = digest(["prepare", ownerUserId, idempotencyKey]);
    const request = {
      strategyId,
      strategyHash,
      ownerId: ownerUserId,
      virtualBalance: 1000,
      drawdownDeviationAlertThresholdPct: 5,
      backtestRunId: null,
      sourceResearchJobId: null,
      sourceTrialIteration: null,
      symbol: null,
      timeframe: null,
      requireApproval: false,
    };
    const requestHash = digest({ operation: "prepare", ownerId: ownerUserId, request });
    const receiptFile = path.join(paperRoot, "direct-prepare-idempotency", `${keyHash}.json`);
    fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
    fs.writeFileSync(receiptFile, JSON.stringify({
      version: 1,
      ownerId: ownerUserId,
      keyHash,
      requestHash,
      state: "in_flight",
      sessionId: originalSession.id,
      createdAt: new Date().toISOString(),
      completedAt: null,
    }));

    const response = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ strategyId, idempotencyKey, virtualBalance: 1000 }),
        },
        "operator",
      ),
    );

    expect(response.status).toBe(409);
    expect(listPaperSessions().map((session) => session.id)).toEqual([originalSession.id]);
    expect(getPaperSession(originalSession.id)?.status).toBe("ready");
  });

  it("recovers the same persisted session if completion receipt persistence fails", async () => {
    const idempotencyKey = "receipt-completion-failure";
    const originalRename = fs.renameSync.bind(fs);
    let prepareReceiptRenames = 0;
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      if (String(newPath).includes("direct-prepare-idempotency")) {
        prepareReceiptRenames += 1;
        const pendingReceipt = JSON.parse(fs.readFileSync(oldPath, "utf8")) as { state?: string };
        if (pendingReceipt.state === "completed") {
          throw new Error("simulated receipt completion failure");
        }
      }
      return originalRename(oldPath, newPath);
    });

    let response: Response;
    try {
      response = await createPaperPost(
        await authedRequest(
          "http://localhost/api/rextora/paper/session",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ strategyId, idempotencyKey, virtualBalance: 1000 }),
          },
          "operator",
        ),
      );
    } finally {
      renameSpy.mockRestore();
    }

    expect(prepareReceiptRenames).toBeGreaterThan(1);
    expect(response!.status).toBe(500);
    const sessions = listPaperSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.status).toBe("ready");

    const persistedSessionId = sessions[0]!.id;
    const retry = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ strategyId, idempotencyKey, virtualBalance: 1000 }),
        },
        "operator",
      ),
    );
    expect(retry.status).toBe(201);
    const retryBody = await retry.json() as { data: { session: { id: string } } };
    expect(retryBody.data.session.id).toBe(persistedSessionId);
    expect(listPaperSessions()).toHaveLength(1);
    expect(getPaperSession(persistedSessionId)?.status).toBe("ready");
  });

  it("repairs the session index before completing a receipt after index replacement loss", async () => {
    const idempotencyKey = "session-index-replacement-failure";
    const originalRename = fs.renameSync.bind(fs);
    let interruptedIndexWrite = false;
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      if (!interruptedIndexWrite && String(newPath) === path.join(paperRoot, "index.json")) {
        interruptedIndexWrite = true;
        throw new Error("simulated session index replacement failure");
      }
      return originalRename(oldPath, newPath);
    });

    let response: Response;
    try {
      response = await createPaperPost(
        await authedRequest(
          "http://localhost/api/rextora/paper/session",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ strategyId, idempotencyKey, virtualBalance: 1000 }),
          },
          "operator",
        ),
      );
    } finally {
      renameSpy.mockRestore();
    }

    expect(interruptedIndexWrite).toBe(true);
    expect(response!.status).toBe(500);
    const persistedSessionFile = fs.readdirSync(paperRoot).find((file) =>
      /^paper_[a-f0-9-]{36}\.json$/i.test(file),
    );
    expect(persistedSessionFile).toBeTruthy();
    const persistedSessionId = persistedSessionFile!.slice(0, -".json".length);
    expect(getPaperSession(persistedSessionId)?.ownerUserId).toBe(ownerUserId);
    expect(listPaperSessions()).toEqual([]);

    const retry = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ strategyId, idempotencyKey, virtualBalance: 1000 }),
        },
        "operator",
      ),
    );
    expect(retry.status).toBe(201);
    const retryBody = await retry.json() as { data: { session: { id: string } } };
    expect(retryBody.data.session.id).toBe(persistedSessionId);
    expect(listPaperSessions().map((session) => session.id)).toEqual([persistedSessionId]);
  });

  it("recovers an exact prepared-session temp after replacement side effects and atomic-rename failure", async () => {
    const existingResponse = await createPaperPost(
      await authedRequest(
        "http://localhost/api/rextora/paper/session",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            strategyId,
            idempotencyKey: "existing-session-before-temp-recovery",
            requireApproval: true,
          }),
        },
        "operator",
      ),
    );
    expect(existingResponse.status).toBe(201);
    const existingBody = await existingResponse.json() as { data: { session: { id: string; status: string } } };
    const existingSessionId = existingBody.data.session.id;
    expect(existingBody.data.session.status).toBe("pending_approval");

    const replacement = createStrategy({
      name: "isolated replacement after interrupted prepare",
      ownerUserId,
      strategyType: "safe_params",
    });
    const idempotencyKey = "replacement-session-temp-rename-failure";
    const request = () => authedRequest(
      "http://localhost/api/rextora/paper/session",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          strategyId: replacement.id,
          idempotencyKey,
          requireApproval: true,
        }),
      },
      "operator",
    );
    const originalRename = fs.renameSync.bind(fs);
    let interruptedNewSessionRename = false;
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      const target = String(newPath);
      if (!interruptedNewSessionRename && path.dirname(target) === paperRoot &&
          /^paper_[a-f0-9-]{36}\.json$/i.test(path.basename(target))) {
        const pending = JSON.parse(fs.readFileSync(String(oldPath), "utf8")) as {
          strategyId?: string;
          status?: string;
        };
        if (pending.strategyId === replacement.id && pending.status === "pending_approval") {
          interruptedNewSessionRename = true;
          throw new Error("simulated crash at prepared-session atomic rename");
        }
      }
      return originalRename(oldPath, newPath);
    });

    let failedResponse: Response;
    try {
      failedResponse = await createPaperPost(await request());
    } finally {
      renameSpy.mockRestore();
    }

    expect(interruptedNewSessionRename).toBe(true);
    expect(failedResponse!.status).toBe(500);
    const tempFiles = fs.readdirSync(paperRoot).filter((file) => /^paper_[a-f0-9-]{36}\.json\.tmp$/i.test(file));
    expect(tempFiles).toHaveLength(1);
    const tempSessionId = tempFiles[0]!.slice(0, -".json.tmp".length);
    const tempSession = JSON.parse(fs.readFileSync(path.join(paperRoot, tempFiles[0]!), "utf8")) as {
      id?: string;
      sessionId?: string;
      ownerUserId?: string | null;
      strategyId?: string;
      status?: string;
      exchangeCalled?: boolean;
    };
    expect(tempSession).toMatchObject({
      id: tempSessionId,
      sessionId: tempSessionId,
      ownerUserId,
      strategyId: replacement.id,
      status: "pending_approval",
      exchangeCalled: false,
    });
    const tempPath = path.join(paperRoot, tempFiles[0]!);
    const exactTempBytes = fs.readFileSync(tempPath, "utf8");
    fs.writeFileSync(tempPath, JSON.stringify({ ...tempSession, ownerUserId: "different-owner" }));
    const mismatchedRetry = await createPaperPost(await request());
    expect(mismatchedRetry.status).toBe(409);
    expect(fs.existsSync(path.join(paperRoot, `${tempSessionId}.json`))).toBe(false);
    expect(fs.existsSync(tempPath)).toBe(true);
    fs.writeFileSync(tempPath, exactTempBytes);
    expect(getPaperSession(existingSessionId)?.status).toBe("stopped");
    expect(getPaperActiveStrategy()?.id).toBe(replacement.id);
    expect(listPaperSessions().map((session) => session.id)).toEqual([existingSessionId]);

    const retry = await createPaperPost(await request());
    expect(retry.status, await retry.clone().text()).toBe(201);
    const retryBody = await retry.json() as { data: { session: { id: string; status: string } } };
    expect(retryBody.data.session).toMatchObject({ id: tempSessionId, status: "pending_approval" });
    expect(getPaperSession(existingSessionId)?.status).toBe("stopped");
    expect(getPaperSession(tempSessionId)).toMatchObject({
      ownerUserId,
      strategyId: replacement.id,
      status: "pending_approval",
      exchangeCalled: false,
    });
    expect(getPaperActiveStrategy()?.id).toBe(replacement.id);
    expect(listPaperSessions().map((session) => session.id).sort()).toEqual([existingSessionId, tempSessionId].sort());
  });
});
