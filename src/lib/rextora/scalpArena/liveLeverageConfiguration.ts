import type { BinanceLeverageBracket } from "../binance/binanceTypes";

export type LeverageTier = BinanceLeverageBracket["brackets"][number];

export function isMarginModeSupportedByAccount(
  multiAssetsMargin: boolean | null | undefined,
  requestedMarginType: "ISOLATED" | "CROSSED",
): { supported: boolean; reason: string } {
  if (typeof multiAssetsMargin !== "boolean") {
    return { supported: false, reason: "Binance USDⓈ-M 계정 자산 모드를 읽지 못해 증거금 방식 호환성을 확인할 수 없습니다." };
  }
  if (multiAssetsMargin && requestedMarginType === "ISOLATED") {
    return { supported: false, reason: "Binance Multi-Assets 모드에서는 CROSSED(교차)만 지원됩니다. ISOLATED(격리)를 사용하려면 Binance 계정에서 먼저 Single-Asset 모드로 전환해야 합니다. 이 앱은 계정 모드를 변경하지 않습니다." };
  }
  return { supported: true, reason: multiAssetsMargin
    ? "Multi-Assets 모드와 CROSSED(교차) 증거금이 호환됩니다."
    : "Single-Asset 모드에서는 요청한 심볼별 증거금 방식이 지원됩니다." };
}

export type ArenaLiveSymbolReadiness = {
  permitted: boolean;
  requestedLeverage: number | null;
  exchangeLeverage: number | null;
  globalMaximum: number | null;
  symbolMaximum: number | null;
  requestedMarginType: "ISOLATED" | "CROSSED" | null;
  exchangeMarginType: "ISOLATED" | "CROSSED" | null;
  leverageMatches: boolean | null;
  marginMatches: boolean | null;
  reasons: string[];
};

/** Shared server-side entry readiness for requested vs exchange-confirmed symbol settings. */
export function evaluateArenaLiveSymbolReadiness(input: {
  requestedLeverage: number | null;
  exchangeLeverage: number | null;
  globalMaximum: number | null;
  symbolMaximum: number | null;
  requestedMarginType: "ISOLATED" | "CROSSED" | null;
  exchangeMarginType: "ISOLATED" | "CROSSED" | null;
  multiAssetsMargin: boolean | null;
}): ArenaLiveSymbolReadiness {
  const reasons: string[] = [];
  const leverageValuesKnown = Number.isSafeInteger(input.requestedLeverage) && Number.isSafeInteger(input.exchangeLeverage)
    && Number.isFinite(input.globalMaximum) && Number.isSafeInteger(input.symbolMaximum);
  const leverageMatches = leverageValuesKnown ? input.requestedLeverage === input.exchangeLeverage : null;
  const marginMatches = input.requestedMarginType && input.exchangeMarginType
    ? input.requestedMarginType === input.exchangeMarginType : null;

  if (input.requestedLeverage == null || !Number.isSafeInteger(input.requestedLeverage) || input.requestedLeverage < 1) {
    reasons.push("Arena 요청 레버리지를 확인할 수 없습니다.");
  }
  if (input.exchangeLeverage == null || !Number.isSafeInteger(input.exchangeLeverage) || input.exchangeLeverage < 1) {
    reasons.push("Binance 거래소 확인 레버리지를 읽지 못했습니다.");
  }
  if (input.globalMaximum == null || !Number.isFinite(input.globalMaximum) || input.globalMaximum < 1) {
    reasons.push("Rextora 전역 레버리지 상한을 확인할 수 없습니다.");
  }
  if (input.symbolMaximum == null || !Number.isSafeInteger(input.symbolMaximum) || input.symbolMaximum < 1) {
    reasons.push("Binance 심볼 레버리지 상한을 확인할 수 없습니다.");
  }
  if (input.requestedLeverage != null && input.globalMaximum != null && input.requestedLeverage > input.globalMaximum) {
    reasons.push(`Arena 요청 ${input.requestedLeverage}x가 Rextora 전역 상한 ${input.globalMaximum}x를 초과합니다.`);
  }
  if (input.requestedLeverage != null && input.symbolMaximum != null && input.requestedLeverage > input.symbolMaximum) {
    reasons.push(`Arena 요청 ${input.requestedLeverage}x가 Binance 심볼 최대 ${input.symbolMaximum}x를 초과합니다.`);
  }
  if (leverageMatches === false) {
    reasons.push(`레버리지 불일치: Arena 요청 ${input.requestedLeverage}x · Binance 확인 ${input.exchangeLeverage}x. 심볼 설정을 확인하기 전까지 신규 진입을 차단합니다.`);
  }
  if (!input.requestedMarginType) reasons.push("Arena 요청 증거금 방식을 확인할 수 없습니다.");
  if (!input.exchangeMarginType) reasons.push("Binance 증거금 방식을 읽지 못했습니다.");
  if (marginMatches === false) reasons.push(`증거금 방식 불일치: Arena 요청 ${input.requestedMarginType} · Binance 확인 ${input.exchangeMarginType}.`);
  if (input.requestedMarginType) {
    const compatibility = isMarginModeSupportedByAccount(input.multiAssetsMargin, input.requestedMarginType);
    if (!compatibility.supported) reasons.push(compatibility.reason);
  }

  return {
    permitted: reasons.length === 0 && leverageMatches === true && marginMatches === true,
    requestedLeverage: input.requestedLeverage,
    exchangeLeverage: input.exchangeLeverage,
    globalMaximum: input.globalMaximum,
    symbolMaximum: input.symbolMaximum,
    requestedMarginType: input.requestedMarginType,
    exchangeMarginType: input.exchangeMarginType,
    leverageMatches,
    marginMatches,
    reasons,
  };
}

