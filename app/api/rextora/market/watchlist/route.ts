import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { isSameOriginMutation } from "@/src/lib/rextora/auth/requestSecurity";
import {
  originRejectedResponse,
  requireAuthenticatedUser,
} from "@/src/lib/rextora/auth/requireUser";
import {
  buildFallbackInstrumentMeta,
  getExchangeCatalog,
  type ExchangeInstrument,
} from "@/src/lib/rextora/market/exchangeCatalog";
import {
  loadUserWatchlistPreferences,
  saveUserWatchlistPreferences,
} from "@/src/lib/rextora/market/watchlistStore";

export const dynamic = "force-dynamic";

async function enrichWatchlistMetadata(
  symbols: string[],
  selectedSymbol: string,
): Promise<{
  instruments: Record<string, ExchangeInstrument>;
  catalogAvailable: boolean;
}> {
  const targets = [...new Set([...symbols, selectedSymbol])];
  try {
    const { bySymbol } = await getExchangeCatalog();
    const instruments: Record<string, ExchangeInstrument> = {};
    for (const sym of targets) {
      instruments[sym] = bySymbol.get(sym) ?? buildFallbackInstrumentMeta(sym);
    }
    return { instruments, catalogAvailable: true };
  } catch {
    const instruments: Record<string, ExchangeInstrument> = {};
    for (const sym of targets) {
      instruments[sym] = {
        ...buildFallbackInstrumentMeta(sym),
        available: true,
        status: "CATALOG_UNVERIFIED",
      };
    }
    return { instruments, catalogAvailable: false };
  }
}

export async function GET(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;

  const startedAt = Date.now();
  const { preferences, isNewDefault } = loadUserWatchlistPreferences(auth.user.userId);
  const { instruments, catalogAvailable } = await enrichWatchlistMetadata(
    preferences.symbols,
    preferences.selectedSymbol,
  );

  return apiJsonResponse(
    {
      preferences,
      isNewDefault,
      instruments,
      catalogAvailable,
    },
    {
      source: "user-watchlist-preferences",
      cached: false,
      durationMs: Date.now() - startedAt,
      updatedAt: new Date().toISOString(),
    },
  );
}

export async function PUT(request: Request) {
  if (!isSameOriginMutation(request)) {
    return originRejectedResponse();
  }
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;

  const startedAt = Date.now();
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiErrorResponse("잘못된 요청 형식입니다.", Date.now() - startedAt, 400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return apiErrorResponse("관심 시장 설정 객체가 필요합니다.", Date.now() - startedAt, 400);
  }

  const input = body as {
    symbols?: unknown;
    selectedSymbol?: unknown;
    sortByChange?: unknown;
  };

  if (input.symbols !== undefined && !Array.isArray(input.symbols)) {
    return apiErrorResponse("종목 목록은 배열이어야 합니다.", Date.now() - startedAt, 400);
  }

  try {
    const preferences = saveUserWatchlistPreferences(auth.user.userId, {
      ...(input.symbols !== undefined ? { symbols: input.symbols as string[] } : {}),
      ...(typeof input.selectedSymbol === "string"
        ? { selectedSymbol: input.selectedSymbol }
        : {}),
      ...(typeof input.sortByChange === "boolean"
        ? { sortByChange: input.sortByChange }
        : {}),
    });

    const { instruments, catalogAvailable } = await enrichWatchlistMetadata(
      preferences.symbols,
      preferences.selectedSymbol,
    );

    return apiJsonResponse(
      {
        preferences,
        instruments,
        catalogAvailable,
      },
      {
        source: "user-watchlist-preferences",
        cached: false,
        durationMs: Date.now() - startedAt,
        updatedAt: new Date().toISOString(),
      },
    );
  } catch (error) {
    return apiErrorResponse(
      error instanceof Error && error.message === "WATCHLIST_EMPTY_NOT_ALLOWED"
        ? "최소 1개 이상의 관심 종목을 유지해야 합니다."
        : "관심 시장을 저장하지 못했습니다.",
      Date.now() - startedAt,
      400,
    );
  }
}
