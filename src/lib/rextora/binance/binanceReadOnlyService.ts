import crypto from "node:crypto";
import { getConfig } from "../config";
import { getEnv, hasBinanceCredentials } from "../env";
import { publicGet, publicSpotGet, signedApiRestrictionsGet, signedGet } from "./binanceHttpClient";
import type {
  BinanceBookTicker,
  BinanceAlgoOrderResponse,
  BinanceExchangeInfo,
  BinanceFuturesAccountInfo,
  BinanceFuturesBalance,
  BinanceKline,
  BinanceCommissionRate,
  BinanceFeeBurnStatus,
  BinanceIncomeRecord,
  BinanceLeverageBracket,
  BinanceOrderResponse,
  BinancePositionRisk,
  BinanceSymbolConfiguration,
  BinancePremiumIndex,
  BinanceSpotAggregateTrade,
  BinanceTicker24hr,
  BinanceUserTrade
} from "./binanceTypes";

export type BinanceStatus = {
  configured: boolean;
  testnet: boolean;
  baseUrl: string;
  readPermission: "정상" | "오류" | "미확인";
  futuresAccountRead: "정상" | "오류" | "미확인";
  orderPermissionBlocked: true;
  realOrderEngineConnected: false;
  serviceState: "mock" | "read-only" | "unavailable";
  message: string;
};

export type ReadOnlyResult<T> = {
  ok: boolean;
  configured: boolean;
  serviceState: "mock" | "read-only" | "unavailable";
  data?: T;
  source: "mock" | "Binance read-only" | "Binance public market data" | "unavailable";
  message: string;
  observedAt?: number;
  failureKind?: "authentication" | "unavailable";
  errorCode?: number | string;
};

export type BinanceApiRestrictions = {
  enableReading: boolean;
  enableFutures: boolean;
  ipRestrict: boolean;
};

/** API-key permission flags from Binance SAPI USER_DATA; this is not an order test. */
export async function getBinanceApiRestrictionsReadOnly(): Promise<ReadOnlyResult<BinanceApiRestrictions>> {
  if (!hasBinanceCredentials() || getConfig().binance.testnet) {
    return { ok: false, configured: hasBinanceCredentials(), serviceState: "unavailable", source: "unavailable", message: "Mainnet API 키 권한 상태를 읽을 수 없습니다." };
  }
  try {
    const data = await signedApiRestrictionsGet<BinanceApiRestrictions>();
    if (typeof data.enableReading !== "boolean" || typeof data.enableFutures !== "boolean" || typeof data.ipRestrict !== "boolean") {
      throw new Error("invalid API restrictions response");
    }
    return { ok: true, configured: true, serviceState: "read-only", source: "Binance read-only", message: "Binance API Restrictions에서 Futures API 권한 플래그를 읽었습니다. 주문 실행 검증은 아닙니다.", data, observedAt: Date.now() };
  } catch (error) {
    const authFailure = error instanceof Error && "code" in error && typeof error.code === "number" && error.code === -2015
      || error instanceof Error && "status" in error && (error.status === 401 || error.status === 403);
    const errorCode = error instanceof Error && "code" in error && (typeof error.code === "number" || typeof error.code === "string")
      ? error.code
      : error instanceof Error && "status" in error && typeof error.status === "number" ? error.status : undefined;
    return {
      ok: false, configured: true, serviceState: "unavailable", source: "unavailable",
      failureKind: authFailure ? "authentication" : "unavailable", ...(errorCode !== undefined ? { errorCode } : {}),
      message: authFailure
        ? "Binance API Restrictions 인증 또는 IP 검증에 실패했습니다. 키 Futures 권한은 확인되지 않았습니다."
        : "Binance API 키 권한 상태를 읽지 못했습니다. 주문 권한은 확인되지 않았습니다."
    };
  }
}

function validSymbol(value: string): string | null {
  const symbol = value.toUpperCase();
  return /^[A-Z0-9]{5,20}$/.test(symbol) ? symbol : null;
}

function validHistoryRange(startTime: number, endTime: number, maxWindowMs: number): boolean {
  return Number.isSafeInteger(startTime) && Number.isSafeInteger(endTime)
    && startTime >= 0 && endTime >= startTime && endTime - startTime <= maxWindowMs;
}

function accountReadCacheScope(): string {
  const apiKey = getEnv().BINANCE_API_KEY ?? "";
  return crypto.createHash("sha256").update(`rextora-binance-read-cache\0${apiKey}`).digest("hex");
}

