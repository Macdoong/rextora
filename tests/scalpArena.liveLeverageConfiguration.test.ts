import { describe, expect, it } from "vitest";
import type { BinanceLeverageBracket } from "../src/lib/rextora/binance/binanceTypes";
import {
  bracketForNotional,
  isBinanceLeverageChangeConfirmed,
  isCurrentLeverageConfirmed,
  isCurrentMarginTypeConfirmed,
  isMarginModeSupportedByAccount,
  validateArenaLeverageConfiguration,
  validateArenaLeverageRequest,
} from "../src/lib/rextora/scalpArena/liveLeverageConfiguration";

const bracket: BinanceLeverageBracket = {
  symbol: "BTCUSDT",
  notionalCoef: 2,
  brackets: [
    { bracket: 2, initialLeverage: 20, notionalFloor: 100_000, notionalCap: 1_000_000, maintMarginRatio: 0.02, cum: 1_000 },
    { bracket: 1, initialLeverage: 100, notionalFloor: 0, notionalCap: 50_000, maintMarginRatio: 0.004, cum: 0 },
  ],
};

describe("Arena explicit Live leverage request validation", () => {
  it("allows CROSSED only in Multi-Assets mode and never guesses when account mode is unknown", () => {
    expect(isMarginModeSupportedByAccount(true, "ISOLATED")).toMatchObject({ supported: false });
    expect(isMarginModeSupportedByAccount(true, "CROSSED")).toMatchObject({ supported: true });
    expect(isMarginModeSupportedByAccount(false, "ISOLATED")).toMatchObject({ supported: true });
    expect(isMarginModeSupportedByAccount(false, "CROSSED")).toMatchObject({ supported: true });
    expect(isMarginModeSupportedByAccount(null, "CROSSED")).toMatchObject({ supported: false });
  });
  it("uses the account coefficient and notional tier instead of a global symbol maximum", () => {
    expect(bracketForNotional(bracket, 80_000)?.initialLeverage).toBe(100);
    expect(bracketForNotional(bracket, 250_000)?.initialLeverage).toBe(20);
    const result = validateArenaLeverageRequest({ symbol: "BTCUSDT", leverage: 50, configuredMax: 100, notional: 250_000, bracket });
    expect(result).toMatchObject({ ok: false });
  });

  it("validates explicit symbol leverage without a future order notional", () => {
    expect(validateArenaLeverageConfiguration({ symbol: "BTCUSDT", leverage: 2, configuredMax: 2.5, bracket })).toEqual({ ok: true, symbolMaximum: 100 });
    expect(validateArenaLeverageConfiguration({ symbol: "BTCUSDT", leverage: 3, configuredMax: 2.5, bracket }).ok).toBe(false);
    const lowSymbolBracket = { ...bracket, brackets: [{ ...bracket.brackets[0], bracket: 1, initialLeverage: 1 }] };
    expect(validateArenaLeverageConfiguration({ symbol: "BTCUSDT", leverage: 2, configuredMax: 5, bracket: lowSymbolBracket }).ok).toBe(false);
  });

  it("rejects symbol mismatch, unsupported notional tier, and Rextora cap violations", () => {
    expect(validateArenaLeverageRequest({ symbol: "ETHUSDT", leverage: 10, configuredMax: 100, notional: 1_000, bracket }).ok).toBe(false);
    expect(validateArenaLeverageRequest({ symbol: "BTCUSDT", leverage: 10, configuredMax: 100, notional: 2_100_000, bracket }).ok).toBe(false);
    expect(validateArenaLeverageRequest({ symbol: "BTCUSDT", leverage: 10, configuredMax: 5, notional: 1_000, bracket }).ok).toBe(false);
  });

  it("accepts only matching exchange confirmation or read-only leverage state", () => {
    expect(isBinanceLeverageChangeConfirmed({ symbol: "BTCUSDT", leverage: 10, maxNotionalValue: "100000" }, "BTCUSDT", 10)).toBe(true);
    expect(isBinanceLeverageChangeConfirmed({ symbol: "BTCUSDT", leverage: 10, maxNotionalValue: "0" }, "BTCUSDT", 10)).toBe(false);
    expect(isCurrentLeverageConfirmed([{ symbol: "BTCUSDT", leverage: "10" }], "BTCUSDT", 10)).toBe(true);
    expect(isCurrentLeverageConfirmed([{ symbol: "BTCUSDT", leverage: "9" }], "BTCUSDT", 10)).toBe(false);
  });

  it("requires the symbol's read-only margin mode to match the saved request", () => {
    expect(isCurrentMarginTypeConfirmed([{ symbol: "BTCUSDT", marginType: "isolated" }], "BTCUSDT", "ISOLATED")).toBe(true);
    expect(isCurrentMarginTypeConfirmed([{ symbol: "BTCUSDT", marginType: "crossed" }], "BTCUSDT", "ISOLATED")).toBe(false);
    expect(isCurrentMarginTypeConfirmed([{ symbol: "ETHUSDT", marginType: "isolated" }], "BTCUSDT", "ISOLATED")).toBe(false);
  });
});
