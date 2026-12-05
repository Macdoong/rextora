import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BinanceAlgoOrderResponse, BinancePositionRisk } from "../src/lib/rextora/binance/binanceTypes";
import type { ReadOnlyResult } from "../src/lib/rextora/binance/binanceReadOnlyService";
import {
  finishArenaLiveProtectionRecovery,
  getArenaLiveSession,
  persistArenaLiveProtectionIntent,
  resetArenaLiveSessionStoreForTests,
  runArenaLiveActionOnce,
  setArenaLiveRuntimeIdForTests,
  startArenaLiveSession,
  updateArenaLiveProtectionLeg,
  type ArenaLiveProtectionIntent,
} from "../src/lib/rextora/scalpArena/liveSessionStore";
import { recoverArenaLiveProtection, type ArenaProtectionRecoveryAdapters } from "../src/lib/rextora/scalpArena/liveProtectionRecovery";

let previousRoot: string | undefined;
let root = "";

const ownerUserId = "isolated-protection-owner";
const accountBindingHash = "isolated-account-binding";
const actionId = "entry_action_0000001";
const entryClientOrderId = "rxtentry_entry_action_0000001";

function readOnly<T>(data: T): ReadOnlyResult<T> {
  return { ok: true, configured: true, serviceState: "read-only", source: "Binance read-only", message: "fixture", data };
}

function order(intent: ArenaLiveProtectionIntent, leg: "TP" | "SL", id: number, status = "NEW"): BinanceAlgoOrderResponse {
  const source = leg === "TP" ? intent.tp : intent.sl;
  return {
    algoId: id, clientAlgoId: source.clientAlgoId, algoType: "CONDITIONAL", orderType: source.orderType,
    symbol: intent.symbol, side: source.side, positionSide: source.positionSide, algoStatus: status,
    triggerPrice: String(source.triggerPrice), closePosition: true, workingType: "MARK_PRICE",
  };
}

async function createFixture() {
  const session = startArenaLiveSession({
    ownerUserId, authorizedBy: "isolated-operator", environment: "mainnet", accountBindingHash,
    approvedRiskConfiguration: { riskSettingsConfirmed: true, maxPositionNotionalUsdt: 250, takeProfitPct: 1, stopLossPct: 0.5 },
  });
  let intent!: ArenaLiveProtectionIntent;
  await runArenaLiveActionOnce({
    ownerUserId, sessionId: session.id, actionId, action: "long", symbol: "BTCUSDT",
    work: async () => {
      intent = persistArenaLiveProtectionIntent({
        ownerUserId, sessionId: session.id, accountBindingHash, actionId, entryClientOrderId,
        symbol: "BTCUSDT", direction: "LONG", positionSide: "BOTH", quantity: 2, entryPrice: 100,
        source: "percentage", atr: null, takeProfitPrice: 101, stopLossPrice: 99.5,
        takeProfitPct: 1, stopLossPct: 0.5, useAtrBasedTpSl: false, atrTpMultiplier: 4.5,
        atrSlMultiplier: 1.9, pricePrecision: 1, triggerPriceType: "MARK_PRICE",
        tpClientAlgoId: `rxt${actionId.slice(-27)}tp`, slClientAlgoId: `rxt${actionId.slice(-27)}sl`, tpSide: "SELL", slSide: "SELL",
      });
      return { ok: false, execution: { symbol: "BTCUSDT", direction: "LONG", positionSide: "BOTH", orderId: 501, clientOrderId: entryClientOrderId, status: "FILLED", executedQuantity: 2, quantity: 2, averagePrice: 100, protection: "unverified" } };
    },
  });
  return { session, intent };
}