const commissionRateCache = new Map<string, { expiresAt: number; result: ReadOnlyResult<BinanceCommissionRate> }>();
const feeBurnCache = new Map<string, { expiresAt: number; result: ReadOnlyResult<BinanceFeeBurnStatus> }>();
const leverageBracketCache = new Map<string, { expiresAt: number; result: ReadOnlyResult<BinanceLeverageBracket> }>();

/** Read only: returns current account commission rates, never substitutes them for historical fill commissions. */
export async function getFuturesCommissionRateReadOnly(symbol: string): Promise<ReadOnlyResult<BinanceCommissionRate>> {
  const normalized = validSymbol(symbol);
  if (!hasBinanceCredentials() || !normalized) return { ok: false, configured: hasBinanceCredentials(), serviceState: "unavailable", source: "unavailable", message: "현재 수수료율을 읽을 수 없습니다." };
  const cacheKey = `${accountReadCacheScope()}:${normalized}`;
  const cached = commissionRateCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return structuredClone(cached.result);
  try {
    const data = await signedGet<BinanceCommissionRate>("/fapi/v1/commissionRate", { symbol: normalized });
    if (data.symbol !== normalized || !Number.isFinite(Number(data.makerCommissionRate)) || !Number.isFinite(Number(data.takerCommissionRate))) throw new Error("invalid commission rate");
    const result = { ok: true, configured: true, serviceState: "read-only" as const, source: "Binance read-only" as const, message: "현재 USDⓈ-M 수수료율을 읽었습니다. 과거 체결 수수료의 근거는 아닙니다.", data, observedAt: Date.now() };
    commissionRateCache.set(cacheKey, { expiresAt: Date.now() + 5 * 60_000, result });
    return result;
  } catch {
    return { ok: false, configured: true, serviceState: "unavailable", source: "unavailable", message: "현재 USDⓈ-M 수수료율 조회에 실패했습니다." };
  }
}

/** Signed GET only; cached briefly because Binance assigns this read a relatively high request weight. */
export async function getFuturesFeeBurnStatusReadOnly(now = Date.now()): Promise<ReadOnlyResult<BinanceFeeBurnStatus>> {
  if (!hasBinanceCredentials()) return { ok: false, configured: false, serviceState: "unavailable", source: "unavailable", message: "BNB 수수료 할인 상태를 인증 조회할 수 없습니다." };
  const cacheKey = accountReadCacheScope();
  const cached = feeBurnCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return structuredClone(cached.result);
  try {
    const data = await signedGet<BinanceFeeBurnStatus>("/fapi/v1/feeBurn");
    if (typeof data.feeBurn !== "boolean") throw new Error("invalid fee-burn response");
    const result = { ok: true, configured: true, serviceState: "read-only" as const, source: "Binance read-only" as const, message: "USDⓈ-M BNB 수수료 할인 상태를 읽었습니다.", data, observedAt: now };
    feeBurnCache.set(cacheKey, { expiresAt: now + 5 * 60_000, result });
    return result;
  } catch {
    const result = { ok: false, configured: true, serviceState: "unavailable" as const, source: "unavailable" as const, message: "USDⓈ-M BNB 수수료 할인 상태를 확인할 수 없습니다.", observedAt: now };
    feeBurnCache.set(cacheKey, { expiresAt: now + 60_000, result });
    return result;
  }
}

export async function getFuturesUserTradesReadOnly(input: {
  symbol: string; startTime?: number; endTime?: number; orderId?: number; fromId?: number; limit?: number;
}): Promise<ReadOnlyResult<BinanceUserTrade[]>> {
  const symbol = validSymbol(input.symbol);
  const limit = Math.max(1, Math.min(1000, Math.floor(input.limit ?? 1000)));
  const hasTime = input.startTime != null || input.endTime != null;
  if (!hasBinanceCredentials() || !symbol || (input.orderId != null && (!Number.isSafeInteger(input.orderId) || input.orderId < 0))
    || (input.fromId != null && (!Number.isSafeInteger(input.fromId) || input.fromId < 0))
    || (input.fromId != null && hasTime)
    || (hasTime && (input.startTime == null || input.endTime == null || !validHistoryRange(input.startTime, input.endTime, 7 * 24 * 60 * 60_000)))) {
    return { ok: false, configured: hasBinanceCredentials(), serviceState: "unavailable", source: "unavailable", message: "체결 이력 조회 범위 또는 계정 인증이 올바르지 않습니다." };
  }
  try {
    const data = await signedGet<BinanceUserTrade[]>("/fapi/v1/userTrades", {
      symbol, startTime: input.startTime, endTime: input.endTime, orderId: input.orderId, fromId: input.fromId, limit,
    });
    if (!Array.isArray(data) || data.some((trade) => trade.symbol !== symbol || !Number.isSafeInteger(trade.id) || !Number.isSafeInteger(trade.orderId))) throw new Error("invalid trade history");
    return { ok: true, configured: true, serviceState: "read-only", source: "Binance read-only", message: "USDⓈ-M 체결 이력을 읽었습니다.", data };
  } catch {
    return { ok: false, configured: true, serviceState: "unavailable", source: "unavailable", message: "USDⓈ-M 체결 이력을 확인할 수 없습니다." };
  }
}

