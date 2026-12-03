import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { requireAuthenticatedUser } from "@/src/lib/rextora/auth/requireUser";
import {
  researchSocketProbeStatus,
  startResearchSocketProbe,
  stopResearchSocketProbe,
} from "@/src/lib/rextora/scalpArenaResearch/socketProbe";

export const dynamic = "force-dynamic";

function disabled(): boolean {
  return process.env.REXTORA_RESEARCH_SOCKET_PROBE !== "1";
}

export async function GET(request: Request) {
  if (disabled()) return apiErrorResponse("연구 소켓 확인이 꺼져 있습니다.", 0, 404);
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const started = Date.now();
  return apiJsonResponse(researchSocketProbeStatus(), {
    source: "scalp-arena-research-socket-probe",
    cached: false,
    durationMs: Date.now() - started,
  });
}

export async function POST(request: Request) {
  if (disabled()) return apiErrorResponse("연구 소켓 확인이 꺼져 있습니다.", 0, 404);
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const started = Date.now();
  const body = await request.json().catch(() => null) as { action?: string } | null;
  const action = body?.action;
  const status = action === "start"
    ? startResearchSocketProbe()
    : action === "stop"
      ? stopResearchSocketProbe()
      : researchSocketProbeStatus();
  return apiJsonResponse(status, {
    source: "scalp-arena-research-socket-probe",
    cached: false,
    durationMs: Date.now() - started,
  });
}
