import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";

import { getTopCandidates, rankCandidates, getCandidateSnapshotMeta } from "@/src/lib/rextora/aiRanker";
import { denyUnlessAuthenticated } from "@/src/lib/rextora/auth/requireUser";

export async function GET(request: Request) {
  const denied = await denyUnlessAuthenticated(request);
  if (denied) return denied;

  const start = Date.now();
  const { searchParams } = new URL(request.url);
  const force = searchParams.get("force") === "true";
  const limit = Math.min(5, Math.max(1, Number(searchParams.get("limit") ?? 5)));

  try {
    const candidates = force ? rankCandidates(limit, { force: true }) : getTopCandidates(limit);
    const snapshotMeta = getCandidateSnapshotMeta();

    return apiJsonResponse(
      { candidates, snapshotMeta },
      {
        source: "candidate-cache",
        cached: !force && !snapshotMeta.isSeedFallback && Number.isFinite(snapshotMeta.ageMs) && snapshotMeta.ageMs < 60_000,
        durationMs: Date.now() - start,
        updatedAt: snapshotMeta.evaluatedAt
      }
    );
  } catch (error) {
    return apiErrorResponse(error instanceof Error ? error.message : "candidates fetch failed", Date.now() - start);
  }
}