function makeAdapters(input: {
  intent: Awaited<ReturnType<typeof createFixture>>["intent"];
  active?: BinanceAlgoOrderResponse[];
  quantity?: number;
  markPrice?: number;
  entryPrice?: number;
  positionSide?: "LONG" | "SHORT" | "BOTH";
  query?: Partial<Record<"TP" | "SL", BinanceAlgoOrderResponse | null>>;
}) {
  const intent = input.intent;
  let active = [...(input.active ?? [])];
  const placeStop = vi.fn(async (params: { symbol: string; clientAlgoId?: string; stopPrice: number }, context?: { closeOnly?: boolean; protectionRecovery?: boolean; protectionAuthorizationReference?: string; protectionRevision?: number }) => {
    expect(context).toMatchObject({ closeOnly: true, protectionRecovery: true, protectionAuthorizationReference: intent.authorizationReference, protectionRevision: intent.revision });
    const placed = order(intent, "SL", 901, "NEW");
    placed.clientAlgoId = params.clientAlgoId ?? placed.clientAlgoId;
    placed.triggerPrice = String(params.stopPrice);
    active.push(placed);
    return placed;
  });
  const placeTakeProfit = vi.fn(async (params: { symbol: string; clientAlgoId?: string; stopPrice: number }, context?: { closeOnly?: boolean; protectionRecovery?: boolean; protectionAuthorizationReference?: string; protectionRevision?: number }) => {
    expect(context).toMatchObject({ closeOnly: true, protectionRecovery: true, protectionAuthorizationReference: intent.authorizationReference, protectionRevision: intent.revision });
    const placed = order(intent, "TP", 902, "NEW");
    placed.clientAlgoId = params.clientAlgoId ?? placed.clientAlgoId;
    placed.triggerPrice = String(params.stopPrice);
    active.push(placed);
    return placed;
  });
  const adapters: ArenaProtectionRecoveryAdapters = {
    getPositions: vi.fn(async () => readOnly<BinancePositionRisk[]>(input.quantity === 0 ? [] : [{
      symbol: "BTCUSDT", positionAmt: String(input.quantity ?? 2), entryPrice: String(input.entryPrice ?? 100), markPrice: String(input.markPrice ?? 100),
      unRealizedProfit: "0", leverage: "1", positionSide: input.positionSide ?? "BOTH",
    }])),
    getOpenOrders: vi.fn(async () => readOnly(structuredClone(active))),
    getAlgoOrder: vi.fn(async (_symbol, clientAlgoId) => {
      const leg = clientAlgoId === intent.sl.clientAlgoId ? "SL" : "TP";
      const specified = input.query?.[leg];
      if (specified === null) return { ok: false, configured: true, serviceState: "unavailable", source: "unavailable", message: "not found" };
      if (specified) return readOnly(structuredClone(specified));
      const found = active.find((item) => item.clientAlgoId === clientAlgoId);
      return found ? readOnly(structuredClone(found)) : { ok: false, configured: true, serviceState: "unavailable", source: "unavailable", message: "not found" };
    }),
    getEntryOrder: vi.fn(async () => ({ ok: false, configured: true, serviceState: "unavailable", source: "unavailable", message: "not used" })),
    placeStop,
    placeTakeProfit,
    cancelAlgo: vi.fn(async ({ algoId }: { algoId?: number }) => { active = active.filter((item) => item.algoId !== algoId); return { algoId, success: true }; }),
    createContext: vi.fn(() => ({ mode: "LIVE", requestId: actionId, approvedAt: new Date().toISOString(), liveApproved: true, preflightPassed: true, riskPassed: true, serverTpSlSatisfied: true, closeOnly: true, protectionRecovery: true, protectionAuthorizationReference: intent.authorizationReference, protectionRevision: intent.revision })),
    noteAttempt: vi.fn(),
  };
  return { adapters, placeStop, placeTakeProfit, getActive: () => active, setActive: (next: BinanceAlgoOrderResponse[]) => { active = next; } };
}

