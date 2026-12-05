import type { BinanceAlgoOrderResponse, BinanceOrderResponse, BinancePositionRisk } from "../binance/binanceTypes";
import {
  getAlgoOrderByClientAlgoIdReadOnly,
  getOpenAlgoOrders,
  getPositionRisk,
  getOrderByClientOrderIdReadOnly,
} from "../binance/binanceReadOnlyService";
import { cancelAlgoOrder, placeStopLossOrder, placeTakeProfitOrder } from "../binance/binanceTradeService";
import { createLiveExecutionContext, type LiveExecutionContext } from "../serverTpSlManager";
import { noteExchangeOrderAttempt } from "../binance/exchangeOrderAttemptLedger";
import {
  claimArenaLiveProtectionRecovery,
  finishArenaLiveProtectionRecovery,
  getArenaLiveSessionById,
  renewArenaLiveProtectionRecoveryClaim,
  updateArenaLiveProtectionLeg,
  type ArenaLiveProtectionIntent,
  type ArenaProtectionLeg,
  type ArenaProtectionLegStatus,
} from "./liveSessionStore";
import type { ReadOnlyResult } from "../binance/binanceReadOnlyService";

export type ArenaProtectionRecoveryAdapters = {
  getPositions: (symbol: string) => Promise<ReadOnlyResult<BinancePositionRisk[]>>;
  getOpenOrders: (symbol: string) => Promise<ReadOnlyResult<BinanceAlgoOrderResponse[]>>;
  getAlgoOrder: (symbol: string, clientAlgoId: string) => Promise<ReadOnlyResult<BinanceAlgoOrderResponse>>;
  getEntryOrder: (symbol: string, clientOrderId: string) => Promise<ReadOnlyResult<BinanceOrderResponse>>;
  placeStop: typeof placeStopLossOrder;
  placeTakeProfit: typeof placeTakeProfitOrder;
  cancelAlgo: typeof cancelAlgoOrder;
  createContext: (intent: ArenaLiveProtectionIntent) => LiveExecutionContext | null;
  noteAttempt: typeof noteExchangeOrderAttempt;
};

const productionAdapters: ArenaProtectionRecoveryAdapters = {
  getPositions: (symbol) => getPositionRisk(symbol),
  getOpenOrders: (symbol) => getOpenAlgoOrders(symbol),
  getAlgoOrder: (symbol, clientAlgoId) => getAlgoOrderByClientAlgoIdReadOnly(symbol, clientAlgoId),
  getEntryOrder: (symbol, clientOrderId) => getOrderByClientOrderIdReadOnly(symbol, clientOrderId),
  placeStop: placeStopLossOrder,
  placeTakeProfit: placeTakeProfitOrder,
  cancelAlgo: cancelAlgoOrder,
  createContext: (intent) => {
    const context = createLiveExecutionContext(undefined, { closeOnly: true, preflightPassed: true, riskPassed: true });
    if (!context) return null;
    context.requestId = intent.positionOwnershipReference.entryActionId;
    context.protectionRecovery = true;
    context.protectionAuthorizationReference = intent.authorizationReference;
    context.protectionRevision = intent.revision;
    return context;
  },
  noteAttempt: noteExchangeOrderAttempt,
};

