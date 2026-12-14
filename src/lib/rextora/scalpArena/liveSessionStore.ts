import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { recoverAtomicJsonFile, writeAtomicJsonFile } from "../storage/atomicJsonWrite";
import { withCrossProcessWriteLock } from "../storage/crossProcessWriteLock";
import { rextoraDataRoot } from "../storage/runtimePaths";
import { publicArenaLiveAccounting, type ArenaLiveAccountingSnapshot } from "./liveAccounting";

export type ArenaLiveAuthorizationScope = "new_exposure_and_close" | "close_only";
export type ArenaLiveRecoveryStatus = "ready" | "recovery_required" | "uncertain" | "verified";

export type ArenaLiveTrackedPosition = {
  symbol: string;
  positionSide: "LONG" | "SHORT" | "BOTH";
  quantity: number;
  entryPrice: number | null;
  lastConfirmedAt: string;
  protection: "verified" | "unverified";
};

export type ArenaLiveExecutionReference = {
  actionId: string;
  action: "long" | "short" | "close";
  symbol: string;
  direction?: "LONG" | "SHORT";
  positionSide?: string | null;
  clientOrderId: string | null;
  exchangeOrderId: number | null;
  status: string;
  executedQuantity: number | null;
  averagePrice: number | null;
  remainingQuantity: number | null;
  confirmedAt: string;
};

export type ArenaLivePendingOrderReference = {
  actionId: string;
  action: "long" | "short" | "close";
  symbol: string;
  clientOrderId: string;
  positionSide: "LONG" | "SHORT" | null;
  requestedAt: string;
};

export type ArenaProtectionLegStatus = "AUTHORIZED" | "SUBMITTING" | "UNCERTAIN" | "CONFIRMED" | "TRIGGERED" | "CANCELED" | "REJECTED" | "RECOVERING";
export type ArenaProtectionLeg = {
  leg: "TP" | "SL";
  orderType: "TAKE_PROFIT_MARKET" | "STOP_MARKET";
  side: "BUY" | "SELL";
  triggerPrice: number;
  triggerPriceType: "MARK_PRICE";
  positionSide: "LONG" | "SHORT" | "BOTH";
  closePosition: true;
  quantity: null;
  pricePrecision: number;
  clientAlgoId: string;
  exchangeAlgoId: number | null;
  status: ArenaProtectionLegStatus;
  previousStatus?: ArenaProtectionLegStatus;
  submissionStartedAt: string | null;
  exchangeConfirmedAt: string | null;
  updatedAt: string;
  message: string | null;
};

/** Optional and additive so historical session records continue to hydrate unchanged. */
export type ArenaLiveProtectionIntent = {
  sessionId: string;
  ownerUserId: string;
  accountOwnership: ArenaLiveSession["accountOwnership"];
  symbol: string;
  direction: "LONG" | "SHORT";
  positionSide: "LONG" | "SHORT" | "BOTH";
  positionOwnershipReference: { entryActionId: string; entryClientOrderId: string };
  authorizationReference: string;
  authorizedRiskConfiguration: Record<string, number | boolean | string>;
  approvedProtectionParameters: {
    source: "percentage" | "atr";
    takeProfitPct: number;
    stopLossPct: number;
    useAtrBasedTpSl: boolean;
    atrTpMultiplier: number;
    atrSlMultiplier: number;
    atr: number | null;
    entryPrice: number;
  };
  triggerPriceType: "MARK_PRICE";
  quantitySemantics: "CLOSE_POSITION";
  authorizedPositionQuantity: number;
  revision: number;
  recoveryStatus: "PENDING" | "RECOVERING" | "VERIFIED" | "UNRESOLVED" | "POSITION_CLOSED";
  recoveryClaimRuntimeId?: string | null;
  recoveryClaimedAt?: string | null;
  recoveryMessage: string | null;
  tp: ArenaProtectionLeg;
  sl: ArenaProtectionLeg;
  authorizedAt: string;
  updatedAt: string;
};

export type ArenaLiveSession = {
  id: string;
  ownerUserId: string;
  authorizedBy: string;
  startedAt: string;
  endedAt: string | null;
  status: "active" | "ended" | "recovery_required";
  explicitConfirmation: true;
  authorizationScope: ArenaLiveAuthorizationScope;
  accountOwnership: {
    exchange: "BINANCE_USDM";
    environment: "mainnet" | "testnet";
    credentialBindingHash: string | null;
  };
  approvedRiskConfiguration: Record<string, number | boolean | string>;
  trackedPositions: ArenaLiveTrackedPosition[];
  pendingOrderIdentifiers: ArenaLivePendingOrderReference[];
  confirmedExecutionReferences: ArenaLiveExecutionReference[];
  protectionReferences: Array<{ symbol: string; positionSide: string; orderIds: number[]; verified: boolean; updatedAt: string }>;
  /** Additive, optional durable TP/SL authorization intent and independent leg states. */
  protectionIntents?: ArenaLiveProtectionIntent[];
  accountingReferences: Array<{ clientOrderId: string; exchangeOrderId: number | null; status: string; updatedAt: string }>;
  /** Additive, optional for backward-compatible hydration of existing session records. */
  accounting?: ArenaLiveAccountingSnapshot;
  recoveryStatus: ArenaLiveRecoveryStatus;
  recoveryMessage: string | null;
  executionState: "idle" | "pending_or_uncertain";
  lastExecutionMessage: string | null;
  lastReconciledAt: string | null;
  createdAt: string;
  updatedAt: string;
  runtimeId: string;
};

type ArenaLiveActionReceipt = {
  sessionId: string;
  actionId: string;
  state: "pending" | "completed" | "uncertain";
  createdAt: string;
  updatedAt: string;
  /** Runtime that claimed the action; absent on historical records. */
  runtimeId?: string;
  result?: unknown;
};

type ArenaLiveOwnerStoreV1 = {
  schemaVersion: 1;
  ownerUserId: string;
  sessions: ArenaLiveSession[];
  actions: ArenaLiveActionReceipt[];
};

const SESSION_DIRECTORY = "scalp-arena/live-sessions";
const MAX_ACTION_RECEIPTS = 2_000;
const MAX_EXECUTION_REFERENCES = 2_000;
let runtimeId = `${process.pid}-${crypto.randomUUID()}`;

export class ArenaLiveActionRecoveryRequiredError extends Error {
  constructor(message = "이 actionId는 이미 처리 중이거나 결과가 불확실합니다. 같은 요청을 다시 전송하지 않았습니다.") {
    super(message);
    this.name = "ArenaLiveActionRecoveryRequiredError";
  }
}

function ownerKey(ownerUserId: string): string {
  if (!ownerUserId || ownerUserId.length > 500) throw new Error("ARENA_LIVE_INVALID_OWNER");
  return crypto.createHash("sha256").update(ownerUserId).digest("hex");
}

function storeFile(ownerUserId: string): string {
  return path.join(rextoraDataRoot(), SESSION_DIRECTORY, `${ownerKey(ownerUserId)}.json`);
}

function emptyStore(ownerUserId: string): ArenaLiveOwnerStoreV1 {
  return { schemaVersion: 1, ownerUserId, sessions: [], actions: [] };
}