export async function getFuturesFundingIncomeReadOnly(input: {
  startTime: number; endTime: number; limit?: number;
}): Promise<ReadOnlyResult<BinanceIncomeRecord[]>> {
  const limit = Math.max(1, Math.min(1000, Math.floor(input.limit ?? 1000)));
  if (!hasBinanceCredentials() || !validHistoryRange(input.startTime, input.endTime, 7 * 24 * 60 * 60_000)) {
    return { ok: false, configured: hasBinanceCredentials(), serviceState: "unavailable", source: "unavailable", message: "펀딩 이력 조회 범위 또는 계정 인증이 올바르지 않습니다." };
  }
  try {
    const data = await signedGet<BinanceIncomeRecord[]>("/fapi/v1/income", {
      incomeType: "FUNDING_FEE", startTime: input.startTime, endTime: input.endTime, limit,
    });
    if (!Array.isArray(data) || data.some((item) => item.incomeType !== "FUNDING_FEE" || !Number.isSafeInteger(item.tranId))) throw new Error("invalid funding history");
    return { ok: true, configured: true, serviceState: "read-only", source: "Binance read-only", message: "Binance 정산 펀딩 내역을 읽었습니다.", data };
  } catch {
    return { ok: false, configured: true, serviceState: "unavailable", source: "unavailable", message: "Binance 정산 펀딩 내역을 확인할 수 없습니다." };
  }
}

export async function getFuturesLeverageBracketsReadOnly(symbol: string): Promise<ReadOnlyResult<BinanceLeverageBracket>> {
  const normalized = validSymbol(symbol);
  if (!hasBinanceCredentials() || !normalized) return { ok: false, configured: hasBinanceCredentials(), serviceState: "unavailable", source: "unavailable", message: "계정별 유지증거금 티어를 확인할 수 없습니다." };
  const cacheKey = `${accountReadCacheScope()}:${normalized}`;
  const cached = leverageBracketCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return structuredClone(cached.result);
  try {
    const data = await signedGet<BinanceLeverageBracket[] | BinanceLeverageBracket>("/fapi/v1/leverageBracket", { symbol: normalized });
    const row = Array.isArray(data) ? data.find((item) => item.symbol === normalized)
      : data?.symbol === normalized ? data : undefined;
    if (!row || (row.notionalCoef != null && (!Number.isFinite(row.notionalCoef) || row.notionalCoef <= 0))
      || !Array.isArray(row.brackets) || row.brackets.length === 0 || row.brackets.some((item) => ![
      item.notionalFloor, item.notionalCap, item.maintMarginRatio, item.cum,
    ].every(Number.isFinite) || item.notionalFloor < 0 || item.notionalCap <= item.notionalFloor || item.maintMarginRatio < 0 || item.maintMarginRatio >= 1 || item.cum < 0)) throw new Error("invalid bracket response");
    const result = { ok: true, configured: true, serviceState: "read-only" as const, source: "Binance read-only" as const, message: "Binance 계정별 유지증거금 티어를 읽었습니다.", data: row, observedAt: Date.now() };
    leverageBracketCache.set(cacheKey, { expiresAt: Date.now() + 5 * 60_000, result });
    return result;
  } catch {
    return { ok: false, configured: true, serviceState: "unavailable", source: "unavailable", message: "Binance 계정별 유지증거금 티어를 검증하지 못했습니다." };
  }
}

