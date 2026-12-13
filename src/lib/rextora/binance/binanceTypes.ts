/** Shared Binance USDT-M Futures API type shapes used across the read-only and trade clients. */

export interface BinanceTicker24hr {
  symbol: string;
  lastPrice: string;
  priceChangePercent: string;
  volume: string;
  quoteVolume: string;
  highPrice: string;
  lowPrice: string;
  openPrice: string;
  weightedAvgPrice: string;
}

export type BinanceKline = [
  number, // open time
  string, // open
  string, // high
  string, // low
  string, // close
  string, // volume
  number, // close time
  string, // quote asset volume
  number, // number of trades
  string, // taker buy base volume
  string, // taker buy quote volume
  string // ignore
];

export interface BinanceBookTicker {
  symbol: string;
  bidPrice: string;
  bidQty: string;
  askPrice: string;
  askQty: string;
}

export interface BinancePremiumIndex {
  symbol: string;
  markPrice: string;
  indexPrice: string;
  lastFundingRate: string;
  nextFundingTime: number;
  interestRate: string;
  /** Exchange server time returned by the USDⓈ-M premium-index endpoint. */
  time?: number;
}

export interface BinanceFundingRateHistory {
  symbol: string;
  fundingTime: number;
  fundingRate: string;
  markPrice: string;
  rateType?: "Regular" | "Special";
}

/** Exchange-confirmed USDⓈ-M fill; commissionAsset is authoritative for the charged asset. */
export interface BinanceUserTrade {
  symbol: string;
  id: number;
  orderId: number;
  side: "BUY" | "SELL";
  positionSide: "BOTH" | "LONG" | "SHORT";
  price: string;
  qty: string;
  realizedPnl: string;
  commission: string;
  commissionAsset: string;
  maker: boolean;
  buyer: boolean;
  time: number;
}

export interface BinanceIncomeRecord {
  symbol: string;
  incomeType: string;
  income: string;
  asset: string;
  info: string;
  time: number;
  tranId: number;
  tradeId?: string;
}

export interface BinanceCommissionRate {
  symbol: string;
  makerCommissionRate: string;
  takerCommissionRate: string;
  rpiCommissionRate?: string;
}

export interface BinanceLeverageBracket {
  symbol: string;
  notionalCoef?: number;
  brackets: Array<{
    bracket: number;
    initialLeverage: number;
    notionalFloor: number;
    notionalCap: number;
    maintMarginRatio: number;
    cum: number;
  }>;
}

export interface BinanceFeeBurnStatus {
  feeBurn: boolean;
}

export interface BinanceSpotAggregateTrade {
  a: number;
  p: string;
  q: string;
  T: number;
}

export interface BinanceExchangeSymbol {
  symbol: string;
  status: string;
  quoteAsset: string;
  contractType: string;
  pricePrecision: number;
  quantityPrecision: number;
  filters: Array<{ filterType: string; [key: string]: unknown }>;
}

export interface BinanceExchangeInfo {
  symbols: BinanceExchangeSymbol[];
}

export interface BinanceFuturesBalance {
  accountAlias: string;
  asset: string;
  balance: string;
  availableBalance: string;
  crossWalletBalance: string;
}

export interface BinanceFuturesAccountInfo {
  totalWalletBalance: string;
  totalUnrealizedProfit: string;
  totalMarginBalance: string;
  availableBalance: string;
  totalInitialMargin?: string;
  totalMaintMargin?: string;
  totalPositionInitialMargin?: string;
  totalOpenOrderInitialMargin?: string;
  canDeposit?: boolean;
  canWithdraw?: boolean;
  positions: Array<{
    symbol: string;
    positionAmt: string;
    entryPrice: string;
    unrealizedProfit: string;
    leverage: string;
    positionSide: string;
    marginType?: string;
    isolatedMargin?: string;
    liquidationPrice?: string;
  }>;
  /** V3 account response does not document canTrade; capability is read from accountConfig. */
  canTrade?: boolean;
}

export interface BinancePositionRisk {
  symbol: string;
  positionAmt: string;
  entryPrice: string;
  markPrice: string;
  unRealizedProfit: string;
  leverage: string;
  positionSide: string;
  marginType?: string;
  isolatedMargin?: string;
  liquidationPrice?: string;
  isolatedWallet?: string;
}

export interface BinanceSymbolConfiguration {
  symbol: string;
  marginType: "ISOLATED" | "CROSSED" | string;
  isAutoAddMargin: boolean;
  leverage: number;
  maxNotionalValue: string;
}

export interface BinanceOrderResponse {
  orderId: number;
  clientOrderId?: string;
  symbol: string;
  status: string;
  side: "BUY" | "SELL";
  type: string;
  origQty: string;
  executedQty?: string;
  avgPrice?: string;
  cumQuote?: string;
  price: string;
  positionSide?: "LONG" | "SHORT" | "BOTH";
  stopPrice?: string;
  reduceOnly?: boolean;
  closePosition?: boolean;
}

export interface BinanceAlgoOrderResponse {
  algoId: number;
  clientAlgoId: string;
  algoType: "CONDITIONAL";
  orderType: string;
  symbol: string;
  side: "BUY" | "SELL";
  positionSide: "LONG" | "SHORT" | "BOTH";
  algoStatus: string;
  triggerPrice: string;
  closePosition: boolean;
  workingType?: "MARK_PRICE" | "CONTRACT_PRICE" | string;
  actualOrderId?: string | number;
  triggerTime?: number;
  updateTime?: number;
}

export interface BinanceListenKeyResponse {
  listenKey: string;
}

export interface BinanceApiError {
  code: number;
  msg: string;
}

export type BinanceOrderSide = "BUY" | "SELL";
export type BinanceOrderType = "MARKET" | "LIMIT" | "STOP_MARKET" | "TAKE_PROFIT_MARKET";
export type BinancePositionSide = "LONG" | "SHORT" | "BOTH";
