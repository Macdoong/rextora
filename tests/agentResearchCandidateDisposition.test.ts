import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const accessState = vi.hoisted(() => ({
  allowed: true,
  userId: "research-owner",
}));
const summaryState = vi.hoisted(() => ({
  top10: [{
    candidateId: "candidate-1",
    iteration: 4,
    paramsHash: "params-hash-1",
    sourceResearchJobId: "research-job-1",
  }],
}));

vi.mock("@/src/lib/rextora/auth/requireSearchJobAccess", () => ({
  requireSearchJobAccess: () => accessState.allowed
    ? { ok: true, user: { userId: accessState.userId } }
    : { ok: false, response: new Response("not found", { status: 404 }) },
}));

vi.mock("@/src/lib/rextora/strategySearch/researchResultsSummary", () => ({
  buildResearchResultsSummary: () => summaryState,
}));

import { GET, POST } from "../app/api/rextora/strategy-search/[jobId]/candidate-review/route";
import { listCandidateReviewDispositions } from "../src/lib/rextora/strategySearch/candidateReviewStore";
import { candidateReviewToken, isCandidateReviewToken } from "../src/lib/rextora/strategySearch/candidateReviewIdentity";

const tempRoots: string[] = [];
let previousReviewDir: string | undefined;

beforeEach(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-candidate-review-"));
  tempRoots.push(root);
  previousReviewDir = process.env.REXTORA_CANDIDATE_REVIEW_DIR;
  process.env.REXTORA_CANDIDATE_REVIEW_DIR = path.join(root, "review-store");
  accessState.allowed = true;
  accessState.userId = "research-owner";
  summaryState.top10 = [{
    candidateId: "candidate-1",
    iteration: 4,
    paramsHash: "params-hash-1",
    sourceResearchJobId: "research-job-1",
  }];
});

afterEach(() => {
  if (previousReviewDir === undefined) delete process.env.REXTORA_CANDIDATE_REVIEW_DIR;
  else process.env.REXTORA_CANDIDATE_REVIEW_DIR = previousReviewDir;
  for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  vi.clearAllMocks();
});

const context = { params: Promise.resolve({ jobId: "research-job-1" }) };
const selectedReviewToken = candidateReviewToken("research-job-1", {
  candidateId: "candidate-1",
  iteration: 4,
  paramsHash: "params-hash-1",
});
const request = (body?: unknown) => new Request("http://localhost/api", {
  method: body === undefined ? "GET" : "POST",
  ...(body === undefined ? {} : {
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }),
});

describe("AI Desk candidate review disposition", () => {
  it("uses a versioned opaque report reference rather than a raw 64-character hex digest", () => {
    expect(selectedReviewToken).toMatch(/^cr1_[A-Za-z0-9_-]{43}$/);
    expect(selectedReviewToken).not.toMatch(/^[a-f0-9]{64}$/);
    expect(isCandidateReviewToken(selectedReviewToken)).toBe(true);
    expect(isCandidateReviewToken("a".repeat(64))).toBe(false);
  });

  it("persists a reversible owner/job/candidate-bound review exclusion without changing Search evidence", async () => {
    const saved = await POST(request({ reviewToken: selectedReviewToken, disposition: "excluded_from_review" }), context);
    expect(saved.status).toBe(200);
    expect((await saved.json()).data.dispositions).toMatchObject([
      { rank: 1, reviewToken: selectedReviewToken, disposition: "excluded_from_review" },
    ]);

    const reloaded = await GET(request(), context);
    expect((await reloaded.json()).data.dispositions).toMatchObject([
      { rank: 1, disposition: "excluded_from_review" },
    ]);
    expect(summaryState.top10[0]).toMatchObject({
      candidateId: "candidate-1",
      iteration: 4,
      paramsHash: "params-hash-1",
    });

    const cleared = await POST(request({ reviewToken: selectedReviewToken, disposition: null }), context);
    expect((await cleared.json()).data.dispositions).toEqual([]);
  });

  it("is idempotent and scopes the persisted disposition to the authenticated owner", async () => {
    await POST(request({ reviewToken: selectedReviewToken, disposition: "excluded_from_review" }), context);
    await POST(request({ reviewToken: selectedReviewToken, disposition: "excluded_from_review" }), context);
    expect(listCandidateReviewDispositions("research-owner", "research-job-1")).toHaveLength(1);

    accessState.userId = "another-owner";
    const otherOwner = await GET(request(), context);
    expect((await otherOwner.json()).data.dispositions).toEqual([]);
    expect(listCandidateReviewDispositions("another-owner", "research-job-1")).toEqual([]);
  });

  it("rejects a rank not present in the authoritative saved Top-10 and leaves storage unchanged", async () => {
    const otherReviewToken = candidateReviewToken("research-job-1", {
      candidateId: "candidate-2",
      iteration: 5,
      paramsHash: "params-hash-2",
    });
    const response = await POST(request({ reviewToken: otherReviewToken, disposition: "excluded_from_review" }), context);
    expect(response.status).toBe(409);
    expect(listCandidateReviewDispositions("research-owner", "research-job-1")).toEqual([]);
  });

  it("binds a stale report action to candidate identity instead of whichever candidate now has that rank", async () => {
    summaryState.top10 = [
      {
        candidateId: "candidate-2",
        iteration: 5,
        paramsHash: "params-hash-2",
        sourceResearchJobId: "research-job-1",
      },
      {
        candidateId: "candidate-1",
        iteration: 4,
        paramsHash: "params-hash-1",
        sourceResearchJobId: "research-job-1",
      },
    ];
    const response = await POST(request({ reviewToken: selectedReviewToken, disposition: "excluded_from_review" }), context);
    expect((await response.json()).data.dispositions).toMatchObject([
      { rank: 2, reviewToken: selectedReviewToken, disposition: "excluded_from_review" },
    ]);
    expect(listCandidateReviewDispositions("research-owner", "research-job-1")).toMatchObject([
      { candidateId: "candidate-1", iteration: 4, paramsHash: "params-hash-1" },
    ]);
  });

  it("does not expose or mutate dispositions when the job access gate denies the caller", async () => {
    accessState.allowed = false;
    const response = await POST(request({ reviewToken: selectedReviewToken, disposition: "excluded_from_review" }), context);
    expect(response.status).toBe(404);
    expect(listCandidateReviewDispositions("research-owner", "research-job-1")).toEqual([]);
  });
});

