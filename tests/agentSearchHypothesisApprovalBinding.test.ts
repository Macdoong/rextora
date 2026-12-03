import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSearchPlanDraft } from "../src/lib/rextora/agent/searchPlanDraft";
import { handleSearchCreate } from "../src/lib/rextora/agent/v2/tools/execHandlers";
import { executeTool } from "../src/lib/rextora/agent/v2/tools/toolExecutor";
import type { ToolContext } from "../src/lib/rextora/agent/v2/tools/toolContext";
import { getSearchPlan } from "../src/lib/rextora/strategySearch/searchPlan";
import {
  getStrategySearchJobApi,
  setStrategySearchApiStoreOptionsForTests,
} from "../src/lib/rextora/strategySearch/jobApiService";
import {
  attachSearchHypothesesToPlan,
  buildApprovalDraft,
  searchPlanToAgentPlan,
} from "../src/lib/rextora/agent/planDrafts";
import { validateCommandSchema } from "../src/lib/rextora/agent/typedCommand";
import { validateCreateSearchJobBody } from "../src/lib/rextora/strategySearch/jobApiValidation";
import {
  SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
  searchFamilyGatePassClaim,
  searchFamilyGatePassPrediction,
} from "../src/lib/rextora/agent/v2/research/hypothesisOutcomeEvaluation";

const hypothesis = {
  titleKo: "Order Block 가설",
  hypothesisKo: searchFamilyGatePassClaim("오더블럭"),
  rationaleKo: "탐색 결과의 가족별 통과 수로 제한된 예측을 확인합니다.",
  testablePredictionKo: searchFamilyGatePassPrediction("오더블럭"),
  falsificationCriteriaKo: SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
  assumptionsKo: [],
  patternSpaceId: "order_block",
  status: "untested" as const,
};

function pendingSearchPlan(researchObjectiveKo?: string) {
  return buildApprovalDraft(searchPlanToAgentPlan(buildSearchPlanDraft({
    requestedSymbol: "BTCUSDT",
    researchObjectiveKo,
  })));
}

