import {
  strategySearchError,
  strategySearchJson,
} from "@/src/lib/rextora/strategySearch/jobApiHttp";
import { requireSearchJobAccess } from "@/src/lib/rextora/auth/requireSearchJobAccess";
import { requireAdmin } from "@/src/lib/rextora/auth/requireUser";
import {
  executeRawTrialCleanup,
  getRawTrialRetentionPolicy,
  previewRawTrialCleanup,
  setRawTrialRetentionPolicy,
  type RawTrialRetentionPolicy,
} from "@/src/lib/rextora/strategySearch/rawTrialRetention";

type Ctx = { params: Promise<{ jobId: string }> };

const POLICIES = new Set<RawTrialRetentionPolicy>([
  "keep_indefinitely",
  "keep_30_days",
  "keep_7_days",
  "cleanup_after_top10",
]);

/** GET /api/rextora/strategy-search/[jobId]/raw-trials — cleanup preview */
export async function GET(request: Request, context: Ctx) {
  const start = Date.now();
  try {
    const { jobId } = await context.params;
    const access = requireSearchJobAccess(request, jobId, "read");
    if (!access.ok) return access.response;
    const preview = previewRawTrialCleanup(jobId);
    return strategySearchJson(
      {
        ...preview,
        policy: getRawTrialRetentionPolicy(),
      },
      Date.now() - start,
    );
  } catch (err) {
    return strategySearchError(err, Date.now() - start);
  }
}

/**
 * POST /api/rextora/strategy-search/[jobId]/raw-trials
 * body: { action: "preview" | "cleanup" | "setPolicy", dryRun?: boolean, policy?: string }
 */
export async function POST(request: Request, context: Ctx) {
  const start = Date.now();
  try {
    const { jobId } = await context.params;
    const access = requireSearchJobAccess(request, jobId, "write", "research:run");
    if (!access.ok) return access.response;
    const body = (await request.json().catch(() => null)) as {
      action?: string;
      dryRun?: boolean;
      policy?: string;
    } | null;
    const action = body?.action ?? "preview";

    if (action === "setPolicy") {
      // Retention policy is shared by the entire Search store, not by this job.
      // Keep the per-job write/origin check above and require maintenance access
      // before allowing a customer request to change this global setting.
      const admin = requireAdmin(request);
      if (!admin.ok) return admin.response;
      const policy = body?.policy as RawTrialRetentionPolicy | undefined;
      if (!policy || !POLICIES.has(policy)) {
        throw new Error("invalid retention policy");
      }
      setRawTrialRetentionPolicy(policy);
      return strategySearchJson(
        { policy: getRawTrialRetentionPolicy(), jobId },
        Date.now() - start,
      );
    }

    if (action === "cleanup") {
      const result = executeRawTrialCleanup(jobId, {
        dryRun: body?.dryRun !== false ? true : false,
        policy: POLICIES.has(body?.policy as RawTrialRetentionPolicy)
          ? (body?.policy as RawTrialRetentionPolicy)
          : undefined,
      });
      return strategySearchJson(result, Date.now() - start);
    }

    const preview = previewRawTrialCleanup(jobId, {
      policy: POLICIES.has(body?.policy as RawTrialRetentionPolicy)
        ? (body?.policy as RawTrialRetentionPolicy)
        : undefined,
    });
    return strategySearchJson(preview, Date.now() - start);
  } catch (err) {
    return strategySearchError(err, Date.now() - start);
  }
}
