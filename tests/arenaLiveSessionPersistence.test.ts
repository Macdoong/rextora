import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getArenaLiveSession,
  getArenaLiveSessionById,
  listArenaLiveSessions,
  endArenaLiveSession,
  persistArenaLiveAccounting,
  reauthorizeArenaLiveSession,
  reconcileArenaLiveSession,
  requireArenaLiveSessionReconciliation,
  resetArenaLiveSessionStoreForTests,
  runArenaLiveActionOnce,
  setArenaLiveRuntimeIdForTests,
  startArenaLiveSession,
} from "../src/lib/rextora/scalpArena/liveSessionStore";

let previousDataRoot: string | undefined;
let isolatedDataRoot = "";

describe("Arena Live durable session recovery", () => {
  beforeEach(() => {
    previousDataRoot = process.env.REXTORA_DATA_DIR;
    isolatedDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "arena-live-persistence-"));
    process.env.REXTORA_DATA_DIR = isolatedDataRoot;
    resetArenaLiveSessionStoreForTests();
  });

  afterEach(() => {
    if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataRoot;
    if (isolatedDataRoot) fs.rmSync(isolatedDataRoot, { recursive: true, force: true });
  });

  it("persists ownership, explicit authorization, risk, lifecycle and recovery references without plaintext secrets", () => {
    const session = startArenaLiveSession({
      ownerUserId: "owner-a",
      authorizedBy: "operator-a",
      environment: "mainnet",
      accountBindingHash: "hashed-account-key",
      approvedRiskConfiguration: { maxPositionNotionalUsdt: 250, riskSettingsConfirmed: true, apiSecret: "must-not-persist" },
    });
    const storeFiles = fs.readdirSync(path.join(isolatedDataRoot, "scalp-arena", "live-sessions"));
    expect(storeFiles).toHaveLength(1);
    const contents = fs.readFileSync(path.join(isolatedDataRoot, "scalp-arena", "live-sessions", storeFiles[0]!), "utf8");
    expect(contents).not.toContain("must-not-persist");
    expect(contents).toContain("hashed-account-key");
    expect(JSON.parse(contents).sessions[0]).toMatchObject({
      ownerUserId: "owner-a",
      status: "active",
      authorizationScope: "new_exposure_and_close",
      approvedRiskConfiguration: { maxPositionNotionalUsdt: 250, riskSettingsConfirmed: true },
      trackedPositions: [],
      pendingOrderIdentifiers: [],
      confirmedExecutionReferences: [],
      protectionReferences: [],
      accountingReferences: [],
      recoveryStatus: "ready",
    });
    expect(getArenaLiveSession("owner-a")?.id).toBe(session.id);
    expect(getArenaLiveSession("other-owner")).toBeNull();
  });

  it("durably reconciles a delayed read-only accounting update onto an ended session without reopening it", () => {
    const session = startArenaLiveSession({ ownerUserId: "owner-accounting", authorizedBy: "operator", accountBindingHash: "same-account" });
    const ended = endArenaLiveSession("owner-accounting");
    expect(ended?.status).toBe("ended");
    const accounting = {
      fills: [], funding: [], history: { tradesComplete: true, fundingComplete: true, withinExchangeRetention: true },
      grossRealizedPnlUsdt: 2, commissionUsdt: 0.1, fundingUsdt: -0.2, netPnlUsdt: 1.7,
      unresolvedCount: 0, unresolvedReasons: [], reconciledAt: new Date().toISOString(),
    } as const;
    const updated = persistArenaLiveAccounting({ ownerUserId: "owner-accounting", sessionId: session.id, accountBindingHash: "same-account", accounting });
    expect(updated).toMatchObject({ id: session.id, status: "ended", endedAt: ended?.endedAt, accounting: { netPnlUsdt: 1.7 } });
    expect(getArenaLiveSession("owner-accounting")).toBeNull();
    expect(getArenaLiveSessionById("owner-accounting", session.id)?.status).toBe("ended");
    expect(listArenaLiveSessions("owner-accounting").map((item) => item.id)).toEqual([session.id]);
    expect(getArenaLiveSessionById("other-owner", session.id)).toBeNull();
    expect(() => persistArenaLiveAccounting({ ownerUserId: "owner-accounting", sessionId: session.id, accountBindingHash: "different-account", accounting })).toThrow("ARENA_LIVE_ACCOUNT_BINDING_CHANGED");
  });

  it("requires exchange reconciliation and a fresh explicit authorization after a runtime change", () => {
    const session = startArenaLiveSession({ ownerUserId: "owner-b", authorizedBy: "operator-b", accountBindingHash: "account-b" });
    setArenaLiveRuntimeIdForTests("new-server-runtime");
    const recovered = getArenaLiveSession("owner-b");
    expect(recovered).toMatchObject({ status: "recovery_required", authorizationScope: "close_only", recoveryStatus: "recovery_required" });

    const verified = reconcileArenaLiveSession({ ownerUserId: "owner-b", environment: "mainnet", accountBindingHash: "account-b", positions: [], ordersAvailable: true });
    expect(verified).toMatchObject({ id: session.id, status: "recovery_required", recoveryStatus: "verified", authorizationScope: "close_only" });

    const reauthorized = reauthorizeArenaLiveSession({ ownerUserId: "owner-b", sessionId: session.id, authorizedBy: "operator-b", accountBindingHash: "account-b", approvedRiskConfiguration: { maxPositionNotionalUsdt: 100 } });
    expect(reauthorized).toMatchObject({ status: "active", authorizationScope: "new_exposure_and_close", recoveryStatus: "ready", approvedRiskConfiguration: { maxPositionNotionalUsdt: 100 } });
  });

  it("does not adopt unowned or mismatched positions during recovery", () => {
    const session = startArenaLiveSession({ ownerUserId: "owner-c", authorizedBy: "operator-c", accountBindingHash: "account-c" });
    setArenaLiveRuntimeIdForTests("runtime-c2");
    getArenaLiveSession("owner-c");
    const result = reconcileArenaLiveSession({
      ownerUserId: "owner-c",
      environment: "mainnet",
      accountBindingHash: "account-c",
      positions: [{ symbol: "BTCUSDT", positionSide: "LONG", quantity: 0.01, entryPrice: 60_000, protection: "verified" }],
      ordersAvailable: true,
    });
    expect(result?.id).toBe(session.id);
    expect(result).toMatchObject({ recoveryStatus: "recovery_required", authorizationScope: "close_only" });
    expect(result?.trackedPositions).toEqual([]);
    expect(result?.recoveryMessage).toContain("자동으로 채택하지 않습니다");
  });

  it("reconciles a stored uncertain client order by its exact exchange fill and protection", async () => {
    const session = startArenaLiveSession({ ownerUserId: "owner-order", authorizedBy: "operator-order", accountBindingHash: "account-order" });
    await runArenaLiveActionOnce({
      ownerUserId: "owner-order",
      sessionId: session.id,
      actionId: "action_uncertain_1",
      action: "long",
      symbol: "BTCUSDT",
      work: async () => ({ ok: false, execution: { symbol: "BTCUSDT", direction: "LONG", clientOrderId: "rxtm-uncertain-1", status: "UNCERTAIN", protection: "unverified" } }),
    });
    setArenaLiveRuntimeIdForTests("runtime-after-order");
    getArenaLiveSession("owner-order");
    const recovered = reconcileArenaLiveSession({
      ownerUserId: "owner-order",
      environment: "mainnet",
      accountBindingHash: "account-order",
      ordersAvailable: true,
      pendingOrderResults: [{ clientOrderId: "rxtm-uncertain-1", symbol: "BTCUSDT", status: "FILLED", executedQuantity: 0.01, averagePrice: 50_000, orderId: 9, isOpen: false }],
      positions: [{ symbol: "BTCUSDT", positionSide: "LONG", quantity: 0.01, entryPrice: 50_000, protection: "verified", protectionOrderIds: [21, 22] }],
    });
    expect(recovered).toMatchObject({
      status: "recovery_required",
      recoveryStatus: "verified",
      executionState: "idle",
      authorizationScope: "close_only",
      pendingOrderIdentifiers: [],
      trackedPositions: [{ symbol: "BTCUSDT", positionSide: "LONG", quantity: 0.01, protection: "verified" }],
      protectionReferences: [{ symbol: "BTCUSDT", positionSide: "LONG", orderIds: [21, 22], verified: true }],
      confirmedExecutionReferences: [{ clientOrderId: "rxtm-uncertain-1", exchangeOrderId: 9, status: "FILLED", executedQuantity: 0.01 }],
    });
  });

  it("requires authoritative REST reconciliation after user-stream reconnect and does not resume authorization", () => {
    startArenaLiveSession({ ownerUserId: "owner-stream", authorizedBy: "operator-stream", accountBindingHash: "account-stream" });
    expect(requireArenaLiveSessionReconciliation("stream reconnected")).toBe(1);
    expect(getArenaLiveSession("owner-stream")).toMatchObject({ status: "recovery_required", authorizationScope: "close_only", recoveryMessage: "stream reconnected" });
  });

  it("durably deduplicates completed actions and never replays a pending action after restart", async () => {
    const session = startArenaLiveSession({ ownerUserId: "owner-d", authorizedBy: "operator-d", accountBindingHash: "account-d" });
    const work = vi.fn().mockResolvedValue({ ok: true, execution: { symbol: "BTCUSDT", status: "FILLED", quantity: 0.01, averagePrice: 50_000, protection: "verified", protectionOrderIds: [11, 12] } });
    const first = await runArenaLiveActionOnce({ ownerUserId: "owner-d", sessionId: session.id, actionId: "action_0001", action: "long", symbol: "BTCUSDT", work });
    const duplicate = await runArenaLiveActionOnce({ ownerUserId: "owner-d", sessionId: session.id, actionId: "action_0001", action: "long", symbol: "BTCUSDT", work });
    expect(duplicate).toEqual(first);
    expect(work).toHaveBeenCalledTimes(1);
    expect(getArenaLiveSession("owner-d")?.trackedPositions).toMatchObject([{ symbol: "BTCUSDT", positionSide: "LONG", quantity: 0.01, protection: "verified" }]);
    expect(getArenaLiveSession("owner-d")?.protectionReferences).toMatchObject([{ orderIds: [11, 12], verified: true }]);

    const pendingSession = startArenaLiveSession({ ownerUserId: "owner-e", authorizedBy: "operator-e", accountBindingHash: "account-e" });
    let resolveWork!: (value: { ok: boolean }) => void;
    const pendingWork = vi.fn(() => new Promise<{ ok: boolean }>((resolve) => { resolveWork = resolve; }));
    const pending = runArenaLiveActionOnce({ ownerUserId: "owner-e", sessionId: pendingSession.id, actionId: "action_0002", action: "long", symbol: "ETHUSDT", work: pendingWork });
    expect(pendingWork).toHaveBeenCalledTimes(1);
    setArenaLiveRuntimeIdForTests("runtime-after-pending");
    const replayed = runArenaLiveActionOnce({ ownerUserId: "owner-e", sessionId: pendingSession.id, actionId: "action_0002", action: "long", symbol: "ETHUSDT", work: pendingWork });
    await expect(replayed).rejects.toThrow("결과가 불확실");
    resolveWork({ ok: true });
    await pending;
    expect(pendingWork).toHaveBeenCalledTimes(1);
  });
});