describe("AI Search hypothesis approval binding", () => {
  let rootDir: string;
  let previousDataRoot: string | undefined;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-hypothesis-binding-"));
    previousDataRoot = process.env.REXTORA_DATA_DIR;
    process.env.REXTORA_DATA_DIR = rootDir;
    setStrategySearchApiStoreOptionsForTests({ rootDir });
  });

  afterEach(() => {
    setStrategySearchApiStoreOptionsForTests(null);
    if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataRoot;
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it("preserves authoritative review period and cost assumptions in the saved command snapshot", () => {
    const command = pendingSearchPlan().typedCommand!;
    expect(command.factsSnapshot).toEqual(expect.arrayContaining([
      expect.objectContaining({ labelKo: "분석 기간", value: expect.stringContaining("UTC") }),
      expect.objectContaining({ labelKo: "비용 가정", value: expect.stringContaining("수수료율") }),
    ]));
  });

  it("persists only family-attributed hypotheses on a valid typed approval", () => {
    const plan = attachSearchHypothesesToPlan(pendingSearchPlan(), [hypothesis]);
    expect(plan.typedCommand?.parameters.researchHypotheses).toEqual([hypothesis]);
    const body = plan.typedCommand?.parameters.createBody as {
      operatorPlan?: { selectedSpaceIds?: string[] };
    };
    expect(body.operatorPlan?.selectedSpaceIds).toContain("order_block");
    expect(validateCommandSchema(plan.typedCommand!).ok).toBe(true);
  });

  it("aligns a valid model-linked family with the exact approved Search scope and preserves other reviewed settings", () => {
    const base = pendingSearchPlan();
    const baseCommand = base.typedCommand!;
    const baseBody = baseCommand.parameters.createBody as Record<string, unknown>;
    const baseOperator = baseBody.operatorPlan as Record<string, unknown>;
    const supplyDemand = attachSearchHypothesesToPlan(base, [{
      ...hypothesis,
      titleKo: "공급·수요 재진입 가설",
      hypothesisKo: searchFamilyGatePassClaim("공급·수요"),
      testablePredictionKo: searchFamilyGatePassPrediction("공급·수요"),
      patternSpaceId: "supply_demand",
    }]);
    const approvedCommand = supplyDemand.typedCommand!;
    const approvedBody = approvedCommand.parameters.createBody as Record<string, unknown>;
    const approvedOperator = approvedBody.operatorPlan as Record<string, unknown>;

    expect(approvedOperator.selectedSpaceIds).toEqual(["supply_demand"]);
    expect(approvedOperator.patternSelectionMode).toBe("manual");
    expect(approvedBody.baseCostConfig).toEqual(baseBody.baseCostConfig);
    expect(approvedBody.passPolicy).toEqual(baseBody.passPolicy);
    expect(approvedBody.evaluationWindows).toEqual(baseBody.evaluationWindows);
    expect(approvedBody.dataRef).toEqual(baseBody.dataRef);
    expect(approvedOperator.candidateBudget).toBe(baseOperator.candidateBudget);
    expect(approvedOperator.maxExperiments).toBe(baseOperator.maxExperiments);
    expect(supplyDemand.fields.find((field) => field.key === "patterns")?.value).toContain("공급·수요");
    expect(approvedCommand.factsSnapshot).toEqual(expect.arrayContaining([
      expect.objectContaining({ labelKo: "패턴", value: "공급·수요" }),
    ]));
    expect(approvedCommand.requestHash).not.toBe(baseCommand.requestHash);
    expect(approvedCommand.parameters.settingSourceSnapshot).toEqual(expect.arrayContaining([
      expect.objectContaining({
        key: "patterns",
        value: "공급·수요",
        source: "schema",
        reasonKo: expect.stringContaining("사용자 요구사항은 아닙니다"),
      }),
    ]));
    expect(validateCommandSchema(approvedCommand).ok).toBe(true);
    expect(() => validateCreateSearchJobBody(approvedBody)).not.toThrow();
  });

  it("binds an unlinked provider hypothesis to a family explicitly named by the user", () => {
    const objective = "BTCUSDT 공급·수요(supply_demand) 재진입 가설을 검증해 주세요.";
    const plan = attachSearchHypothesesToPlan(pendingSearchPlan(objective), [{
      ...hypothesis,
      titleKo: "공급·수요 구역 재진입",
      hypothesisKo: searchFamilyGatePassClaim("공급·수요"),
      testablePredictionKo: searchFamilyGatePassPrediction("공급·수요"),
      patternSpaceId: undefined,
    }]);
    const command = plan.typedCommand!;
    const body = command.parameters.createBody as {
      operatorPlan?: { selectedSpaceIds?: string[]; patternSelectionMode?: string };
    };

    expect(body.operatorPlan).toMatchObject({
      selectedSpaceIds: ["supply_demand"],
      patternSelectionMode: "manual",
    });
    expect(command.parameters.researchHypotheses).toEqual([
      expect.objectContaining({ patternSpaceId: "supply_demand", status: "untested" }),
    ]);
    expect(validateCommandSchema(command).ok).toBe(true);
  });

  it("does not infer a user-selected family from a hypothesis that does not name it", () => {
    const plan = attachSearchHypothesesToPlan(
      pendingSearchPlan("공급·수요(supply_demand) 가설을 검증해 주세요."),
      [{ ...hypothesis, titleKo: "일반 추세 가설", patternSpaceId: undefined }],
    );

    expect(plan.typedCommand?.parameters.researchHypotheses).toEqual([
      { ...hypothesis, titleKo: "일반 추세 가설", patternSpaceId: undefined },
    ]);
    expect((plan.typedCommand?.parameters.createBody as {
      operatorPlan?: { selectedSpaceIds?: string[] };
    }).operatorPlan?.selectedSpaceIds).toEqual(["supply_demand"]);
  });

  it("creates an isolated persisted Search with the family carried by the approved command", async () => {
    const plan = attachSearchHypothesesToPlan(pendingSearchPlan(), [{
      ...hypothesis,
      titleKo: "공급·수요 재진입 가설",
      hypothesisKo: searchFamilyGatePassClaim("공급·수요"),
      testablePredictionKo: searchFamilyGatePassPrediction("공급·수요"),
      patternSpaceId: "supply_demand",
    }]);
    const command = plan.typedCommand!;
    expect(command.approvalStatus).toBe("pending_approval");
    expect(validateCommandSchema(command).ok).toBe(true);
    const context: ToolContext = {
      sessionId: "hypothesis-binding-isolated-session",
      userId: "hypothesis-binding-owner",
      userRole: "operator",
      approved: true,
      approvalId: "hypothesis-binding-approved-command",
      lifecycleContext: null,
      entityMemory: null,
    };

    const created = await handleSearchCreate({
      createBody: command.parameters.createBody,
      researchHypotheses: command.parameters.researchHypotheses,
    }, context);
    const persistedJob = getStrategySearchJobApi(created.jobId);
    const persistedPlan = getSearchPlan(created.jobId, { rootDir });

    expect(persistedJob.ownerUserId).toBe(context.userId);
    expect(persistedJob.status).toBe("queued");
    expect(persistedPlan?.spaces.map((space) => space.id)).toEqual(["supply_demand"]);
    expect(persistedPlan?.patternSelectionMode).toBe("manual");
    expect(persistedPlan?.researchHypotheses).toEqual([expect.objectContaining({
      titleKo: "공급·수요 재진입 가설",
      patternSpaceId: "supply_demand",
    })]);
  });

  it("binds preserved hypotheses to approval while stripping an unselected execution mapping", () => {
    const base = pendingSearchPlan();
    const approvedWithHypothesis = attachSearchHypothesesToPlan(base, [hypothesis]);
    expect(approvedWithHypothesis.typedCommand?.requestHash)
      .not.toBe(base.typedCommand?.requestHash);
    const wrongFamily = attachSearchHypothesesToPlan(base, [{
      ...hypothesis,
      patternSpaceId: "unsupported_family",
    }]);
    expect(wrongFamily.typedCommand?.parameters.researchHypotheses).toEqual([
      { ...hypothesis, patternSpaceId: undefined },
    ]);
    expect(wrongFamily.typedCommand?.requestHash)
      .not.toBe(base.typedCommand?.requestHash);
    expect(validateCommandSchema(wrongFamily.typedCommand!).ok).toBe(true);
  });

  it("preserves unmapped proposals without attributing them to an executable Search family", () => {
    const base = pendingSearchPlan();
    const partial = attachSearchHypothesesToPlan(base, [
      hypothesis,
      { ...hypothesis, titleKo: "연결되지 않은 가설", patternSpaceId: undefined },
    ]);
    expect(partial.typedCommand?.parameters.researchHypotheses).toEqual([
      hypothesis,
      { ...hypothesis, titleKo: "연결되지 않은 가설", patternSpaceId: undefined },
    ]);

    const unmapped = attachSearchHypothesesToPlan(base, [
      { ...hypothesis, patternSpaceId: undefined },
    ]);
    expect(unmapped.typedCommand?.parameters.researchHypotheses).toEqual([
      { ...hypothesis, patternSpaceId: undefined },
    ]);
    expect(validateCommandSchema(unmapped.typedCommand!).ok).toBe(true);

    const duplicateFamily = attachSearchHypothesesToPlan(base, [
      hypothesis,
      { ...hypothesis, titleKo: "중복 연결 가설" },
    ]);
    expect(duplicateFamily.typedCommand?.parameters.researchHypotheses).toEqual([
      { ...hypothesis, patternSpaceId: undefined },
      { ...hypothesis, titleKo: "중복 연결 가설", patternSpaceId: undefined },
    ]);
  });

  it("executes an approved Search with an intentionally unmapped hypothesis without inventing a family link", async () => {
    const unmappedHypothesis = {
      titleKo: "미연결 거래량 가설",
      hypothesisKo: "거래량 변화와 후보 진입 간 관계를 살펴봅니다.",
      rationaleKo: "현재 지원 탐색 영역에 실행 정의가 없습니다.",
      testablePredictionKo: "사전 정의한 거래량 조건의 결과를 비교합니다.",
      falsificationCriteriaKo: "충분한 표본에서 사전 기준 차이가 없으면 지지하지 않습니다.",
      assumptionsKo: [],
      status: "untested" as const,
    };
    const approvedPlan = attachSearchHypothesesToPlan(pendingSearchPlan(), [unmappedHypothesis]);
    const command = approvedPlan.typedCommand!;
    const result = await executeTool({
      toolId: "search.create",
      input: {
        createBody: command.parameters.createBody,
        researchObjectiveKo: command.parameters.researchObjectiveKo,
        researchHypotheses: command.parameters.researchHypotheses,
        settingSourceSnapshot: command.parameters.settingSourceSnapshot,
      },
      context: {
        sessionId: "unmapped-hypothesis-session",
        userId: "unmapped-hypothesis-owner",
        userRole: "operator",
        approved: true,
        approvalId: "unmapped-hypothesis-approval",
      },
    });

    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) throw new Error(result.error.message);
    const jobId = (result.data as { jobId: string }).jobId;
    const savedJob = getStrategySearchJobApi(jobId, { rootDir });
    const savedPlan = getSearchPlan(jobId, { rootDir });
    expect(savedJob.ownerUserId).toBe("unmapped-hypothesis-owner");
    expect(savedJob.status).toBe("queued");
    expect(savedPlan?.researchHypotheses).toEqual([unmappedHypothesis]);
    expect(savedPlan?.researchHypotheses?.[0]).not.toHaveProperty("patternSpaceId");
    expect(savedPlan?.spaces.map((space) => space.id)).not.toContain("unmapped_volume");
  });
});