export async function getHistoricalSpotPriceReadOnly(asset: string, at: number, toleranceMs = 1000): Promise<ReadOnlyResult<{ symbol: string; price: number; tradeAt: number }>> {
  const normalizedAsset = asset.toUpperCase();
  const symbol = validSymbol(`${normalizedAsset}USDT`);
  if (!symbol || !/^[A-Z0-9]{2,10}$/.test(normalizedAsset) || normalizedAsset === "USDT" || !Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(toleranceMs) || toleranceMs < 0 || toleranceMs > 5000) {
    return { ok: false, configured: hasBinanceCredentials(), serviceState: "unavailable", source: "unavailable", message: "자산의 체결 시각 환산 가격을 조회할 수 없습니다." };
  }
  try {
    const data = await publicSpotGet<BinanceSpotAggregateTrade[]>("/api/v3/aggTrades", {
      symbol, startTime: Math.max(0, at - toleranceMs), endTime: at + toleranceMs, limit: 1000,
    });
    const candidate = data.map((trade) => ({ price: Number(trade.p), tradeAt: trade.T }))
      .filter((trade) => Number.isFinite(trade.price) && trade.price > 0 && Number.isSafeInteger(trade.tradeAt))
      .sort((a, b) => Math.abs(a.tradeAt - at) - Math.abs(b.tradeAt - at))[0];
    if (!candidate || Math.abs(candidate.tradeAt - at) > toleranceMs) throw new Error("no close historical trade");
    return { ok: true, configured: hasBinanceCredentials(), serviceState: "read-only", source: "Binance public market data", message: "체결 시각에 가까운 Binance Spot aggregate trade 가격입니다.", data: { symbol, ...candidate } };
  } catch {
    return { ok: false, configured: hasBinanceCredentials(), serviceState: "unavailable", source: "unavailable", message: "체결 시각의 신뢰 가능한 환산 가격을 찾지 못했습니다." };
  }
}

function sanitizeSymbol(symbol = "BTCUSDT"): string {
  const cleaned = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return cleaned || "BTCUSDT";
}

function sanitizeInterval(interval = "1h"): string {
  return /^[0-9]+[mhdwM]$/.test(interval) ? interval : "1h";
}

function sanitizeLimit(limit = 100): number {
  return Math.max(1, Math.min(500, Number.isFinite(limit) ? Math.floor(limit) : 100));
}

export function getBinanceConfigStatus(): BinanceStatus {
  const config = getConfig();
  const env = getEnv();
  const configured = hasBinanceCredentials();

  return {
    configured,
    testnet: env.BINANCE_TESTNET,
    baseUrl: config.binance.futuresBaseUrl,
    readPermission: configured ? "미확인" : "미확인",
    futuresAccountRead: configured ? "미확인" : "미확인",
    orderPermissionBlocked: true,
    realOrderEngineConnected: false,
    serviceState: configured ? "read-only" : "unavailable",
    message: configured ? "Binance API 키가 설정되어 읽기 전용 확인 준비됨" : "Binance API 키가 없어 계좌 조회가 불가능합니다."
  };
}

export async function getFuturesAccountBalanceReadOnly(): Promise<ReadOnlyResult<BinanceFuturesBalance[]>> {
  if (!hasBinanceCredentials()) {
    return {
      ok: false,
      configured: false,
      serviceState: "unavailable",
      source: "unavailable",
      message: "인증 정보가 없어 Binance 잔액을 확인할 수 없습니다. 모의 잔액으로 대체하지 않았습니다."
    };
  }

  try {
    const data = await signedGet<BinanceFuturesBalance[]>("/fapi/v3/balance");
    return { ok: true, configured: true, serviceState: "read-only", source: "Binance read-only", message: "읽기 전용 실제 잔고", data };
  } catch {
    return { ok: false, configured: true, serviceState: "unavailable", source: "unavailable", message: "Binance 인증 잔액 조회에 실패했습니다. 모의 잔액으로 대체하지 않았습니다." };
  }
}

/** Public Spot price used only to size a Paper-only virtual BNB commission budget. */
export async function getSpotTickerPriceReadOnly(symbol: string): Promise<ReadOnlyResult<{ symbol: string; price: number }>> {
  const normalized = validSymbol(symbol);
  if (!normalized) return { ok: false, configured: hasBinanceCredentials(), serviceState: "unavailable", source: "unavailable", message: "Spot 기준 가격 종목이 올바르지 않습니다." };
  try {
    const data = await publicSpotGet<{ symbol: string; price: string }>("/api/v3/ticker/price", { symbol: normalized });
    const price = Number(data.price);
    if (data.symbol !== normalized || !Number.isFinite(price) || price <= 0) throw new Error("invalid spot ticker response");
    return { ok: true, configured: hasBinanceCredentials(), serviceState: "read-only", source: "Binance public market data", message: "Paper BNB 가정용 공개 Spot 가격", data: { symbol: normalized, price }, observedAt: Date.now() };
  } catch {
    return { ok: false, configured: hasBinanceCredentials(), serviceState: "unavailable", source: "unavailable", message: "Paper BNB 가정용 공개 Spot 가격을 확인하지 못했습니다." };
  }
}

