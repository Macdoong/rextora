import { apiErrorResponse, apiJsonResponse } from "@/src/lib/rextora/apiResponse";
import { classifyFirstRunStatus } from "@/src/lib/rextora/firstRun/firstRunStatus";
import {
  saveFirstRunOnboardingPreferences,
  type FirstRunExperienceLevel,
  type FirstRunResearchObjective,
} from "@/src/lib/rextora/firstRun/firstRunStateStore";
import { requirePermission } from "@/src/lib/rextora/auth/requireUser";

const EXPERIENCE_LEVELS = new Set<FirstRunExperienceLevel>(["new", "familiar", "advanced"]);
const RESEARCH_OBJECTIVES = new Set<FirstRunResearchObjective>([
  "explore",
  "test_idea",
  "build_strategy",
  "improve_process",
]);
type OnboardingAction = "progress" | "dismiss" | "complete";

/** Save only authenticated-user onboarding preferences; never changes demo setup. */
export async function POST(request: Request) {
  const auth = requirePermission(request, "settings:write");
  if (!auth.ok) return auth.response;

  const startedAt = Date.now();
  try {
    const body = await request.json().catch(() => ({})) as {
      experienceLevel?: unknown;
      researchObjective?: unknown;
      action?: unknown;
    };
    const action: OnboardingAction =
      body.action === "dismiss" || body.action === "complete" ? body.action : "progress";
    if (body.action !== undefined && !["progress", "dismiss", "complete"].includes(String(body.action))) {
      return apiErrorResponse("온보딩 작업 값이 올바르지 않습니다.", Date.now() - startedAt, 400);
    }
    if (body.experienceLevel !== undefined && !EXPERIENCE_LEVELS.has(body.experienceLevel as FirstRunExperienceLevel)) {
      return apiErrorResponse("경험 수준을 다시 선택해 주세요.", Date.now() - startedAt, 400);
    }
    if (body.researchObjective !== undefined && !RESEARCH_OBJECTIVES.has(body.researchObjective as FirstRunResearchObjective)) {
      return apiErrorResponse("연구 목표를 다시 선택해 주세요.", Date.now() - startedAt, 400);
    }

    const now = new Date().toISOString();
    const preferences = saveFirstRunOnboardingPreferences(auth.user.userId, {
      ...(body.experienceLevel !== undefined
        ? { experienceLevel: body.experienceLevel as FirstRunExperienceLevel }
        : {}),
      ...(body.researchObjective !== undefined
        ? { researchObjective: body.researchObjective as FirstRunResearchObjective }
        : {}),
      ...(action === "dismiss" ? { dismissedAt: now } : {}),
      ...(action === "complete" ? { completedAt: now, dismissedAt: null } : {}),
    });
    const status = classifyFirstRunStatus(auth.user);
    return apiJsonResponse(
      { preferences, status },
      { source: "first-run-onboarding", cached: false, durationMs: Date.now() - startedAt },
    );
  } catch (error) {
    return apiErrorResponse(
      error instanceof Error ? error.message : "온보딩 설정을 저장하지 못했습니다.",
      Date.now() - startedAt,
    );
  }
}
