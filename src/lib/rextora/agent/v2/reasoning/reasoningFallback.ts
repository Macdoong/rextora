/**
 * Deterministic V1 fallback reasoning — no provider required.
 */

import type { AgentIntentType } from "../../types";
import type { AgentGoal } from "../../goalDetector";
import type { ConversationEntityMemory } from "../../conversationContext";
import type { FactItem } from "../../types";
import type { AgentPlanDraft } from "../../planDrafts";
import crypto from "node:crypto";
import {
  buildSearchPlanDraft,
  extractExplicitSearchSpaceIds,
  searchPlanDraftToFacts,
  resolveSearchPlanResearchObjective,
} from "../../searchPlanDraft";
import {
  buildApprovalDraft,
  buildBacktestPlanDraft,
  buildPaperPlanDraft,
  searchPlanToAgentPlan,
} from "../../planDrafts";
import { resolveExecutableStrategyHash } from "../../strategyCommandIdentity";
import { buildDecisionContext } from "../../decisionContext";
import type { ReasoningArtifact, ReasoningInput, ToolPlanItem } from "./reasoningTypes";
import type { ResearchHypothesis } from "./reasoningTypes";
import {
  searchFamilyGatePassClaim,
  SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
  SEARCH_FAMILY_LABELS_KO,
  searchFamilyGatePassPrediction,
} from "../research/hypothesisOutcomeEvaluation";
import { ALL_SEARCH_SPACES } from "../../../strategySearch/searchSpaces";
import { buildResearchResultsSummary } from "../../../strategySearch/researchResultsSummary";
import { getSearchJob } from "../../../strategySearch/jobStore";
import {
  buildCancelReplacePlan,
  buildModifiedSearchPlan,
  buildMonitorSteps,
  buildNewSearchPlan,
  computeSearchPlanHash,
  detectTimeframeChange,
  pickDifferentPatternCombo,
  buildSearchCreatePlanSteps,
} from "./toolPlanBuilder";
import { newReasoningId } from "./reasoningSchema";
import {
  extractExplicitSearchSymbol,
  extractExplicitSearchTimeframe,
} from "../../intentParser";

export function patternIdsFromFacts(facts: FactItem[]): string[] {
  const pat = facts.find((f) =>
    (f.labelKo.includes("패턴") || f.labelKo.includes("탐색 공간")) &&
    !f.labelKo.includes("설정"),
  );
  if (!pat) return ["order_block", "fvg"];
  const ids = extractExplicitSearchSpaceIds(pat.value);
  return ids.length > 0 ? ids : ["order_block", "fvg"];
}

function blockedArtifact(
  input: ReasoningInput,
  reasonKo: string,
): ReasoningArtifact {
  return {
    reasoningId: newReasoningId(),
    sessionId: input.sessionId,
    goal: "blocked",
    userIntent: input.query,
    confidence: 0.99,
    currentStateSummary: "안전 정책에 의해 차단됨",
    verifiedFactRefs: [],
    assumptions: [],
    missingInformation: [],
    decision: "요청을 수행할 수 없습니다",
    decisionReason: reasonKo,
    recommendedAction: "허용된 연구·검증 단계만 진행할 수 있습니다",
    toolPlan: [],
    requiresApproval: false,
    riskLevel: "blocked",
    blockedReason: reasonKo,
    fallbackUsed: true,
    provider: "local",
    model: "v1_fallback",
    createdAt: new Date().toISOString(),
    conclusionKo: reasonKo,
    explanationKo:
      "Live·실주문·SAFE 변경은 Rextora 정책상 차단됩니다. 승인 없이 실행되지 않습니다.",
  };
}

function factsToRefs(facts: FactItem[]): string[] {
  return facts.slice(0, 12).map((f) => `${f.labelKo}::${f.value}`);
}

function usableFactValue(
  facts: FactItem[],
  labels: string[],
): string | null {
  const fact = facts.find((item) => labels.some((label) => item.labelKo === label));
  const value = fact?.value?.trim();
  if (!value || value === "없음" || value === "—") return null;
  return value;
}

function previousSearchObjective(input: ReasoningInput): string | null {
  const parameters = input.pendingPlan?.typedCommand?.parameters;
  const fromPending = parameters && typeof parameters.researchObjectiveKo === "string"
    ? parameters.researchObjectiveKo
    : null;
  if (fromPending?.trim()) return fromPending;
  return usableFactValue(input.facts, ["사용자 연구 목표", "기존 연구 목표"]);
}

function localSearchHypotheses(patternSpaceIds: readonly string[]): ResearchHypothesis[] {
  const selected = new Set(patternSpaceIds);
  return ALL_SEARCH_SPACES
    .filter((space) => selected.has(space.id))
    .flatMap((space) => {
      const labelKo = SEARCH_FAMILY_LABELS_KO[space.id];
      if (!labelKo) return [];
      return [{
        titleKo: `${labelKo} 검증 전 가설`,
        hypothesisKo: searchFamilyGatePassClaim(labelKo),
        rationaleKo: `이 가설은 실제 Search에 포함된 ${labelKo} 계열에만 연결되며, 탐색 범위와 비용 가정은 승인 화면의 저장 설정을 따릅니다.`,
        testablePredictionKo: searchFamilyGatePassPrediction(labelKo),
        falsificationCriteriaKo: SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
        assumptionsKo: [
          "이 항목은 검증 전 연구 가설이며 수익·승률·추천을 뜻하지 않습니다.",
          "실제 판단에는 저장된 캔들·비용·통과 기준과 완료된 평가 기록만 사용합니다.",
        ],
        patternSpaceId: space.id,
        status: "untested" as const,
      }];
    })
    .slice(0, 3);
}

