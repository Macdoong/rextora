import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { requireAuthenticatedUser } from "@/src/lib/rextora/auth/requireUser";
import { searchExchangeCatalog } from "@/src/lib/rextora/market/exchangeCatalog";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;

  const startedAt = Date.now();
  const url = new URL(request.url);
  const q = url.searchParams.get("q") ?? "";
  const rawLimit = Number(url.searchParams.get("limit") ?? 45);
  const limit = Number.isFinite(rawLimit) ? rawLimit : 45;

  const result = await searchExchangeCatalog(q, limit);
  if (result.source === "unavailable") {
    return apiErrorResponse(
      result.error ?? "거래소 종목 목록을 불러오지 못했습니다.",
      Date.now() - startedAt,
      503,
    );
  }

  return apiJsonResponse(
    {
      instruments: result.instruments,
      totalAvailable: result.totalAvailable,
    },
    {
      source: "binance-futures-exchangeInfo",
      cached: false,
      durationMs: Date.now() - startedAt,
      updatedAt: new Date().toISOString(),
    },
  );
}
