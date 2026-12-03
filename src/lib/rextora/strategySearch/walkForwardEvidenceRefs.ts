import crypto from "node:crypto";
import type { ReservedHoldoutCandleEvidence } from "./heldOutValidationReservation";
import type { WalkForwardProtocolInput } from "./walkForwardProtocol";

function opaqueEvidenceRef(prefix: string, value: string): string {
  return `${prefix}_${crypto.createHash("sha256").update(value).digest("hex").slice(0, 24)}`;
}

export function walkForwardCandidateEvidenceRef(input: {
  searchJobId: string;
  candidateId: string;
  iteration: number;
  paramsHash: string;
  rankingCompatibilityGroup: WalkForwardProtocolInput["rankingCompatibilityGroup"];
}): string {
  return opaqueEvidenceRef(
    "candidate",
    `${input.searchJobId}|${input.candidateId}|${input.iteration}|${input.paramsHash}|${input.rankingCompatibilityGroup}`,
  );
}

export function walkForwardHoldoutEvidenceRef(input: {
  jobId: string;
  paramsHash: string;
  evidenceRows: readonly Pick<ReservedHoldoutCandleEvidence, "windowId" | "symbol" | "candleSha256">[];
}): string {
  return opaqueEvidenceRef(
    "heldout",
    [input.jobId, input.paramsHash, ...input.evidenceRows
      .map((row) => `${row.windowId}|${row.symbol}|${row.candleSha256}`)
      .sort()].join("\n"),
  );
}
