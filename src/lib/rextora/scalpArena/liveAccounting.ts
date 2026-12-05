import type { BinanceIncomeRecord, BinanceUserTrade } from "../binance/binanceTypes";

export type ArenaLiveOwnedOrder = {
  symbol: string;
  exchangeOrderId: number | null;
  positionSide?: string | null;
  action: "long" | "short" | "close";
  status: string;
  confirmedAt: string;
};

export type ArenaLiveCommissionFill = {
  key: string;
  accountBindingHash: string;
  symbol: string;
  positionSide: string;
  orderId: number;
  tradeId: number;
  executedAt: number;
  quantity: number;
  price: number;
  realizedPnlUsdt: number;
  commissionAmount: number;
  commissionAsset: string;
  maker: boolean;
  commissionUsdt: number | null;
  conversion: null | { source: "exchange-asset-is-usdt" | "binance-spot-aggTrades"; price: number; tradeAt: number };
};

export type ArenaLiveFundingRecord = {
  key: string;
  accountBindingHash: string;
  symbol: string;
  transactionId: number;
  tradeId: string | null;
  time: number;
  amount: number;
  asset: string;
  status: "attributed" | "unresolved";
  reason: string | null;
};

export type ArenaLiveAccountingSnapshot = {
  fills: ArenaLiveCommissionFill[];
  funding: ArenaLiveFundingRecord[];
  history: { tradesComplete: boolean; fundingComplete: boolean; withinExchangeRetention: boolean };
  grossRealizedPnlUsdt: number | null;
  commissionUsdt: number | null;
  fundingUsdt: number | null;
  netPnlUsdt: number | null;
  unresolvedCount: number;
  unresolvedReasons: string[];
  reconciledAt: string;
};

export type HistoricalQuote = { price: number; tradeAt: number };

const validNumber = (value: string | number): number => Number(value);
const isFinitePositive = (value: number) => Number.isFinite(value) && value > 0;
const roundUsdt = (value: number): number => Math.round(value * 1e8) / 1e8;

function confirmedOrderMap(orders: ArenaLiveOwnedOrder[]): Map<string, ArenaLiveOwnedOrder> {
  return new Map(orders
    .filter((order) => Number.isSafeInteger(order.exchangeOrderId) && order.exchangeOrderId! >= 0
      && order.status !== "UNCERTAIN" && order.status !== "REJECTED")
    .map((order) => [`${order.symbol}:${order.exchangeOrderId}`, order]));
}