function readStore(ownerUserId: string): ArenaLiveOwnerStoreV1 {
  const file = storeFile(ownerUserId);
  recoverAtomicJsonFile(file);
  if (!fs.existsSync(file)) return emptyStore(ownerUserId);
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<ArenaLiveOwnerStoreV1>;
  if (parsed.schemaVersion !== 1 || parsed.ownerUserId !== ownerUserId || !Array.isArray(parsed.sessions) || !Array.isArray(parsed.actions)) {
    throw new Error("ARENA_LIVE_SESSION_STORE_INVALID");
  }
  return parsed as ArenaLiveOwnerStoreV1;
}

function writeStore(ownerUserId: string, store: ArenaLiveOwnerStoreV1): void {
  writeAtomicJsonFile(storeFile(ownerUserId), JSON.stringify(store, null, 2));
}

function transact<T>(ownerUserId: string, work: (store: ArenaLiveOwnerStoreV1) => T): T {
  const key = ownerKey(ownerUserId);
  const directory = path.dirname(storeFile(ownerUserId));
  return withCrossProcessWriteLock({
    root: directory,
    id: `owner-${key}`,
    errorPrefix: "ARENA_LIVE_SESSION_LOCK",
    work: () => {
      const store = readStore(ownerUserId);
      const result = work(store);
      writeStore(ownerUserId, store);
      return result;
    },
  });
}

function currentSession(store: ArenaLiveOwnerStoreV1): ArenaLiveSession | null {
  for (let index = store.sessions.length - 1; index >= 0; index -= 1) {
    const session = store.sessions[index];
    if (session && session.status !== "ended") return session;
  }
  return null;
}

function copySession(session: ArenaLiveSession | null): ArenaLiveSession | null {
  return session ? structuredClone(session) : null;
}

/** Keep the credential-derived account binding hash strictly server-side. */
export function publicArenaLiveSession(session: ArenaLiveSession | null) {
  if (!session) return null;
  return {
    id: session.id,
    authorizedBy: session.authorizedBy,
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    status: session.status,
    explicitConfirmation: session.explicitConfirmation,
    authorizationScope: session.authorizationScope,
    accounting: publicArenaLiveAccounting(session.accounting),
    recoveryStatus: session.recoveryStatus,
    recoveryMessage: session.recoveryMessage,
    executionState: session.executionState,
    lastExecutionMessage: session.lastExecutionMessage,
    lastReconciledAt: session.lastReconciledAt,
  };
}

function sanitizeActionResult(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeActionResult);
  if (!value || typeof value !== "object") return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    result[key] = key === "credentialBindingHash" ? null : sanitizeActionResult(item);
  }
  return result;
}

function requireCurrentSession(store: ArenaLiveOwnerStoreV1, sessionId: string): ArenaLiveSession {
  const session = currentSession(store);
  if (!session || session.id !== sessionId) throw new Error("ARENA_LIVE_SESSION_NOT_FOUND");
  return session;
}

function safeRiskConfiguration(value: Record<string, unknown> | undefined): Record<string, number | boolean | string> {
  if (!value) return {};
  const safe: Record<string, number | boolean | string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (/key|secret|token|credential|password/i.test(key)) continue;
    if (typeof item === "string" || typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item))) safe[key] = item;
  }
  return safe;
}

function executionReceipt(actionId: string, value: unknown): ArenaLiveExecutionReference | null {
  if (!value || typeof value !== "object") return null;
  const record = value as { execution?: Record<string, unknown>; action?: unknown; result?: unknown };
  const execution = record.execution;
  if (!execution || typeof execution !== "object" || typeof execution.symbol !== "string" || typeof execution.status !== "string") return null;
  const action = record.action === "close" || record.action === "long" || record.action === "short" ? record.action : "long";
  return {
    actionId,
    action,
    symbol: execution.symbol,
    direction: execution.direction === "LONG" || execution.direction === "SHORT" ? execution.direction : undefined,
    positionSide: typeof execution.positionSide === "string" ? execution.positionSide : null,
    clientOrderId: typeof execution.clientOrderId === "string" ? execution.clientOrderId : null,
    exchangeOrderId: typeof execution.orderId === "number" && Number.isFinite(execution.orderId) ? execution.orderId : null,
    status: execution.status,
    executedQuantity: typeof execution.executedQuantity === "number" ? execution.executedQuantity
      : typeof execution.quantity === "number" ? execution.quantity : null,
    averagePrice: typeof execution.averagePrice === "number" ? execution.averagePrice : null,
    remainingQuantity: typeof execution.remainingQuantity === "number" ? execution.remainingQuantity : null,
    confirmedAt: new Date().toISOString(),
  };
}

function isUnsafeResult(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const execution = (value as { execution?: { status?: unknown; protection?: unknown } }).execution;
  return execution?.status === "UNCERTAIN" || execution?.protection === "unverified";
}

function isOrderUncertain(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  return (value as { execution?: { status?: unknown } }).execution?.status === "UNCERTAIN";
}

function updatePositionFromExecution(session: ArenaLiveSession, receipt: ArenaLiveExecutionReference, value: unknown): void {
  const execution = (value as { execution?: Record<string, unknown> }).execution;
  if (!execution) return;
  if (receipt.action === "close") {
    const side = receipt.direction ?? (typeof execution.positionSide === "string" ? execution.positionSide : undefined);
    const remaining = receipt.remainingQuantity;
    const index = session.trackedPositions.findIndex((position) => position.symbol === receipt.symbol
      && (!side || position.positionSide === side || (execution.positionSide === "BOTH" && position.positionSide === receipt.direction)));
    if (index >= 0) {
      if (remaining === 0) {
        const closedPosition = session.trackedPositions[index]!;
        session.trackedPositions.splice(index, 1);
        for (const intent of session.protectionIntents ?? []) {
          if (intent.symbol === receipt.symbol && intent.direction === closedPosition.positionSide && intent.recoveryStatus !== "POSITION_CLOSED") {
            intent.recoveryStatus = "POSITION_CLOSED";
            intent.recoveryMessage = "확정된 Arena 종료 체결 후 포지션이 닫혔습니다. 보호 주문 정리 결과는 종료 실행 로그로 확인합니다.";
            intent.recoveryClaimRuntimeId = null;
            intent.recoveryClaimedAt = null;
            intent.updatedAt = receipt.confirmedAt;
          }
        }
      }
      else if (remaining != null) {
        session.trackedPositions[index] = { ...session.trackedPositions[index]!, quantity: remaining, lastConfirmedAt: receipt.confirmedAt };
      }
    }
  } else if (receipt.status === "FILLED" || receipt.status === "PARTIALLY_FILLED") {
    const side = receipt.action === "long" ? "LONG" : "SHORT";
    const quantity = receipt.executedQuantity;
    if (quantity != null && quantity > 0) {
      const existing = session.trackedPositions.find((position) => position.symbol === receipt.symbol && (position.positionSide === side || position.positionSide === "BOTH"));
      const protection = execution.protection === "verified" ? "verified" : "unverified";
      if (existing) {
        existing.quantity += quantity;
        existing.lastConfirmedAt = receipt.confirmedAt;
        existing.protection = protection;
      } else {
        session.trackedPositions.push({
          symbol: receipt.symbol,
          positionSide: side,
          quantity,
          entryPrice: receipt.averagePrice,
          lastConfirmedAt: receipt.confirmedAt,
          protection,
        });
      }
    }
    const orderIds = Array.isArray(execution.protectionOrderIds)
      ? execution.protectionOrderIds.filter((id): id is number => typeof id === "number" && Number.isFinite(id))
      : [];
    if (orderIds.length) session.protectionReferences.push({ symbol: receipt.symbol, positionSide: side, orderIds, verified: execution.protection === "verified", updatedAt: receipt.confirmedAt });
  }
  if (receipt.clientOrderId) {
    session.accountingReferences.push({ clientOrderId: receipt.clientOrderId, exchangeOrderId: receipt.exchangeOrderId, status: receipt.status, updatedAt: receipt.confirmedAt });
  }
}