export async function getFuturesAccountInfoReadOnly(): Promise<ReadOnlyResult<BinanceFuturesAccountInfo>> {
  if (!hasBinanceCredentials()) {
    return { ok: false, configured: false, serviceState: "unavailable", source: "unavailable", message: "인증 정보가 없어 Binance 계좌를 확인할 수 없습니다." };
  }

  try {
    const data = await signedGet<BinanceFuturesAccountInfo>("/fapi/v3/account");
    return { ok: true, configured: true, serviceState: "read-only", source: "Binance read-only", message: "Futures 계정 읽기 성공", data };
  } catch {
    return { ok: false, configured: true, serviceState: "unavailable", source: "unavailable", message: "Binance 인증 계좌 조회에 실패했습니다." };
  }
}

export async function getServerTime(): Promise<ReadOnlyResult<{ serverTime: number }>> {
  try {
    const data = await publicGet<{ serverTime: number }>("/fapi/v1/time");
    return { ok: true, configured: hasBinanceCredentials(), serviceState: "read-only", source: "Binance public market data", message: "Binance 서버 시간 조회 성공", data };
  } catch {
    return { ok: false, configured: hasBinanceCredentials(), serviceState: hasBinanceCredentials() ? "read-only" : "mock", source: "mock", message: "Binance 서버 시간 조회 실패" };
  }
}

export async function getMarketTicker(symbol = "BTCUSDT"): Promise<ReadOnlyResult<BinanceTicker24hr>> {
  try {
    const data = await publicGet<BinanceTicker24hr>("/fapi/v1/ticker/24hr", { symbol: sanitizeSymbol(symbol) });
    return { ok: true, configured: hasBinanceCredentials(), serviceState: "read-only", source: "Binance public market data", message: "Binance public market data", data };
  } catch {
    return { ok: false, configured: hasBinanceCredentials(), serviceState: hasBinanceCredentials() ? "read-only" : "mock", source: "mock", message: "mock market data" };
  }
}

export async function getAllMarketTickers(): Promise<ReadOnlyResult<BinanceTicker24hr[]>> {
  try {
    const data = await publicGet<BinanceTicker24hr[]>("/fapi/v1/ticker/24hr");
    return { ok: true, configured: hasBinanceCredentials(), serviceState: "read-only", source: "Binance public market data", message: "Binance public market data", data };
  } catch {
    return { ok: false, configured: hasBinanceCredentials(), serviceState: hasBinanceCredentials() ? "read-only" : "mock", source: "mock", message: "mock market data" };
  }
}

export async function getKlines(symbol = "BTCUSDT", interval = "1h", limit = 100): Promise<ReadOnlyResult<BinanceKline[]>> {
  return getKlinesRange(symbol, interval, limit);
}

/**
 * Public market-data klines with optional startTime/endTime (ms).
 * Does not require account credentials. Never places orders.
 */
export async function getKlinesRange(
  symbol = "BTCUSDT",
  interval = "1h",
  limit = 100,
  startTime?: number,
  endTime?: number,
  signal?: AbortSignal,
): Promise<ReadOnlyResult<BinanceKline[]>> {
  try {
    const params: Record<string, string | number | boolean | undefined> = {
      symbol: sanitizeSymbol(symbol),
      interval: sanitizeInterval(interval),
      limit: Math.max(1, Math.min(1500, Number.isFinite(limit) ? Math.floor(limit) : 100))
    };
    if (startTime != null && Number.isFinite(startTime)) params.startTime = Math.floor(startTime);
    if (endTime != null && Number.isFinite(endTime)) params.endTime = Math.floor(endTime);
    const data = await publicGet<BinanceKline[]>("/fapi/v1/klines", params, signal);
    return {
      ok: true,
      configured: hasBinanceCredentials(),
      serviceState: "read-only",
      source: "Binance public market data",
      message: "Binance public market data",
      data
    };
  } catch (error) {
    return {
      ok: false,
      configured: hasBinanceCredentials(),
      serviceState: hasBinanceCredentials() ? "read-only" : "mock",
      source: "mock",
      message: error instanceof Error ? error.message : "klines fetch failed"
    };
  }
}

export async function getBookTicker(symbol: string): Promise<ReadOnlyResult<BinanceBookTicker>> {
  try {
    const data = await publicGet<BinanceBookTicker>("/fapi/v1/ticker/bookTicker", { symbol: sanitizeSymbol(symbol) });
    return { ok: true, configured: hasBinanceCredentials(), serviceState: "read-only", source: "Binance public market data", message: "book ticker", data };
  } catch {
    return { ok: false, configured: hasBinanceCredentials(), serviceState: "mock", source: "mock", message: "book ticker failed" };
  }
}