export function bracketForNotional(
  row: BinanceLeverageBracket,
  notional: number,
): LeverageTier | null {
  if (!Number.isFinite(notional) || notional <= 0 || !Array.isArray(row.brackets) || row.brackets.length === 0) return null;
  const coefficient = row.notionalCoef ?? 1;
  if (!Number.isFinite(coefficient) || coefficient <= 0) return null;
  const sorted = [...row.brackets].sort((left, right) => left.notionalFloor - right.notionalFloor);
  return sorted.find((bracket) => {
    const floor = bracket.notionalFloor * coefficient;
    const cap = bracket.notionalCap * coefficient;
    return Number.isFinite(floor) && Number.isFinite(cap) && notional >= floor && notional <= cap;
  }) ?? null;
}

/** Validate a symbol-level leverage setting without coupling it to a future order size. */
export function validateArenaLeverageConfiguration(input: {
  symbol: string;
  leverage: number;
  configuredMax: number;
  bracket: BinanceLeverageBracket | null;
}): { ok: true; symbolMaximum: number } | { ok: false; reason: string } {
  const symbol = input.symbol.toUpperCase();
  if (!/^[A-Z0-9]{5,24}$/.test(symbol)) return { ok: false, reason: "거래 심볼 형식이 올바르지 않습니다." };
  if (!Number.isSafeInteger(input.leverage) || input.leverage < 1 || !Number.isFinite(input.configuredMax) || input.configuredMax < 1) {
    return { ok: false, reason: "레버리지는 1 이상의 정수이며 Rextora 한도 이하여야 합니다." };
  }
  if (!input.bracket || input.bracket.symbol !== symbol || !Array.isArray(input.bracket.brackets) || !input.bracket.brackets.length) {
    return { ok: false, reason: "해당 심볼의 인증된 Binance 레버리지 브래킷을 확인할 수 없습니다." };
  }
  const firstBracket = [...input.bracket.brackets].sort((left, right) => left.bracket - right.bracket)[0];
  const symbolMaximum = firstBracket?.initialLeverage;
  if (!Number.isSafeInteger(symbolMaximum) || !(symbolMaximum! > 0)) return { ok: false, reason: "심볼별 Binance 최대 레버리지 응답이 올바르지 않습니다." };
  if (input.leverage > input.configuredMax || input.leverage > symbolMaximum!) {
    return { ok: false, reason: `요청 ${input.leverage}x가 Rextora 한도 ${input.configuredMax}x 또는 ${symbol} 심볼 최대 ${symbolMaximum}x 한도를 초과합니다.` };
  }
  return { ok: true, symbolMaximum: symbolMaximum! };
}

export function validateArenaLeverageRequest(input: {
  symbol: string;
  leverage: number;
  configuredMax: number;
  notional: number;
  bracket: BinanceLeverageBracket | null;
}): { ok: true; tier: LeverageTier; symbolMaximum: number } | { ok: false; reason: string } {
  const symbol = input.symbol.toUpperCase();
  const configuration = validateArenaLeverageConfiguration(input);
  if (!configuration.ok) return configuration;
  const tier = bracketForNotional(input.bracket!, input.notional);
  if (!tier || !Number.isSafeInteger(tier.initialLeverage) || tier.initialLeverage < 1) {
    return { ok: false, reason: "예상 명목 금액에 적용되는 Binance 유지증거금 티어를 확인할 수 없습니다." };
  }
  if (input.leverage > tier.initialLeverage) {
    return { ok: false, reason: `요청 ${input.leverage}x가 Rextora 한도 ${input.configuredMax}x 또는 ${symbol} 적용 티어 ${tier.initialLeverage}x 한도를 초과합니다.` };
  }
  return { ok: true, tier, symbolMaximum: configuration.symbolMaximum };
}

export function isBinanceLeverageChangeConfirmed(
  response: unknown,
  symbol: string,
  leverage: number,
): boolean {
  if (!response || typeof response !== "object") return false;
  const record = response as Record<string, unknown>;
  return record.symbol === symbol.toUpperCase()
    && Number(record.leverage) === leverage
    && Number.isFinite(Number(record.maxNotionalValue))
    && Number(record.maxNotionalValue) > 0;
}

export function isCurrentLeverageConfirmed(rows: Array<{ symbol?: string; leverage?: string }>, symbol: string, leverage: number): boolean {
  const row = rows.find((item) => item.symbol === symbol.toUpperCase());
  return Boolean(row && Number.isFinite(Number(row.leverage)) && Number(row.leverage) === leverage);
}

export function isCurrentMarginTypeConfirmed(
  rows: Array<{ symbol?: string; marginType?: string }>,
  symbol: string,
  marginType: "ISOLATED" | "CROSSED",
): boolean {
  const row = rows.find((item) => item.symbol === symbol.toUpperCase());
  return row?.marginType?.toUpperCase() === marginType;
}