function recoverForDifferentRuntime(session: ArenaLiveSession): void {
  if (session.runtimeId === runtimeId || session.status !== "active") return;
  session.status = "recovery_required";
  session.authorizationScope = "close_only";
  session.recoveryStatus = "recovery_required";
  session.recoveryMessage = "서버 실행 인스턴스가 변경되었습니다. Binance 포지션·주문·보호 상태를 대조하고 새 진입 승인을 다시 받아야 합니다.";
  session.executionState = session.pendingOrderIdentifiers.length ? "pending_or_uncertain" : session.executionState;
  session.updatedAt = new Date().toISOString();
  session.runtimeId = runtimeId;
}

export function getArenaLiveSession(ownerUserId: string): ArenaLiveSession | null {
  return transact(ownerUserId, (store) => {
    const session = currentSession(store);
    if (session) recoverForDifferentRuntime(session);
    return copySession(session);
  });
}

/** Read a session from this owner's durable history; ended sessions are never reactivated. */
export function getArenaLiveSessionById(ownerUserId: string, sessionId: string): ArenaLiveSession | null {
  if (!sessionId || sessionId.length > 200) return null;
  return transact(ownerUserId, (store) => {
    const session = store.sessions.find((item) => item.id === sessionId) ?? null;
    if (session) recoverForDifferentRuntime(session);
    return copySession(session);
  });
}

/** Return only this owner's durable Live session records, newest first. */
export function listArenaLiveSessions(ownerUserId: string): ArenaLiveSession[] {
  return transact(ownerUserId, (store) => {
    for (const session of store.sessions) recoverForDifferentRuntime(session);
    return store.sessions.slice().sort((left, right) => right.startedAt.localeCompare(left.startedAt)).map((session) => copySession(session)!);
  });
}

export function startArenaLiveSession(input: {
  ownerUserId: string;
  authorizedBy: string;
  environment?: "mainnet" | "testnet";
  accountBindingHash?: string | null;
  approvedRiskConfiguration?: Record<string, unknown>;
}): ArenaLiveSession {
  return transact(input.ownerUserId, (store) => {
    const existing = currentSession(store);
    if (existing) return copySession(existing)!;
    const now = new Date().toISOString();
    const session: ArenaLiveSession = {
      id: `arena-live-${crypto.randomUUID()}`,
      ownerUserId: input.ownerUserId,
      authorizedBy: input.authorizedBy,
      startedAt: now,
      endedAt: null,
      status: "active",
      explicitConfirmation: true,
      authorizationScope: "new_exposure_and_close",
      accountOwnership: { exchange: "BINANCE_USDM", environment: input.environment ?? "mainnet", credentialBindingHash: input.accountBindingHash ?? null },
      approvedRiskConfiguration: safeRiskConfiguration(input.approvedRiskConfiguration),
      trackedPositions: [],
      pendingOrderIdentifiers: [],
      confirmedExecutionReferences: [],
      protectionReferences: [],
      protectionIntents: [],
      accountingReferences: [],
      recoveryStatus: "ready",
      recoveryMessage: null,
      executionState: "idle",
      lastExecutionMessage: null,
      lastReconciledAt: null,
      createdAt: now,
      updatedAt: now,
      runtimeId,
    };
    store.sessions.push(session);
    return copySession(session)!;
  });
}