export async function getPremiumIndex(symbol: string): Promise<ReadOnlyResult<BinancePremiumIndex>> {
  try {
    const data = await publicGet<BinancePremiumIndex>("/fapi/v1/premiumIndex", { symbol: sanitizeSymbol(symbol) });
    return { ok: true, configured: hasBinanceCredentials(), serviceState: "read-only", source: "Binance public market data", message: "funding index", data, observedAt: Date.now() };
  } catch {
    return { ok: false, configured: hasBinanceCredentials(), serviceState: "mock", source: "mock", message: "funding index failed" };
  }
}

/** Batch premium index for all symbols — avoids per-symbol funding calls during market refresh. */
export async function getAllPremiumIndexes(): Promise<ReadOnlyResult<BinancePremiumIndex[]>> {
  try {
    const data = await publicGet<BinancePremiumIndex[]>("/fapi/v1/premiumIndex");
    return {
      ok: true,
      configured: hasBinanceCredentials(),
      serviceState: "read-only",
      source: "Binance public market data",
      message: "all premium indexes",
      data
    };
  } catch {
    return {
      ok: false,
      configured: hasBinanceCredentials(),
      serviceState: hasBinanceCredentials() ? "read-only" : "mock",
      source: "mock",
      message: "all premium indexes failed"
    };
  }
}

export async function getExchangeInfo(): Promise<ReadOnlyResult<BinanceExchangeInfo>> {
  try {
    const data = await publicGet<BinanceExchangeInfo>("/fapi/v1/exchangeInfo");
    return { ok: true, configured: hasBinanceCredentials(), serviceState: "read-only", source: "Binance public market data", message: "exchange info", data };
  } catch {
    return { ok: false, configured: hasBinanceCredentials(), serviceState: "mock", source: "mock", message: "exchange info failed" };
  }
}

export async function getPositionRisk(symbol?: string): Promise<ReadOnlyResult<BinancePositionRisk[]>> {
  if (!hasBinanceCredentials()) {
    return { ok: false, configured: false, serviceState: "unavailable", source: "unavailable", message: "인증 정보가 없어 Binance 포지션을 확인할 수 없습니다." };
  }
  try {
    const params = symbol ? { symbol: sanitizeSymbol(symbol) } : {};
    const data = await signedGet<BinancePositionRisk[]>("/fapi/v3/positionRisk", params);
    return { ok: true, configured: true, serviceState: "read-only", source: "Binance read-only", message: "position risk", data };
  } catch {
    return { ok: false, configured: true, serviceState: "unavailable", source: "unavailable", message: "Binance 포지션 조회에 실패했습니다." };
  }
}

/** Current per-symbol leverage and margin mode, including flat symbols. GET /fapi/v1/symbolConfig is read-only. */
export async function getFuturesSymbolConfigurationReadOnly(symbol: string): Promise<ReadOnlyResult<BinanceSymbolConfiguration>> {
  const normalized = validSymbol(symbol);
  if (!hasBinanceCredentials()) {
    return { ok: false, configured: false, serviceState: "unavailable", source: "unavailable", message: "인증 정보가 없어 심볼별 레버리지·증거금 방식을 확인할 수 없습니다." };
  }
  if (!normalized) {
    return { ok: false, configured: true, serviceState: "unavailable", source: "unavailable", message: "심볼별 설정 조회 심볼이 올바르지 않습니다." };
  }
  try {
    const rows = await signedGet<BinanceSymbolConfiguration[]>("/fapi/v1/symbolConfig", { symbol: normalized });
    const row = Array.isArray(rows) ? rows.find((item) => item.symbol === normalized) : undefined;
    if (!row || !Number.isSafeInteger(Number(row.leverage)) || Number(row.leverage) <= 0
      || !["ISOLATED", "CROSSED"].includes(String(row.marginType).toUpperCase())
      || typeof row.isAutoAddMargin !== "boolean") {
      throw new Error("invalid symbolConfig response");
    }
    return {
      ok: true, configured: true, serviceState: "read-only", source: "Binance read-only",
      message: "Binance symbolConfig에서 현재 심볼 레버리지와 증거금 방식을 읽었습니다.",
      data: { ...row, leverage: Number(row.leverage), marginType: String(row.marginType).toUpperCase() },
      observedAt: Date.now(),
    };
  } catch {
    return { ok: false, configured: true, serviceState: "unavailable", source: "unavailable", message: "Binance 심볼 설정을 확인할 수 없습니다." };
  }
}