function pendingSearchCreateBody(input: ReasoningInput): Record<string, unknown> | null {
  const parameters = input.pendingPlan?.typedCommand?.parameters;
  const body = parameters?.createBody;
  return body && typeof body === "object" && !Array.isArray(body)
    ? body as Record<string, unknown>
    : null;
}

function planToWriteSteps(plan: AgentPlanDraft | null): ToolPlanItem[] {
  if (!plan?.typedCommand) return [];
  const cmd = plan.typedCommand;
  if (cmd.commandType === "create_strategy_search_job") {
    return buildSearchCreatePlanSteps(
      buildSearchPlanDraft({
        requestedSymbol: cmd.symbol,
        requestedTimeframe: cmd.timeframe,
        researchObjectiveKo: typeof cmd.parameters.researchObjectiveKo === "string"
          ? cmd.parameters.researchObjectiveKo
          : null,
      }),
    );
  }
  if (cmd.commandType === "run_backtest") {
    return [
      {
        stepId: "run_backtest",
        toolId: "backtest.run",
        arguments: cmd.parameters,
        dependsOn: [],
        purpose: "백테스트 실행",
        expectedResult: "runId 저장",
        requiresApproval: true,
        executionOrder: 1,
        onFailure: "abort",
        status: "pending",
      },
    ];
  }
  if (cmd.commandType === "prepare_paper_session") {
    return [
      {
        stepId: "prepare_paper",
        toolId: "paper.prepare",
        arguments: cmd.parameters,
        dependsOn: [],
        purpose: "모의매매 세션 준비",
        expectedResult: "pending_approval 세션",
        requiresApproval: true,
        executionOrder: 1,
        onFailure: "abort",
        status: "pending",
      },
    ];
  }
  return [];
}

