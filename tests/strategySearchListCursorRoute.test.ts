import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAuthenticatedUser: vi.fn(),
  listJobs: vi.fn(),
}));

vi.mock("../src/lib/rextora/auth/requireUser", () => ({
  requireAuthenticatedUser: mocks.requireAuthenticatedUser,
  requirePermission: vi.fn(),
}));
vi.mock("../src/lib/rextora/strategySearch/jobApiService", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/rextora/strategySearch/jobApiService")>();
  return { ...actual, listStrategySearchJobsApi: mocks.listJobs };
});

import { GET } from "../app/api/rextora/strategy-search/route";

afterEach(() => vi.clearAllMocks());

describe("GET Strategy Search cursor paging", () => {
  it("applies the cursor after authenticated ownership context is resolved", async () => {
    mocks.requireAuthenticatedUser.mockReturnValue({
      ok: true,
      user: { userId: "owner-a", role: "member" },
    });
    mocks.listJobs.mockReturnValue([]);
    const response = await GET(new Request(
      "http://localhost/api/rextora/strategy-search?limit=20&beforeCreatedAt=2026-09-01T00%3A00%3A00.000Z&beforeJobId=job-a",
    ));
    expect(response.status).toBe(200);
    expect(mocks.listJobs).toHaveBeenCalledWith(expect.objectContaining({
      limit: 20,
      beforeCreatedAt: "2026-09-01T00:00:00.000Z",
      beforeJobId: "job-a",
      viewerUserId: "owner-a",
      viewerRole: "member",
    }));
  });

  it("rejects partial or invalid cursors without querying the job list", async () => {
    mocks.requireAuthenticatedUser.mockReturnValue({
      ok: true,
      user: { userId: "owner-a", role: "member" },
    });
    const partial = await GET(new Request(
      "http://localhost/api/rextora/strategy-search?beforeCreatedAt=2026-09-01T00%3A00%3A00.000Z",
    ));
    const invalid = await GET(new Request(
      "http://localhost/api/rextora/strategy-search?beforeCreatedAt=not-a-date&beforeJobId=job-a",
    ));
    expect(partial.status).toBe(400);
    expect(invalid.status).toBe(400);
    expect(mocks.listJobs).not.toHaveBeenCalled();
  });
});