export function createArenaLiveAccountingSnapshot(input: {
  accountBindingHash: string;
  sessionStartedAt: number;
  sessionEndedAt?: number | null;
  ownedOrders: ArenaLiveOwnedOrder[];
  existing?: ArenaLiveAccountingSnapshot | null;
  exchangeTrades: BinanceUserTrade[];
  fundingIncome: BinanceIncomeRecord[];
  historicalQuotes?: Record<string, HistoricalQuote | null | undefined>;
  tradesComplete: boolean;
  fundingComplete: boolean;
  withinExchangeRetention: boolean;
  reconciledAt?: string;
}): ArenaLiveAccountingSnapshot {
  const priorByFill = new Map((input.existing?.fills ?? []).map((item) => [item.key, item]));
  const owned = confirmedOrderMap(input.ownedOrders);
  const fills = new Map<string, ArenaLiveCommissionFill>();
  const unresolvedReasons: string[] = [];
  for (const trade of input.exchangeTrades) {
    const order = owned.get(`${trade.symbol}:${trade.orderId}`);
    if (!order || trade.time < input.sessionStartedAt || (input.sessionEndedAt != null && trade.time > input.sessionEndedAt)) continue;
    const quantity = validNumber(trade.qty);
    const price = validNumber(trade.price);
    const commissionAmount = validNumber(trade.commission);
    const realizedPnlUsdt = validNumber(trade.realizedPnl);
    const commissionAsset = trade.commissionAsset.toUpperCase();
    if (![quantity, price, commissionAmount, realizedPnlUsdt].every(Number.isFinite) || quantity <= 0 || price <= 0 || commissionAmount < 0 || !/^[A-Z0-9]{2,12}$/.test(commissionAsset)) {
      unresolvedReasons.push(`${trade.symbol} 주문 ${trade.orderId} 체결 ${trade.id}: 거래소 응답의 회계 필드가 유효하지 않습니다.`);
      continue;
    }
    const positionSide = trade.positionSide || order.positionSide || (order.action === "long" ? "LONG" : order.action === "short" ? "SHORT" : "BOTH");
    const key = `${input.accountBindingHash}:${trade.symbol}:${trade.id}`;
    const prior = priorByFill.get(key);
    let commissionUsdt: number | null = null;
    let conversion: ArenaLiveCommissionFill["conversion"] = null;
    if (commissionAsset === "USDT") {
      commissionUsdt = commissionAmount;
      conversion = { source: "exchange-asset-is-usdt", price: 1, tradeAt: trade.time };
    } else if (prior?.commissionAsset === commissionAsset && prior.commissionUsdt != null && prior.conversion) {
      commissionUsdt = prior.commissionUsdt;
      conversion = prior.conversion;
    } else {
      const quote = input.historicalQuotes?.[`${commissionAsset}:${trade.time}`];
      if (quote && isFinitePositive(quote.price) && Number.isSafeInteger(quote.tradeAt) && Math.abs(quote.tradeAt - trade.time) <= 1000) {
        commissionUsdt = roundUsdt(commissionAmount * quote.price);
        conversion = { source: "binance-spot-aggTrades", price: quote.price, tradeAt: quote.tradeAt };
      } else {
        unresolvedReasons.push(`${trade.symbol} 체결 ${trade.id}: ${commissionAsset} 수수료의 체결 시각 환산가를 확인하지 못했습니다.`);
      }
    }
    fills.set(key, {
      key, accountBindingHash: input.accountBindingHash, symbol: trade.symbol, positionSide,
      orderId: trade.orderId, tradeId: trade.id, executedAt: trade.time, quantity, price,
      realizedPnlUsdt, commissionAmount, commissionAsset, maker: trade.maker,
      commissionUsdt, conversion,
    });
  }
  for (const order of input.ownedOrders) {
    if (order.exchangeOrderId == null || order.status === "UNCERTAIN" || order.status === "REJECTED") {
      unresolvedReasons.push(`${order.symbol} ${order.action} 주문의 거래소 확인이 완료되지 않아 회계 대사가 불완전합니다.`);
    }
  }

  const ownedTradeIds = new Set([...fills.values()].map((fill) => `${fill.symbol}:${fill.tradeId}`));
  const oldFunding = new Map((input.existing?.funding ?? []).map((item) => [item.key, item]));
  const funding = new Map<string, ArenaLiveFundingRecord>();
  for (const item of input.fundingIncome) {
    if (item.incomeType !== "FUNDING_FEE") continue;
    const amount = validNumber(item.income);
    if (!Number.isFinite(amount) || !Number.isSafeInteger(item.time) || !Number.isSafeInteger(item.tranId)) {
      unresolvedReasons.push("펀딩 이력 응답에 유효하지 않은 정산 필드가 있습니다.");
      continue;
    }
    if (item.time < input.sessionStartedAt || (input.sessionEndedAt != null && item.time > input.sessionEndedAt)) continue;
    const symbol = item.symbol?.toUpperCase() ?? "";
    const tradeId = item.tradeId && item.tradeId !== "" ? item.tradeId : null;
    const key = `${input.accountBindingHash}:FUNDING_FEE:${item.tranId}`;
    const asset = item.asset.toUpperCase();
    const exactOwnedTrade = Boolean(symbol && tradeId && ownedTradeIds.has(`${symbol}:${tradeId}`));
    const usableAsset = asset === "USDT";
    const status = exactOwnedTrade && usableAsset ? "attributed" as const : "unresolved" as const;
    const reason = !symbol ? "심볼이 없어 Arena 세션에 귀속할 수 없습니다."
      : !tradeId ? "거래소 펀딩 행에 세션 소유 체결 ID가 없어 귀속이 모호합니다."
        : !exactOwnedTrade ? "펀딩 행의 체결 ID가 이 Arena 세션의 확정 체결과 일치하지 않습니다."
          : !usableAsset ? `${asset} 펀딩을 USDT로 안전하게 환산할 수 없습니다.` : null;
    const prior = oldFunding.get(key);
    const row: ArenaLiveFundingRecord = {
      key, accountBindingHash: input.accountBindingHash, symbol, transactionId: item.tranId,
      tradeId, time: item.time, amount, asset,
      status: prior?.status === "attributed" && exactOwnedTrade && usableAsset ? "attributed" : status,
      reason: prior?.status === "attributed" && exactOwnedTrade && usableAsset ? null : reason,
    };
    funding.set(key, row);
    if (row.status === "unresolved") unresolvedReasons.push(`${symbol || "미상 종목"} 펀딩 ${item.tranId}: ${reason}`);
  }

  if (!input.tradesComplete) unresolvedReasons.push("체결 이력의 전체 조회가 완료되지 않았습니다.");
  if (!input.fundingComplete) unresolvedReasons.push("펀딩 이력의 전체 조회가 완료되지 않았습니다.");
  if (!input.withinExchangeRetention) unresolvedReasons.push("세션이 Binance USDⓈ-M 이력 보존 기간(3개월)을 넘어 전체 대사할 수 없습니다.");
  const sortedFills = [...fills.values()].sort((a, b) => a.executedAt - b.executedAt || a.tradeId - b.tradeId);
  const sortedFunding = [...funding.values()].sort((a, b) => a.time - b.time || a.transactionId - b.transactionId);
  const gross = roundUsdt(sortedFills.reduce((sum, item) => sum + item.realizedPnlUsdt, 0));
  const allCommissionConverted = sortedFills.every((item) => item.commissionUsdt != null);
  const attributedFunding = roundUsdt(sortedFunding.filter((item) => item.status === "attributed").reduce((sum, item) => sum + item.amount, 0));
  const unresolvedCount = unresolvedReasons.length + sortedFills.filter((item) => item.commissionUsdt == null).length;
  const complete = input.tradesComplete && input.fundingComplete && input.withinExchangeRetention
    && allCommissionConverted && sortedFunding.every((item) => item.status === "attributed")
    && input.ownedOrders.every((item) => item.exchangeOrderId != null && item.status !== "UNCERTAIN" && item.status !== "REJECTED");
  const uniqueReasons = [...new Set(unresolvedReasons)];
  const commissionUsdt = allCommissionConverted ? roundUsdt(sortedFills.reduce((sum, item) => sum + (item.commissionUsdt ?? 0), 0)) : null;
  return {
    fills: sortedFills,
    funding: sortedFunding,
    history: { tradesComplete: input.tradesComplete, fundingComplete: input.fundingComplete, withinExchangeRetention: input.withinExchangeRetention },
    grossRealizedPnlUsdt: input.tradesComplete && input.withinExchangeRetention ? gross : null,
    commissionUsdt,
    fundingUsdt: input.fundingComplete && input.withinExchangeRetention && sortedFunding.every((item) => item.status === "attributed") ? attributedFunding : null,
    netPnlUsdt: complete ? roundUsdt(gross - (commissionUsdt ?? 0) + attributedFunding) : null,
    unresolvedCount,
    unresolvedReasons: uniqueReasons,
    reconciledAt: input.reconciledAt ?? new Date().toISOString(),
  };
}

export function publicArenaLiveAccounting(snapshot: ArenaLiveAccountingSnapshot | undefined) {
  if (!snapshot) return null;
  return {
    fills: snapshot.fills.map(({ accountBindingHash: _binding, ...item }) => item),
    funding: snapshot.funding.map(({ accountBindingHash: _binding, ...item }) => item),
    history: snapshot.history,
    grossRealizedPnlUsdt: snapshot.grossRealizedPnlUsdt,
    commissionUsdt: snapshot.commissionUsdt,
    fundingUsdt: snapshot.fundingUsdt,
    netPnlUsdt: snapshot.netPnlUsdt,
    unresolvedCount: snapshot.unresolvedCount,
    unresolvedReasons: snapshot.unresolvedReasons,
    reconciledAt: snapshot.reconciledAt,
  };
}