/** Persist the exact, already-authorized trigger intent before either Algo leg is submitted. */
export function persistArenaLiveProtectionIntent(input: {
  ownerUserId: string;
  sessionId: string;
  accountBindingHash: string;
  actionId: string;
  entryClientOrderId: string;
  symbol: string;
  direction: "LONG" | "SHORT";
  positionSide: "LONG" | "SHORT" | "BOTH";
  quantity: number;
  entryPrice: number;
  source: "percentage" | "atr";
  atr: number | null;
  takeProfitPrice: number;
  stopLossPrice: number;
  takeProfitPct: number;
  stopLossPct: number;
  useAtrBasedTpSl: boolean;
  atrTpMultiplier: number;
  atrSlMultiplier: number;
  pricePrecision: number;
  triggerPriceType: "MARK_PRICE";
  tpClientAlgoId: string;
  slClientAlgoId: string;
  tpSide: "BUY" | "SELL";
  slSide: "BUY" | "SELL";
}): ArenaLiveProtectionIntent {
  return transact(input.ownerUserId, (store) => {
    const session = store.sessions.find((item) => item.id === input.sessionId);
    if (!session || session.status !== "active" || !session.explicitConfirmation
      || session.authorizationScope !== "new_exposure_and_close") throw new Error("ARENA_PROTECTION_AUTHORIZATION_NOT_ACTIVE");
    if (!session.accountOwnership.credentialBindingHash
      || session.accountOwnership.credentialBindingHash !== input.accountBindingHash) throw new Error("ARENA_PROTECTION_ACCOUNT_BINDING_CHANGED");
    const receipt = store.actions.find((item) => item.sessionId === session.id && item.actionId === input.actionId);
    if (!receipt || receipt.state !== "pending") throw new Error("ARENA_PROTECTION_ENTRY_ACTION_NOT_PENDING");
    if (!/^[A-Z0-9]{5,24}$/.test(input.symbol) || !input.entryClientOrderId
      || !Number.isFinite(input.quantity) || input.quantity <= 0 || !Number.isFinite(input.entryPrice) || input.entryPrice <= 0
      || !Number.isFinite(input.takeProfitPrice) || input.takeProfitPrice <= 0
      || !Number.isFinite(input.stopLossPrice) || input.stopLossPrice <= 0
      || !Number.isInteger(input.pricePrecision) || input.pricePrecision < 0 || input.pricePrecision > 12) {
      throw new Error("ARENA_PROTECTION_INTENT_INVALID");
    }
    session.protectionIntents ??= [];
    const duplicate = session.protectionIntents.find((intent) => intent.positionOwnershipReference.entryActionId === input.actionId);
    if (duplicate) return structuredClone(duplicate);
    const prior = session.protectionIntents.filter((intent) => intent.symbol === input.symbol && intent.direction === input.direction);
    if (prior.some((intent) => intent.recoveryStatus !== "POSITION_CLOSED")) {
      throw new Error("ARENA_PROTECTION_PRIOR_INTENT_UNRESOLVED");
    }
    const revision = Math.max(0, ...prior.map((intent) => intent.revision)) + 1;
    const now = new Date().toISOString();
    const clientBase = `rxt${input.actionId.replace(/[^A-Za-z0-9_-]/g, "").slice(-27)}`;
    if (input.slClientAlgoId !== `${clientBase}sl` || input.tpClientAlgoId !== `${clientBase}tp`) {
      throw new Error("ARENA_PROTECTION_CLIENT_ID_MISMATCH");
    }
    const side = input.positionSide;
    const createLeg = (leg: "TP" | "SL", orderType: ArenaProtectionLeg["orderType"], triggerPrice: number, orderSide: "BUY" | "SELL", clientAlgoId: string): ArenaProtectionLeg => ({
      leg, orderType, side: orderSide, triggerPrice, triggerPriceType: input.triggerPriceType, positionSide: side,
      closePosition: true, quantity: null, pricePrecision: input.pricePrecision, clientAlgoId,
      exchangeAlgoId: null, status: "AUTHORIZED", submissionStartedAt: null, exchangeConfirmedAt: null,
      updatedAt: now, message: null,
    });
    const intent: ArenaLiveProtectionIntent = {
      sessionId: session.id,
      ownerUserId: input.ownerUserId,
      accountOwnership: structuredClone(session.accountOwnership),
      symbol: input.symbol,
      direction: input.direction,
      positionSide: input.positionSide,
      positionOwnershipReference: { entryActionId: input.actionId, entryClientOrderId: input.entryClientOrderId },
      authorizationReference: `arena-live:${session.id}:action:${input.actionId}:protection:${revision}`,
      authorizedRiskConfiguration: safeRiskConfiguration(session.approvedRiskConfiguration),
      approvedProtectionParameters: {
        source: input.source,
        takeProfitPct: input.takeProfitPct,
        stopLossPct: input.stopLossPct,
        useAtrBasedTpSl: input.useAtrBasedTpSl,
        atrTpMultiplier: input.atrTpMultiplier,
        atrSlMultiplier: input.atrSlMultiplier,
        atr: input.atr,
        entryPrice: input.entryPrice,
      },
      triggerPriceType: input.triggerPriceType,
      quantitySemantics: "CLOSE_POSITION",
      authorizedPositionQuantity: input.quantity,
      revision,
      recoveryStatus: "PENDING",
      recoveryClaimRuntimeId: null,
      recoveryClaimedAt: null,
      recoveryMessage: null,
      tp: createLeg("TP", "TAKE_PROFIT_MARKET", input.takeProfitPrice, input.tpSide, input.tpClientAlgoId),
      sl: createLeg("SL", "STOP_MARKET", input.stopLossPrice, input.slSide, input.slClientAlgoId),
      authorizedAt: now,
      updatedAt: now,
    };
    session.protectionIntents.push(intent);
    if (!session.pendingOrderIdentifiers.some((reference) => reference.clientOrderId === input.entryClientOrderId)) {
      session.pendingOrderIdentifiers.push({
        actionId: input.actionId,
        action: input.direction === "LONG" ? "long" : "short",
        symbol: input.symbol,
        clientOrderId: input.entryClientOrderId,
        positionSide: input.direction,
        requestedAt: now,
      });
    }
    session.updatedAt = now;
    return structuredClone(intent);
  });
}

/** Durable per-leg transition; callers write SUBMITTING before the exchange request. */
export function updateArenaLiveProtectionLeg(input: {
  ownerUserId: string;
  sessionId: string;
  actionId: string;
  revision: number;
  leg: "TP" | "SL";
  status: ArenaProtectionLegStatus;
  exchangeAlgoId?: number | null;
  exchangeConfirmedAt?: string | null;
  message?: string | null;
}): ArenaLiveProtectionIntent {
  return transact(input.ownerUserId, (store) => {
    const session = store.sessions.find((item) => item.id === input.sessionId);
    const intent = session?.protectionIntents?.find((item) => item.positionOwnershipReference.entryActionId === input.actionId && item.revision === input.revision);
    if (!session || session.status === "ended" || !intent || intent.ownerUserId !== input.ownerUserId) throw new Error("ARENA_PROTECTION_INTENT_NOT_FOUND");
    const target = intent[input.leg.toLowerCase() as "tp" | "sl"];
    if (input.exchangeAlgoId != null && (!Number.isSafeInteger(input.exchangeAlgoId) || input.exchangeAlgoId <= 0)) throw new Error("ARENA_PROTECTION_EXCHANGE_ID_INVALID");
    const now = new Date().toISOString();
    if (input.status === "SUBMITTING") target.submissionStartedAt = now;
    if (input.status === "CONFIRMED" && input.exchangeConfirmedAt !== undefined) target.exchangeConfirmedAt = input.exchangeConfirmedAt;
    if (input.exchangeAlgoId !== undefined) target.exchangeAlgoId = input.exchangeAlgoId;
    target.status = input.status;
    target.updatedAt = now;
    target.message = input.message ?? null;
    intent.updatedAt = now;
    if (input.status === "UNCERTAIN" || input.status === "REJECTED") {
      // A failed leg must not invalidate the owner-lock lease while the same
      // recovery pass is still reconciling its sibling leg. The finalizer will
      // mark the aggregate intent unresolved after both legs have been handled.
      const recoveryClaimHeld = intent.recoveryStatus === "RECOVERING" && intent.recoveryClaimRuntimeId === runtimeId;
      if (!recoveryClaimHeld) intent.recoveryStatus = "UNRESOLVED";
      intent.recoveryMessage = input.message ?? `보호 ${input.leg} 주문의 거래소 상태를 확인해야 합니다.`;
      session.status = "recovery_required";
      session.authorizationScope = "close_only";
      session.recoveryStatus = "uncertain";
      session.recoveryMessage = intent.recoveryMessage;
      session.executionState = "pending_or_uncertain";
    }
    session.updatedAt = now;
    return structuredClone(intent);
  });
}

/** Claim recovery under the owner-level process lock; another instance cannot submit the same leg. */
export function claimArenaLiveProtectionRecovery(input: { ownerUserId: string; sessionId: string; accountBindingHash: string }): ArenaLiveProtectionIntent | null {
  return transact(input.ownerUserId, (store) => {
    const session = store.sessions.find((item) => item.id === input.sessionId);
    const intent = session?.protectionIntents?.slice().reverse().find((item) => item.recoveryStatus !== "POSITION_CLOSED");
    if (!session || session.status === "ended" || !intent || intent.ownerUserId !== input.ownerUserId || intent.accountOwnership.credentialBindingHash !== input.accountBindingHash
      || session.accountOwnership.credentialBindingHash !== input.accountBindingHash || intent.accountOwnership.environment !== session.accountOwnership.environment) return null;
    if (intent.recoveryStatus === "RECOVERING" && intent.recoveryClaimedAt && Date.now() - Date.parse(intent.recoveryClaimedAt) < 120_000) return null;
    const entryAction = store.actions.find((receipt) => receipt.sessionId === session.id && receipt.actionId === intent.positionOwnershipReference.entryActionId);
    if (entryAction?.state === "pending" && entryAction.runtimeId === runtimeId) return null;
    const now = new Date().toISOString();
    for (const leg of [intent.tp, intent.sl]) {
      if (leg.status !== "TRIGGERED" && leg.status !== "CANCELED" && leg.status !== "REJECTED") {
        leg.previousStatus = leg.status;
        leg.status = "RECOVERING";
        leg.updatedAt = now;
      }
    }
    intent.recoveryStatus = "RECOVERING";
    intent.recoveryClaimRuntimeId = runtimeId;
    intent.recoveryClaimedAt = now;
    intent.recoveryMessage = "저장된 TP/SL 승인 의도와 거래소 보호 주문을 대조하고 있습니다.";
    intent.updatedAt = now;
    session.updatedAt = now;
    return structuredClone(intent);
  });
}

