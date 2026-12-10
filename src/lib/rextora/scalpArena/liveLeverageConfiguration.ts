import type { BinanceLeverageBracket } from "../binance/binanceTypes";

export type LeverageTier = BinanceLeverageBracket["brackets"][number];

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

export function validateArenaLeverageRequest(input: {
  symbol: string;
  leverage: number;
  configuredMax: number;
  notional: number;
  bracket: BinanceLeverageBracket | null;
}): { ok: true; tier: LeverageTier; symbolMaximum: number } | { ok: false; reason: string } {
  const symbol = input.symbol.toUpperCase();
  if (!/^[A-Z0-9]{5,24}$/.test(symbol)) return { ok: false, reason: "거래 심볼 형식이 올바르지 않습니다." };
  if (!Number.isSafeInteger(input.leverage) || input.leverage < 1 || !Number.isFinite(input.configuredMax) || input.configuredMax < 1) {
    return { ok: false, reason: "레버리지는 1 이상의 정수이며 Rextora 한도 이하여야 합니다." };
  }
  if (!input.bracket || input.bracket.symbol !== symbol || !input.bracket.brackets.length) {
    return { ok: false, reason: "해당 심볼의 인증된 Binance 레버리지 브래킷을 확인할 수 없습니다." };
  }
  const firstBracket = [...input.bracket.brackets].sort((a, b) => a.bracket - b.bracket)[0];
  const symbolMaximum = firstBracket?.initialLeverage;
  if (!Number.isSafeInteger(symbolMaximum) || !(symbolMaximum! > 0)) return { ok: false, reason: "심볼별 Binance 최대 레버리지 응답이 올바르지 않습니다." };
  const tier = bracketForNotional(input.bracket, input.notional);
  if (!tier || !Number.isSafeInteger(tier.initialLeverage) || tier.initialLeverage < 1) {
    return { ok: false, reason: "예상 명목 금액에 적용되는 Binance 유지증거금 티어를 확인할 수 없습니다." };
  }
  if (input.leverage > input.configuredMax || input.leverage > symbolMaximum! || input.leverage > tier.initialLeverage) {
    return { ok: false, reason: `요청 ${input.leverage}x가 Rextora 한도 ${input.configuredMax}x 또는 ${symbol} 적용 티어 ${tier.initialLeverage}x 한도를 초과합니다.` };
  }
  return { ok: true, tier, symbolMaximum: symbolMaximum! };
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
