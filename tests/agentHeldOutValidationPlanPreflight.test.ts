import { describe, expect, it } from "vitest";
import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";
import { routeConversationTurn } from "../src/lib/rextora/agent/v2/conversation/conversationRouter";
import { blockHeldOutValidationApprovalPlan } from "../src/lib/rextora/agent/heldOutValidationPlanPreflight";

describe("held-out validation plan preflight", () => {
  it("removes write and approval claims when the selected candidate is not frozen", () => {
    const route = routeConversationTurn({
      query: "후보 2번의 예약된 독립 검증을 진행해줘",
      history: [],
      entities: { ...emptyEntityMemory(), jobId: "search_selected_1" },
      lifecycleStage: "results_review",
      pendingApprovals: [],
    });
    expect(route.requestedWriteTools).toContain("research.validate_candidate");
    expect(route.requiresApproval).toBe(true);

    const blocked = blockHeldOutValidationApprovalPlan(
      route,
      "선택 후보가 그룹의 고정 합격 후보가 아닙니다.",
    );

    expect(blocked).toMatchObject({
      requestedWriteTools: [],
      requiresApproval: false,
      reason: "선택 후보가 그룹의 고정 합격 후보가 아닙니다.",
    });
    expect(route.requestedWriteTools).toContain("research.validate_candidate");
    expect(route.requiresApproval).toBe(true);
  });
});