/** Renew a recovery lease immediately before exchange I/O so a slow request cannot be stolen by another host. */
export function renewArenaLiveProtectionRecoveryClaim(input: { ownerUserId: string; sessionId: string; actionId: string; revision: number }): boolean {
  return transact(input.ownerUserId, (store) => {
    const session = store.sessions.find((item) => item.id === input.sessionId);
    const intent = session?.protectionIntents?.find((item) => item.positionOwnershipReference.entryActionId === input.actionId && item.revision === input.revision);
    if (!session || !intent || intent.recoveryStatus !== "RECOVERING" || intent.recoveryClaimRuntimeId !== runtimeId) return false;
    const now = new Date().toISOString();
    intent.recoveryClaimedAt = now;
    intent.updatedAt = now;
    session.updatedAt = now;
    return true;
  });
}

export function finishArenaLiveProtectionRecovery(input: {
  ownerUserId: string;
  sessionId: string;
  actionId: string;
  revision: number;
  status: "VERIFIED" | "UNRESOLVED" | "POSITION_CLOSED";
  message: string;
  orderIds?: number[];
  positionQuantity?: number;
}): ArenaLiveProtectionIntent {
  return transact(input.ownerUserId, (store) => {
    const session = store.sessions.find((item) => item.id === input.sessionId);
    const intent = session?.protectionIntents?.find((item) => item.positionOwnershipReference.entryActionId === input.actionId && item.revision === input.revision);
    if (!session || !intent || intent.ownerUserId !== input.ownerUserId) throw new Error("ARENA_PROTECTION_INTENT_NOT_FOUND");
    if (intent.recoveryStatus === "RECOVERING" && intent.recoveryClaimRuntimeId !== runtimeId) throw new Error("ARENA_PROTECTION_RECOVERY_CLAIM_LOST");
    const now = new Date().toISOString();
    intent.recoveryStatus = input.status;
    intent.recoveryClaimRuntimeId = null;
    intent.recoveryClaimedAt = null;
    intent.recoveryMessage = input.message;
    intent.updatedAt = now;
    if (input.status === "POSITION_CLOSED") {
      for (const leg of [intent.tp, intent.sl]) {
        if (leg.status === "RECOVERING" && leg.previousStatus) leg.status = leg.previousStatus;
        leg.previousStatus = undefined;
        leg.updatedAt = now;
      }
    } else {
      for (const leg of [intent.tp, intent.sl]) {
        if (leg.status === "RECOVERING" && leg.previousStatus) leg.status = leg.previousStatus;
        leg.previousStatus = undefined;
      }
    }
    if (input.positionQuantity != null && input.positionQuantity >= 0) {
      const tracked = session.trackedPositions.find((position) => position.symbol === intent.symbol && position.positionSide === intent.direction);
      if (tracked && input.positionQuantity > 0 && input.positionQuantity <= tracked.quantity) {
        tracked.quantity = input.positionQuantity;
        tracked.lastConfirmedAt = now;
      }
      if (tracked && input.positionQuantity === 0) session.trackedPositions = session.trackedPositions.filter((position) => position !== tracked);
    }
    if (input.status === "VERIFIED") {
      const tracked = session.trackedPositions.find((position) => position.symbol === intent.symbol && position.positionSide === intent.direction);
      if (tracked) { tracked.protection = "verified"; tracked.lastConfirmedAt = now; }
      const orderIds = (input.orderIds ?? []).filter((id) => Number.isSafeInteger(id) && id > 0);
      session.protectionReferences = session.protectionReferences.filter((reference) => reference.symbol !== intent.symbol || reference.positionSide !== intent.direction);
      session.protectionReferences.push({ symbol: intent.symbol, positionSide: intent.direction, orderIds, verified: true, updatedAt: now });
    } else if (input.status === "UNRESOLVED") {
      const tracked = session.trackedPositions.find((position) => position.symbol === intent.symbol && position.positionSide === intent.direction);
      if (tracked) tracked.protection = "unverified";
      session.status = "recovery_required";
      session.authorizationScope = "close_only";
      session.recoveryStatus = "uncertain";
      session.recoveryMessage = input.message;
      session.executionState = session.pendingOrderIdentifiers.length ? "pending_or_uncertain" : "idle";
    } else {
      session.protectionReferences = session.protectionReferences.filter((reference) => reference.symbol !== intent.symbol || reference.positionSide !== intent.direction);
    }
    if (input.status === "VERIFIED" && session.trackedPositions.every((position) => position.protection === "verified")) {
      session.recoveryStatus = "verified";
      session.recoveryMessage = input.message;
      if (!session.pendingOrderIdentifiers.length && !store.actions.some((receipt) => receipt.sessionId === session.id && receipt.state !== "completed")) session.executionState = "idle";
    }
    session.updatedAt = now;
    return structuredClone(intent);
  });
}

export function reauthorizeArenaLiveSession(input: {
  ownerUserId: string;
  sessionId: string;
  authorizedBy: string;
  accountBindingHash: string;
  approvedRiskConfiguration: Record<string, unknown>;
}): ArenaLiveSession {
  return transact(input.ownerUserId, (store) => {
    const session = store.sessions.find((item) => item.id === input.sessionId);
    if (!session) throw new Error("ARENA_LIVE_SESSION_NOT_FOUND");
    if (session.status !== "recovery_required" || session.recoveryStatus !== "verified") throw new Error("ARENA_LIVE_RECOVERY_NOT_VERIFIED");
    if (session.accountOwnership.credentialBindingHash !== input.accountBindingHash) throw new Error("ARENA_LIVE_ACCOUNT_BINDING_CHANGED");
    session.status = "active";
    session.authorizedBy = input.authorizedBy;
    session.authorizationScope = "new_exposure_and_close";
    session.approvedRiskConfiguration = safeRiskConfiguration(input.approvedRiskConfiguration);
    session.recoveryStatus = "ready";
    session.recoveryMessage = null;
    session.executionState = "idle";
    session.updatedAt = new Date().toISOString();
    session.runtimeId = runtimeId;
    return copySession(session)!;
  });
}

