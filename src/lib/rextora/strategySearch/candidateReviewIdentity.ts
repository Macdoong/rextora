import crypto from "node:crypto";
export { isCandidateReviewToken } from "./candidateReviewTokenFormat";

export interface CandidateReviewIdentity {
  candidateId: string;
  iteration: number;
  paramsHash: string;
}

/** Opaque stable report identity; it is not an authorization token. */
export function candidateReviewToken(
  jobId: string,
  identity: Pick<CandidateReviewIdentity, "iteration" | "paramsHash">,
): string {
  return crypto.createHash("sha256")
    .update(`candidate-review-v1\0${jobId}\0${identity.iteration}\0${identity.paramsHash}`)
    .digest("base64url")
    .replace(/^/, "cr1_");
}