export async function getOpenOrders(symbol?: string): Promise<ReadOnlyResult<BinanceOrderResponse[]>> {
  if (!hasBinanceCredentials()) {
    return { ok: false, configured: false, serviceState: "unavailable", source: "unavailable", message: "인증 정보가 없어 미체결 주문을 확인할 수 없습니다." };
  }
  try {
    const params = symbol ? { symbol: sanitizeSymbol(symbol) } : {};
    const data = await signedGet<BinanceOrderResponse[]>("/fapi/v1/openOrders", params);
    return { ok: true, configured: true, serviceState: "read-only", source: "Binance read-only", message: "open orders", data };
  } catch {
    return { ok: false, configured: true, serviceState: "unavailable", source: "unavailable", message: "Binance 미체결 주문 조회에 실패했습니다." };
  }
}

/** Read-only reconciliation for an existing client order id; never submits or retries an order. */
export async function getOrderByClientOrderIdReadOnly(
  symbol: string,
  clientOrderId: string,
): Promise<ReadOnlyResult<BinanceOrderResponse>> {
  const normalizedSymbol = sanitizeSymbol(symbol);
  if (!hasBinanceCredentials() || !/^[A-Za-z0-9_-]{8,36}$/.test(clientOrderId)) {
    return { ok: false, configured: hasBinanceCredentials(), serviceState: "unavailable", source: "unavailable", message: "저장된 주문 식별자를 읽기 전용으로 확인할 수 없습니다." };
  }
  try {
    const data = await signedGet<BinanceOrderResponse>("/fapi/v1/order", { symbol: normalizedSymbol, origClientOrderId: clientOrderId });
    if (data.symbol !== normalizedSymbol || data.clientOrderId !== clientOrderId || !Number.isFinite(Number(data.executedQty))) {
      throw new Error("invalid order reconciliation response");
    }
    return { ok: true, configured: true, serviceState: "read-only", source: "Binance read-only", message: "기존 clientOrderId의 거래소 주문 상태 읽기 성공", data };
  } catch {
    return { ok: false, configured: true, serviceState: "unavailable", source: "unavailable", message: "기존 주문 상태를 거래소에서 확인하지 못했습니다. 재주문하지 않았습니다." };
  }
}

export async function getOpenAlgoOrders(symbol?: string): Promise<ReadOnlyResult<BinanceAlgoOrderResponse[]>> {
  if (!hasBinanceCredentials()) {
    return { ok: false, configured: false, serviceState: "unavailable", source: "unavailable", message: "인증 정보가 없어 보호 주문을 확인할 수 없습니다." };
  }
  try {
    const params = symbol ? { symbol, algoType: "CONDITIONAL" } : { algoType: "CONDITIONAL" };
    const data = await signedGet<BinanceAlgoOrderResponse[]>("/fapi/v1/openAlgoOrders", params);
    if (!Array.isArray(data)) throw new Error("invalid algo order response");
    return { ok: true, configured: true, serviceState: "read-only", source: "Binance read-only", message: "open conditional algo orders", data };
  } catch {
    return { ok: false, configured: true, serviceState: "unavailable", source: "unavailable", message: "Binance 보호 주문 조회에 실패했습니다." };
  }
}

/** Read-only reconciliation for an existing USDⓈ-M conditional order client ID. Never submits or retries. */
export async function getAlgoOrderByClientAlgoIdReadOnly(
  symbol: string,
  clientAlgoId: string,
): Promise<ReadOnlyResult<BinanceAlgoOrderResponse>> {
  const normalizedSymbol = validSymbol(symbol);
  if (!hasBinanceCredentials() || !normalizedSymbol || !/^[A-Za-z0-9_-]{8,36}$/.test(clientAlgoId)) {
    return { ok: false, configured: hasBinanceCredentials(), serviceState: "unavailable", source: "unavailable", message: "저장된 보호 주문 식별자를 읽기 전용으로 확인할 수 없습니다." };
  }
  try {
    const data = await signedGet<BinanceAlgoOrderResponse>("/fapi/v1/algoOrder", { symbol: normalizedSymbol, clientAlgoId });
    if (data.symbol !== normalizedSymbol || data.clientAlgoId !== clientAlgoId || !Number.isSafeInteger(Number(data.algoId))
      || !Number.isFinite(Number(data.triggerPrice)) || typeof data.algoStatus !== "string") throw new Error("invalid Algo order reconciliation response");
    return { ok: true, configured: true, serviceState: "read-only", source: "Binance read-only", message: "기존 보호 주문 clientAlgoId 상태를 읽었습니다.", data };
  } catch {
    return { ok: false, configured: true, serviceState: "unavailable", source: "unavailable", message: "기존 보호 주문 상태를 거래소에서 확인하지 못했습니다. 재주문하지 않았습니다." };
  }
}