export function reconcileArenaLiveSession(input: {
  ownerUserId: string;
  environment: "mainnet" | "testnet";
  accountBindingHash: string | null;
  positions: Array<{ symbol: string; positionSide: string; quantity: number; entryPrice: number; protection: "verified" | "missing"; protectionOrderIds?: number[] }>;
  ordersAvailable: boolean;
  pendingOrderResults?: Array<{ clientOrderId: string; symbol: string; status: string; executedQuantity: number; averagePrice: number; orderId: number; isOpen: boolean }>;
}): ArenaLiveSession | null {
  return transact(input.ownerUserId, (store) => {
    const session = currentSession(store);
    if (!session || session.status !== "recovery_required") return copySession(session);
    const reasons: string[] = [];
    if (!input.accountBindingHash || session.accountOwnership.credentialBindingHash !== input.accountBindingHash) reasons.push("인증된 Binance 계정 식별자가 저장된 세션과 일치하지 않습니다.");
    if (session.accountOwnership.environment !== input.environment) reasons.push("Binance 환경(mainnet/testnet)이 세션 시작 당시와 다릅니다.");
    if (!input.ordersAvailable) reasons.push("미체결 일반·보호 주문을 모두 확인할 수 없습니다.");
    const actual = input.positions.filter((position) => position.quantity > 0);
    const pending = [...session.pendingOrderIdentifiers];
    for (const reference of pending) {
      const order = input.pendingOrderResults?.find((item) => item.clientOrderId === reference.clientOrderId && item.symbol === reference.symbol);
      if (!order || order.isOpen || !Number.isFinite(order.executedQuantity) || order.executedQuantity < 0) {
        reasons.push(`${reference.symbol} 저장 주문 ${reference.clientOrderId}의 최종 거래소 상태를 확인하지 못했습니다.`);
        continue;
      }
      if (order.executedQuantity > 0 && (order.status === "FILLED" || order.status === "PARTIALLY_FILLED")) {
        const side = reference.action === "long" ? "LONG" : reference.action === "short" ? "SHORT" : null;
        const found = actual.find((position) => position.symbol === reference.symbol && (!side || position.positionSide === side));
        if (reference.action === "close") {
          const tracked = session.trackedPositions.find((position) => position.symbol === reference.symbol && (!reference.positionSide || position.positionSide === reference.positionSide));
          const expectedRemaining = tracked ? Math.max(0, tracked.quantity - order.executedQuantity) : null;
          const actualRemaining = found?.quantity ?? 0;
          if (expectedRemaining == null || Math.abs(expectedRemaining - actualRemaining) > Math.max(1e-10, (tracked?.quantity ?? 0) * 1e-8)) {
            reasons.push(`${reference.symbol} 종료 체결량과 거래소 잔여 포지션을 조정할 수 없습니다.`);
            continue;
          }
          if (expectedRemaining <= Math.max(1e-10, (tracked?.quantity ?? 0) * 1e-8)) session.trackedPositions = session.trackedPositions.filter((item) => item !== tracked);
          else if (tracked) { tracked.quantity = actualRemaining; tracked.lastConfirmedAt = new Date().toISOString(); }
        } else {
          if (!found || Math.abs(found.quantity - order.executedQuantity) > Math.max(1e-10, order.executedQuantity * 1e-8)) {
            reasons.push(`${reference.symbol} 진입 주문 체결량과 거래소 포지션이 일치하지 않습니다. 다른 포지션은 자동 채택하지 않습니다.`);
            continue;
          }
          const existing = session.trackedPositions.find((position) => position.symbol === found.symbol && position.positionSide === found.positionSide);
          if (existing && Math.abs(existing.quantity - found.quantity) > Math.max(1e-10, found.quantity * 1e-8)) {
            reasons.push(`${reference.symbol} 저장된 포지션과 회수된 주문 체결이 겹칩니다. 수동 조정 전 재승인을 막았습니다.`);
            continue;
          }
          if (!existing) session.trackedPositions.push({ symbol: found.symbol, positionSide: found.positionSide as ArenaLiveTrackedPosition["positionSide"], quantity: found.quantity, entryPrice: found.entryPrice, lastConfirmedAt: new Date().toISOString(), protection: found.protection === "verified" ? "verified" : "unverified" });
          if (found.protection !== "verified") reasons.push(session.protectionIntents?.some((intent) => intent.symbol === reference.symbol && intent.direction === (reference.action === "long" ? "LONG" : "SHORT") && intent.recoveryStatus !== "POSITION_CLOSED")
            ? `${reference.symbol}의 저장된 TP/SL 승인 의도에 대한 활성 보호 leg를 확인할 수 없습니다. 원 가격을 유지해 복구 대조가 필요합니다.`
            : `${reference.symbol} 기존 세션에는 최초 승인 TP/SL 가격과 leg 상태가 없어 값을 추정하지 않았습니다. 신규 노출은 차단하고 기존 포지션 close-only만 허용합니다.`);
          session.protectionReferences = session.protectionReferences.filter((item) => item.symbol !== found.symbol || item.positionSide !== found.positionSide);
          session.protectionReferences.push({ symbol: found.symbol, positionSide: found.positionSide, orderIds: found.protectionOrderIds ?? [], verified: found.protection === "verified", updatedAt: new Date().toISOString() });
        }
      } else if (!["CANCELED", "EXPIRED", "REJECTED"].includes(order.status)) {
        reasons.push(`${reference.symbol} 저장 주문의 거래소 종결 상태가 아직 확정되지 않았습니다.`);
        continue;
      }
      session.pendingOrderIdentifiers = session.pendingOrderIdentifiers.filter((item) => item.clientOrderId !== reference.clientOrderId);
      const receipt = store.actions.find((item) => item.sessionId === session.id && item.actionId === reference.actionId);
      if (receipt) {
        receipt.state = "completed";
        const executionStatus = order.executedQuantity > 0 ? order.status : undefined;
        receipt.result = executionStatus ? {
          ok: true,
          mode: "LIVE",
          serviceState: "live-ready",
          message: `기존 주문 ${order.clientOrderId}의 거래소 상태를 읽기 전용으로 확인했습니다.`,
          execution: reference.action === "close" ? {
            symbol: reference.symbol,
            direction: reference.positionSide ?? "LONG",
            positionSide: reference.positionSide ?? "BOTH",
            orderId: order.orderId,
            clientOrderId: order.clientOrderId,
            status: executionStatus,
            executedQuantity: order.executedQuantity,
            averagePrice: order.averagePrice,
            remainingQuantity: actual.find((position) => position.symbol === reference.symbol)?.quantity ?? 0,
          } : {
            symbol: reference.symbol,
            direction: reference.action === "long" ? "LONG" : "SHORT",
            orderId: order.orderId,
            clientOrderId: order.clientOrderId,
            status: executionStatus,
            quantity: order.executedQuantity,
            averagePrice: order.averagePrice,
            protection: actual.find((position) => position.symbol === reference.symbol)?.protection === "verified" ? "verified" : "unverified",
            protectionOrderIds: actual.find((position) => position.symbol === reference.symbol)?.protectionOrderIds ?? [],
          },
        } : { ok: false, mode: "LIVE", serviceState: "live-ready", message: `저장된 주문이 ${order.status} 상태이며 체결 수량은 0입니다.` };
        receipt.updatedAt = new Date().toISOString();
      }
      const reconciledReference: ArenaLiveExecutionReference = {
        actionId: reference.actionId,
        action: reference.action,
        symbol: reference.symbol,
        clientOrderId: order.clientOrderId,
        exchangeOrderId: order.orderId,
        status: order.status,
        executedQuantity: order.executedQuantity,
        averagePrice: order.averagePrice > 0 ? order.averagePrice : null,
        remainingQuantity: reference.action === "close" ? actual.find((position) => position.symbol === reference.symbol)?.quantity ?? 0 : null,
        confirmedAt: new Date().toISOString(),
      };
      const priorReferenceIndex = session.confirmedExecutionReferences.findIndex((item) => item.actionId === reference.actionId && item.clientOrderId === reference.clientOrderId);
      if (priorReferenceIndex >= 0) session.confirmedExecutionReferences[priorReferenceIndex] = reconciledReference;
      else session.confirmedExecutionReferences.push(reconciledReference);
      const priorAccounting = session.accountingReferences.find((item) => item.clientOrderId === order.clientOrderId);
      if (priorAccounting) { priorAccounting.exchangeOrderId = order.orderId; priorAccounting.status = order.status; priorAccounting.updatedAt = new Date().toISOString(); }
      else session.accountingReferences.push({ clientOrderId: order.clientOrderId, exchangeOrderId: order.orderId, status: order.status, updatedAt: new Date().toISOString() });
    }
    const unresolvedActionReceipt = store.actions.some((item) => item.sessionId === session.id && item.state !== "completed");
    if (unresolvedActionReceipt && session.pendingOrderIdentifiers.length === 0) reasons.push("저장된 미확정 작업에 재조회 가능한 주문 식별자가 없습니다.");
    if (actual.length !== session.trackedPositions.length) reasons.push("거래소 실제 포지션 수와 세션 추적 포지션 수가 다릅니다. 외부 포지션은 자동으로 채택하지 않습니다.");
    for (const tracked of session.trackedPositions) {
      const found = actual.find((position) => position.symbol === tracked.symbol && (position.positionSide === tracked.positionSide || (tracked.positionSide === "BOTH" && position.positionSide === "BOTH")));
      if (!found) reasons.push(`${tracked.symbol} ${tracked.positionSide} 포지션을 거래소에서 확인할 수 없습니다.`);
      else {
        const tolerance = Math.max(1e-10, tracked.quantity * 1e-8);
        if (Math.abs(found.quantity - tracked.quantity) > tolerance) reasons.push(`${tracked.symbol} 실제 잔량과 저장 잔량이 다릅니다.`);
        if (found.protection !== "verified") reasons.push(session.protectionIntents?.some((intent) => intent.symbol === tracked.symbol && intent.direction === tracked.positionSide && intent.recoveryStatus !== "POSITION_CLOSED")
          ? `${tracked.symbol}의 저장된 TP/SL 승인 가격에 대한 활성 보호 leg를 확인할 수 없습니다. 원 가격을 유지해 복구 대조가 필요합니다.`
          : `${tracked.symbol} 기존 세션에는 최초 승인 TP/SL 가격과 leg 상태가 없어 값을 추정하지 않았습니다. 신규 노출은 차단하고 기존 포지션 close-only만 허용합니다.`);
        session.protectionReferences = session.protectionReferences.filter((item) => item.symbol !== found.symbol || item.positionSide !== found.positionSide);
        session.protectionReferences.push({ symbol: found.symbol, positionSide: found.positionSide, orderIds: found.protectionOrderIds ?? [], verified: found.protection === "verified", updatedAt: new Date().toISOString() });
        if (found.entryPrice > 0 && tracked.entryPrice != null && Math.abs(found.entryPrice - tracked.entryPrice) > Math.max(1e-8, tracked.entryPrice * 1e-8)) reasons.push(`${tracked.symbol} 실제 진입가와 저장된 체결 기준이 다릅니다.`);
      }
    }
    session.recoveryStatus = reasons.length ? "recovery_required" : "verified";
    session.recoveryMessage = reasons.length ? Array.from(new Set(reasons)).join(" ") : "저장된 세션·계정 식별자·포지션 수량·보호 상태가 거래소 조회와 일치했습니다. 새 노출은 별도 재승인 전까지 차단됩니다.";
    session.lastReconciledAt = new Date().toISOString();
    session.authorizationScope = "close_only";
    session.executionState = session.pendingOrderIdentifiers.length || unresolvedActionReceipt ? "pending_or_uncertain" : "idle";
    session.updatedAt = session.lastReconciledAt;
    return copySession(session);
  });
}

