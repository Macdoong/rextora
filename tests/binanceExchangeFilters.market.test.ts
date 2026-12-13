import { describe, expect, it } from "vitest";
import { extractSymbolFilters, normalizePrice, normalizeQuantity, validateOrderNotional } from "../src/lib/rextora/binance/binanceExchangeFilters";
import type { BinanceExchangeSymbol } from "../src/lib/rextora/binance/binanceTypes";

const symbol: BinanceExchangeSymbol = {
  symbol: "BTCUSDT", status: "TRADING", quoteAsset: "USDT", contractType: "PERPETUAL", quantityPrecision: 3, pricePrecision: 2,
  filters: [
    { filterType: "LOT_SIZE", minQty: "0.001", maxQty: "1000", stepSize: "0.001" },
    { filterType: "MARKET_LOT_SIZE", minQty: "0.001", maxQty: "120", stepSize: "0.001" },
    { filterType: "PRICE_FILTER", minPrice: "0.1", maxPrice: "5000000", tickSize: "0.1" },
    { filterType: "MIN_NOTIONAL", notional: "50", applyToMarket: true },
  ],
};

describe("Binance market-order filters", () => {
  it("uses MARKET_LOT_SIZE rather than LOT_SIZE for market orders", () => {
    const filters = extractSymbolFilters(symbol, "MARKET");
    expect(filters.maxQty).toBe(120);
    expect(normalizeQuantity(130, filters)).toBe(0);
    expect(normalizeQuantity(0.0019, filters)).toBe(0.001);
    expect(validateOrderNotional(0.001, 47_754, filters)).toBe(false);
    expect(validateOrderNotional(0.002, 47_754, filters)).toBe(true);
  });

  it("does not invent missing exchange filters", () => {
    const filters = extractSymbolFilters({ ...symbol, filters: [] }, "MARKET");
    expect(Number.isNaN(filters.stepSize)).toBe(true);
    expect(Number.isNaN(filters.minNotional)).toBe(true);
    expect(normalizeQuantity(1, filters)).toBe(0);
  });

  it("aligns quantity steps from the exchange minimum quantity", () => {
    const filters = extractSymbolFilters({ ...symbol, quantityPrecision: 3, filters: [
      { filterType: "MARKET_LOT_SIZE", minQty: "0.001", maxQty: "1", stepSize: "0.002" },
      { filterType: "PRICE_FILTER", tickSize: "0.1" },
      { filterType: "MIN_NOTIONAL", notional: "50" },
    ] }, "MARKET");
    expect(normalizeQuantity(0.0029, filters)).toBe(0.001);
    expect(validateOrderNotional(0.002, 50_000, filters)).toBe(false);
  });

  it("aligns prices to PRICE_FILTER minPrice and rejects out-of-range prices", () => {
    const filters = extractSymbolFilters({ ...symbol, filters: [
      { filterType: "LOT_SIZE", minQty: "0.001", maxQty: "1000", stepSize: "0.001" },
      { filterType: "PRICE_FILTER", minPrice: "0.05", maxPrice: "1000", tickSize: "0.1" },
      { filterType: "MIN_NOTIONAL", notional: "50" },
    ] });
    expect(normalizePrice(10.16, filters)).toBe(10.15);
    expect(Number.isNaN(normalizePrice(0.04, filters))).toBe(true);
    expect(Number.isNaN(normalizePrice(1000.01, filters))).toBe(true);
  });
});
