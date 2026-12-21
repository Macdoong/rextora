import {
  strategySearchError,
  strategySearchJson,
} from "@/src/lib/rextora/strategySearch/jobApiHttp";
import { readStorageSummaryCacheOnly } from "@/src/lib/rextora/strategySearch/storageSummaryCache";
import { requireAdmin } from "@/src/lib/rextora/auth/requireUser";

/**
 * GET /api/rextora/strategy-search/storage-summary
 * Global operational storage diagnostics. CEO/admin maintenance only.
 * Does not include job IDs, strategy IDs, names, or per-user counts.
 */
export async function GET(request: Request) {
  const authStart = performance.now();
  const auth = requireAdmin(request);
  if (!auth.ok) return auth.response;
  const authMs = performance.now() - authStart;

  const start = Date.now();
  try {
    const cacheStart = performance.now();
    const data = readStorageSummaryCacheOnly();
    const cacheMs = performance.now() - cacheStart;
    const serializeStart = performance.now();
    const response = strategySearchJson(data, Date.now() - start, { headers: { "Cache-Control": "no-store" } });
    if (new URL(request.url).searchParams.get("storageTrace") === "1") {
      const serializeMs = performance.now() - serializeStart;
      response.headers.set("Server-Timing", `auth;dur=${authMs.toFixed(2)}, cache;dur=${cacheMs.toFixed(2)}, serialize;dur=${serializeMs.toFixed(2)}`);
    }
    return response;
  } catch (err) {
    return strategySearchError(err, Date.now() - start);
  }
}