/** Mark persisted sessions close-only when exchange event continuity is lost or restored. */
export function requireArenaLiveSessionReconciliation(message: string): number {
  const directory = path.join(rextoraDataRoot(), SESSION_DIRECTORY);
  if (!fs.existsSync(directory)) return 0;
  const ownerIds = fs.readdirSync(directory)
    .filter((file) => /^[a-f0-9]{64}\.json$/.test(file))
    .flatMap((file) => {
      try {
        const record = JSON.parse(fs.readFileSync(path.join(directory, file), "utf8")) as Partial<ArenaLiveOwnerStoreV1>;
        return typeof record.ownerUserId === "string" ? [record.ownerUserId] : [];
      } catch {
        return [];
      }
    });
  let changed = 0;
  for (const ownerUserId of ownerIds) {
    transact(ownerUserId, (store) => {
      const session = currentSession(store);
      if (!session || session.status === "ended") return;
      session.status = "recovery_required";
      session.authorizationScope = "close_only";
      session.recoveryStatus = session.pendingOrderIdentifiers.length ? "uncertain" : "recovery_required";
      session.recoveryMessage = message;
      session.executionState = session.pendingOrderIdentifiers.length ? "pending_or_uncertain" : session.executionState;
      session.updatedAt = new Date().toISOString();
      session.runtimeId = runtimeId;
      changed += 1;
    });
  }
  return changed;
}

export function endArenaLiveSession(ownerUserId: string): ArenaLiveSession | null {
  return transact(ownerUserId, (store) => {
    const session = currentSession(store);
    if (!session) return null;
    const now = new Date().toISOString();
    const ended = { ...session, endedAt: now, status: "ended" as const, authorizationScope: "close_only" as const, updatedAt: now };
    const index = store.sessions.findIndex((item) => item.id === session.id);
    if (index >= 0) store.sessions[index] = ended;
    return copySession(ended)!;
  });
}

export function markArenaLiveExecutionState(
  ownerUserId: string,
  state: ArenaLiveSession["executionState"],
  message: string,
): void {
  transact(ownerUserId, (store) => {
    const session = currentSession(store);
    if (!session) return;
    session.executionState = state;
    session.lastExecutionMessage = message;
    if (state === "pending_or_uncertain") {
      session.recoveryStatus = "uncertain";
      session.authorizationScope = "close_only";
      session.recoveryMessage = message;
    }
    session.updatedAt = new Date().toISOString();
  });
}