export function buildFallbackReasoning(
  input: ReasoningInput,
): ReasoningArtifact {
  const intent = input.intentType;
  const decision = buildDecisionContext(intent, input.facts, input.entities);

  if (
    intent === "start_live" ||
    intent === "execute_trade" ||
    intent === "modify_safe"
  ) {
    return blockedArtifact(
      input,
      decision.conclusionKo ||
        "Live·실주문·SAFE 변경은 허용되지 않습니다.",
    );
  }

  let toolPlan: ToolPlanItem[] = [];
  let requestHash: string | null = null;
  let planId: string | null = null;
  let requiresApproval = false;
  const pendingPlan = input.pendingPlan;

  const tfChange = detectTimeframeChange(input.query);
  const explicitSymbol = extractExplicitSearchSymbol(input.query);
  const explicitTimeframe = extractExplicitSearchTimeframe(input.query);
  const wantsDifferent =
    /다른\s*(?:패턴|설정)|different\s*pattern|겹치지|이전.*다르|검증하지\s*않은.*패턴/i.test(input.query);
  const wantsCancelReplace =
    /취소.*다시|cancel.*replace|다시\s*해/i.test(input.query);
  const activeJobId =
    input.entities.jobId ??
    input.context?.jobId ??
    input.workspace?.currentSearchJobId ??
    input.facts.find((f) => f.labelKo.includes("작업 ID"))?.value ??
    null;
  const paperSessionId =
    input.entities.paperSessionId ??
    input.context?.paperSessionId ??
    usableFactValue(input.facts, ["모의매매 세션 ID", "Paper 세션 ID", "세션 ID"]);
  const activeStrategyId =
    input.entities.strategyId ??
    input.context?.strategyId ??
    usableFactValue(input.facts, ["후보 전략 ID", "전략 ID"]);

  let validationConclusionKo: string | null = null;
  let validationExplanationKo: string | null = null;
  let validationRecommendedActionKo: string | null = null;
  let replacementObjectiveBlock: string | null = null;

  const prevPatterns =
    input.workspace?.currentPatterns && input.workspace.currentPatterns.length > 0
      ? input.workspace.currentPatterns
      : patternIdsFromFacts(input.facts);
  const selectedSearchStatus = usableFactValue(input.facts, ["선택 탐색 실행 상태"]);
  const cancelableSearchStatuses = new Set([
    "대기 중", "진행 중", "중단됨", "일시 정지 요청 중", "일시 정지",
  ]);
  const terminalSearchStatuses = new Set(["완료", "실패", "취소됨"]);
  const transitionalSearchStatuses = new Set(["취소 요청 중", "취소 중"]);
  const replacementStatusUnknown = Boolean(
    wantsCancelReplace && activeJobId &&
    !cancelableSearchStatuses.has(selectedSearchStatus ?? "") &&
    !terminalSearchStatuses.has(selectedSearchStatus ?? "") &&
    !transitionalSearchStatuses.has(selectedSearchStatus ?? ""),
  );
  const replacementStatusInTransition = Boolean(
    wantsCancelReplace && activeJobId &&
    transitionalSearchStatuses.has(selectedSearchStatus ?? ""),
  );

  if (intent === "research_candidate_set_validation_request") {
    const clause = input.query.match(/(?:후보|candidates?)\s*(.*?)(?:의|을|를|에|독립|예약|held.?out|independent)/i)?.[1] ?? "";
    const ranks = [...new Set([...clause.matchAll(/\d+/g)].map((match) => Number(match[0])))].sort((a, b) => a - b);
    let selections: Array<{ candidateRank: number; candidateId: string; iteration: number; paramsHash: string }> = [];
    let selectedLabels: string[] = [];
    if (activeJobId && input.userId && ranks.length >= 2 && ranks.length <= 10) {
      const job = getSearchJob(activeJobId);
      if (job?.ownerUserId === input.userId && job.status === "completed") {
        const top10 = buildResearchResultsSummary(activeJobId).top10;
        const selected = ranks.map((candidateRank) => {
          const candidate = top10[candidateRank - 1];
          return candidate?.finalRecommendable
            ? { candidateRank, candidateId: candidate.candidateId, iteration: candidate.iteration, paramsHash: candidate.paramsHash, group: candidate.rankingCompatibilityGroup }
            : null;
        });
        if (
          selected.every((candidate) => candidate !== null) &&
          new Set(selected.map((candidate) => candidate?.group)).size === 1
        ) {
          selections = selected.map((candidate) => ({
            candidateRank: candidate!.candidateRank,
            candidateId: candidate!.candidateId,
            iteration: candidate!.iteration,
            paramsHash: candidate!.paramsHash,
          }));
        }
        if (selections.length) {
          selectedLabels = ranks.map((rank) => `${rank}번 ${top10[rank - 1]!.displayAlias}`);
          validationConclusionKo = `후보 ${selectedLabels.join(", ")}의 고정 후보 집합 독립 비교 검증 계획을 준비했습니다. 실행 범위를 확인한 뒤 승인해 주세요.`;
          validationRecommendedActionKo = "후보별 독립 비교 검증 계획 확인";
        }
      }
    }
    if (!activeJobId) {
      validationConclusionKo = "비교 검증할 저장 탐색 작업을 확인하지 못했습니다. 먼저 해당 탐색을 선택해 주세요.";
      validationExplanationKo = "소유자가 확인된 완료 Search 보고서만 고정 후보 집합 검증에 사용할 수 있습니다.";
    } else if (!selections.length) {
      validationConclusionKo = "선택한 번호에서 동일 평가 그룹의 독립 검증 가능 후보 2~10개를 확인하지 못했습니다. 저장 보고서와 소유자, 후보 상태를 확인해 주세요.";
      validationExplanationKo = "후보 집합은 승인 전에 저장된 최종 적격 후보와 정확히 결합되어야 합니다. 조건을 확인할 수 없으면 실행하지 않습니다.";
    } else {
      toolPlan = [{
        stepId: "validate_fixed_candidate_set",
        toolId: "research.validate_candidate_set",
        arguments: { jobId: activeJobId, candidates: selections },
        dependsOn: [],
        purpose: `저장 보고서의 ${selectedLabels.join(", ")}를 고정 후보 묶음으로 비교 검증`,
        expectedResult: "동일 예약 구간에서 평가한 후보별 독립 비교 근거(승자·추천 없음)",
        requiresApproval: true,
        executionOrder: 1,
        onFailure: "abort",
        status: "pending",
      }];
      requiresApproval = true;
      requestHash = crypto.createHash("sha256")
        .update(`research.validate_candidate_set:${activeJobId}:${JSON.stringify(selections)}`)
        .digest("hex");
      planId = `research_candidate_set_validation_${newReasoningId()}`;
      validationConclusionKo = `후보 ${selectedLabels.join(", ")}의 고정 후보 집합 독립 비교 검증 계획을 준비했습니다. 실행 범위를 확인한 뒤 승인해 주세요.`;
      validationExplanationKo = "승인 후 동일한 예약 구간과 캡처된 데이터를 사용합니다. 결과는 후보별 비교 근거이며 우승 후보, 추천, Paper/Live 승인 자격을 만들지 않습니다.";
    }
  } else if (intent === "research_validation_request") {
    const rankMatch = input.query.match(/(?:후보\s*(?:#|번호)?\s*(\d+)|(\d+)\s*번\s*후보)|candidate\s*#?(\d+)/i);
    const candidateRank = Number(rankMatch?.[1] ?? rankMatch?.[2] ?? rankMatch?.[3]);
    const candidateFact = Number.isInteger(candidateRank) && candidateRank > 0
      ? input.facts.find((fact) => fact.labelKo.startsWith(`탐색 후보 #${candidateRank} ·`))
      : undefined;
    const gatePassed = Boolean(
      candidateFact?.value.includes("예약 독립 검증 가능") &&
      !candidateFact.value.includes("예약 독립 검증 불가"),
    );
    if (!activeJobId) {
      validationConclusionKo = "검증할 저장 탐색 작업을 확인하지 못했습니다. 먼저 해당 탐색을 선택해 주세요.";
      validationExplanationKo = "독립 검증은 소유자가 확인된 저장 Search 작업과 결과만 대상으로 합니다.";
    } else if (!candidateFact || !gatePassed || candidateRank > 10) {
      validationConclusionKo = "선택한 번호에서 독립 검증이 가능한 탐색 내부 게이트 통과 후보를 확인하지 못했습니다. 저장 보고서의 후보 번호를 확인해 주세요.";
      validationExplanationKo = "후보 순위와 통과 상태는 저장된 탐색 보고서에서 확인해야 합니다. 조건에 맞지 않으면 검증을 실행하지 않습니다.";
    } else {
      toolPlan = [{
        stepId: "validate_selected_candidate",
        toolId: "research.validate_candidate",
        arguments: { jobId: activeJobId, candidateRank },
        dependsOn: [],
        purpose: `후보 ${candidateRank}의 예약 독립 구간 검증`,
        expectedResult: "저장된 독립 구간 평가와 입력 증거",
        requiresApproval: true,
        executionOrder: 1,
        onFailure: "abort",
        status: "pending",
      }];
      requiresApproval = true;
      requestHash = crypto.createHash("sha256")
        .update(`research.validate_candidate:${activeJobId}:${candidateRank}`)
        .digest("hex");
      planId = `research_validation_${newReasoningId()}`;
      validationConclusionKo = `후보 ${candidateRank}의 예약된 독립 구간 검증 계획을 준비했습니다. 실행 범위를 확인한 뒤 승인해 주세요.`;
      validationExplanationKo = "승인 후 기존 검증 엔진이 고정된 후보와 예약 구간을 평가합니다. 결과는 추천이나 Paper/Live 승인 자격을 부여하지 않습니다.";
    }
  } else if (intent === "research_walk_forward_request") {
    const reservation = input.facts.find((fact) => fact.labelKo === "워크포워드 프로토콜");
    const protocolReserved = reservation?.value.includes("예약됨") === true &&
      reservation.value.includes("추천 적격 아님");
    if (!activeJobId) {
      validationConclusionKo = "워크포워드 설정을 저장한 탐색 작업을 확인하지 못했습니다. 먼저 해당 작업을 선택해 주세요.";
      validationExplanationKo = "선택한 소유자의 저장된 프로토콜이 있는 탐색 작업만 실행할 수 있습니다.";
    } else if (!protocolReserved) {
      validationConclusionKo = "선택한 탐색 작업에서 저장된 워크포워드 프로토콜을 확인하지 못했습니다. 실행할 설정이 없어 시작하지 않았습니다.";
      validationExplanationKo = "AI Desk는 새 검증 구간이나 예산을 임의로 만들지 않습니다. Strategy Search에 저장된 불변 프로토콜이 있어야 합니다.";
    } else {
      toolPlan = [{
        stepId: "start_reserved_walk_forward",
        toolId: "research.start_walk_forward",
        arguments: { jobId: activeJobId },
        dependsOn: [],
        purpose: "선택한 탐색 작업의 저장된 워크포워드 실행",
        expectedResult: "폴드별 검색 및 독립 검증 진행 상태",
        requiresApproval: true,
        executionOrder: 1,
        onFailure: "abort",
        status: "pending",
      }];
      requiresApproval = true;
      requestHash = crypto.createHash("sha256")
        .update(`research.start_walk_forward:${activeJobId}`)
        .digest("hex");
      planId = `research_walk_forward_${newReasoningId()}`;
      validationConclusionKo = "저장된 워크포워드 프로토콜을 확인했습니다. 표시된 구간 수와 실행 한도를 확인한 뒤 승인해 주세요.";
      validationExplanationKo = "승인하면 변경할 수 없는 저장 설정으로 기존 Search와 독립 검증 서비스를 시작합니다. 완료 또는 충분한 증거가 확인되기 전에는 추천하지 않습니다.";
    }
  } else if (intent === "results_promote_request" && activeJobId) {
    const rankMatch = input.query.match(/(?:후보\s*(?:#|번호)?\s*(\d+)|(\d+)\s*번\s*후보)|(?:candidate|result)\s*#?\s*(\d+)/i);
    const requestedRank = Number(rankMatch?.[1] ?? rankMatch?.[2] ?? rankMatch?.[3]);
    const isExplicitCandidate = Boolean(rankMatch);
    const selectedCandidateFact = isExplicitCandidate && Number.isInteger(requestedRank) && requestedRank > 0
      ? input.facts.find((fact) => fact.labelKo.startsWith(`탐색 후보 #${requestedRank} ·`))
      : null;
    if (isExplicitCandidate && (!selectedCandidateFact || requestedRank > 10)) {
      validationConclusionKo = "선택한 후보 번호를 현재 저장 보고서에서 확인하지 못해 전략 등록 승인을 만들지 않았습니다. 최상위 후보로 자동 대체하지 않았으니 후보 목록의 번호를 확인해 주세요.";
      validationExplanationKo = "후보 번호가 owner-scoped 저장 보고서에 실제로 표시된 경우에만 해당 후보를 선택할 수 있습니다. 최상위 후보로 자동 대체하지 않았습니다.";
    } else {
      const candidateArgs = isExplicitCandidate
        ? {
            mode: "single",
            candidateRank: requestedRank,
            idempotencyKey: `results:${activeJobId}:promote_rank_${requestedRank}`,
          }
        : {
            mode: "top",
            limit: 1,
            idempotencyKey: `results:${activeJobId}:promote_top_1`,
          };
      toolPlan = [{
        stepId: isExplicitCandidate ? "promote_selected_result" : "promote_top_result",
        toolId: "results.promote",
        arguments: { jobId: activeJobId, ...candidateArgs },
        dependsOn: [],
        purpose: isExplicitCandidate
          ? `사용자가 선택한 후보 ${requestedRank}를 전략으로 등록`
          : "선택한 탐색의 최상위 결과를 전략으로 승격",
        expectedResult: "선택한 탐색 후보 전략 등록",
        requiresApproval: true,
        executionOrder: 1,
        onFailure: "abort",
        status: "pending",
      }];
      requiresApproval = true;
    }
  } else if (["strategy_rename_request", "strategy_archive_request", "strategy_restore_request", "strategy_delete_request"].includes(intent) && activeStrategyId) {
    const action = intent === "strategy_rename_request" ? "rename"
      : intent === "strategy_archive_request" ? "archive"
      : intent === "strategy_restore_request" ? "restore" : "delete";
    const requestedName = input.query.match(/(?:이름|name)(?:을|를)?\s*["']?(.+?)["']?\s*(?:으로|로)\s*(?:변경|바꿔|rename)/i)?.[1]?.trim();
    if (action !== "rename" || requestedName) {
      toolPlan = [{
        stepId: `strategy_${action}`,
        toolId: `strategy.${action}`,
        arguments: {
          strategyId: activeStrategyId,
          ...(requestedName ? { name: requestedName } : {}),
          idempotencyKey: `strategy:${activeStrategyId}:${action}:${requestedName ?? "default"}`,
        },
        dependsOn: [],
        purpose: action === "rename" ? "전략 이름 변경" : action === "archive" ? "전략 보관" : action === "restore" ? "전략 복원" : "의존성 확인 후 전략 삭제",
        expectedResult: action === "rename" ? "새 이름 저장" : action === "archive" ? "전략 보관됨" : action === "restore" ? "전략 복원됨" : "허용된 경우에만 삭제",
        requiresApproval: true,
        executionOrder: 1,
        onFailure: "abort",
        status: "pending",
      }];
      requiresApproval = true;
    }
  } else if (["paper_start_request", "paper_pause_request", "paper_resume_request", "paper_stop_request"].includes(intent) && paperSessionId) {
    const action = intent === "paper_start_request" ? "approve_start"
      : intent === "paper_pause_request" ? "pause"
      : intent === "paper_resume_request" ? "resume" : "stop";
    toolPlan = [{
      stepId: `paper_${action}`,
      toolId: `paper.${action}`,
      arguments: {
        sessionId: paperSessionId,
        ...(activeStrategyId ? { strategyId: activeStrategyId } : {}),
        idempotencyKey: `paper:${paperSessionId}:${action}`,
      },
      dependsOn: [],
      purpose: action === "approve_start" ? "모의매매 명시적 승인 및 시작"
        : action === "pause" ? "모의매매 일시 정지"
        : action === "resume" ? "모의매매 재개" : "모의매매 종료",
      expectedResult: action === "approve_start" || action === "resume" ? "모의매매 활성"
        : action === "pause" ? "모의매매 일시 정지" : "모의매매 종료",
      requiresApproval: true,
      executionOrder: 1,
      onFailure: "abort",
      status: "pending",
    }];
    requiresApproval = true;
  } else if (
    intent === "search_cancel_request" && activeJobId &&
    cancelableSearchStatuses.has(selectedSearchStatus ?? "")
  ) {
    toolPlan = [{
      stepId: "cancel_search",
      toolId: "search.cancel",
      arguments: { jobId: activeJobId },
      dependsOn: [],
      purpose: "현재 탐색 취소",
      expectedResult: "탐색 취소 완료",
      requiresApproval: true,
      executionOrder: 1,
      onFailure: "abort",
      status: "pending",
    }];
    requiresApproval = true;
  } else if ((intent === "search_pause_request" || intent === "search_resume_request") && activeJobId) {
    const resume = intent === "search_resume_request";
    toolPlan = [{
      stepId: resume ? "resume_search" : "pause_search",
      toolId: resume ? "search.start" : "search.pause",
      arguments: { jobId: activeJobId },
      dependsOn: [],
      purpose: resume ? "현재 탐색 재개" : "현재 탐색 일시 정지",
      expectedResult: resume ? "탐색 진행 재개" : "탐색 일시 정지",
      requiresApproval: true,
      executionOrder: 1,
      onFailure: "abort",
      status: "pending",
    }];
    requiresApproval = true;
  } else if (
    wantsCancelReplace && activeJobId &&
    (cancelableSearchStatuses.has(selectedSearchStatus ?? "") ||
      (terminalSearchStatuses.has(selectedSearchStatus ?? "") && !wantsDifferent))
  ) {
    const priorObjective = previousSearchObjective(input);
    const explicitlyNewResearch = /새로운?\s*(?:연구\s*)?목표|완전히\s*새로운\s*탐색|start\s+a\s+new\s+research/i.test(input.query);
    const objectiveQuery = explicitlyNewResearch
      ? input.query
      : `같은 조건으로 진행하는 대체 탐색 요청: ${input.query}`;
    const objective = resolveSearchPlanResearchObjective(
      objectiveQuery,
      priorObjective,
    );
    if (objective.isFollowUp && !objective.objective) {
      replacementObjectiveBlock = "이전 탐색 목표를 확인하지 못해 같은 조건의 대체 탐색을 준비하지 않았습니다. 기존 목표와 실행 조건을 다시 알려 주세요.";
      validationConclusionKo = replacementObjectiveBlock;
      validationExplanationKo = "대체 작업이 기존 Search를 취소하기 전에 완전한 목표·심볼·타임프레임·탐색 공간·한도를 확인해야 합니다.";
    } else {
      const objectiveText = objective.objective ?? input.query;
      const replacementSymbol =
        explicitSymbol ?? input.entities.symbol ?? input.context?.symbol ??
        extractExplicitSearchSymbol(objectiveText) ??
        usableFactValue(input.facts, ["초안 심볼", "최근 작업 심볼"]);
      const replacementTimeframe =
        tfChange ?? explicitTimeframe ?? input.entities.timeframe ?? input.context?.timeframe ??
        extractExplicitSearchTimeframe(objectiveText) ??
        usableFactValue(input.facts, ["초안 타임프레임", "최근 작업 타임프레임"]);
      const replacementSpaces = wantsDifferent
        ? pickDifferentPatternCombo(prevPatterns)
        : /다른\s*설정|different\s*settings/i.test(input.query)
          ? pickDifferentPatternCombo(prevPatterns)
          : undefined;
      const { draft, requestHash: rh, planId: pid } = buildNewSearchPlan({
        symbol: replacementSymbol,
        timeframe: replacementTimeframe,
        researchObjectiveKo: objectiveText,
        patternSpaceIds: replacementSpaces,
      });
      if (!draft.validationOk) {
        const issues = draft.validationIssues.slice(0, 3).join("; ");
        replacementObjectiveBlock = `대체 탐색 조건 검증에 실패해 현재 작업을 취소하지 않았습니다${issues ? `: ${issues}` : "."}`;
        validationConclusionKo = replacementObjectiveBlock;
        validationExplanationKo = "검증 가능한 완전한 대체 계획이 준비되기 전에는 현재 탐색을 유지합니다.";
      } else {
        toolPlan = cancelableSearchStatuses.has(selectedSearchStatus ?? "")
          ? buildCancelReplacePlan(activeJobId, draft)
          : buildSearchCreatePlanSteps(draft);
        requestHash = rh;
        planId = pid;
        requiresApproval = toolPlan.length > 0;
      }
    }
  } else if (wantsDifferent) {
    const { draft, requestHash: rh, planId: pid } = buildNewSearchPlan({
      symbol: explicitSymbol ?? input.entities.symbol ?? input.context?.symbol,
      timeframe: explicitTimeframe ?? input.entities.timeframe ?? input.context?.timeframe,
      researchObjectiveKo: input.query,
      patternSpaceIds: pickDifferentPatternCombo(prevPatterns),
    });
    toolPlan = buildSearchCreatePlanSteps(draft);
    requestHash = rh;
    planId = pid;
    requiresApproval = true;
  } else if (intent === "prepare_search_plan" || intent === "research_workspace") {
    const verifiedSymbol = usableFactValue(input.facts, ["초안 심볼", "최근 작업 심볼"]);
    const verifiedTimeframe = usableFactValue(input.facts, ["초안 타임프레임", "최근 작업 타임프레임"]);
    const previousCreateBody = pendingSearchCreateBody(input);
    const previousSymbols = Array.isArray(previousCreateBody?.symbols)
      ? previousCreateBody.symbols
      : [];
    const previousSymbol = typeof previousSymbols[0] === "string" ? previousSymbols[0] : null;
    const previousTimeframe = typeof previousCreateBody?.timeframe === "string"
      ? previousCreateBody.timeframe
      : null;
    const objective = resolveSearchPlanResearchObjective(
      input.query,
      previousSearchObjective(input),
    );
    if (objective.isFollowUp && !objective.objective) {
      validationConclusionKo = "이전 탐색 목표를 확인하지 못해 같은 조건의 계획을 만들지 않았습니다. 조건을 다시 알려 주세요.";
      validationExplanationKo = "이전 조건을 확인할 수 있는 저장된 승인 계획이나 소유자 범위의 연구 목표가 없습니다.";
    } else if (tfChange && pendingPlan?.kind === "search_plan") {
      const base = buildSearchPlanDraft({
        requestedSymbol: explicitSymbol ?? previousSymbol ?? input.entities.symbol ?? verifiedSymbol,
        requestedTimeframe: explicitTimeframe ?? input.entities.timeframe ?? previousTimeframe ?? verifiedTimeframe,
        researchObjectiveKo: objective.objective,
        patternSpaceIds: input.workspace?.currentPatterns,
      });
      const modified = buildModifiedSearchPlan({
        base,
        timeframe: tfChange,
      });
      toolPlan = modified.steps;
      requestHash = modified.requestHash;
      planId = modified.planId;
      requiresApproval = modified.steps.length > 0;
      if (!modified.steps.length) {
        validationConclusionKo = base.validationIssues[0] ?? "이전 조건을 적용한 탐색 계획을 검증하지 못했습니다.";
        validationExplanationKo = "검증되지 않은 조건을 기본값으로 바꾸지 않았습니다. 조건을 확인한 뒤 다시 요청해 주세요.";
      }
    } else {
      const pendingOperatorPlan = previousCreateBody?.operatorPlan;
      const pendingSelectedSpaceIds = pendingOperatorPlan &&
        typeof pendingOperatorPlan === "object" &&
        !Array.isArray(pendingOperatorPlan) &&
        Array.isArray((pendingOperatorPlan as { selectedSpaceIds?: unknown }).selectedSpaceIds) &&
        (pendingOperatorPlan as { selectedSpaceIds: unknown[] }).selectedSpaceIds.every(
          (id): id is string => typeof id === "string",
        )
        ? (pendingOperatorPlan as { selectedSpaceIds: string[] }).selectedSpaceIds
        : null;
      const { requestHash: rh, planId: pid, steps } = buildNewSearchPlan({
        symbol: explicitSymbol ?? previousSymbol ?? input.entities.symbol ?? input.context?.symbol ?? verifiedSymbol,
        timeframe: explicitTimeframe ?? input.entities.timeframe ?? input.context?.timeframe ?? previousTimeframe ?? verifiedTimeframe,
        researchObjectiveKo: objective.objective,
        // The typed approval is the canonical Search configuration for this
        // turn. Do not let a fact-label parser silently narrow its families.
        patternSpaceIds: pendingSelectedSpaceIds?.length
          ? pendingSelectedSpaceIds
          : patternIdsFromFacts(input.facts),
      });
      toolPlan = steps;
      requestHash = rh;
      planId = pid;
      requiresApproval = steps.length > 0;
      if (!steps.length) {
        validationConclusionKo = "연구 목표와 검색 설정이 일치하는 유효한 계획을 만들지 못했습니다.";
        validationExplanationKo = "요청한 조건을 임의로 완화하거나 기본값으로 대체하지 않았습니다.";
      }
    }
  } else if (intent === "prepare_backtest_plan") {
    const strategyId =
      input.entities.strategyId ??
      input.context?.strategyId ??
      usableFactValue(input.facts, ["후보 전략 ID", "전략 ID"]);
    const plan = buildBacktestPlanDraft({
      strategyId,
      strategyLabel: input.entities.strategyLabel,
      symbol: input.entities.symbol ?? input.context?.symbol,
      timeframe: input.entities.timeframe ?? input.context?.timeframe,
      runId: input.entities.runId ?? input.context?.runId,
    });
    toolPlan = planToWriteSteps(buildApprovalDraft(plan));
    requiresApproval = true;
    requestHash = plan.typedCommand?.requestHash ?? null;
  } else if (intent === "prepare_paper_plan") {
    const strategyId =
      input.entities.strategyId ??
      input.context?.strategyId ??
      usableFactValue(input.facts, ["후보 전략 ID", "전략 ID"]);
    const plan = buildPaperPlanDraft({
      strategyId,
      strategyHash: resolveExecutableStrategyHash(
        strategyId,
        input.userId ? { userId: input.userId } : null,
      ),
      strategyLabel:
        input.entities.strategyLabel ??
        usableFactValue(input.facts, ["후보 전략", "전략 이름"]),
      symbol: input.entities.symbol ?? input.context?.symbol,
      timeframe: input.entities.timeframe ?? input.context?.timeframe,
      backtestRunId: input.entities.runId ?? input.context?.runId,
    });
    toolPlan = planToWriteSteps(buildApprovalDraft(plan));
    requiresApproval = true;
    requestHash = plan.typedCommand?.requestHash ?? null;
  } else if (intent === "continue_session" || intent === "search_status") {
    const jobId =
      input.entities.jobId ??
      input.context?.jobId ??
      input.workspace?.currentSearchJobId ??
      usableFactValue(input.facts, ["최근 작업 ID", "실행 중 작업 ID", "탐색 작업 ID"]);
    if (jobId) {
      toolPlan = buildMonitorSteps(jobId);
    }
  } else if (pendingPlan && intent !== "research_analysis" && intent !== "compare_plans" && intent !== "memory_recall") {
    toolPlan = planToWriteSteps(pendingPlan);
    requiresApproval = pendingPlan.requiresApproval;
    requestHash = pendingPlan.typedCommand?.requestHash ?? null;
  }

  const planComparison = usableFactValue(input.facts, ["계획 차이 요약"]);
  const conclusionKo = validationConclusionKo ?? (intent === "compare_plans" && planComparison
    ? planComparison
    : decision.conclusionKo);
  const explanationKo = intent === "compare_plans"
    ? "서버에 저장된 최근 두 계획의 실제 실행 조건을 비교했습니다."
    : validationExplanationKo ?? decision.explanationKo;
  const blockedSearchAssumption = intent === "prepare_search_plan"
    ? input.facts
        .filter((fact) =>
          ["비용 가정 검토", "기간 가정 검토", "초안 검증", "계획 검증"].includes(fact.labelKo) &&
          /비용|기간|검증|확인|불가|실패|차단|제한/i.test(fact.value),
        )
        .map((fact) => fact.value)
        .join(" ") || null
    : null;
  const replacementStatusBlock = replacementStatusUnknown
    ? "선택한 탐색의 현재 실행 상태를 확인하지 못했습니다. 중복 작업이나 잘못된 취소를 막기 위해 새 탐색 계획을 만들지 않았습니다."
    : replacementStatusInTransition
      ? "선택한 탐색의 취소가 이미 진행 중입니다. 완료 상태를 확인한 뒤 후속 탐색을 준비해 주세요."
      : null;
  const blockedReason = blockedSearchAssumption ?? replacementStatusBlock ?? replacementObjectiveBlock;
  if (blockedReason) {
    toolPlan = [];
    requiresApproval = false;
  }
  const finalConclusionKo = blockedReason ?? conclusionKo;
  const finalExplanationKo = blockedReason ?? explanationKo;
  const searchCreateStep = toolPlan.find((step) => step.toolId === "search.create");
  const createBody = searchCreateStep?.arguments.createBody;
  const selectedSpaceIds = createBody && typeof createBody === "object" && !Array.isArray(createBody)
    ? (createBody as { operatorPlan?: { selectedSpaceIds?: unknown } }).operatorPlan?.selectedSpaceIds
    : null;
  const researchHypotheses =
    (intent === "prepare_search_plan" || intent === "research_workspace") &&
    searchCreateStep && Array.isArray(selectedSpaceIds)
      ? localSearchHypotheses(selectedSpaceIds.filter((id): id is string => typeof id === "string"))
      : [];
  const hypothesisUnavailableReason =
    (intent === "prepare_search_plan" || intent === "research_workspace" ||
      (intent === "research_analysis" && Boolean(searchCreateStep))) &&
    researchHypotheses.length === 0
    ? "현재 확인 가능한 근거로 지원되는 탐색 영역에 안전하게 연결할 검증 가능한 가설을 구성하지 못했습니다."
    : null;
  if (researchHypotheses.length && searchCreateStep) {
    searchCreateStep.arguments = {
      ...searchCreateStep.arguments,
      researchHypotheses,
    };
  }

  return {
    reasoningId: newReasoningId(),
    sessionId: input.sessionId,
    goal: input.goal ?? intent,
    userIntent: input.query,
    confidence: 0.72,
    currentStateSummary: decision.situationKo,
    verifiedFactRefs: factsToRefs(input.facts),
    assumptions: [],
    missingInformation: [
      ...(decision.uncertaintyKo ? [decision.uncertaintyKo] : []),
      ...(hypothesisUnavailableReason ? [hypothesisUnavailableReason] : []),
    ],
    decision: finalConclusionKo,
    decisionReason: finalExplanationKo,
    recommendedAction: validationRecommendedActionKo ?? decision.recommendedActionKo,
    toolPlan,
    ...(researchHypotheses.length ? { researchHypotheses } : {}),
    requiresApproval: blockedReason ? false : requiresApproval,
    riskLevel: blockedReason ? "blocked" : requiresApproval ? "medium" : "low",
    blockedReason,
    fallbackUsed: true,
    provider: "local",
    model: "v1_fallback",
    createdAt: new Date().toISOString(),
    conclusionKo: finalConclusionKo,
    explanationKo: hypothesisUnavailableReason
      ? `${finalExplanationKo} ${hypothesisUnavailableReason}`
      : finalExplanationKo,
    requestHash,
    planId,
  };
}

export function fallbackPlanFromReasoning(
  artifact: ReasoningArtifact,
  facts: FactItem[],
  context?: ReasoningInput["context"],
  entities?: ReasoningInput["entities"],
): AgentPlanDraft | null {
  const writeSteps = artifact.toolPlan.filter((s) => s.requiresApproval);
  if (writeSteps.length === 0) return null;

  const createStep = writeSteps.find((s) => s.toolId === "search.create");
  if (createStep) {
    const body = createStep.arguments.createBody;
    const draft = buildSearchPlanDraft({});
    if (body && typeof body === "object") {
      const b = body as Record<string, unknown>;
      const symbols = Array.isArray(b.symbols) ? b.symbols[0] : b.symbols;
      return searchPlanToAgentPlan(
        buildSearchPlanDraft({
          requestedSymbol: typeof symbols === "string" ? symbols : draft.symbol,
          requestedTimeframe:
            typeof b.timeframe === "string" ? b.timeframe : draft.timeframe,
          researchObjectiveKo:
            typeof createStep.arguments.researchObjectiveKo === "string"
              ? createStep.arguments.researchObjectiveKo
              : null,
        }),
      );
    }
    return searchPlanToAgentPlan(buildSearchPlanDraft({}));
  }

  const backtestStep = writeSteps.find((s) => s.toolId === "backtest.run");
  if (backtestStep) {
    const args = backtestStep.arguments;
    return buildApprovalDraft(
      buildBacktestPlanDraft({
        strategyId:
          typeof args.strategyId === "string" ? args.strategyId : null,
        symbol: typeof args.symbol === "string" ? args.symbol : null,
        timeframe:
          typeof args.timeframe === "string" ? args.timeframe : null,
        fromOpenTime:
          typeof args.fromOpenTime === "number" ? args.fromOpenTime : null,
        toOpenTime:
          typeof args.toOpenTime === "number" ? args.toOpenTime : null,
      }),
    );
  }

  const paperStep = writeSteps.find((s) => s.toolId === "paper.prepare");
  if (paperStep) {
    const args = paperStep.arguments;
    return buildApprovalDraft(
      buildPaperPlanDraft({
        strategyId:
          typeof args.strategyId === "string" ? args.strategyId : null,
        strategyHash:
          typeof args.strategyHash === "string" ? args.strategyHash : null,
        symbol:
          (typeof args.symbol === "string" ? args.symbol : null) ??
          entities?.symbol ?? context?.symbol,
        timeframe:
          (typeof args.timeframe === "string" ? args.timeframe : null) ??
          entities?.timeframe ?? context?.timeframe,
        backtestRunId:
          entities?.runId ?? context?.runId ??
          (typeof args.backtestRunId === "string" ? args.backtestRunId : null),
      }),
    );
  }

  void facts;
  return null;
}
