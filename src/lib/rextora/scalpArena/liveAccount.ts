import crypto from "node:crypto";
import { getEnv, hasBinanceCredentials } from "../env";
import {
  getFuturesAccountBalanceReadOnly,
  getFuturesAccountInfoReadOnly,
  getFuturesTradingCapabilityReadOnly,
  getBinanceApiRestrictionsReadOnly,
  getFuturesSymbolConfigurationReadOnly,
  getFuturesFeeBurnStatusReadOnly,
  getOpenAlgoOrders,
  getOpenOrders,
  getPositionRisk,
} from "../binance/binanceReadOnlyService";

/**
 * Non-reversible binding used only to prevent a persisted Arena session from
 * being resumed against a different configured Binance API key. The key and
 * secret themselves are never returned or persisted.
 */
export function getArenaLiveAccountBindingHash(): string | null {
  const env = getEnv();
  if (!env.BINANCE_API_KEY || !env.BINANCE_API_SECRET) return null;
  return crypto.createHash("sha256").update(`rextora-arena-binance-usdm\0${env.BINANCE_API_KEY}`).digest("hex");
}

export type ArenaLiveAccountSnapshot = {
  status: "connected" | "unavailable";
  source: "Binance authenticated read-only" | "unavailable";
  observedAt?: string;
  account?: {
    equity: number;
    walletBalance: number;
    availableBalance: number;
    usdtAvailableBalance: number | null;
    unrealizedPnl: number;
    unit: "USD" | "USDT";
    usdtWalletBalance: number | null;
    canTrade: boolean;
    futuresAccountV2CanTrade: boolean | null;
    accountConfigurationCanTrade: boolean;
    accountCapabilityContradictory: boolean;
    positionMode: "hedge" | "one-way";
    multiAssetsMargin: boolean;
    openPositionCount: number;
    openOrderCount: number;
    openAlgoOrderCount: number;
    bnbFeeBurn: boolean | null;
    positions: Array<{ symbol: string; positionSide: string; quantity: number; entryPrice: number; markPrice: number; unrealizedPnl: number; leverage: number | null; marginType: string | null; isolatedMargin: number | null; liquidationPrice: number | null; protection: "verified" | "missing"; protectionOrderIds: number[] }>;
  };
  sources?: Record<string, "available" | "unavailable">;
  apiOrderPermission?: "enabled" | "disabled" | "authentication_failed" | "unverified";
  apiOrderPermissionFailure?: "authentication" | "unavailable";
  message: string;
};

