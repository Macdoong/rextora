import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { requireAuthenticatedUser } from "@/src/lib/rextora/auth/requireUser";
import { fetch24hTickers } from "@/src/lib/rextora/market/exchangeCatalog";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;

  const startedAt = Date.now();
  const url = new URL(request.url);
  const symbolsParam = url.searchParams.get("symbols") ?? "";
  const symbols = symbolsParam
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 40);

  const result = await fetch24hTickers(symbols.length ? symbols : undefined);
  if (result.source === "unavailable") {
    return apiErrorResponse(
      result.error ?? "24시간 시세 요약을 불러오지 못했습니다.",
      Date.now() - startedAt,
      503,
    );
  }

  return apiJsonResponse(
    {
      period: "24h",
      tickers: result.tickers,
    },
    {
      source: "binance-futures-24hr",
      cached: false,
      durationMs: Date.now() - startedAt,
      updatedAt: new Date(result.observedAt).toISOString(),
    },
  );
}
