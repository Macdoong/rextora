import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { requireAuthenticatedUser } from "@/src/lib/rextora/auth/requireUser";
import { getFuturesLeverageBracketsReadOnly, getPositionRisk } from "@/src/lib/rextora/binance/binanceReadOnlyService";
import { getRextoraSettings } from "@/src/lib/rextora/settings/settingsService";

export const dynamic = "force-dynamic";

/** Read-only authenticated Binance leverage view; never runs recovery or submits an exchange mutation. */
export async function GET(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const start = Date.now();
  const symbol = new URL(request.url).searchParams.get("symbol")?.toUpperCase() ?? "";
  if (!/^[A-Z0-9]{5,24}$/.test(symbol)) return apiErrorResponse("유효한 USDⓈ-M 심볼이 필요합니다.", Date.now() - start, 400);
  const [positionRisk, brackets] = await Promise.all([
    getPositionRisk(symbol),
    getFuturesLeverageBracketsReadOnly(symbol),
  ]);
  const current = positionRisk.ok ? positionRisk.data?.find((row) => row.symbol === symbol) ?? null : null;
  const bracket = brackets.ok && brackets.data?.symbol === symbol ? brackets.data : undefined;
  const firstBracket = bracket?.brackets.slice().sort((left, right) => left.bracket - right.bracket)[0];
  const currentLeverage = current && Number.isFinite(Number(current.leverage)) && Number(current.leverage) > 0
    ? Number(current.leverage) : null;
  const bracketOneMaximum = firstBracket && Number.isSafeInteger(firstBracket.initialLeverage) && firstBracket.initialLeverage > 0
    ? firstBracket.initialLeverage : null;
  const settings = getRextoraSettings();
  const ok = positionRisk.ok && Boolean(current) && brackets.ok && bracketOneMaximum != null;
  return apiJsonResponse({
    ok,
    symbol,
    currentExchangeLeverage: currentLeverage,
    currentMarginType: current?.marginType?.toUpperCase() === "ISOLATED" || current?.marginType?.toUpperCase() === "CROSSED" ? current.marginType.toUpperCase() : null,
    bracketOneMaximum,
    configuredMaximum: settings.trading.maxLeverage,
    message: ok ? "인증된 Binance positionRisk와 심볼별 leverageBracket을 읽었습니다. 이 조회는 계정을 변경하지 않았습니다."
      : positionRisk.message || brackets.message || "Binance 현재 레버리지 또는 심볼별 제한을 확인할 수 없습니다.",
    observedAt: positionRisk.observedAt && brackets.observedAt
      ? new Date(Math.min(positionRisk.observedAt, brackets.observedAt)).toISOString() : null,
  }, { source: "scalp-arena-live-leverage-read-only", durationMs: Date.now() - start, cached: false });
}
