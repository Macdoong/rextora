import { getConfig } from "../config";
import { getEnv } from "../env";
import {
  evaluateExternalSideEffectPolicy,
  recordActualOutboundTransportInvocation,
} from "../storage/externalSideEffectGuard";
import { noteExchangeOrderAttempt } from "./exchangeOrderAttemptLedger";
import { buildQueryString, buildSignedQuery } from "./binanceSigner";

export class BinanceHttpError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly code?: number,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "BinanceHttpError";
  }
}

function requireCredentials(): { apiKey: string; apiSecret: string } {
  const policy = evaluateExternalSideEffectPolicy("exchange_api", {
    mockTransport: globalThis.fetch,
  });
  if (!policy.allowed) {
    throw new BinanceHttpError(`${policy.code}: ${policy.messageKo}`, 403);
  }
  const env = getEnv();
  if (!env.BINANCE_API_KEY || !env.BINANCE_API_SECRET) {
    throw new BinanceHttpError("Binance API credentials are not configured");
  }
  return { apiKey: env.BINANCE_API_KEY, apiSecret: env.BINANCE_API_SECRET };
}

const PUBLIC_FUTURES_MARKET_PATHS = new Set<string>([
  "/fapi/v1/time",
  "/fapi/v1/ping",
  "/fapi/v1/exchangeInfo",
  "/fapi/v1/ticker/24hr",
  "/fapi/v1/ticker/bookTicker",
  "/fapi/v1/ticker/price",
  "/fapi/v1/klines",
  "/fapi/v1/continuousKlines",
  "/fapi/v1/premiumIndex",
  "/fapi/v1/fundingRate",
  "/fapi/v1/aggTrades",
  "/fapi/v1/depth",
]);

const PUBLIC_SPOT_MARKET_PATHS = new Set<string>([
  "/api/v3/aggTrades",
  "/api/v3/ticker/price",
]);

function isNextBuildPhase(): boolean {
  return (
    process.env.NEXT_PHASE === "phase-production-build" ||
    process.env.npm_lifecycle_event === "build"
  );
}

function hasApiKeyHeader(headers?: HeadersInit): boolean {
  if (!headers) return false;
  const normalized = new Headers(headers);
  return normalized.has("x-mbx-apikey");
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal,
  transport: "exchange_api" | "public_market_data" = "exchange_api",
): Promise<Response> {
  if (isNextBuildPhase()) {
    throw new BinanceHttpError(
      "EXTERNAL_SIDE_EFFECT_BLOCKED_IN_BUILD: Next.js 빌드 단계에서는 외부 요청이 차단됩니다.",
      403,
    );
  }
  if (transport === "public_market_data") {
    const method = (init.method ?? "GET").toUpperCase();
    if (method !== "GET" || hasApiKeyHeader(init.headers)) {
      throw new BinanceHttpError(
        "PUBLIC_MARKET_READ_ONLY_VIOLATION: 공개 시세 경로는 비인증 GET 요청만 허용됩니다.",
        403,
      );
    }
  }
  const policy = evaluateExternalSideEffectPolicy(transport, {
    mockTransport: globalThis.fetch,
  });
  if (!policy.allowed) {
    throw new BinanceHttpError(`${policy.code}: ${policy.messageKo}`, 403);
  }
  const controller = new AbortController();
  const abortFromExternal = () => controller.abort(externalSignal?.reason);
  if (externalSignal?.aborted) abortFromExternal();
  else externalSignal?.addEventListener("abort", abortFromExternal, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    if (!policy.mocked) recordActualOutboundTransportInvocation(transport);
    return await fetch(url, { ...init, signal: controller.signal, cache: "no-store" });
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener("abort", abortFromExternal);
  }
}

async function parseJson<T>(response: Response): Promise<T> {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof (payload as { msg?: string })?.msg === "string" ? (payload as { msg: string }).msg : `HTTP ${response.status}`;
    const code = typeof (payload as { code?: number })?.code === "number" ? (payload as { code: number }).code : undefined;
    const retryAfter = response.headers.get("retry-after");
    const retryAfterSeconds = retryAfter == null ? null : Number(retryAfter);
    const retryAfterDate = retryAfter != null && retryAfterSeconds != null && Number.isFinite(retryAfterSeconds)
      ? null
      : retryAfter == null ? null : Date.parse(retryAfter);
    const retryAfterMs = retryAfterSeconds != null && Number.isFinite(retryAfterSeconds)
      ? Math.max(0, retryAfterSeconds * 1_000)
      : retryAfterDate != null && Number.isFinite(retryAfterDate)
        ? Math.max(0, retryAfterDate - Date.now())
        : undefined;
    throw new BinanceHttpError(message, response.status, code, retryAfterMs);
  }
  return payload as T;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * GET a public (unauthenticated) market-data endpoint. Retries on transient failures.
 * Never used for account or order data.
 */
