import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { requireCeo } from "@/src/lib/rextora/auth/requireUser";
import { getCrossProcessDrainStatus, setMaintenanceGate } from "@/src/lib/rextora/runtimeMaintenanceGate";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const auth = requireCeo(request);
  if (!auth.ok) return auth.response;
  const started = Date.now();
  return apiJsonResponse(getCrossProcessDrainStatus(), {
    source: "runtime-maintenance-gate",
    cached: false,
    durationMs: Date.now() - started,
  });
}

export async function POST(request: Request) {
  const auth = requireCeo(request);
  if (!auth.ok) return auth.response;
  const started = Date.now();
  const body = (await request.json().catch(() => null)) as {
    active?: unknown;
    reason?: unknown;
  } | null;
  if (typeof body?.active !== "boolean") {
    return apiErrorResponse("active boolean field is required", Date.now() - started, 400);
  }

  // PHASE 18-B hardened release safety gate:
  // Do NOT allow clearing maintenance while unresolved admitted work, unknown
  // execution ownership (crashed orphan leases), corrupt lease registry, or
  // corrupt/missing gate state exist.
  if (body.active === false) {
    const drain = getCrossProcessDrainStatus();
    if (
      drain.riskIncreasingActiveCount > 0 ||
      drain.crashedOrphanCount > 0 ||
      drain.corruptLeaseCount > 0 ||
      (drain.registryIntegrity !== "INTACT" && drain.registryIntegrity !== "UNINITIALIZED") ||
      drain.gate.state === "corrupt" ||
      drain.gate.state === "missing_after_init" ||
      drain.trackingDegraded
    ) {
      return apiErrorResponse(
        `Cannot release maintenance gate while unresolved or unsafe state remains (riskActive=${drain.riskIncreasingActiveCount}, orphans=${drain.crashedOrphanCount}, corruptLeases=${drain.corruptLeaseCount}, registry=${drain.registryIntegrity}, gate=${drain.gate.state}, degraded=${drain.trackingDegraded}).`,
        Date.now() - started,
        409,
      );
    }
  }

  const state = setMaintenanceGate({
    active: body.active,
    reason: typeof body.reason === "string" ? body.reason.slice(0, 200) : null,
    updatedBy: auth.user.userId,
  });
  return apiJsonResponse(
    {
      state,
      drain: getCrossProcessDrainStatus(),
      note: body.active
        ? "New risk-increasing execution blocked atomically; protective paths & existing Arena session management preserved."
        : "Maintenance gate cleared; trading does NOT auto-resume.",
    },
    { source: "runtime-maintenance-gate", cached: false, durationMs: Date.now() - started },
  );
}