/** Authenticated Binance-only snapshot. Never substitutes Paper or seed balances. */
export async function getArenaLiveAccountSnapshot(): Promise<ArenaLiveAccountSnapshot> {
  const unavailable = (message: string, sources?: Record<string, "available" | "unavailable">): ArenaLiveAccountSnapshot => ({
    status: "unavailable", source: "unavailable", message, ...(sources ? { sources } : {}),
  });
  if (!hasBinanceCredentials()) return unavailable("Binance 인증 정보가 설정되지 않아 실계좌를 조회할 수 없습니다.");
  const [account, balance, positions, orders, algoOrders, capability, feeBurn, apiRestrictions] = await Promise.all([
    getFuturesAccountInfoReadOnly(), getFuturesAccountBalanceReadOnly(), getPositionRisk(), getOpenOrders(), getOpenAlgoOrders(), getFuturesTradingCapabilityReadOnly(), getFuturesFeeBurnStatusReadOnly(), getBinanceApiRestrictionsReadOnly(),
  ]);
  const sources = {
    account: account.ok && account.data ? "available" as const : "unavailable" as const,
    balance: balance.ok && balance.data ? "available" as const : "unavailable" as const,
    usdtBalance: balance.ok && balance.data?.some((row) => row.asset === "USDT" && Number.isFinite(Number(row.balance))) ? "available" as const : "unavailable" as const,
    usdtAvailableBalance: balance.ok && balance.data?.some((row) => row.asset === "USDT" && Number.isFinite(Number(row.availableBalance))) ? "available" as const : "unavailable" as const,
    positions: positions.ok && positions.data ? "available" as const : "unavailable" as const,
    openOrders: orders.ok && orders.data ? "available" as const : "unavailable" as const,
    protectiveOrders: algoOrders.ok && algoOrders.data ? "available" as const : "unavailable" as const,
    configuration: capability.ok && capability.data ? "available" as const : "unavailable" as const,
    bnbFeeBurn: feeBurn.ok && feeBurn.data ? "available" as const : "unavailable" as const,
    apiOrderPermission: apiRestrictions.ok && apiRestrictions.data ? "available" as const : "unavailable" as const,
  };
  const requiredSources = [sources.account, sources.balance, sources.positions, sources.openOrders, sources.protectiveOrders, sources.configuration];
  if (!account.data || !balance.data || !positions.data || !orders.data || !algoOrders.data || !capability.data || requiredSources.some((value) => value !== "available")) {
    return unavailable("인증된 계좌 스냅샷의 일부를 검증할 수 없습니다. 오래된 값이나 모의 잔액은 표시하지 않습니다.", sources);
  }
  const activeSymbols = [...new Set(positions.data.filter((item) => Math.abs(Number(item.positionAmt)) > 0).map((item) => item.symbol))];
  const symbolConfigurations = await Promise.all(activeSymbols.map(async (symbol) => [symbol, await getFuturesSymbolConfigurationReadOnly(symbol)] as const));
  const symbolConfigurationBySymbol = new Map(symbolConfigurations);
  const symbolConfigurationComplete = symbolConfigurations.every(([, result]) => result.ok && result.data);
  const walletBalance = Number(account.data.totalWalletBalance);
  const equity = Number(account.data.totalMarginBalance);
  const unrealizedPnl = Number(account.data.totalUnrealizedProfit);
  const availableBalance = Number(account.data.availableBalance);
  const usdt = balance.data.find((row) => row.asset === "USDT");
  const usdtWalletBalance = usdt ? Number(usdt.balance) : null;
  const usdtAvailableBalance = usdt && Number.isFinite(Number(usdt.availableBalance)) ? Number(usdt.availableBalance) : null;
  if (![walletBalance, equity, unrealizedPnl, availableBalance, ...(usdtWalletBalance == null ? [] : [usdtWalletBalance])].every(Number.isFinite)) {
    return unavailable("Binance 계좌 응답의 필수 잔액 필드를 검증할 수 없습니다.", sources);
  }
  const normalizedPositions = positions.data.filter((item) => Math.abs(Number(item.positionAmt)) > 0).map((item) => {
    const normalizedSide = item.positionSide === "BOTH" ? Number(item.positionAmt) > 0 ? "LONG" : "SHORT" : item.positionSide;
    const protectedOrders = algoOrders.data!.filter((order) => order.symbol === item.symbol
      && order.positionSide === normalizedSide && order.closePosition === true
      && order.algoStatus === "NEW" && order.clientAlgoId.startsWith("rxt")
      && (order.orderType === "STOP_MARKET" || order.orderType === "TAKE_PROFIT_MARKET"));
    const hasStop = protectedOrders.some((order) => order.orderType === "STOP_MARKET");
    const hasTarget = protectedOrders.some((order) => order.orderType === "TAKE_PROFIT_MARKET");
    const symbolConfiguration = symbolConfigurationBySymbol.get(item.symbol);
    const configuredLeverage = symbolConfiguration?.ok && symbolConfiguration.data ? Number(symbolConfiguration.data.leverage) : Number.NaN;
    const positionLeverage = Number(item.leverage);
    const leverage = Number.isFinite(configuredLeverage) && configuredLeverage > 0
      ? configuredLeverage
      : Number.isFinite(positionLeverage) && positionLeverage > 0 ? positionLeverage : null;
    const configuredMarginType = symbolConfiguration?.ok ? symbolConfiguration.data?.marginType : undefined;
    return {
      symbol: item.symbol,
      positionSide: normalizedSide,
      quantity: Math.abs(Number(item.positionAmt)),
      entryPrice: Number(item.entryPrice),
      markPrice: Number(item.markPrice),
      unrealizedPnl: Number(item.unRealizedProfit),
      leverage,
      marginType: configuredMarginType ?? item.marginType ?? null,
      isolatedMargin: item.isolatedMargin == null ? null : Number(item.isolatedMargin),
      liquidationPrice: item.liquidationPrice == null ? null : Number(item.liquidationPrice),
      protection: hasStop && hasTarget ? "verified" as const : "missing" as const,
      protectionOrderIds: protectedOrders.map((order) => order.algoId),
    };
  });
  if (normalizedPositions.some((item) => ![
    item.quantity, item.entryPrice, item.markPrice, item.unrealizedPnl,
    ...(item.leverage == null ? [] : [item.leverage]),
    ...(item.isolatedMargin == null ? [] : [item.isolatedMargin]),
    ...(item.liquidationPrice == null ? [] : [item.liquidationPrice]),
  ].every(Number.isFinite) || item.markPrice <= 0 || (item.leverage != null && item.leverage <= 0))) {
    return unavailable("Binance 포지션 응답의 필수 필드를 검증할 수 없습니다.", sources);
  }
  return {
    status: "connected",
    source: "Binance authenticated read-only",
    observedAt: new Date().toISOString(),
    account: {
      equity, walletBalance, availableBalance, usdtAvailableBalance, unrealizedPnl,
      unit: capability.data.multiAssetsMargin ? "USD" : "USDT",
      usdtWalletBalance, canTrade: capability.data.canTrade,
      futuresAccountV2CanTrade: capability.data.accountV2CanTrade,
      accountConfigurationCanTrade: capability.data.accountConfigurationCanTrade,
      accountCapabilityContradictory: capability.data.contradictory,
      positionMode: capability.data.dualSidePosition ? "hedge" : "one-way",
      multiAssetsMargin: capability.data.multiAssetsMargin,
      openPositionCount: normalizedPositions.length,
      openOrderCount: orders.data.length + algoOrders.data.length,
      openAlgoOrderCount: algoOrders.data.length,
      bnbFeeBurn: feeBurn.ok && feeBurn.data ? feeBurn.data.feeBurn : null,
      positions: normalizedPositions,
    },
    apiOrderPermission: apiRestrictions.ok && apiRestrictions.data
      ? apiRestrictions.data.enableFutures ? "enabled" : "disabled"
      : apiRestrictions.failureKind === "authentication" ? "authentication_failed" : "unverified",
    ...(apiRestrictions.failureKind ? { apiOrderPermissionFailure: apiRestrictions.failureKind } : {}),
    sources: { ...sources, symbolConfiguration: symbolConfigurationComplete ? "available" : "unavailable" },
    message: "인증된 Binance 계좌·잔고·포지션 데이터입니다. 모의 잔액으로 대체하지 않았습니다.",
  };
}
