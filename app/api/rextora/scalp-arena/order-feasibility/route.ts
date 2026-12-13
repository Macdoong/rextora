import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { requireAuthenticatedUser } from "@/src/lib/rextora/auth/requireUser";
import { getExchangeInfo, getPremiumIndex } from "@/src/lib/rextora/binance/binanceReadOnlyService";
import { getSymbolInfo, extractSymbolFilters } from "@/src/lib/rextora/binance/binanceExchangeFilters";
import { getMarketDataSnapshot, refreshMarketData } from "@/src/lib/rextora/marketDataStore";
import { ensureArenaLivePreferences } from "@/src/lib/rextora/scalpArena/store";
import { applyArenaLivePreferences } from "@/src/lib/rextora/scalpArena/arenaSettings";
import { getArenaLiveAccountSnapshot } from "@/src/lib/rextora/scalpArena/liveAccount";
import { getRextoraSettings } from "@/src/lib/rextora/settings/settingsService";
import { arenaRequestOwner } from "@/src/lib/rextora/scalpArena/requestScope";
import { calculateArenaOrderFeasibility } from "@/src/lib/rextora/scalpArena/orderFeasibility";

export const dynamic = "force-dynamic";

/** Authenticated, read-only sizing estimate. It never changes account or order state. */
export async function GET(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const startedAt = Date.now();
  const url = new URL(request.url);
  const symbol = (url.searchParams.get("symbol") ?? "BTCUSDT").toUpperCase();
  if (!/^[A-Z0-9]{5,24}$/.test(symbol)) return apiErrorResponse("유효한 USDⓈ-M 심볼이 필요합니다.", Date.now() - startedAt, 400);

  try {
    const ownerUserId = arenaRequestOwner(auth.user.userId, url.searchParams.get("isolation"));
    const global = getRextoraSettings();
    const record = ensureArenaLivePreferences(ownerUserId, global);
    if (!record.livePreferences) throw new Error("ARENA_LIVE_SETTINGS_MISSING");
    const settings = applyArenaLivePreferences(global, record.livePreferences);
    const [, account, exchange, premium] = await Promise.all([
      refreshMarketData({ force: true }),
      getArenaLiveAccountSnapshot(),
      getExchangeInfo(),
      getPremiumIndex(symbol),
    ]);
    const market = getMarketDataSnapshot();
    const coin = market.coins.find((item) => item.symbol === symbol);
    const referencePrice = market.source === "real" && !market.stale && coin && Number.isFinite(coin.price) && coin.price > 0
      ? coin.price : null;
    const markPrice = premium.ok && premium.source === "Binance public market data" && premium.data?.symbol === symbol
      && Number.isFinite(Number(premium.data.markPrice)) && Number(premium.data.markPrice) > 0
      && typeof premium.data.time === "number" && Number.isSafeInteger(premium.data.time) && Math.abs(Date.now() - premium.data.time) <= 15_000
      ? Number(premium.data.markPrice) : null;
    const symbolInfo = exchange.ok && exchange.data ? getSymbolInfo(symbol, exchange.data) : undefined;
    const marketFilters = symbolInfo ? extractSymbolFilters(symbolInfo, "MARKET") : null;
    const constraints = marketFilters && [marketFilters.minQty, marketFilters.maxQty, marketFilters.stepSize, marketFilters.minNotional].every((value) => Number.isFinite(value) && value > 0)
      ? { minQuantity: marketFilters.minQty, maxQuantity: marketFilters.maxQty, quantityStep: marketFilters.stepSize, minNotional: marketFilters.minNotional }
      : null;
    const accountSnapshotAge = account.observedAt ? Date.now() - Date.parse(account.observedAt) : Number.NaN;
    const availableBalance = account.status === "connected" && account.account
      && Number.isFinite(accountSnapshotAge) && accountSnapshotAge >= -5_000 && accountSnapshotAge <= 30_000
      ? account.account.availableBalance : null;
    const result = calculateArenaOrderFeasibility({
      orderSizeMode: settings.execution.positionSizeMode,
      fixedOrderNotional: settings.execution.fixedOrderUsdt,
      orderSizePercent: settings.execution.positionSizePct,
      availableBalance,
      maxPositionNotional: settings.risk.maxPositionNotionalUsdt,
      maxPositionBalancePercent: settings.risk.maxPositionSizePct,
      requestedLeverage: settings.execution.defaultLeverage || settings.trading.defaultLeverage,
      referencePrice,
      markPrice,
      constraints,
    });
    return apiJsonResponse({
      symbol,
      result,
      market: {
        source: referencePrice == null ? "unavailable" : "Binance public market data / Rextora market feed",
        referencePrice,
        observedAt: referencePrice == null ? null : new Date(market.updatedAt).toISOString(),
        markPrice,
        markObservedAt: markPrice == null ? null : new Date(premium.data!.time!).toISOString(),
        markSource: markPrice == null ? "unavailable" : "Binance premium index mark price",
      },
      exchangeRules: constraints ? {
        source: "Binance USDⓈ-M exchangeInfo",
        orderType: "MARKET",
        priceFilter: [marketFilters!.minPrice, marketFilters!.maxPrice, marketFilters!.tickSize].every(Number.isFinite) ? {
          minimumPrice: marketFilters!.minPrice,
          maximumPrice: marketFilters!.maxPrice,
          tickSize: marketFilters!.tickSize,
        } : null,
        ...constraints,
      } : null,
      account: {
        status: availableBalance == null ? "unavailable" : "authenticated-read-only",
        availableBalance,
        unit: account.status === "connected" && account.account ? account.account.unit : null,
        observedAt: availableBalance == null ? null : account.observedAt,
        message: availableBalance == null ? account.message : "Binance 인증 가용 잔액 · 30초 이내 조회",
      },
      globalRiskCeilings: {
        maxPositionNotionalUsdt: global.risk.maxPositionNotionalUsdt,
        maxPositionSizePct: global.risk.maxPositionSizePct,
      },
      assumptions: [
        "계산은 현재 설정·잔액·시장 시세 기준이며 체결 보장이 아닙니다.",
        "시장가 수량은 현재 기준 가격으로 stepSize 내림 계산합니다.",
        "Binance MIN_NOTIONAL 시장가 검사는 mark price를 사용합니다.",
        "실제 진입 시 기존 Live 실행 엔진이 잔액·전역/세션 위험 한도·거래소 규칙을 다시 확인합니다.",
      ],
      readOnly: true,
      actualOrderExecutionVerified: false,
    }, { source: "scalp-arena-order-feasibility-read-only", durationMs: Date.now() - startedAt, cached: false });
  } catch (error) {
    return apiErrorResponse(error instanceof Error ? error.message : "Arena 주문 가능 크기를 계산하지 못했습니다.", Date.now() - startedAt, 500);
  }
}
