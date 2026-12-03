import type { HeldOutValidationState, StrategySearchApiEnvelope } from "./types";

async function parseResponse<T>(response: Response): Promise<T> {
  const body = await response.json() as StrategySearchApiEnvelope<T>;
  if (!response.ok || !body.ok || body.data == null) {
    throw new Error(body.error ?? "HELD_OUT_VALIDATION_REQUEST_FAILED");
  }
  return body.data;
}

export async function fetchHeldOutValidationState(
  jobId: string,
  signal?: AbortSignal,
): Promise<HeldOutValidationState> {
  const response = await fetch(`/api/rextora/strategy-search/${encodeURIComponent(jobId)}/held-out-validation`, {
    cache: "no-store",
    signal,
  });
  return parseResponse(response);
}

export async function runHeldOutValidationRequest(
  jobId: string,
  candidate: { candidateId: string; iteration: number },
): Promise<HeldOutValidationState["result"]> {
  const response = await fetch(`/api/rextora/strategy-search/${encodeURIComponent(jobId)}/held-out-validation`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(candidate),
    cache: "no-store",
  });
  return parseResponse(response);
}

export async function runHeldOutCandidateSetValidationRequest(
  jobId: string,
  candidates: Array<{ candidateRank: number; candidateId: string; iteration: number; paramsHash: string }>,
): Promise<NonNullable<HeldOutValidationState["candidateSetResult"]>> {
  const response = await fetch(`/api/rextora/strategy-search/${encodeURIComponent(jobId)}/held-out-validation`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ candidates }),
    cache: "no-store",
  });
  return parseResponse(response);
}
