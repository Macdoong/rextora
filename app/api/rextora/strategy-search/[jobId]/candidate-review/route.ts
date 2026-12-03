import { StrategySearchApiError } from "@/src/lib/rextora/strategySearch/jobApiService";
import { buildResearchResultsSummary } from "@/src/lib/rextora/strategySearch/researchResultsSummary";
import {
  listCandidateReviewDispositions,
  setCandidateReviewDisposition,
} from "@/src/lib/rextora/strategySearch/candidateReviewStore";
import { candidateReviewToken } from "@/src/lib/rextora/strategySearch/candidateReviewIdentity";
import { isCandidateReviewToken } from "@/src/lib/rextora/strategySearch/candidateReviewTokenFormat";
import { requireSearchJobAccess } from "@/src/lib/rextora/auth/requireSearchJobAccess";
import { strategySearchError, strategySearchJson } from "@/src/lib/rextora/strategySearch/jobApiHttp";

type Context = { params: Promise<{ jobId: string }> };

function authoritativeCandidate(jobId: string, reviewToken: unknown) {
  if (!isCandidateReviewToken(reviewToken)) {
    throw new StrategySearchApiError("INVALID_REQUEST", "후보 검토 대상을 확인할 수 없습니다.", 400);
  }
  const summary = buildResearchResultsSummary(jobId);
  const candidate = summary.top10.find((item) =>
    candidateReviewToken(jobId, item) === reviewToken,
  );
  if (!candidate || candidate.sourceResearchJobId !== jobId || !candidate.candidateId || !candidate.paramsHash) {
    throw new StrategySearchApiError("INVALID_STATE", "저장된 탐색 후보와 연결할 수 없습니다.", 409);
  }
  return {
    candidateId: candidate.candidateId,
    iteration: candidate.iteration,
    paramsHash: candidate.paramsHash,
  };
}

function projectDispositions(ownerUserId: string, jobId: string) {
  const persisted = listCandidateReviewDispositions(ownerUserId, jobId);
  const current = buildResearchResultsSummary(jobId).top10;
  return persisted.flatMap((item) => {
    const rank = current.findIndex((candidate) =>
      candidate.candidateId === item.candidateId &&
      candidate.iteration === item.iteration &&
      candidate.paramsHash === item.paramsHash &&
      candidate.sourceResearchJobId === jobId,
    );
    return rank < 0 ? [] : [{
      rank: rank + 1,
      reviewToken: candidateReviewToken(jobId, item),
      disposition: item.disposition,
      updatedAt: item.updatedAt,
    }];
  });
}

export async function GET(request: Request, context: Context) {
  const startedAt = Date.now();
  try {
    const { jobId } = await context.params;
    const access = requireSearchJobAccess(request, jobId, "read");
    if (!access.ok) return access.response;
    return strategySearchJson({ dispositions: projectDispositions(access.user.userId, jobId) }, Date.now() - startedAt);
  } catch (error) {
    return strategySearchError(error, Date.now() - startedAt);
  }
}

export async function POST(request: Request, context: Context) {
  const startedAt = Date.now();
  try {
    const { jobId } = await context.params;
    const access = requireSearchJobAccess(request, jobId, "write");
    if (!access.ok) return access.response;
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new StrategySearchApiError("INVALID_REQUEST", "후보 검토 요청을 확인할 수 없습니다.", 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new StrategySearchApiError("INVALID_REQUEST", "후보 검토 요청을 확인할 수 없습니다.", 400);
    }
    const requestBody = body as Record<string, unknown>;
    if (requestBody.disposition !== "excluded_from_review" && requestBody.disposition !== null) {
      throw new StrategySearchApiError("INVALID_REQUEST", "지원하지 않는 후보 검토 상태입니다.", 400);
    }
    const identity = authoritativeCandidate(jobId, requestBody.reviewToken);
    setCandidateReviewDisposition({
      ownerUserId: access.user.userId,
      jobId,
      identity,
      disposition: requestBody.disposition,
    });
    return strategySearchJson({ dispositions: projectDispositions(access.user.userId, jobId) }, Date.now() - startedAt);
  } catch (error) {
    return strategySearchError(error, Date.now() - startedAt);
  }
}