/** Persist read-only exchange reconciliation under the existing owner-level durable lock. */
export function persistArenaLiveAccounting(input: {
  ownerUserId: string;
  sessionId: string;
  accountBindingHash: string;
  accounting: ArenaLiveAccountingSnapshot;
}): ArenaLiveSession {
  return transact(input.ownerUserId, (store) => {
    const session = store.sessions.find((item) => item.id === input.sessionId);
    if (!session) throw new Error("ARENA_LIVE_SESSION_NOT_FOUND");
    if (!session.accountOwnership.credentialBindingHash
      || session.accountOwnership.credentialBindingHash !== input.accountBindingHash) {
      throw new Error("ARENA_LIVE_ACCOUNT_BINDING_CHANGED");
    }
    session.accounting = structuredClone(input.accounting);
    const reconciledAt = input.accounting.reconciledAt;
    session.accountingReferences = session.accountingReferences.map((reference) => ({
      ...reference,
      status: input.accounting.netPnlUsdt == null ? "reconciliation_incomplete" : "reconciled",
      updatedAt: reconciledAt,
    }));
    session.updatedAt = reconciledAt;
    return copySession(session)!;
  });
}

export async function runArenaLiveActionOnce<T>(input: {
  ownerUserId: string;
  sessionId: string;
  actionId: string;
  action?: "start" | "reauthorize" | "long" | "short" | "close" | "change-leverage" | "change-margin-type" | "prepare-symbol-configuration";
  symbol?: string;
  work: () => Promise<T>;
}): Promise<T> {
  const claim = transact(input.ownerUserId, (store) => {
    const existing = store.actions.find((receipt) => receipt.sessionId === input.sessionId && receipt.actionId === input.actionId);
    if (existing?.state === "completed") return { state: "completed" as const, result: structuredClone(existing.result) as T };
    if (existing) throw new ArenaLiveActionRecoveryRequiredError();
    store.actions.push({ sessionId: input.sessionId, actionId: input.actionId, state: "pending", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), runtimeId });
    const session = currentSession(store);
    if (session && session.id === input.sessionId) {
      session.executionState = "pending_or_uncertain";
      session.lastExecutionMessage = "주문 결과를 확인 중입니다.";
      session.updatedAt = new Date().toISOString();
    }
    return { state: "claimed" as const };
  });
  if (claim.state === "completed") return claim.result;

  try {
    const result = await input.work();
    transact(input.ownerUserId, (store) => {
      const receipt = store.actions.find((item) => item.sessionId === input.sessionId && item.actionId === input.actionId);
      if (!receipt) throw new Error("ARENA_LIVE_ACTION_RECEIPT_MISSING");
      const unsafe = isUnsafeResult(result);
      const orderUncertain = isOrderUncertain(result);
      receipt.state = orderUncertain ? "uncertain" : "completed";
      receipt.result = sanitizeActionResult(result);
      receipt.updatedAt = new Date().toISOString();
      const session = currentSession(store);
      if (session && session.id === input.sessionId) {
        const orderAction = input.action === "long" || input.action === "short" || input.action === "close" ? input.action : undefined;
        const reference = executionReceipt(input.actionId, orderAction ? { action: orderAction, execution: (result as { execution?: unknown })?.execution } : result);
        if (reference && reference.status !== "UNCERTAIN") {
          session.confirmedExecutionReferences.push(reference);
          updatePositionFromExecution(session, reference, result);
          if (reference.clientOrderId) session.pendingOrderIdentifiers = session.pendingOrderIdentifiers.filter((item) => item.clientOrderId !== reference.clientOrderId);
          if (reference.clientOrderId && (reference.action === "long" || reference.action === "short" || reference.action === "close")) {
            const accounting = session.accountingReferences.find((item) => item.clientOrderId === reference.clientOrderId);
            if (!accounting) session.accountingReferences.push({ clientOrderId: reference.clientOrderId, exchangeOrderId: reference.exchangeOrderId, status: reference.status, updatedAt: reference.confirmedAt });
          }
        }
        if (reference && reference.clientOrderId && orderUncertain && (reference.action === "long" || reference.action === "short" || reference.action === "close")) {
            const pendingReference: ArenaLivePendingOrderReference = {
              actionId: input.actionId,
              action: reference.action,
              symbol: reference.symbol,
              clientOrderId: reference.clientOrderId,
              positionSide: reference.action === "long" ? "LONG" : reference.action === "short" ? "SHORT" : null,
              requestedAt: reference.confirmedAt,
            };
            if (!session.pendingOrderIdentifiers.some((item) => item.clientOrderId === pendingReference.clientOrderId)) session.pendingOrderIdentifiers.push(pendingReference);
        }
        const hasUncertainAction = store.actions.some((item) => item.sessionId === input.sessionId && item.state !== "completed");
        if (unsafe || hasUncertainAction) {
          session.executionState = "pending_or_uncertain";
          session.authorizationScope = "close_only";
          session.recoveryStatus = "uncertain";
          session.recoveryMessage = "주문 또는 보호 상태가 미확정입니다. 기존 주문 ID와 거래소 상태를 대조해야 합니다.";
          session.lastExecutionMessage = session.recoveryMessage;
        } else {
          session.executionState = "idle";
          session.lastExecutionMessage = null;
        }
        session.updatedAt = new Date().toISOString();
      }
      if (store.actions.length > MAX_ACTION_RECEIPTS) {
        store.actions = store.actions.filter((item) => item.state !== "completed").concat(store.actions.filter((item) => item.state === "completed").slice(-MAX_ACTION_RECEIPTS));
      }
      if (session && session.confirmedExecutionReferences.length > MAX_EXECUTION_REFERENCES) session.confirmedExecutionReferences = session.confirmedExecutionReferences.slice(-MAX_EXECUTION_REFERENCES);
    });
    return result;
  } catch (error) {
    transact(input.ownerUserId, (store) => {
      const receipt = store.actions.find((item) => item.sessionId === input.sessionId && item.actionId === input.actionId);
      if (receipt) { receipt.state = "uncertain"; receipt.updatedAt = new Date().toISOString(); }
      const session = currentSession(store);
      if (session && session.id === input.sessionId) {
        session.executionState = "pending_or_uncertain";
        session.authorizationScope = "close_only";
        session.recoveryStatus = "uncertain";
        session.recoveryMessage = "요청 처리 도중 결과가 확정되지 않았습니다. 재주문하지 않고 거래소 상태 대조를 요구합니다.";
        session.lastExecutionMessage = session.recoveryMessage;
        session.updatedAt = new Date().toISOString();
        const clientOrderId = error instanceof Error ? error.message.match(/clientOrderId=([A-Za-z0-9_-]{8,36})/)?.[1] : undefined;
        if (clientOrderId && input.symbol && (input.action === "long" || input.action === "short" || input.action === "close")) {
          const reference: ArenaLivePendingOrderReference = {
            actionId: input.actionId,
            action: input.action,
            symbol: input.symbol.toUpperCase(),
            clientOrderId,
            positionSide: input.action === "long" ? "LONG" : input.action === "short" ? "SHORT" : null,
            requestedAt: new Date().toISOString(),
          };
          if (!session.pendingOrderIdentifiers.some((item) => item.clientOrderId === clientOrderId)) session.pendingOrderIdentifiers.push(reference);
        }
      }
    });
    throw error;
  }
}

export function resetArenaLiveSessionStoreForTests(): void {
  runtimeId = `${process.pid}-${crypto.randomUUID()}`;
}

export function setArenaLiveRuntimeIdForTests(nextRuntimeId: string): void {
  runtimeId = nextRuntimeId;
}
