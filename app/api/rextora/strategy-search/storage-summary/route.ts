import {
  strategySearchError,
  strategySearchJson,
} from "@/src/lib/rextora/strategySearch/jobApiHttp";
import { readStorageSummaryCacheOnly } from "@/src/lib/rextora/strategySearch/storageSummaryCache";
import { StrategySearchApiError } from "@/src/lib/rextora/strategySearch/jobApiService";
import { requireAdmin, requireAdminReadOnly } from "@/src/lib/rextora/auth/requireUser";

/**
 * GET /api/rextora/strategy-search/storage-summary
 * Global operational storage diagnostics. CEO/admin maintenance only.
 * Does not include job IDs, strategy IDs, names, or per-user counts.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const hasReadOnlyPage = url.searchParams.has("readOnlyPage");
  const authStart = performance.now();
  const auth = hasReadOnlyPage ? requireAdminReadOnly(request) : requireAdmin(request);
  if (!auth.ok) return auth.response;
  const authMs = performance.now() - authStart;

  if (
    hasReadOnlyPage &&
    (url.searchParams.get("readOnlyPage") !== "1" ||
      url.searchParams.getAll("readOnlyPage").length !== 1 ||
      [...url.searchParams.keys()].some((key) => key !== "readOnlyPage" && key !== "storageTrace") ||
      (url.searchParams.has("storageTrace") && url.searchParams.get("storageTrace") !== "1"))
  ) {
    return strategySearchError(
      new StrategySearchApiError(
        "INVALID_REQUEST",
        "읽기 전용 저장소 요청 값이 올바르지 않습니다.",
        400,
      ),
      0,
    );
  }

  const start = Date.now();
  try {
    const cacheStart = performance.now();
    const data = readStorageSummaryCacheOnly();
    const cacheMs = performance.now() - cacheStart;
    const serializeStart = performance.now();
    const response = strategySearchJson(data, Date.now() - start, { headers: { "Cache-Control": "no-store" } });
    if (url.searchParams.get("storageTrace") === "1") {
      const serializeMs = performance.now() - serializeStart;
      response.headers.set("Server-Timing", `auth;dur=${authMs.toFixed(2)}, cache;dur=${cacheMs.toFixed(2)}, serialize;dur=${serializeMs.toFixed(2)}`);
    }
    return response;
  } catch (err) {
    return strategySearchError(err, Date.now() - start);
  }
}