export async function getPositionModeReadOnly(): Promise<ReadOnlyResult<{ dualSidePosition: boolean }>> {
  if (!hasBinanceCredentials()) {
    return { ok: false, configured: false, serviceState: "unavailable", source: "unavailable", message: "인증 정보가 없어 포지션 모드를 확인할 수 없습니다." };
  }
  try {
    const data = await signedGet<{ dualSidePosition: boolean }>("/fapi/v1/positionSide/dual");
    if (typeof data.dualSidePosition !== "boolean") throw new Error("invalid position mode response");
    return { ok: true, configured: true, serviceState: "read-only", source: "Binance read-only", message: "position mode", data };
  } catch {
    return { ok: false, configured: true, serviceState: "unavailable", source: "unavailable", message: "Binance 포지션 모드 조회에 실패했습니다." };
  }
}

export async function getFuturesAccountConfigurationReadOnly(): Promise<ReadOnlyResult<{
  canTrade: boolean;
  dualSidePosition: boolean;
  multiAssetsMargin: boolean;
}>> {
  if (!hasBinanceCredentials()) {
    return { ok: false, configured: false, serviceState: "unavailable", source: "unavailable", message: "인증 정보가 없어 Futures 계정 설정을 확인할 수 없습니다." };
  }
  try {
    const data = await signedGet<{ canTrade: boolean; dualSidePosition: boolean; multiAssetsMargin: boolean }>("/fapi/v1/accountConfig");
    if (typeof data.canTrade !== "boolean" || typeof data.dualSidePosition !== "boolean" || typeof data.multiAssetsMargin !== "boolean") {
      throw new Error("invalid futures account configuration response");
    }
    return { ok: true, configured: true, serviceState: "read-only", source: "Binance read-only", message: "Futures account configuration", data };
  } catch {
    return { ok: false, configured: true, serviceState: "unavailable", source: "unavailable", message: "Binance Futures 계정 설정 조회에 실패했습니다." };
  }
}

/**
 * Trading capability uses accountConfig as the authoritative current source.
 * The documented V2 account canTrade flag is retained as optional corroboration:
 * an explicit contradiction fails closed, while V2 failure does not override
 * a valid accountConfig response. V3 account's undocumented canTrade is ignored.
 */
export async function getFuturesTradingCapabilityReadOnly(): Promise<ReadOnlyResult<{
  canTrade: boolean;
  accountConfigurationCanTrade: boolean;
  accountV2CanTrade: boolean | null;
  contradictory: boolean;
  dualSidePosition: boolean;
  multiAssetsMargin: boolean;
}>> {
  const [configuration, v2Account] = await Promise.all([
    getFuturesAccountConfigurationReadOnly(),
    (async () => {
      if (!hasBinanceCredentials()) return null;
      try {
        const data = await signedGet<{ canTrade?: unknown }>("/fapi/v2/account");
        return typeof data.canTrade === "boolean" ? data.canTrade : null;
      } catch { return null; }
    })(),
  ]);
  if (!configuration.ok || !configuration.data) {
    return { ...configuration, ok: false, data: undefined, message: "Binance accountConfig.canTrade를 확인하지 못해 계정 거래 가능 여부를 검증할 수 없습니다." };
  }
  const contradictory = v2Account !== null && v2Account !== configuration.data.canTrade;
  return {
    ...configuration,
    data: {
      canTrade: configuration.data.canTrade && v2Account !== false,
      accountConfigurationCanTrade: configuration.data.canTrade,
      accountV2CanTrade: v2Account,
      contradictory,
      dualSidePosition: configuration.data.dualSidePosition,
      multiAssetsMargin: configuration.data.multiAssetsMargin,
    },
    message: contradictory
      ? "문서화된 Futures 계정 capability 응답이 서로 달라 신규 노출은 차단됩니다."
      : "Futures 계정 거래 가능 여부는 accountConfig 기준으로 확인했습니다.",
  };
}

export async function getReadOnlyHealth() {
  const [serverTime, balance, account, market] = await Promise.all([
    getServerTime(),
    getFuturesAccountBalanceReadOnly(),
    getFuturesAccountInfoReadOnly(),
    getMarketTicker("BTCUSDT")
  ]);
  const configured = hasBinanceCredentials();

  return {
    ...getBinanceConfigStatus(),
    readPermission: configured && balance.ok ? "정상" : configured ? "오류" : "미확인",
    futuresAccountRead: configured && account.ok ? "정상" : configured ? "오류" : "미확인",
    balance,
    account,
    serverTime,
    market,
    orderPermissionBlocked: true,
    realOrderEngineConnected: false,
    liveExecutionBlocked: true
  };
}