describe("Arena Live durable TP/SL intent recovery", () => {
  beforeEach(() => {
    previousRoot = process.env.REXTORA_DATA_DIR;
    root = fs.mkdtempSync(path.join(os.tmpdir(), "arena-protection-recovery-"));
    process.env.REXTORA_DATA_DIR = root;
    resetArenaLiveSessionStoreForTests();
  });

  afterEach(() => {
    if (previousRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousRoot;
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it("persists account, owner, exact approved trigger prices, semantics, identifiers and revisions", async () => {
    const { session, intent } = await createFixture();
    expect(intent).toMatchObject({
      sessionId: session.id, ownerUserId, accountOwnership: { environment: "mainnet", credentialBindingHash: accountBindingHash },
      symbol: "BTCUSDT", direction: "LONG", positionSide: "BOTH", authorizationReference: expect.stringContaining(session.id),
      triggerPriceType: "MARK_PRICE", quantitySemantics: "CLOSE_POSITION", authorizedPositionQuantity: 2, revision: 1,
      tp: { triggerPrice: 101, status: "AUTHORIZED", exchangeAlgoId: null },
      sl: { triggerPrice: 99.5, status: "AUTHORIZED", exchangeAlgoId: null },
    });
    const saved = getArenaLiveSession(ownerUserId);
    expect(saved?.protectionIntents).toEqual([intent]);
    expect(JSON.stringify(saved)).not.toContain("apiSecret");
  });

  it("accepts both already-active exact legs without submitting duplicates", async () => {
    const { session, intent } = await createFixture();
    const { adapters, placeStop, placeTakeProfit } = makeAdapters({ intent, active: [order(intent, "SL", 11), order(intent, "TP", 12)] });
    const result = await recoverArenaLiveProtection({ ownerUserId, sessionId: session.id, accountBindingHash, environment: "mainnet", adapters });
    expect(result).toMatchObject({ status: "verified", submittedLegs: [], duplicateSubmissions: 0 });
    expect(placeStop).not.toHaveBeenCalled();
    expect(placeTakeProfit).not.toHaveBeenCalled();
    expect(getArenaLiveSession(ownerUserId)?.trackedPositions).toMatchObject([{ quantity: 2, protection: "verified" }]);
  });

  it("restores only a missing TP leg while preserving the installed SL", async () => {
    const { session, intent } = await createFixture();
    const { adapters, placeStop, placeTakeProfit } = makeAdapters({ intent, active: [order(intent, "SL", 11)] });
    const result = await recoverArenaLiveProtection({ ownerUserId, sessionId: session.id, accountBindingHash, environment: "mainnet", adapters });
    expect(result).toMatchObject({ status: "verified", submittedLegs: ["TP"], duplicateSubmissions: 0 });
    expect(placeStop).not.toHaveBeenCalled();
    expect(placeTakeProfit).toHaveBeenCalledWith(expect.objectContaining({ stopPrice: 101, closePosition: true, clientAlgoId: intent.tp.clientAlgoId }), expect.objectContaining({ protectionAuthorizationReference: intent.authorizationReference }));
  });

  it("restores only a missing SL leg while preserving the installed TP", async () => {
    const { session, intent } = await createFixture();
    const { adapters, placeStop, placeTakeProfit } = makeAdapters({ intent, active: [order(intent, "TP", 12)] });
    const result = await recoverArenaLiveProtection({ ownerUserId, sessionId: session.id, accountBindingHash, environment: "mainnet", adapters });
    expect(result).toMatchObject({ status: "verified", submittedLegs: ["SL"], duplicateSubmissions: 0 });
    expect(placeStop).toHaveBeenCalledWith(expect.objectContaining({ stopPrice: 99.5, closePosition: true, clientAlgoId: intent.sl.clientAlgoId }), expect.objectContaining({ protectionAuthorizationReference: intent.authorizationReference }));
    expect(placeTakeProfit).not.toHaveBeenCalled();
  });

  it("restores both missing legs with the exact persisted parameters", async () => {
    const { session, intent } = await createFixture();
    const { adapters, placeStop, placeTakeProfit } = makeAdapters({ intent });
    const result = await recoverArenaLiveProtection({ ownerUserId, sessionId: session.id, accountBindingHash, environment: "mainnet", adapters });
    expect(result).toMatchObject({ status: "verified", submittedLegs: ["SL", "TP"], duplicateSubmissions: 0 });
    expect(placeStop).toHaveBeenCalledTimes(1);
    expect(placeTakeProfit).toHaveBeenCalledTimes(1);
    expect(getArenaLiveSession(ownerUserId)?.protectionReferences).toMatchObject([{ orderIds: [901, 902], verified: true }]);
  });

  it("preserves closePosition semantics for a partially closed remainder", async () => {
    const { session, intent } = await createFixture();
    const { adapters, placeStop, placeTakeProfit } = makeAdapters({ intent, active: [order(intent, "SL", 11)], quantity: 1 });
    const result = await recoverArenaLiveProtection({ ownerUserId, sessionId: session.id, accountBindingHash, environment: "mainnet", adapters });
    expect(result.status).toBe("verified");
    const tpInput = placeTakeProfit.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(tpInput.closePosition).toBe(true);
    expect(tpInput).not.toHaveProperty("quantity");
    expect(placeStop).not.toHaveBeenCalled();
    expect(getArenaLiveSession(ownerUserId)?.trackedPositions[0]?.quantity).toBe(1);
  });

  it("reconciles a lost acknowledgement by clientAlgoId and never resubmits the uncertain leg", async () => {
    const { session, intent } = await createFixture();
    const { adapters, placeStop, getActive, setActive } = makeAdapters({ intent });
    placeStop.mockRejectedValueOnce(new Error("network timeout after server acceptance"));
    const first = await recoverArenaLiveProtection({ ownerUserId, sessionId: session.id, accountBindingHash, environment: "mainnet", adapters });
    expect(first.status).toBe("unresolved");
    expect(getArenaLiveSession(ownerUserId)?.protectionIntents?.[0]?.sl.status).toBe("UNCERTAIN");
    const recoveredSl = order(intent, "SL", 903);
    const openOrders = adapters.getOpenOrders as ReturnType<typeof vi.fn>;
    let openReadCount = 0;
    openOrders.mockImplementation(async () => {
      openReadCount += 1;
      return readOnly(openReadCount >= 2 ? [...getActive(), recoveredSl] : getActive());
    });
    const queryAlgo = adapters.getAlgoOrder as ReturnType<typeof vi.fn>;
    queryAlgo.mockImplementation(async (_symbol: string, clientAlgoId: string) => clientAlgoId === intent.sl.clientAlgoId
      ? readOnly(recoveredSl)
      : readOnly(order(intent, "TP", 902)));
    const second = await recoverArenaLiveProtection({ ownerUserId, sessionId: session.id, accountBindingHash, environment: "mainnet", adapters });
    expect(second.status).toBe("verified");
    expect(placeStop).toHaveBeenCalledTimes(1);
  });

  it("keeps a crash-interrupted SUBMITTING leg uncertain after restart and never resends it", async () => {
    const { session, intent } = await createFixture();
    updateArenaLiveProtectionLeg({ ownerUserId, sessionId: session.id, actionId, revision: intent.revision, leg: "SL", status: "SUBMITTING" });
    setArenaLiveRuntimeIdForTests("replacement-runtime-during-protection-submit");
    const { adapters, placeStop, placeTakeProfit } = makeAdapters({ intent, query: { SL: null } });

    const result = await recoverArenaLiveProtection({ ownerUserId, sessionId: session.id, accountBindingHash, environment: "mainnet", adapters });

    expect(result.status).toBe("unresolved");
    expect(placeStop).not.toHaveBeenCalled();
    expect(placeTakeProfit).toHaveBeenCalledTimes(1);
    expect(getArenaLiveSession(ownerUserId)?.protectionIntents?.[0]?.sl.status).toBe("UNCERTAIN");
    expect(getArenaLiveSession(ownerUserId)?.authorizationScope).toBe("close_only");
  });

  it("does not recreate a triggered leg or submit the sibling after its trigger was crossed", async () => {
    const { session, intent } = await createFixture();
    const { adapters, placeStop, placeTakeProfit } = makeAdapters({ intent, markPrice: 99 });
    const result = await recoverArenaLiveProtection({ ownerUserId, sessionId: session.id, accountBindingHash, environment: "mainnet", adapters });
    expect(result.status).toBe("unresolved");
    expect(placeStop).not.toHaveBeenCalled();
    expect(placeTakeProfit).not.toHaveBeenCalled();
    expect(getArenaLiveSession(ownerUserId)?.authorizationScope).toBe("close_only");
  });

  it("reconciles an exchange-triggered order and does not blindly retry it", async () => {
    const { session, intent } = await createFixture();
    const triggeredSl = order(intent, "SL", 71, "TRIGGERED");
    const { adapters, placeStop, placeTakeProfit } = makeAdapters({ intent, query: { SL: triggeredSl } });
    updateArenaLiveProtectionLeg({ ownerUserId, sessionId: session.id, actionId, revision: intent.revision, leg: "SL", status: "UNCERTAIN" });
    const result = await recoverArenaLiveProtection({ ownerUserId, sessionId: session.id, accountBindingHash, environment: "mainnet", adapters });
    expect(result.status).toBe("unresolved");
    expect(placeStop).not.toHaveBeenCalled();
    expect(placeTakeProfit).not.toHaveBeenCalled();
    expect(getArenaLiveSession(ownerUserId)?.protectionIntents?.[0]?.sl.status).toBe("TRIGGERED");
  });

  it("leaves expired or canceled protection terminal instead of recreating the same leg", async () => {
    const { session, intent } = await createFixture();
    updateArenaLiveProtectionLeg({ ownerUserId, sessionId: session.id, actionId, revision: intent.revision, leg: "SL", status: "UNCERTAIN" });
    const expiredSl = order(intent, "SL", 77, "EXPIRED");
    const { adapters, placeStop, placeTakeProfit } = makeAdapters({ intent, query: { SL: expiredSl } });
    const result = await recoverArenaLiveProtection({ ownerUserId, sessionId: session.id, accountBindingHash, environment: "mainnet", adapters });
    expect(result.status).toBe("unresolved");
    expect(placeStop).not.toHaveBeenCalled();
    expect(getArenaLiveSession(ownerUserId)?.protectionIntents?.[0]?.sl.status).toBe("CANCELED");
    expect(placeTakeProfit).toHaveBeenCalledTimes(1);
  });

  it("rejects wrong or increased position ownership without placing protection", async () => {
    const { session, intent } = await createFixture();
    const { adapters, placeStop, placeTakeProfit } = makeAdapters({ intent, quantity: 3 });
    const result = await recoverArenaLiveProtection({ ownerUserId, sessionId: session.id, accountBindingHash, environment: "mainnet", adapters });
    expect(result.status).toBe("unresolved");
    expect(placeStop).not.toHaveBeenCalled();
    expect(placeTakeProfit).not.toHaveBeenCalled();
    const wrongPosition = makeAdapters({ intent, positionSide: "LONG" });
    const mismatched = await recoverArenaLiveProtection({ ownerUserId, sessionId: session.id, accountBindingHash, environment: "mainnet", adapters: wrongPosition.adapters });
    expect(mismatched.status).toBe("unresolved");
    expect(wrongPosition.placeStop).not.toHaveBeenCalled();
    expect(wrongPosition.placeTakeProfit).not.toHaveBeenCalled();
  });

  it("hydrates legacy stored sessions without the optional protection intent field", async () => {
    const legacy = startArenaLiveSession({ ownerUserId: "legacy-hydration-owner", authorizedBy: "legacy", accountBindingHash: "legacy-binding" });
    const directory = path.join(root, "scalp-arena", "live-sessions");
    const file = path.join(directory, fs.readdirSync(directory).find((item) => item.endsWith(".json"))!);
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as { sessions: Array<Record<string, unknown>> };
    const stored = record.sessions.find((item) => item.id === legacy.id)!;
    delete stored.protectionIntents;
    fs.writeFileSync(file, JSON.stringify(record), "utf8");
    expect(getArenaLiveSession("legacy-hydration-owner")).toMatchObject({ id: legacy.id, status: "active" });
    expect(getArenaLiveSession("legacy-hydration-owner")?.protectionIntents).toBeUndefined();
  });

  it("blocks a superseded authorization snapshot, wrong account, and legacy record without intent", async () => {
    const { session, intent } = await createFixture();
    setArenaLiveRuntimeIdForTests("protection-recovery-reauthorization-runtime");
    getArenaLiveSession(ownerUserId);
    finishArenaLiveProtectionRecovery({ ownerUserId, sessionId: session.id, actionId, revision: intent.revision, status: "VERIFIED", message: "fixture", orderIds: [11, 12] });
    const { reauthorizeArenaLiveSession } = await import("../src/lib/rextora/scalpArena/liveSessionStore");
    reauthorizeArenaLiveSession({ ownerUserId, sessionId: session.id, authorizedBy: "new-operator", accountBindingHash, approvedRiskConfiguration: { riskSettingsConfirmed: true, maxPositionNotionalUsdt: 100, takeProfitPct: 2, stopLossPct: 0.5 } });
    const supersededAdapters = makeAdapters({ intent });
    const superseded = await recoverArenaLiveProtection({ ownerUserId, sessionId: session.id, accountBindingHash, environment: "mainnet", adapters: supersededAdapters.adapters });
    expect(superseded.status).toBe("unresolved");
    expect(supersededAdapters.placeStop).not.toHaveBeenCalled();
    const wrongAccount = await recoverArenaLiveProtection({ ownerUserId, sessionId: session.id, accountBindingHash: "wrong-account", environment: "mainnet", adapters: supersededAdapters.adapters });
    expect(wrongAccount.status).toBe("unresolved");

    const legacy = startArenaLiveSession({ ownerUserId: "legacy-owner", authorizedBy: "legacy", accountBindingHash: "legacy-account" });
    const noIntent = await recoverArenaLiveProtection({ ownerUserId: "legacy-owner", sessionId: legacy.id, accountBindingHash: "legacy-account", environment: "mainnet", adapters: supersededAdapters.adapters });
    expect(noIntent).toMatchObject({ status: "not_applicable" });
    expect(supersededAdapters.placeTakeProfit).not.toHaveBeenCalled();
  });

  it("marks a fully closed owned position without creating protection or discarding references", async () => {
    const { session, intent } = await createFixture();
    const { adapters, placeStop, placeTakeProfit } = makeAdapters({ intent, quantity: 0 });
    const result = await recoverArenaLiveProtection({ ownerUserId, sessionId: session.id, accountBindingHash, environment: "mainnet", adapters });
    expect(result.status).toBe("position_closed");
    expect(placeStop).not.toHaveBeenCalled();
    expect(placeTakeProfit).not.toHaveBeenCalled();
    expect(getArenaLiveSession(ownerUserId)?.protectionIntents?.[0]?.recoveryStatus).toBe("POSITION_CLOSED");
    expect(getArenaLiveSession(ownerUserId)?.confirmedExecutionReferences[0]?.clientOrderId).toBe(entryClientOrderId);
  });

  it("keeps concurrent recovery claims serialized during submission", async () => {
    const { session, intent } = await createFixture();
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => { release = resolve; });
    const firstAdapters = makeAdapters({ intent });
    firstAdapters.placeStop.mockImplementation(async (params) => {
      await barrier;
      const placed = order(intent, "SL", 901);
      placed.clientAlgoId = params.clientAlgoId ?? placed.clientAlgoId;
      firstAdapters.setActive([...firstAdapters.getActive(), placed]);
      return placed;
    });
    const first = recoverArenaLiveProtection({ ownerUserId, sessionId: session.id, accountBindingHash, environment: "mainnet", adapters: firstAdapters.adapters });
    while (firstAdapters.placeStop.mock.calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    const second = await recoverArenaLiveProtection({ ownerUserId, sessionId: session.id, accountBindingHash, environment: "mainnet", adapters: makeAdapters({ intent }).adapters });
    expect(second.status).toBe("busy");
    release();
    expect((await first).status).toBe("verified");
    expect(firstAdapters.placeStop).toHaveBeenCalledTimes(1);
  });
});
