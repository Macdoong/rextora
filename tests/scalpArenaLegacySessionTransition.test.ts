import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/rextora/scalp-arena/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { buildScenarioMarkets, buildVirtualMarkets } from "../src/lib/rextora/scalpArena/virtualMarket";
import { createArenaSession, enterArena, tickArena } from "../src/lib/rextora/scalpArena/sessionEngine";
import type { ArenaPendingPaperOrder } from "../src/lib/rextora/scalpArena/types";
import { archiveArenaSession, listRunningArenaSessions, readArenaHistory, readArenaSession, writeArenaSession } from "../src/lib/rextora/scalpArena/store";
import { newPracticeContext } from "../src/lib/rextora/scalpArena/practice";
import * as marketHub from "../src/lib/rextora/scalpArena/marketHub";
import * as binanceReadOnly from "../src/lib/rextora/binance/binanceReadOnlyService";

describe("legacy Arena session transition to Binance Paper", () => {
  let root: string;
  let previousDataRoot: string | undefined;
  let previousSupervisor: string | undefined;
  let ownerUserId: string;
  let token: string;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-arena-legacy-transition-"));
    previousDataRoot = process.env.REXTORA_DATA_DIR;
    previousSupervisor = process.env.REXTORA_ARENA_SUPERVISOR;
    process.env.REXTORA_DATA_DIR = root;
    process.env.REXTORA_ARENA_SUPERVISOR = "0";
    invalidateJsonStoreCache();
    const user = await createUser({
      username: `arena_transition_${process.pid}_${Date.now()}`,
      displayName: "Arena transition fixture",
      role: "operator",
      password: "arena-transition-fixture-password-9f3a",
    });
    ownerUserId = user.userId;
    token = createSession(ownerUserId).token;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataRoot;
    if (previousSupervisor === undefined) delete process.env.REXTORA_ARENA_SUPERVISOR;
    else process.env.REXTORA_ARENA_SUPERVISOR = previousSupervisor;
    invalidateJsonStoreCache();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function request(mode: "virtual" | "live_paper", body: Record<string, unknown>) {
    return new Request("http://localhost/api/rextora/scalp-arena", {
      method: "POST",
      headers: {
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
        "content-type": "application/json",
      },
      body: JSON.stringify({ mode, ...body }),
    });
  }

  function seedOwnerLikeTransitionState() {
    const now = Date.now();
    const legacy = createArenaSession({
      ownerUserId,
      mode: "virtual",
      now: now - 60_000,
      symbols: ["BTCUSDT"],
      practice: newPracticeContext("virtual", "free_manual", "mixed"),
    });
    legacy.closed.push({
      id: "legacy-closed-trade",
      symbol: "BTCUSDT",
      side: "long",
      entryPrice: 100,
      exitPrice: 101,
      margin: 100,
      leverage: 2,
      entryFee: 0.08,
      exitFee: 0.08,
      grossPnl: 0.4,
      funding: 0,
      netPnl: 0.24,
      openedAt: now - 50_000,
      closedAt: now - 40_000,
      reason: "manual",
      entryReasons: ["legacy synthetic fixture"],
      fillNote: "isolated legacy record",
      experimental: true,
      notional: 200,
      practice: { ...legacy.practice! },
    });
    legacy.cash += 0.24;

    const endedPaper = createArenaSession({
      ownerUserId,
      mode: "live_paper",
      now: now - 30_000,
      symbols: ["BTCUSDT"],
      practice: newPracticeContext("live_paper"),
    });
    endedPaper.status = "ended";
    endedPaper.endedAt = now - 10_000;
    writeArenaSession(legacy);
    writeArenaSession(endedPaper);
    return { legacy, endedPaper };
  }

  function mockBinancePaperFeed() {
    return vi.spyOn(marketHub, "readArenaLiveMarkets").mockImplementation(async (symbols) => {
      const now = Date.now();
      const base = buildVirtualMarkets(symbols, now, 91);
      return {
        markets: base.map((market) => ({ ...market, source: "binance-public" as const, receivedAt: now })),
        error: null,
        durationMs: 1,
        weightNote: "isolated route fixture",
        listed: true,
        oldestEventAgeMs: 0,
      };
    });
  }

  it("reproduces and repairs the owner-visible transition with an isolated legacy-state copy", async () => {
    const { legacy, endedPaper } = seedOwnerLikeTransitionState();
    const previousLegacyClosed = structuredClone(legacy.closed);
    const previousPaperId = endedPaper.id;
    const feed = mockBinancePaperFeed();

    const [response, concurrentResponse] = await Promise.all([
      POST(request("live_paper", { action: "start" })),
      POST(request("live_paper", { action: "start" })),
    ]);
    const json = await response.json() as {
      data?: { view?: { session?: { id?: string; status?: string; mode?: string; markets?: Record<string, { source?: string }> } } };
      error?: string;
    };
    const concurrentJson = await concurrentResponse.json() as typeof json;

    expect(response.status).toBe(200);
    expect(json.data?.view?.session).toMatchObject({ mode: "live_paper", status: "running" });
    expect(json.data?.view?.session?.id).not.toBe(previousPaperId);
    expect(concurrentResponse.status).toBe(200);
    expect(concurrentJson.data?.view?.session?.id).toBe(json.data?.view?.session?.id);
    expect(Object.values(json.data?.view?.session?.markets ?? {}).every((market) => market.source === "binance-public")).toBe(true);
    expect(feed).toHaveBeenCalledTimes(1);

    const endedLegacy = readArenaSession(ownerUserId, "virtual")!;
    expect(endedLegacy).toMatchObject({ id: legacy.id, ownerUserId, mode: "virtual", status: "ended", positions: [] });
    expect(endedLegacy.closed).toEqual(previousLegacyClosed);
    expect(readArenaHistory(ownerUserId, "virtual").filter((item) => item.id === legacy.id)).toHaveLength(1);
    expect(readArenaHistory(ownerUserId, "live_paper").filter((item) => item.id === previousPaperId)).toHaveLength(1);
    expect(listRunningArenaSessions().map((item) => [item.mode, item.id])).toEqual([["live_paper", json.data!.view!.session!.id]]);

    const replay = await POST(request("live_paper", { action: "start" }));
    const replayJson = await replay.json() as typeof json;
    expect(replay.status).toBe(200);
    expect(replayJson.data?.view?.session?.id).toBe(json.data?.view?.session?.id);
    expect(readArenaHistory(ownerUserId, "virtual").filter((item) => item.id === legacy.id)).toHaveLength(1);
  });

  it("persists a verified BNB-aware fee assumption only on a newly created Paper session", async () => {
    mockBinancePaperFeed();
    const observedAt = Date.now();
    vi.spyOn(binanceReadOnly, "getFuturesCommissionRateReadOnly").mockResolvedValue({
      ok: true, configured: true, serviceState: "read-only", source: "Binance read-only", message: "fixture",
      observedAt, data: { symbol: "BTCUSDT", makerCommissionRate: "0.0002", takerCommissionRate: "0.0004" },
    });
    vi.spyOn(binanceReadOnly, "getFuturesFeeBurnStatusReadOnly").mockResolvedValue({
      ok: true, configured: true, serviceState: "read-only", source: "Binance read-only", message: "fixture",
      observedAt, data: { feeBurn: true },
    });
    vi.spyOn(binanceReadOnly, "getFuturesAccountBalanceReadOnly").mockResolvedValue({
      ok: true, configured: true, serviceState: "read-only", source: "Binance read-only", message: "fixture",
      observedAt, data: [{ asset: "BNB", balance: "0.5", availableBalance: "0.4", crossWalletBalance: "0.5", accountAlias: "USDⓈ-M" }],
    });
    vi.spyOn(binanceReadOnly, "getSpotTickerPriceReadOnly").mockResolvedValue({
      ok: true, configured: true, serviceState: "read-only", source: "Binance public market data", message: "fixture",
      observedAt, data: { symbol: "BNBUSDT", price: 600 },
    });

    const response = await POST(request("live_paper", { action: "start" }));
    expect(response.status).toBe(200);
    const session = readArenaSession(ownerUserId, "live_paper")!;
    expect(session.fee).toMatchObject({
      source: "exchange-current-assumption",
      rate: 0.0004,
      bnbDiscount: { status: "eligible", discountRate: 0.1, initialBalance: 0.4, remainingBalance: 0.4, bnbUsdtPrice: 600 },
    });
    expect(session.fee.label).toContain("Paper 시뮬레이션");
  });

  it("does not discard or cross-price open legacy positions; closes them on their original source", async () => {
    const { legacy, endedPaper } = seedOwnerLikeTransitionState();
    const now = Date.now();
    const scenario = legacy.practice!.syntheticScenario!;
    tickArena(legacy, now, buildScenarioMarkets(legacy.symbols, now, legacy.virtualSeed, scenario, legacy.startedAt, legacy.syntheticMarketVersion), null);
    expect(enterArena(legacy, { side: "short", actionId: "legacy-short-entry", now }).ok).toBe(true);
    writeArenaSession(legacy);
    const originalLegacy = structuredClone(legacy);
    const feed = mockBinancePaperFeed();

    const blocked = await POST(request("live_paper", { action: "start" }));
    const blockedJson = await blocked.json() as { data?: { code?: string; legacyMode?: string; openPositionCount?: number; message?: string } };
    expect(blocked.status).toBe(409);
    expect(blockedJson.data).toMatchObject({
      code: "arena_legacy_session_requires_resolution",
      legacyMode: "virtual",
      openPositionCount: 1,
    });
    expect(readArenaSession(ownerUserId, "virtual")).toEqual(originalLegacy);
    expect(readArenaSession(ownerUserId, "live_paper")?.id).toBe(endedPaper.id);
    expect(feed).not.toHaveBeenCalled();

    // sessionEndGuard blocks ending while an open position exists.
    const blockedEnd = await POST(request("virtual", { action: "end", sessionId: legacy.id }));
    const blockedEndJson = await blockedEnd.json() as { data?: { view?: { session?: { status?: string; mode?: string; positions?: unknown[] } } } };
    expect(blockedEnd.status).toBe(200);
    expect(blockedEndJson.data?.view?.session).toMatchObject({ mode: "virtual", status: "running" });
    expect(blockedEndJson.data?.view?.session?.positions).toHaveLength(1);
    expect(feed).not.toHaveBeenCalled();

    // Close the open position on its original virtual source first, then end the session.
    const closed = await POST(request("virtual", { action: "close", all: true, actionId: "close-legacy-virtual" }));
    const closedJson = await closed.json() as { data?: { view?: { session?: { positions?: unknown[]; closed?: Array<{ reason?: string; practice?: { marketSource?: string } }> } } } };
    expect(closed.status).toBe(200);
    expect(closedJson.data?.view?.session?.positions).toHaveLength(0);
    expect(closedJson.data?.view?.session?.closed).toHaveLength(2);
    expect(closedJson.data?.view?.session?.closed?.[1]).toMatchObject({ reason: "close_all", practice: { marketSource: "virtual" } });
    expect(feed).not.toHaveBeenCalled();

    const ended = await POST(request("virtual", { action: "end", sessionId: legacy.id }));
    const endedJson = await ended.json() as { data?: { view?: { session?: { status?: string; mode?: string; positions?: unknown[]; closed?: Array<{ reason?: string; practice?: { marketSource?: string } }> } } } };
    expect(ended.status).toBe(200);
    expect(endedJson.data?.view?.session).toMatchObject({ mode: "virtual", status: "ended", positions: [] });
    expect(endedJson.data?.view?.session?.closed).toHaveLength(2);
    expect(endedJson.data?.view?.session?.closed?.[1]).toMatchObject({ reason: "close_all", practice: { marketSource: "virtual" } });
    expect(feed).not.toHaveBeenCalled();

    const paper = await POST(request("live_paper", { action: "start" }));
    const paperJson = await paper.json() as { data?: { view?: { session?: { mode?: string; status?: string; markets?: Record<string, { source?: string }> } } } };
    expect(paper.status).toBe(200);
    expect(paperJson.data?.view?.session).toMatchObject({ mode: "live_paper", status: "running" });
    expect(Object.values(paperJson.data?.view?.session?.markets ?? {}).every((market) => market.source === "binance-public")).toBe(true);
    expect(feed).toHaveBeenCalledTimes(1);
    expect(readArenaHistory(ownerUserId, "virtual").find((item) => item.id === legacy.id)?.closed).toHaveLength(2);
  });

  it("ignores ended zero-position sessions from the other source", async () => {
    const { legacy } = seedOwnerLikeTransitionState();
    legacy.status = "ended";
    legacy.endedAt = Date.now() - 1_000;
    writeArenaSession(legacy);
    mockBinancePaperFeed();

    const response = await POST(request("live_paper", { action: "start" }));
    const json = await response.json() as { data?: { view?: { session?: { mode?: string; status?: string } } } };
    expect(response.status).toBe(200);
    expect(json.data?.view?.session).toMatchObject({ mode: "live_paper", status: "running" });
    expect(readArenaSession(ownerUserId, "virtual")?.status).toBe("ended");
  });

  it("does not trim earlier financial session records during transition archival", () => {
    const { legacy } = seedOwnerLikeTransitionState();
    const file = path.join(root, "scalp-arena", ownerUserId, "virtual-history.json");
    const prior = Array.from({ length: 35 }, (_, index) => ({
      ...structuredClone(legacy),
      id: `historical-${index}`,
      status: "ended" as const,
      positions: [],
      closed: [],
      startedAt: Date.now() - (index + 1) * 10_000,
    }));
    fs.writeFileSync(file, JSON.stringify(prior));
    legacy.status = "ended";
    legacy.endedAt = Date.now();
    archiveArenaSession(legacy);
    expect(readArenaHistory(ownerUserId, "virtual")).toHaveLength(36);
    expect(readArenaHistory(ownerUserId, "virtual").map((item) => item.id)).toContain("historical-34");
  });

  it("cancels only an authenticated owner’s persisted Paper pending request through the Arena API", async () => {
    const session = createArenaSession({ ownerUserId, mode: "live_paper", now: Date.now(), symbols: ["BTCUSDT"] });
    const pending: ArenaPendingPaperOrder = {
      id: "paper-pending-api-1", actionId: "paper-entry-original", action: "entry", symbol: "BTCUSDT", orderSide: "buy",
      requestedAt: Date.now(), modeledExecutionAt: Date.now() + 500, modeledLatencyMs: 500, requestMidpoint: 50_000,
      requestedQuantity: 0.01, maxMarketAgeMs: 2_000, positionId: null, positionSide: "long", closeReason: null,
      fillNote: "수동 진입", entrySettings: null,
    };
    session.pendingPaperOrders = [pending];
    session.paperOrders = [{
      id: pending.id, action: "entry", symbol: pending.symbol, side: "BUY", status: "PENDING",
      transitions: [{ status: "REQUESTED", at: pending.requestedAt }, { status: "PENDING", at: pending.requestedAt }],
      requestedAt: pending.requestedAt, executedAt: null, modeledLatencyMs: pending.modeledLatencyMs,
      latencyAssumption: "observed-book-at-modeled-execution-time", requestedQuantity: pending.requestedQuantity,
      executedQuantity: 0, remainingQuantity: pending.requestedQuantity, fills: [], averagePrice: null,
      referenceBid: 49_999, referenceAsk: 50_001, referenceMidpoint: 50_000, spreadCost: null, depthSlippage: null,
      latencyPriceMovementCost: null, marketSnapshotAt: pending.requestedAt, availableLiquidity: 0, reason: null,
    }];
    session.actionIds.push(pending.actionId);
    session.actionResults[pending.actionId] = { ok: true, pending: true, message: "pending" };
    writeArenaSession(session);

    const response = await POST(request("live_paper", { action: "cancel-paper-order", actionId: "cancel-paper-1", orderId: pending.id, sessionId: session.id }));
    const json = await response.json() as { data?: { result?: { ok?: boolean; message?: string }; view?: { session?: { pendingPaperOrders?: unknown[]; paperOrders?: Array<{ status?: string }> } } } };
    expect(response.status).toBe(200);
    expect(json.data?.result?.ok).toBe(true);
    expect(json.data?.result?.message).toContain("실제 거래소 주문은 제출되지 않았습니다");
    expect(json.data?.view?.session?.pendingPaperOrders).toEqual([]);
    expect(json.data?.view?.session?.paperOrders?.[0]?.status).toBe("CANCELED");
  });
});
