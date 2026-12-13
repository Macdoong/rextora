import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { requireAuthenticatedUser } from "@/src/lib/rextora/auth/requireUser";
import { getBinanceApiRestrictionsReadOnly, getFuturesAccountConfigurationReadOnly, getFuturesLeverageBracketsReadOnly, getFuturesSymbolConfigurationReadOnly, getPositionRisk } from "@/src/lib/rextora/binance/binanceReadOnlyService";
import { getRextoraSettings } from "@/src/lib/rextora/settings/settingsService";

export const dynamic = "force-dynamic";

/** Read-only authenticated Binance leverage view; never runs recovery or submits an exchange mutation. */
export async function GET(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const start = Date.now();
  const symbol = new URL(request.url).searchParams.get("symbol")?.toUpperCase() ?? "";
  if (!/^[A-Z0-9]{5,24}$/.test(symbol)) return apiErrorResponse("유효한 USDⓈ-M 심볼이 필요합니다.", Date.now() - start, 400);
  const [symbolConfiguration, positionRisk, brackets, accountConfiguration, apiRestrictions] = await Promise.all([
    getFuturesSymbolConfigurationReadOnly(symbol),
    getPositionRisk(symbol),
    getFuturesLeverageBracketsReadOnly(symbol),
    getFuturesAccountConfigurationReadOnly(),
    getBinanceApiRestrictionsReadOnly(),
  ]);
  const positionRiskAvailable = positionRisk.ok && Array.isArray(positionRisk.data);
  const position = positionRiskAvailable ? positionRisk.data?.find((row) => row.symbol === symbol && Math.abs(Number(row.positionAmt)) > 0) ?? null : null;
  const symbolConfig = symbolConfiguration.ok && symbolConfiguration.data?.symbol === symbol ? symbolConfiguration.data : null;
  const bracket = brackets.ok && brackets.data?.symbol === symbol ? brackets.data : undefined;
  const firstBracket = bracket?.brackets.slice().sort((left, right) => left.bracket - right.bracket)[0];
  const currentLeverage = symbolConfig?.leverage ?? null;
  const bracketOneMaximum = firstBracket && Number.isSafeInteger(firstBracket.initialLeverage) && firstBracket.initialLeverage > 0
    ? firstBracket.initialLeverage : null;
  const settings = getRextoraSettings();
  const ok = Boolean(symbolConfig) && brackets.ok && bracketOneMaximum != null;
  return apiJsonResponse({
    ok,
    symbol,
    currentExchangeLeverage: currentLeverage,
    effectivePositionLeverage: position && Number.isFinite(Number(position.leverage)) && Number(position.leverage) > 0 ? Number(position.leverage) : null,
    positionRiskAvailable,
    currentMarginType: symbolConfig?.marginType === "ISOLATED" || symbolConfig?.marginType === "CROSSED" ? symbolConfig.marginType : null,
    bracketOneMaximum,
    configuredMaximum: settings.trading.maxLeverage,
    accountTradingCapability: accountConfiguration.ok ? accountConfiguration.data?.canTrade ?? null : null,
    multiAssetsMargin: accountConfiguration.ok ? accountConfiguration.data?.multiAssetsMargin ?? null : null,
    positionMode: accountConfiguration.ok && accountConfiguration.data ? accountConfiguration.data.dualSidePosition ? "hedge" : "one-way" : null,
    apiOrderPermission: apiRestrictions.ok && apiRestrictions.data
      ? apiRestrictions.data.enableFutures ? "enabled" : "disabled"
      : apiRestrictions.failureKind === "authentication" ? "authentication_failed" : "unverified",
    ...(apiRestrictions.failureKind ? { apiOrderPermissionFailure: apiRestrictions.failureKind } : {}),
    actualOrderExecutionVerified: false,
    message: ok ? (!positionRiskAvailable
      ? "Binance 심볼 설정은 확인했지만 포지션 상태 조회가 불가능합니다. 포지션 부재로 간주하지 않았습니다. 조회는 계정을 변경하지 않았습니다."
      : position
        ? "Binance symbolConfig의 심볼 설정과 positionRisk의 보유 포지션 레버리지를 읽었습니다. 조회는 계정을 변경하지 않았습니다."
        : "보유 포지션은 없으며 Binance symbolConfig에서 현재 심볼 레버리지·증거금 방식 및 leverageBracket 한도를 읽었습니다.")
      : symbolConfiguration.message || brackets.message || "Binance 현재 심볼 레버리지 또는 심볼별 제한을 확인할 수 없습니다.",
    observedAt: symbolConfiguration.observedAt && brackets.observedAt
      ? new Date(Math.min(symbolConfiguration.observedAt, brackets.observedAt)).toISOString() : symbolConfiguration.observedAt ? new Date(symbolConfiguration.observedAt).toISOString() : null,
  }, { source: "scalp-arena-live-leverage-read-only", durationMs: Date.now() - start, cached: false });
}