export type ArenaProtectionRecoveryResult = {
  status: "verified" | "unresolved" | "position_closed" | "busy" | "not_applicable";
  message: string;
  submittedLegs: Array<"TP" | "SL">;
  duplicateSubmissions: 0;
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (!value || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
}

function normalizedDirection(position: BinancePositionRisk): "LONG" | "SHORT" | null {
  const amount = Number(position.positionAmt);
  if (!Number.isFinite(amount) || amount === 0) return null;
  if (position.positionSide === "LONG" || position.positionSide === "SHORT") return position.positionSide;
  if (position.positionSide === "BOTH") return amount > 0 ? "LONG" : "SHORT";
  return null;
}

function matchesAuthorizedOrder(order: BinanceAlgoOrderResponse, intent: ArenaLiveProtectionIntent, leg: ArenaProtectionLeg, requireNew: boolean): boolean {
  const tolerance = Math.max(1e-12, 10 ** -leg.pricePrecision / 2);
  return Number.isSafeInteger(Number(order.algoId)) && Number(order.algoId) > 0
    && order.symbol === intent.symbol && order.clientAlgoId === leg.clientAlgoId
    && order.algoType === "CONDITIONAL" && order.orderType === leg.orderType
    && order.side === leg.side && order.positionSide === leg.positionSide
    && order.closePosition === true && order.workingType === leg.triggerPriceType
    && Number.isFinite(Number(order.triggerPrice)) && Math.abs(Number(order.triggerPrice) - leg.triggerPrice) <= tolerance
    && (!requireNew || order.algoStatus === "NEW");
}

function terminalStatus(status: string): ArenaProtectionLegStatus | null {
  if (status === "TRIGGERED" || status === "FINISHED") return "TRIGGERED";
  if (status === "CANCELED" || status === "EXPIRED") return "CANCELED";
  if (status === "REJECTED") return "REJECTED";
  return null;
}

function triggerAlreadyCrossed(intent: ArenaLiveProtectionIntent, leg: ArenaProtectionLeg, markPrice: number): boolean {
  if (!Number.isFinite(markPrice) || markPrice <= 0) return true;
  if (intent.direction === "LONG") return leg.leg === "TP" ? markPrice >= leg.triggerPrice : markPrice <= leg.triggerPrice;
  return leg.leg === "TP" ? markPrice <= leg.triggerPrice : markPrice >= leg.triggerPrice;
}

function unresolved(message: string, submittedLegs: Array<"TP" | "SL"> = []): ArenaProtectionRecoveryResult {
  return { status: "unresolved", message, submittedLegs, duplicateSubmissions: 0 };
}

/**
 * Reconcile and, only when a durable leg is still AUTHORIZED (never submitted),
 * restore the exact previously approved conditional order. UNCERTAIN/SUBMITTING
 * legs are queried by their immutable clientAlgoId and are never blindly retried.
 */
export async function recoverArenaLiveProtection(input: {
  ownerUserId: string;
  sessionId: string;
  accountBindingHash: string;
  environment: "mainnet" | "testnet";
  adapters?: ArenaProtectionRecoveryAdapters;
}): Promise<ArenaProtectionRecoveryResult> {
  const adapters = input.adapters ?? productionAdapters;
  const session = getArenaLiveSessionById(input.ownerUserId, input.sessionId);
  if (!session) return { status: "not_applicable", message: "Live 세션을 찾을 수 없습니다.", submittedLegs: [], duplicateSubmissions: 0 };
  const candidate = session.protectionIntents?.slice().reverse().find((intent) => intent.recoveryStatus !== "POSITION_CLOSED");
  if (!candidate) return { status: "not_applicable", message: "복구할 수 있는 저장 보호 의도가 없습니다. 과거 세션의 가격을 추정하지 않았습니다.", submittedLegs: [], duplicateSubmissions: 0 };
  const expectedAuthorization = `arena-live:${session.id}:action:${candidate.positionOwnershipReference.entryActionId}:protection:${candidate.revision}`;
  const currentRisk = canonical(session.approvedRiskConfiguration);
  const authorizedRisk = canonical(candidate.authorizedRiskConfiguration);
  if (session.status === "ended" || session.ownerUserId !== input.ownerUserId || candidate.ownerUserId !== input.ownerUserId
    || candidate.sessionId !== session.id || session.explicitConfirmation !== true
    || session.accountOwnership.credentialBindingHash !== input.accountBindingHash
    || candidate.accountOwnership.credentialBindingHash !== input.accountBindingHash
    || session.accountOwnership.environment !== input.environment || candidate.accountOwnership.environment !== input.environment
    || candidate.authorizationReference !== expectedAuthorization || currentRisk !== authorizedRisk) {
    return unresolved("저장된 계정·세션·승인 참조가 현재 값과 일치하지 않아 보호 복구를 차단했습니다.");
  }
  const latestForPosition = session.protectionIntents?.filter((intent) => intent.symbol === candidate.symbol && intent.direction === candidate.direction)
    .reduce<ArenaLiveProtectionIntent | null>((latest, intent) => !latest || intent.revision > latest.revision ? intent : latest, null);
  if (!latestForPosition || latestForPosition.revision !== candidate.revision) return unresolved("새 보호 revision이 존재하여 이전 승인 가격은 superseded 상태입니다.");
  const ownedEntry = session.confirmedExecutionReferences.find((reference) => reference.actionId === candidate.positionOwnershipReference.entryActionId
    && reference.clientOrderId === candidate.positionOwnershipReference.entryClientOrderId
    && (reference.action === "long" || reference.action === "short")
    && reference.status !== "UNCERTAIN");
  if (!ownedEntry) {
    const entry = await adapters.getEntryOrder(candidate.symbol, candidate.positionOwnershipReference.entryClientOrderId);
    const expectedSide = candidate.direction === "LONG" ? "BUY" : "SELL";
    const expectedPosition = candidate.positionSide;
    const qty = Number(entry.data?.executedQty);
    if (!entry.ok || !entry.data || entry.data.symbol !== candidate.symbol || entry.data.clientOrderId !== candidate.positionOwnershipReference.entryClientOrderId
      || entry.data.side !== expectedSide || (entry.data.positionSide && entry.data.positionSide !== expectedPosition)
      || !["FILLED", "PARTIALLY_FILLED"].includes(entry.data.status) || !Number.isFinite(qty)
      || Math.abs(qty - candidate.authorizedPositionQuantity) > Math.max(1e-10, candidate.authorizedPositionQuantity * 1e-8)) {
      return unresolved("보호 의도를 소유한 원 진입 체결을 거래소 주문 ID로 검증하지 못했습니다.");
    }
  }
  const claimed = claimArenaLiveProtectionRecovery({ ownerUserId: input.ownerUserId, sessionId: input.sessionId, accountBindingHash: input.accountBindingHash });
  if (!claimed || claimed.revision !== candidate.revision) return { status: "busy", message: "다른 실행 인스턴스가 이 보호 revision을 대조 중입니다.", submittedLegs: [], duplicateSubmissions: 0 };
  const intent = claimed;
  const submittedLegs: Array<"TP" | "SL"> = [];
  const writeLeg = (leg: ArenaProtectionLeg, status: ArenaProtectionLegStatus, extra: { exchangeAlgoId?: number | null; exchangeConfirmedAt?: string | null; message?: string | null } = {}) => updateArenaLiveProtectionLeg({
    ownerUserId: input.ownerUserId, sessionId: intent.sessionId, actionId: intent.positionOwnershipReference.entryActionId,
    revision: intent.revision, leg: leg.leg, status, ...extra,
  });
  const finish = (status: "VERIFIED" | "UNRESOLVED" | "POSITION_CLOSED", message: string, orderIds: number[] = [], positionQuantity?: number) => finishArenaLiveProtectionRecovery({
    ownerUserId: input.ownerUserId, sessionId: intent.sessionId, actionId: intent.positionOwnershipReference.entryActionId,
    revision: intent.revision, status, message, orderIds, ...(positionQuantity == null ? {} : { positionQuantity }),
  });
  const renewClaim = () => {
    if (!renewArenaLiveProtectionRecoveryClaim({ ownerUserId: input.ownerUserId, sessionId: intent.sessionId, actionId: intent.positionOwnershipReference.entryActionId, revision: intent.revision })) {
      throw new Error("TP/SL 복구 claim이 다른 실행 인스턴스로 넘어가 보호 주문 작업을 중단했습니다.");
    }
  };

  try {
    renewClaim();
    const [positionRead, openRead] = await Promise.all([adapters.getPositions(intent.symbol), adapters.getOpenOrders(intent.symbol)]);
    if (!positionRead.ok || !positionRead.data || !openRead.ok || !openRead.data) {
      const message = "인증된 현재 포지션 또는 활성 Algo 보호 주문 목록을 확인하지 못했습니다. 재주문하지 않았습니다.";
      finish("UNRESOLVED", message);
      return unresolved(message);
    }
    const matching = positionRead.data.filter((position) => position.symbol === intent.symbol && normalizedDirection(position) === intent.direction);
    const conflicting = positionRead.data.some((position) => position.symbol === intent.symbol && Math.abs(Number(position.positionAmt)) > 0
      && normalizedDirection(position) !== intent.direction);
    if (conflicting || matching.length > 1) {
      const message = "같은 심볼에 승인 방향과 다른 실제 포지션이 있어 보호 주문을 수정하지 않았습니다.";
      finish("UNRESOLVED", message);
      return unresolved(message);
    }
    const position = matching[0];
    if (!position) {
      const ownActive = openRead.data.filter((order) => [intent.tp.clientAlgoId, intent.sl.clientAlgoId].includes(order.clientAlgoId));
      const context = adapters.createContext(intent);
      let closedStateReason: string | null = null;
      if (ownActive.length && !context) {
        const message = "포지션은 닫혔지만 Arena 소유 보호 주문을 안전하게 취소할 close-only 컨텍스트를 만들 수 없습니다.";
        finish("UNRESOLVED", message);
        return unresolved(message);
      }
      for (const order of ownActive) {
        const ownedLeg = order.clientAlgoId === intent.tp.clientAlgoId ? intent.tp : intent.sl;
        if (!matchesAuthorizedOrder(order, intent, ownedLeg, true)) {
          const message = "포지션 종료 후 발견된 주문이 저장된 Arena 보호 식별자와 파라미터에 일치하지 않아 건드리지 않았습니다.";
          finish("UNRESOLVED", message);
          return unresolved(message);
        }
        renewClaim();
        await adapters.cancelAlgo({ algoId: order.algoId }, context!);
        await writeLeg(ownedLeg, "CANCELED", { exchangeAlgoId: order.algoId, message: "원 진입 소유 포지션 종료 후 Arena 소유 보호 주문을 취소했습니다." });
      }
      for (const leg of [intent.sl, intent.tp]) {
        if (ownActive.some((order) => order.clientAlgoId === leg.clientAlgoId)) continue;
        const priorStatus = leg.previousStatus ?? leg.status;
        if (priorStatus === "AUTHORIZED") continue;
        renewClaim();
        const queried = await adapters.getAlgoOrder(intent.symbol, leg.clientAlgoId);
        if (!queried.ok || !queried.data || !matchesAuthorizedOrder(queried.data, intent, leg, false)) {
          closedStateReason ??= `${leg.leg} 기존 제출 결과를 조회할 수 없습니다. 포지션 부재만 기록하고 주문 상태는 미확정으로 남겼습니다.`;
          continue;
        }
        const terminal = terminalStatus(queried.data.algoStatus);
        if (terminal) {
          await writeLeg(leg, terminal, { exchangeAlgoId: queried.data.algoId, message: `포지션 종료 후 기존 보호 주문 상태를 확인했습니다: ${queried.data.algoStatus}` });
        } else if (matchesAuthorizedOrder(queried.data, intent, leg, true) && context) {
          renewClaim();
          await adapters.cancelAlgo({ algoId: queried.data.algoId }, context);
          await writeLeg(leg, "CANCELED", { exchangeAlgoId: queried.data.algoId, message: "원 진입 소유 포지션 종료 후 Arena 소유 보호 주문을 취소했습니다." });
        } else {
          closedStateReason ??= `${leg.leg} 보호 주문 상태가 활성 또는 미확정이지만 close-only 취소 조건을 검증하지 못했습니다.`;
        }
      }
      const afterCancel = await adapters.getOpenOrders(intent.symbol);
      const remains = afterCancel.ok && afterCancel.data?.some((order) => [intent.tp.clientAlgoId, intent.sl.clientAlgoId].includes(order.clientAlgoId));
      if (!afterCancel.ok || remains || closedStateReason) {
        const message = closedStateReason ?? "닫힌 포지션의 Arena 소유 보호 주문 취소 상태를 확인하지 못했습니다.";
        finish("UNRESOLVED", message, ownActive.map((item) => item.algoId));
        return unresolved(message);
      }
      const message = "원 진입으로 소유가 확인된 포지션이 거래소에 없고, Arena 소유 보호 주문도 남지 않았습니다.";
      finish("POSITION_CLOSED", message, [], 0);
      return { status: "position_closed", message, submittedLegs, duplicateSubmissions: 0 };
    }
    const tracked = session.trackedPositions.find((item) => item.symbol === intent.symbol && item.positionSide === intent.direction);
    if (!tracked) {
      const message = "실제 포지션과 일치하는 Arena 소유 추적 기록이 없어 보호 주문을 추가하지 않았습니다.";
      finish("UNRESOLVED", message);
      return unresolved(message);
    }
    const positionSide = position.positionSide;
    const positionQuantity = Math.abs(Number(position.positionAmt));
    const markPrice = Number(position.markPrice);
    const entryPrice = Number(position.entryPrice);
    const tolerance = Math.max(1e-10, Math.min(tracked.quantity, intent.authorizedPositionQuantity) * 1e-8);
    if (!(positionQuantity > 0) || positionQuantity > tracked.quantity + tolerance || positionQuantity > intent.authorizedPositionQuantity + tolerance
      || !Number.isFinite(markPrice) || markPrice <= 0 || !Number.isFinite(entryPrice) || entryPrice <= 0
      || (positionSide !== intent.positionSide && !(intent.positionSide === "BOTH" && positionSide === "BOTH"))
      || Math.abs(entryPrice - intent.approvedProtectionParameters.entryPrice) > Math.max(1e-8, entryPrice * 1e-8)) {
      const message = "Binance 실제 포지션 방향·수량·진입 기준이 저장된 Arena 소유 기록과 달라 자동 보호 복구를 차단했습니다.";
      finish("UNRESOLVED", message, [], Number.isFinite(positionQuantity) ? positionQuantity : undefined);
      return unresolved(message);
    }

    const context = adapters.createContext(intent);
    const legs = [intent.sl, intent.tp];
    let unresolvedReason: string | null = null;
    let terminalTriggerSeen = false;
    const confirmed = new Map<"TP" | "SL", number>();
    const activeForClient = (leg: ArenaProtectionLeg) => openRead.data!.filter((order) => order.clientAlgoId === leg.clientAlgoId);
    for (const leg of legs) {
      const active = activeForClient(leg);
      if (active.length > 1) {
        await writeLeg(leg, "UNCERTAIN", { message: "동일한 clientAlgoId의 활성 보호 주문이 둘 이상입니다. 취소·추가 제출하지 않았습니다." });
        unresolvedReason = `${leg.leg} clientAlgoId에 중복된 활성 보호 주문이 있어 추가 주문을 차단했습니다.`;
        continue;
      }
      if (active.length === 1) {
        const order = active[0]!;
        if (!matchesAuthorizedOrder(order, intent, leg, true)) {
          await writeLeg(leg, "UNCERTAIN", { exchangeAlgoId: order.algoId, message: "활성 주문이 저장된 승인 파라미터와 다릅니다. 자동 변경하지 않았습니다." });
          unresolvedReason = `${leg.leg} 활성 주문이 원 승인 가격 또는 소유 파라미터와 달라 수정하지 않았습니다.`;
          continue;
        }
        confirmed.set(leg.leg, order.algoId);
        await writeLeg(leg, "CONFIRMED", { exchangeAlgoId: order.algoId, message: null });
        continue;
      }

      const priorStatus = leg.previousStatus ?? leg.status;
      if (priorStatus !== "AUTHORIZED") {
        renewClaim();
        const queried = await adapters.getAlgoOrder(intent.symbol, leg.clientAlgoId);
        if (!queried.ok || !queried.data) {
          await writeLeg(leg, "UNCERTAIN", { message: "clientAlgoId 조회 결과가 없어 기존 제출 여부를 확정할 수 없습니다. 재주문하지 않았습니다." });
          unresolvedReason = `${leg.leg} 이전 제출 상태를 clientAlgoId로 확인하지 못했습니다. 재주문하지 않았습니다.`;
          continue;
        }
        if (matchesAuthorizedOrder(queried.data, intent, leg, true)) {
          confirmed.set(leg.leg, queried.data.algoId);
          await writeLeg(leg, "CONFIRMED", { exchangeAlgoId: queried.data.algoId, message: null });
          continue;
        }
        const terminal = terminalStatus(queried.data.algoStatus);
        if (terminal && matchesAuthorizedOrder({ ...queried.data, algoStatus: "NEW" }, intent, leg, true)) {
          await writeLeg(leg, terminal, { exchangeAlgoId: queried.data.algoId, message: `기존 거래소 주문 종결 상태: ${queried.data.algoStatus}` });
          unresolvedReason = `${leg.leg} 기존 주문이 ${queried.data.algoStatus} 상태입니다. 새 주문으로 대체하지 않았습니다.`;
          if (terminal === "TRIGGERED") terminalTriggerSeen = true;
          continue;
        }
        await writeLeg(leg, "UNCERTAIN", { exchangeAlgoId: queried.data.algoId, message: "조회된 Algo 주문이 저장된 승인 파라미터와 다릅니다. 재주문하지 않았습니다." });
        unresolvedReason = `${leg.leg} clientAlgoId의 거래소 상태 또는 원 승인 파라미터가 일치하지 않습니다. 재주문하지 않았습니다.`;
        continue;
      }

      if (triggerAlreadyCrossed(intent, leg, markPrice)) {
        await writeLeg(leg, "AUTHORIZED", { message: `현재 MARK_PRICE ${markPrice}가 원 승인 ${leg.leg} trigger ${leg.triggerPrice}를 이미 통과했으므로 새 주문을 제출하지 않았습니다.` });
        unresolvedReason = `${leg.leg} 원 승인 trigger가 이미 통과되어 가격을 이동하지 않고 복구를 보류했습니다.`;
        terminalTriggerSeen = true;
        continue;
      }
      if (terminalTriggerSeen) {
        await writeLeg(leg, "AUTHORIZED", { message: "다른 보호 leg가 이미 trigger 되었거나 원 trigger를 통과해 자동 신규 제출을 보류했습니다." });
        unresolvedReason ??= "기존 보호 trigger 상태를 먼저 수동 확인해야 하므로 누락 leg를 추가하지 않았습니다.";
        continue;
      }
      if (!context) {
        await writeLeg(leg, "AUTHORIZED", { message: "close-only 보호 복구 실행 컨텍스트를 만들 수 없습니다." });
        unresolvedReason = "현재 close-only 보호 복구 권한을 검증할 수 없어 누락 주문을 제출하지 않았습니다.";
        continue;
      }
      await writeLeg(leg, "SUBMITTING", { message: "이전에 승인되고 미제출 상태인 보호 leg를 복구합니다." });
      adapters.noteAttempt("arena-protection-recovery-submitting", {
        event: "protection_recovery", sessionId: intent.sessionId, authorizationReference: intent.authorizationReference,
        actionId: intent.positionOwnershipReference.entryActionId, protectionRevision: intent.revision,
        symbol: intent.symbol, positionSide: intent.positionSide, leg: leg.leg, clientAlgoId: leg.clientAlgoId,
        triggerPrice: leg.triggerPrice, triggerPriceType: leg.triggerPriceType, status: "SUBMITTING",
      });
      try {
        const submit = leg.leg === "SL" ? adapters.placeStop : adapters.placeTakeProfit;
        renewClaim();
        const response = await submit({
          symbol: intent.symbol, side: leg.side, stopPrice: leg.triggerPrice,
          positionSide: leg.positionSide, clientAlgoId: leg.clientAlgoId,
          pricePrecision: leg.pricePrecision, closePosition: true,
        }, context);
        if (!matchesAuthorizedOrder(response, intent, leg, true)) {
          await writeLeg(leg, "UNCERTAIN", { exchangeAlgoId: response.algoId ?? null, message: "복구 주문 응답이 원 저장값과 다릅니다. 재주문하지 않았습니다." });
          unresolvedReason = `${leg.leg} 복구 응답을 검증하지 못했습니다.`;
          continue;
        }
        await writeLeg(leg, "CONFIRMED", { exchangeAlgoId: response.algoId, exchangeConfirmedAt: new Date().toISOString(), message: null });
        confirmed.set(leg.leg, response.algoId);
        submittedLegs.push(leg.leg);
      } catch (error) {
        const message = error instanceof Error ? error.message : `${leg.leg} 복구 응답이 불확실합니다.`;
        await writeLeg(leg, "UNCERTAIN", { message });
        unresolvedReason = `${leg.leg} 복구 제출 상태가 불확실합니다. clientAlgoId 대조 전에는 재주문하지 않습니다.`;
      }
    }

    renewClaim();
    const verifiedOpen = await adapters.getOpenOrders(intent.symbol);
    if (!verifiedOpen.ok || !verifiedOpen.data) unresolvedReason ??= "복구 후 활성 Algo 주문 목록을 다시 검증할 수 없습니다.";
    if (verifiedOpen.ok && verifiedOpen.data) {
      for (const leg of legs) {
        const id = confirmed.get(leg.leg);
        if (id == null) continue;
        const exact = verifiedOpen.data.find((order) => order.clientAlgoId === leg.clientAlgoId && (id == null || order.algoId === id));
        if (!exact || !matchesAuthorizedOrder(exact, intent, leg, true)) {
          await writeLeg(leg, "UNCERTAIN", { exchangeAlgoId: id ?? null, message: "복구 후 활성 주문 목록에서 해당 leg를 원 승인 파라미터로 확인하지 못했습니다." });
          unresolvedReason ??= `${leg.leg} 보호 주문이 거래소 활성 목록에서 원 승인 조건으로 확인되지 않았습니다.`;
        } else {
          confirmed.set(leg.leg, exact.algoId);
          await writeLeg(leg, "CONFIRMED", { exchangeAlgoId: exact.algoId, exchangeConfirmedAt: new Date().toISOString(), message: null });
        }
      }
    }
    if (unresolvedReason || confirmed.size !== 2) {
      const message = unresolvedReason ?? "TP/SL 두 leg의 활성 보호를 모두 검증하지 못했습니다.";
      finish("UNRESOLVED", message, [...confirmed.values()], positionQuantity);
      return unresolved(message, submittedLegs);
    }
    const orderIds = [...confirmed.values()];
    finish("VERIFIED", "저장된 원 승인 TP/SL 두 leg가 Binance 활성 Algo 주문 및 실제 Arena 포지션과 일치합니다.", orderIds, positionQuantity);
    return { status: "verified", message: "원 승인 TP/SL 복구 및 거래소 활성 상태 확인 완료", submittedLegs, duplicateSubmissions: 0 };
  } catch (error) {
    const message = error instanceof Error ? error.message : "보호 복구를 완료하지 못했습니다.";
    try { finish("UNRESOLVED", message); } catch { /* the durable owner store remains fail-closed */ }
    return unresolved(message, submittedLegs);
  }
}
