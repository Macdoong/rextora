import type { BinanceExchangeInfo, BinanceExchangeSymbol } from "./binanceTypes";

export interface SymbolFilters {
  quantityPrecision: number;
  pricePrecision: number;
  stepSize: number;
  tickSize: number;
  minPrice: number;
  maxPrice: number;
  minQty: number;
  maxQty: number;
  minNotional: number;
}

export function getSymbolInfo(symbol: string, exchangeInfo: BinanceExchangeInfo): BinanceExchangeSymbol | undefined {
  return exchangeInfo.symbols.find((s) => s.symbol === symbol.toUpperCase() && s.status === "TRADING");
}

export function extractSymbolFilters(symbolInfo: BinanceExchangeSymbol, orderType: "MARKET" | "LIMIT" = "LIMIT"): SymbolFilters {
  const lotType = orderType === "MARKET" ? "MARKET_LOT_SIZE" : "LOT_SIZE";
  const lot = symbolInfo.filters.find((f) => f.filterType === lotType);
  const price = symbolInfo.filters.find((f) => f.filterType === "PRICE_FILTER");
  const minNotional = symbolInfo.filters.find((f) => f.filterType === "MIN_NOTIONAL");
  const numeric = (value: unknown): number => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : Number.NaN;
  };
  return {
    quantityPrecision: symbolInfo.quantityPrecision,
    pricePrecision: symbolInfo.pricePrecision,
    // Missing exchange rules remain unknown; never invent a fallback quantity,
    // price tick, maximum, or minimum notional.
    stepSize: numeric(lot?.stepSize),
    tickSize: numeric(price?.tickSize),
    minPrice: numeric(price?.minPrice),
    maxPrice: numeric(price?.maxPrice),
    minQty: numeric(lot?.minQty),
    maxQty: numeric(lot?.maxQty),
    minNotional: numeric(minNotional?.notional),
  };
}

function floorToStep(value: number, step: number, origin = 0, precisionOverride?: number): number {
  if (step <= 0) return value;
  const precision = precisionOverride ?? Math.max(0, (step.toString().split(".")[1] ?? "").length);
  const normalized = origin + Math.floor((value - origin) / step + 1e-12) * step;
  return Number(normalized.toFixed(precision));
}

export function normalizeQuantity(quantity: number, filters: SymbolFilters): number {
  if (!Number.isFinite(quantity) || !Number.isFinite(filters.stepSize) || filters.stepSize <= 0
    || !Number.isFinite(filters.minQty) || filters.minQty <= 0
    || !Number.isFinite(filters.maxQty) || filters.maxQty < filters.minQty
    || !Number.isSafeInteger(filters.quantityPrecision) || filters.quantityPrecision < 0) return 0;
  const normalized = floorToStep(quantity, filters.stepSize, filters.minQty);
  if (!Number.isFinite(normalized) || normalized < filters.minQty || normalized > filters.maxQty) return 0;
  return Number(normalized.toFixed(filters.quantityPrecision));
}

export function normalizePrice(price: number, filters: SymbolFilters): number {
  if (!Number.isFinite(price) || !Number.isFinite(filters.tickSize) || filters.tickSize <= 0
    || !Number.isFinite(filters.minPrice) || filters.minPrice <= 0
    || !Number.isFinite(filters.maxPrice) || filters.maxPrice < filters.minPrice
    || price < filters.minPrice || price > filters.maxPrice) return Number.NaN;
  return floorToStep(price, filters.tickSize, filters.minPrice, filters.pricePrecision);
}

export function validateOrderNotional(quantity: number, price: number, filters: SymbolFilters): boolean {
  return Number.isFinite(quantity) && Number.isFinite(price) && price > 0
    && Number.isFinite(filters.minQty) && Number.isFinite(filters.maxQty)
    && quantity >= filters.minQty && quantity <= filters.maxQty
    && Number.isFinite(filters.stepSize) && filters.stepSize > 0
    && Math.abs(quantity - floorToStep(quantity, filters.stepSize, filters.minQty)) < Math.max(1e-12, filters.stepSize * 1e-9)
    && Number.isFinite(filters.minNotional) && filters.minNotional > 0
    && quantity * price >= filters.minNotional;
}