export async function publicGet<T>(
  path: string,
  params: Record<string, string | number | boolean | undefined> = {},
  signal?: AbortSignal,
): Promise<T> {
  if (!PUBLIC_FUTURES_MARKET_PATHS.has(path)) {
    throw new BinanceHttpError(`PUBLIC_MARKET_PATH_NOT_ALLOWED: 허용되지 않은 공개 시세 경로입니다 (${path}).`, 403);
  }
  const config = getConfig();
  const query = buildQueryString(params);
  const url = `${config.binance.publicMarketBaseUrl}${path}${query ? `?${query}` : ""}`;

  let lastError: unknown;
  for (let attempt = 0; attempt <= config.binance.maxRetries; attempt += 1) {
    try {
      const response = await fetchWithTimeout(url, { method: "GET" }, config.binance.timeoutMs, signal, "public_market_data");
      return await parseJson<T>(response);
    } catch (error) {
      lastError = error;
      if (signal?.aborted) throw error;
      // Do not retry policy/build/path blocks or exchange-enforced 418/429 cooldowns.
      if (
        error instanceof BinanceHttpError &&
        (error.status === 403 || error.status === 418 || error.status === 429)
      ) throw error;
      if (attempt < config.binance.maxRetries) await sleep(250 * (attempt + 1));
    }
  }
  throw lastError instanceof Error ? lastError : new BinanceHttpError("Binance public request failed");
}

/** Public Spot market-data read used only for timestamped historical asset valuation. */
export async function publicSpotGet<T>(
  path: "/api/v3/aggTrades" | "/api/v3/ticker/price",
  params: Record<string, string | number | boolean | undefined> = {},
): Promise<T> {
  if (!PUBLIC_SPOT_MARKET_PATHS.has(path)) {
    throw new BinanceHttpError(`PUBLIC_MARKET_PATH_NOT_ALLOWED: 허용되지 않은 공개 현물 시세 경로입니다 (${path}).`, 403);
  }
  const config = getConfig();
  const query = buildQueryString(params);
  const url = `${config.binance.publicSpotBaseUrl}${path}${query ? `?${query}` : ""}`;
  const response = await fetchWithTimeout(url, { method: "GET" }, 7_000, undefined, "public_market_data");
  return parseJson<T>(response);
}

/**
 * GET a signed, API-key-authenticated read-only endpoint (account/balance/position info).
 * Retries on transient failures — safe because reads have no side effects.
 */
export async function signedGet<T>(path: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<T> {
  const { apiKey, apiSecret } = requireCredentials();
  const config = getConfig();
  const query = buildSignedQuery(params, apiSecret, config.binance.recvWindowMs);
  const url = `${config.binance.futuresBaseUrl}${path}?${query}`;

  let lastError: unknown;
  for (let attempt = 0; attempt <= config.binance.maxRetries; attempt += 1) {
    try {
      const response = await fetchWithTimeout(url, { method: "GET", headers: { "X-MBX-APIKEY": apiKey } }, config.binance.timeoutMs);
      return await parseJson<T>(response);
    } catch (error) {
      lastError = error;
      if (attempt < config.binance.maxRetries) await sleep(250 * (attempt + 1));
    }
  }
  throw lastError instanceof Error ? lastError : new BinanceHttpError("Binance signed read request failed");
}

/** Read the API-key permission flags from Binance's read-only Wallet USER_DATA endpoint.
 * The endpoint is mainnet-only; it never falls back to the USDⓈ-M Futures host. */
export async function signedApiRestrictionsGet<T>(): Promise<T> {
  const { apiKey, apiSecret } = requireCredentials();
  const config = getConfig();
  if (config.binance.testnet) throw new BinanceHttpError("API-key restrictions are only read from the configured Binance mainnet key");
  const query = buildSignedQuery({}, apiSecret, config.binance.recvWindowMs);
  const url = `https://api.binance.com/sapi/v1/account/apiRestrictions?${query}`;
  const response = await fetchWithTimeout(url, { method: "GET", headers: { "X-MBX-APIKEY": apiKey } }, config.binance.timeoutMs);
  return parseJson<T>(response);
}

/**
 * Signed, state-changing request (order placement/cancellation, leverage, margin type).
 * INTENTIONALLY has NO retry logic — a retried order/cancel request could duplicate or
 * race a real trade action. Callers (binanceTradeService.ts) are additionally required to
 * hold a verified LiveExecutionContext before this function is ever reached.
 */
export async function signedRequest<T>(
  method: "POST" | "DELETE" | "PUT",
  path: string,
  params: Record<string, string | number | boolean | undefined> = {}
): Promise<T> {
  noteExchangeOrderAttempt(`signedRequest:${method}:${path}`);
  const { apiKey, apiSecret } = requireCredentials();
  const config = getConfig();
  const query = buildSignedQuery(params, apiSecret, config.binance.recvWindowMs);
  const url = `${config.binance.futuresBaseUrl}${path}?${query}`;

  const response = await fetchWithTimeout(url, { method, headers: { "X-MBX-APIKEY": apiKey } }, config.binance.timeoutMs);
  return parseJson<T>(response);
}

/** API-key-only request (no signature) used for user data stream listen keys. */
export async function keyOnlyRequest<T>(method: "POST" | "PUT" | "DELETE", path: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<T> {
  const { apiKey } = requireCredentials();
  const config = getConfig();
  const query = buildQueryString(params);
  const url = `${config.binance.futuresBaseUrl}${path}${query ? `?${query}` : ""}`;

  const response = await fetchWithTimeout(url, { method, headers: { "X-MBX-APIKEY": apiKey } }, config.binance.timeoutMs);
  return parseJson<T>(response);
}
