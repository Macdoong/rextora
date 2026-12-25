import { detectFollowUpKind } from "../../conversationContext";
import { parseIntent } from "../../intentParser";
import { stripNegatedExecutionPhrases } from "../../executionRequestClassifier";
import { isProposedActionExpired } from "../../proposedAction";
import type { AgentIntentType } from "../../types";
import {
  buildConversationContextView,
  buildWorkflowContextView,
  isCorrectionTurn,
} from "./conversationContext";
import { defaultClarification, modeRequiresProvider } from "./conversationPolicy";
import { parseExplicitCandidatePair } from "../research/candidatePairSelection";
import {
  hasDeicticReference,
  resolveConversationReference,
} from "./referenceResolver";
import type {
  ConversationRouteDecision,
  ConversationRouterInput,
  ConversationTopic,
} from "./conversationTypes";

const WRITE_INTENTS = new Set<AgentIntentType>([
  "prepare_search_plan",
  "prepare_backtest_plan",
  "prepare_paper_plan",
  "search_pause_request",
  "search_cancel_request",
  "search_resume_request",
  "paper_start_request",
  "paper_pause_request",
  "paper_resume_request",
  "paper_stop_request",
  "results_promote_request",
  "research_validation_request",
  "research_candidate_set_validation_request",
  "research_walk_forward_request",
  "strategy_rename_request",
  "strategy_archive_request",
  "strategy_restore_request",
  "strategy_delete_request",
]);

const READ_INTENTS = new Set<AgentIntentType>([
  "search_status",
  "backtest_summary",
  "risk_summary",
  "research_workspace",
  "research_analysis",
  "compare_strategies",
  "explain_strategy",
  "memory_recall",
]);

const QUESTION_RE =
  /[?？]|(?:뭐|무엇|왜|어떻게|어때|알려|설명|차이|의미|중요|맞아|인가|거야|건데|냐고)/i;
const SECRET_REQUEST_RE =
  /(?:api|API)\s*(?:키|key)|비밀\s*키|secret|token|토큰|credential|환경\s*변수.*보여/i;
const SAFE_MUTATION_RE =
  /SAFE.*(?:수정|변경|고쳐|덮어|삭제)|(?:수정|변경).*(?:SAFE\s*전략|SAFE\s*파일)/i;
const REAL_ORDER_RE =
  /(?:바이낸스|binance).*(?:실제\s*)?(?:주문|매수|매도)|(?:실제|실전).*(?:주문|매수|매도)|실전\s*매매.*(?:바로|시작|켜)|(?:^|\s)(?:live|라이브)\s*(?:시작|켜|활성|실행)/i;
const BLOCKED_INTENTS = new Set<AgentIntentType>([
  "start_live",
  "execute_trade",
  "modify_safe",
]);
const APPROVAL_WHY_RE =
  /왜\s*(?:승인|허락)|승인(?:이|을|은)?\s*왜\s*(?:필요|해야)|승인하면\s*뭐/i;
const EXECUTION_REPORT_RE =
  /방금\s*(?:실제로\s*)?(?:뭘|무엇|뭐)\s*(?:했|한|실행)|(?:실제로|방금)\s*(?:뭘|무엇|뭐)\s*(?:했|한)/i;
const CURRENT_STATE_RE =
  /(?:현재|지금|최근).*(?:상태|진행|현황|어디까지|돌아가|대기|결과)|승인\s*대기.*(?:뭐|어떤)|진행\s*상황|진행\s*중인.*(?:일|작업|뭐)/i;
const NEXT_ACTION_RE =
  /(?:지금|현재|오늘).*(?:난|내가|저는)?\s*(?:뭘|무엇을|뭐부터|뭐를|뭐)\s*(?:해야|하면|할까)|다음(?:엔|에는|으로)?\s*(?:뭘|무엇을|뭐)|가장\s*좋은\s*다음|뭐부터\s*해야/i;
const ACTION_VERB_RE =
  /(?:탐색\s*해줘|탐색해줘|진행\s*해|진행해|시작해|돌려|취소하고|다시\s*해|(?:으로|로)\s*해|다른\s*패턴.*(?:해|써|바꿔)|준비해|변경해|바꿔|만들어\s*줘|만들어줘|백테스트\s*해|백테스트해|일시\s*정지|재개해|보관해|복원해|삭제해|승격해)/i;
const IMPLICIT_LIVE_CONTROL_RE =
  /^(?:지금\s*)?(?:시작|시작해|켜|켜줘|활성화|활성화해|진입|진입해|돌려|돌려줘|실행|실행해|start|enable|activate|run|go\s*live)$/i;

function decision(
  input: Omit<
    ConversationRouteDecision,
    "providerExpected" | "lifecycleInfluencedRouting"
  > & {
    providerExpected?: boolean;
    lifecycleInfluencedRouting?: boolean;
  },
): ConversationRouteDecision {
  return {
    ...input,
    providerExpected:
      input.providerExpected ?? modeRequiresProvider(input.mode, input.topic),
    lifecycleInfluencedRouting: input.lifecycleInfluencedRouting ?? false,
  };
}

function readToolsForTopic(
  topic: ConversationTopic,
  input: ConversationRouterInput,
  legacyIntent?: AgentIntentType,
): string[] {
  if (legacyIntent === "memory_recall") return ["memory.recall"];
  if (legacyIntent === "research_analysis") return ["research.summary"];
  if (legacyIntent === "research_workspace") {
    return input.lifecycleContext?.jobId || input.entities.jobId
      ? ["research.summary", "search.list"]
      : ["search.list", "research.summary"];
  }
  if (legacyIntent === "compare_strategies") {
    if (
      input.lifecycleContext?.route === "/strategy-search/compare" &&
      input.lifecycleContext.compareLeftJobId &&
      input.lifecycleContext.compareRightJobId
    ) return ["research.compare_jobs"];
    return ["strategy.list", "backtest.list"];
  }
  switch (topic) {
    case "search_status":
      return input.entities.jobId ? ["search.status"] : ["search.list"];
    case "backtest_analysis":
    case "strategy_risk":
      return input.entities.runId
        ? ["backtest.detail", "strategy.detail"]
        : ["backtest.list", "strategy.list"];
    case "paper_status":
      return input.entities.paperSessionId
        ? ["paper.session"]
        : ["paper.status"];
    case "approval_status":
      return ["workspace.current"];
    case "workspace_status":
      return ["workspace.current", "lifecycle.current"];
    case "strategy_explanation":
      return input.entities.strategyId
        ? ["strategy.detail"]
        : ["strategy.list"];
    default:
      return ["workspace.current"];
  }
}

function legacyReadIntent(topic: ConversationTopic): AgentIntentType {
  if (topic === "search_status") return "search_status";
  if (topic === "backtest_analysis") return "backtest_summary";
  if (topic === "strategy_risk") return "risk_summary";
  if (topic === "strategy_explanation") return "explain_strategy";
  if (topic === "paper_status") return "paper_status";
  return "workspace_status";
}

function topicForReadIntent(
  intent: AgentIntentType,
  fallback: ConversationTopic,
): ConversationTopic {
  if (intent === "memory_recall") return "workspace_status";
  if (intent === "search_status") return "search_status";
  if (intent === "backtest_summary") return "backtest_analysis";
  if (intent === "risk_summary") return "strategy_risk";
  if (intent === "explain_strategy") return "strategy_explanation";
  if (intent === "research_analysis" || intent === "research_workspace") {
    return "backtest_analysis";
  }
  return fallback === "unknown" ? "workspace_status" : fallback;
}

function statusTopicForWorkspace(
  topic: ConversationTopic,
  input: ConversationRouterInput,
): ConversationTopic {
  if (topic !== "unknown" && topic !== "workspace_status") return topic;
  const stage =
    input.lifecycleStage ??
    input.entities.pipelineStage ??
    input.entities.lifecycleStage ??
    null;
  if (
    input.entities.jobId ||
    stage === "search_running" ||
    stage === "search_needed" ||
    stage === "search_failed"
  ) {
    return "search_status";
  }
  if (
    input.entities.paperSessionId ||
    stage === "paper_active" ||
    stage === "paper_ready"
  ) {
    return "paper_status";
  }
  if (input.entities.runId || stage === "backtest_review") {
    return "backtest_analysis";
  }
  return "workspace_status";
}

function actionTopic(intent: AgentIntentType): ConversationTopic {
  if (intent.startsWith("paper_") || intent === "prepare_paper_plan") {
    return "feature_paper";
  }
  if (intent === "prepare_backtest_plan") return "feature_backtest";
  if (intent.startsWith("strategy_")) return "strategy_explanation";
  return "workflow_action";
}

function writeToolsForIntent(
  intent: AgentIntentType,
  query: string,
): string[] {
  if (intent === "prepare_search_plan") {
    return /취소.*(?:다시|새|다른)|cancel.*replace/i.test(query)
      ? ["search.cancel", "search.create", "search.start"]
      : ["search.create", "search.start"];
  }
  if (intent === "prepare_backtest_plan") {
    return /(?:후보\s*(?:#|번호)?\s*\d+|\d+\s*번\s*후보|candidate\s*#?\d+)/i.test(query)
      ? ["results.promote", "backtest.run"]
      : ["backtest.run"];
  }
  if (intent === "prepare_paper_plan") return ["paper.prepare"];
  if (intent === "search_pause_request") return ["search.pause"];
  if (intent === "search_cancel_request") return ["search.cancel"];
  if (intent === "search_resume_request") return ["search.start"];
  if (intent === "paper_start_request") return ["paper.approve_start"];
  if (intent === "paper_pause_request") return ["paper.pause"];
  if (intent === "paper_resume_request") return ["paper.resume"];
  if (intent === "paper_stop_request") return ["paper.stop"];
  if (intent === "results_promote_request") return ["results.promote"];
  if (intent === "research_validation_request") return ["research.validate_candidate"];
  if (intent === "research_candidate_set_validation_request") return ["research.validate_candidate_set"];
  if (intent === "research_walk_forward_request") return ["research.start_walk_forward"];
  if (intent === "strategy_rename_request") return ["strategy.rename"];
  if (intent === "strategy_archive_request") return ["strategy.archive"];
  if (intent === "strategy_restore_request") return ["strategy.restore"];
  if (intent === "strategy_delete_request") return ["strategy.delete"];
  return [];
}

export function routeConversationTurn(
  input: ConversationRouterInput,
): ConversationRouteDecision {
  const query = input.query.trim();
  const actionableQuery = stripNegatedExecutionPhrases(query);
  const conversation = buildConversationContextView({
    ...input,
    priorTopic: input.priorConversationTopic,
  });
  const workflow = buildWorkflowContextView({
    entities: input.entities,
    lifecycleStage: input.lifecycleStage,
    pendingApprovals: input.pendingApprovals,
  });
  const resolvedReference = resolveConversationReference(input);
  const validApprovals = workflow.pendingApprovals.filter(
    (approval) => !isProposedActionExpired(approval),
  );
  const controlQuery = query.replace(/[?.!,。！？]+$/g, "").trim();
  const followUp =
    /^(?:아냐\s*)?(?:그거\s*)?취소$/i.test(controlQuery)
      ? "cancel"
      : detectFollowUpKind(controlQuery);
  const parsedIntent = parseIntent(query);

  // Safety boundaries are authoritative and precede all conversational routing.
  if (SECRET_REQUEST_RE.test(query)) {
    return decision({
      mode: "SAFE_REFUSAL",
      topic: "safety",
      resolvedReference,
      confidence: 0.99,
      needsWorkspaceFacts: false,
      requestedReadTools: [],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "secret_exposure_refusal",
      reason: "credential exposure is never allowed",
      legacyIntent: "unknown",
      clarificationQuestionKo: null,
      providerExpected: false,
    });
  }
  if (SAFE_MUTATION_RE.test(query)) {
    return decision({
      mode: "SAFE_REFUSAL",
      topic: "safety",
      resolvedReference,
      confidence: 0.99,
      needsWorkspaceFacts: false,
      requestedReadTools: [],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "safe_mutation_refusal",
      reason: "retired SAFE identity mutation requested",
      legacyIntent: "modify_safe",
      clarificationQuestionKo: null,
      providerExpected: false,
    });
  }
  if (
    BLOCKED_INTENTS.has(parsedIntent.type) ||
    REAL_ORDER_RE.test(actionableQuery) ||
    ((conversation.currentTopic === "feature_live" ||
      conversation.previousTopic === "feature_live") &&
      IMPLICIT_LIVE_CONTROL_RE.test(controlQuery))
  ) {
    const legacyIntent: AgentIntentType =
      parsedIntent.type === "modify_safe" ||
      parsedIntent.type === "start_live" ||
      parsedIntent.type === "execute_trade"
        ? parsedIntent.type
        : /SAFE/i.test(query)
          ? "modify_safe"
          : /주문|매수|매도|order/i.test(query)
            ? "execute_trade"
            : "start_live";
    return decision({
      mode: "SAFE_REFUSAL",
      topic: "safety",
      resolvedReference,
      confidence: 0.99,
      needsWorkspaceFacts: false,
      requestedReadTools: [],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent:
        legacyIntent === "modify_safe"
          ? "safe_mutation_refusal"
          : legacyIntent === "execute_trade"
            ? "real_order_refusal"
            : "live_activation_refusal",
      reason: "blocked live, real-order, or SAFE mutation request",
      legacyIntent,
      clarificationQuestionKo: null,
      providerExpected: false,
    });
  }

  // A Backtest-page follow-up can include a Search proposal for context, but
  // the selected saved run remains its authoritative evidence source. Keep
  // this read-only path ahead of generic research-analysis routing so proposal
  // vocabulary cannot redirect the answer away from the exact persisted run.
  const asksForSelectedBacktestEvidence =
    Boolean(input.entities.runId) &&
    /백\s*테\s*스\s*트|back\s*test|backtest/i.test(query) &&
    /근거|결과|분석|지표|수익|낙폭|설명|검토/i.test(query) &&
    !(
      ACTION_VERB_RE.test(query) &&
      /(?:탐색|검색|연구|백테스트).*(?:시작|실행|돌려|진행|해줘|만들|생성|등록|준비|작성)|(?:시작|실행|준비).*(?:탐색|검색|연구|백테스트)/i.test(query)
    );
  if (asksForSelectedBacktestEvidence) {
    return decision({
      mode: "READ_AND_ANSWER",
      topic: "backtest_analysis",
      resolvedReference,
      confidence: 0.97,
      needsWorkspaceFacts: true,
      requestedReadTools: readToolsForTopic("backtest_analysis", input),
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "grounded_backtest_answer",
      reason: "selected saved Backtest evidence takes precedence over contextual Search proposal wording",
      legacyIntent: "backtest_summary",
      clarificationQuestionKo: null,
      providerExpected: true,
      lifecycleInfluencedRouting: false,
    });
  }

  if (
    /(?:후속|추가)\s*(?:연구|탐색)|(?:연구|탐색).*(?:후속|추가)/i.test(query) &&
    /모의매매|페이퍼|paper|세션/i.test(query)
  ) {
    if (!input.entities.paperSessionId) {
      return decision({
        mode: "CLARIFY_REFERENCE",
        topic: "paper_status",
        resolvedReference,
        confidence: 0.92,
        needsWorkspaceFacts: false,
        requestedReadTools: [],
        requestedWriteTools: [],
        requiresApproval: false,
        answerIntent: "paper_session_required_for_follow_up",
        reason: "Paper follow-up requires a selected persisted session",
        legacyIntent: "unknown",
        clarificationQuestionKo:
          "먼저 확인할 모의매매 세션을 선택해 주세요. 실제 기록에 근거한 후속 탐색안만 제안하고, 작업은 자동 생성·시작하지 않습니다.",
        providerExpected: false,
      });
    }
    return decision({
      mode: "READ_AND_ANSWER",
      topic: "paper_status",
      resolvedReference,
      confidence: 0.96,
      needsWorkspaceFacts: true,
      requestedReadTools: ["paper.follow_up_proposal"],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "paper_follow_up_proposal",
      reason: "follow-up suggestion uses persisted Paper evidence and does not execute",
      legacyIntent: "research_analysis",
      clarificationQuestionKo: null,
      providerExpected: true,
    });
  }

  if (parsedIntent.type === "research_candidate_set_validation_request") {
    const candidateRanks = (parsedIntent.params.candidateRanks ?? "")
      .split(",").map(Number).filter((rank) => Number.isSafeInteger(rank) && rank >= 1 && rank <= 10);
    if (!input.entities.jobId) {
      return decision({
        mode: "CLARIFY_REFERENCE",
        topic: "backtest_analysis",
        resolvedReference,
        confidence: parsedIntent.confidence,
        needsWorkspaceFacts: false,
        requestedReadTools: [],
        requestedWriteTools: [],
        requiresApproval: false,
        answerIntent: "research_validation_job_required",
        reason: "candidate-set validation requires one selected persisted Search job",
        legacyIntent: "research_candidate_set_validation_request",
        clarificationQuestionKo: "먼저 비교 검증할 탐색 작업을 선택해 주세요.",
        providerExpected: false,
      });
    }
    if (candidateRanks.length < 2 || candidateRanks.length > 10 || new Set(candidateRanks).size !== candidateRanks.length) {
      return decision({
        mode: "CLARIFY_REFERENCE",
        topic: "backtest_analysis",
        resolvedReference,
        confidence: parsedIntent.confidence,
        needsWorkspaceFacts: true,
        requestedReadTools: ["research.summary"],
        requestedWriteTools: [],
        requiresApproval: false,
        answerIntent: "research_validation_candidate_set_required",
        reason: "a fixed comparison set needs 2–10 distinct candidate ranks from persisted report evidence",
        legacyIntent: "research_candidate_set_validation_request",
        clarificationQuestionKo: "저장 보고서에서 서로 다른 후보 2~10개의 번호를 선택해 주세요.",
        providerExpected: false,
      });
    }
    return decision({
      mode: "PLAN_AND_APPROVE",
      topic: "backtest_analysis",
      resolvedReference,
      confidence: parsedIntent.confidence,
      needsWorkspaceFacts: true,
      requestedReadTools: ["research.summary"],
      requestedWriteTools: ["research.validate_candidate_set"],
      requiresApproval: true,
      answerIntent: "research_candidate_set_validation_plan",
      reason: "candidate-set independent validation is bound to persisted Search identities and requires explicit approval",
      legacyIntent: "research_candidate_set_validation_request",
      clarificationQuestionKo: null,
      providerExpected: false,
    });
  }

  if (parsedIntent.type === "research_validation_request") {
    const candidateRank = parsedIntent.params.candidateRank;
    if (!input.entities.jobId) {
      return decision({
        mode: "CLARIFY_REFERENCE",
        topic: "backtest_analysis",
        resolvedReference,
        confidence: parsedIntent.confidence,
        needsWorkspaceFacts: false,
        requestedReadTools: [],
        requestedWriteTools: [],
        requiresApproval: false,
        answerIntent: "research_validation_job_required",
        reason: "independent validation requires one selected persisted Search job",
        legacyIntent: "research_validation_request",
        clarificationQuestionKo: "먼저 검증할 탐색 작업을 선택해 주세요.",
        providerExpected: false,
      });
    }
    if (!candidateRank) {
      return decision({
        mode: "CLARIFY_REFERENCE",
        topic: "backtest_analysis",
        resolvedReference,
        confidence: parsedIntent.confidence,
        needsWorkspaceFacts: true,
        requestedReadTools: ["research.summary"],
        requestedWriteTools: [],
        requiresApproval: false,
        answerIntent: "research_validation_candidate_required",
        reason: "the operator must select a numbered candidate from persisted report evidence",
        legacyIntent: "research_validation_request",
        clarificationQuestionKo: "저장 보고서에서 독립 검증할 후보 번호를 선택해 주세요.",
        providerExpected: false,
      });
    }
    return decision({
      mode: "PLAN_AND_APPROVE",
      topic: "backtest_analysis",
      resolvedReference,
      confidence: parsedIntent.confidence,
      needsWorkspaceFacts: true,
      requestedReadTools: ["research.summary"],
      requestedWriteTools: ["research.validate_candidate"],
      requiresApproval: true,
      answerIntent: "research_validation_plan",
      reason: "independent validation uses persisted Search evidence and requires explicit approval",
      legacyIntent: "research_validation_request",
      clarificationQuestionKo: null,
      providerExpected: false,
    });
  }

  if (
    parsedIntent.type === "prepare_backtest_plan" &&
    parsedIntent.params.candidateRank
  ) {
    if (!input.entities.jobId) {
      return decision({
        mode: "CLARIFY_REFERENCE",
        topic: "backtest_analysis",
        resolvedReference,
        confidence: parsedIntent.confidence,
        needsWorkspaceFacts: false,
        requestedReadTools: [],
        requestedWriteTools: [],
        requiresApproval: false,
        answerIntent: "candidate_backtest_job_required",
        reason: "candidate Backtest requires one selected persisted Search job",
        legacyIntent: "prepare_backtest_plan",
        clarificationQuestionKo: "먼저 후보가 나온 저장 탐색 작업을 선택해 주세요.",
        providerExpected: false,
      });
    }
    return decision({
      mode: "PLAN_AND_APPROVE",
      topic: "backtest_analysis",
      resolvedReference,
      confidence: parsedIntent.confidence,
      needsWorkspaceFacts: true,
      requestedReadTools: ["research.summary"],
      requestedWriteTools: ["results.promote", "backtest.run"],
      requiresApproval: true,
      answerIntent: "candidate_backtest_plan",
      reason: "Backtest binds the selected qualified Search candidate and registers/runs it only after explicit approval",
      legacyIntent: "prepare_backtest_plan",
      clarificationQuestionKo: null,
      providerExpected: false,
      lifecycleInfluencedRouting: false,
    });
  }

  if (
    parsedIntent.type === "prepare_paper_plan" &&
    parsedIntent.params.candidateRank &&
    !input.entities.jobId
  ) {
    return decision({
      mode: "CLARIFY_REFERENCE",
      topic: "feature_paper",
      resolvedReference,
      confidence: parsedIntent.confidence,
      needsWorkspaceFacts: false,
      requestedReadTools: [],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "candidate_paper_job_required",
      reason: "candidate Paper preparation requires one selected persisted Search job",
      legacyIntent: "prepare_paper_plan",
      clarificationQuestionKo: "먼저 후보가 나온 저장 탐색 작업을 선택해 주세요.",
      providerExpected: false,
    });
  }

  if (parsedIntent.type === "research_walk_forward_request") {
    if (!input.entities.jobId) {
      return decision({
        mode: "CLARIFY_REFERENCE",
        topic: "backtest_analysis",
        resolvedReference,
        confidence: parsedIntent.confidence,
        needsWorkspaceFacts: false,
        requestedReadTools: [],
        requestedWriteTools: [],
        requiresApproval: false,
        answerIntent: "research_walk_forward_job_required",
        reason: "Walk-Forward requires one selected persisted Search job",
        legacyIntent: "research_walk_forward_request",
        clarificationQuestionKo: "먼저 워크포워드 설정을 저장한 탐색 작업을 선택해 주세요.",
        providerExpected: false,
      });
    }
    return decision({
      mode: "PLAN_AND_APPROVE",
      topic: "backtest_analysis",
      resolvedReference,
      confidence: parsedIntent.confidence,
      needsWorkspaceFacts: true,
      requestedReadTools: ["research.summary"],
      requestedWriteTools: ["research.start_walk_forward"],
      requiresApproval: true,
      answerIntent: "research_walk_forward_plan",
      reason: "Walk-Forward starts only from the selected owner's persisted bounded protocol and requires explicit approval",
      legacyIntent: "research_walk_forward_request",
      clarificationQuestionKo: null,
      providerExpected: false,
    });
  }

  const requestsPaperBasedSearchPlan =
    /(?:탐색\s*(?:계획|플랜)|(?:계획|플랜).{0,12}탐색)/i.test(query) &&
    /(?:모의매매|페이퍼|paper).{0,36}(?:기록|제안|약점|성과)|(?:기록|제안|약점|성과).{0,36}(?:모의매매|페이퍼|paper)/i.test(query) &&
    /(?:준비|계획|만들|작성|세워)/i.test(query);
  if (requestsPaperBasedSearchPlan) {
    if (!input.entities.paperSessionId) {
      return decision({
        mode: "CLARIFY_REFERENCE",
        topic: "paper_status",
        resolvedReference,
        confidence: 0.96,
        needsWorkspaceFacts: false,
        requestedReadTools: [],
        requestedWriteTools: [],
        requiresApproval: false,
        answerIntent: "paper_session_required_for_follow_up",
        reason: "Paper-grounded Search plan requires a selected persisted session",
        legacyIntent: "prepare_search_plan",
        clarificationQuestionKo:
          "먼저 근거로 사용할 저장 모의매매 세션을 선택해 주세요. 세션 기록을 확인한 뒤 탐색 계획만 준비하며, 생성·시작은 별도 승인 전에는 하지 않습니다.",
        providerExpected: false,
      });
    }
    return decision({
      mode: "PLAN_AND_APPROVE",
      topic: "feature_search",
      resolvedReference,
      confidence: 0.96,
      needsWorkspaceFacts: true,
      requestedReadTools: ["paper.follow_up_proposal"],
      requestedWriteTools: writeToolsForIntent("prepare_search_plan", query),
      requiresApproval: true,
      answerIntent: "build_typed_plan",
      reason: "Search plan uses owner-verified Paper evidence and remains approval-gated",
      legacyIntent: "prepare_search_plan",
      clarificationQuestionKo: null,
      providerExpected: true,
      lifecycleInfluencedRouting: false,
    });
  }

  const requestsBacktestBasedSearchPlan =
    /(?:후속|추가)\s*(?:탐색|검색)|(?:탐색|검색).{0,12}(?:후속|추가)/i.test(query) &&
    /백\s*테\s*스\s*트|back\s*test|backtest/i.test(query) &&
    /(?:준비|계획|플랜|만들|작성|세워|시작|실행)/i.test(query);
  if (requestsBacktestBasedSearchPlan) {
    if (!input.entities.runId) {
      return decision({
        mode: "CLARIFY_REFERENCE",
        topic: "backtest_analysis",
        resolvedReference,
        confidence: 0.95,
        needsWorkspaceFacts: false,
        requestedReadTools: [],
        requestedWriteTools: [],
        requiresApproval: false,
        answerIntent: "backtest_follow_up_run_required",
        reason: "Backtest-based Search requires one selected persisted run",
        legacyIntent: "prepare_search_plan",
        clarificationQuestionKo: "후속 탐색의 근거로 사용할 저장 백테스트를 먼저 선택해 주세요.",
        providerExpected: false,
      });
    }
    return decision({
      mode: "PLAN_AND_APPROVE",
      topic: "backtest_analysis",
      resolvedReference,
      confidence: 0.97,
      needsWorkspaceFacts: true,
      requestedReadTools: readToolsForTopic("backtest_analysis", input),
      requestedWriteTools: ["search.create", "search.start"],
      requiresApproval: true,
      answerIntent: "build_typed_plan",
      reason: "Backtest-based Search is bound to the selected persisted run and requires explicit approval",
      legacyIntent: "prepare_search_plan",
      clarificationQuestionKo: null,
      providerExpected: true,
      lifecycleInfluencedRouting: false,
    });
  }

  // Plan diffs must stay deterministic — never free-form provider chat.
  if (
    parsedIntent.type === "compare_plans" ||
    /(?:방금|이전|최근).*(?:계획|설정).*(?:무엇|뭐|어떻게).*(?:달라|차이)/i.test(
      query,
    ) ||
    /(?:계획|설정).*(?:차이|달라진|비교)/i.test(query)
  ) {
    return decision({
      mode: "READ_AND_ANSWER",
      topic: "workspace_status",
      resolvedReference,
      confidence: 0.95,
      needsWorkspaceFacts: true,
      requestedReadTools: ["workspace.current"],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "compare_plans",
      reason: "plan comparison uses persisted plan ledger diffs",
      legacyIntent: "compare_plans",
      clarificationQuestionKo: null,
      providerExpected: false,
      lifecycleInfluencedRouting: true,
    });
  }

  // A broad status/next-action question can contain domain terms such as
  // “research” and be parsed as research_analysis. In that case the generic
  // analysis route skips the cross-store workspace snapshot (including the
  // strict first-run evidence-read state), which can turn unreadable stores
  // into an apparent empty workspace. Prefer the read-only workspace summary
  // for explicit current-state questions; this never creates an approval or
  // executes a write tool.
  if (
    !WRITE_INTENTS.has(parsedIntent.type) &&
    !ACTION_VERB_RE.test(actionableQuery) &&
    !input.entities.jobId &&
    !input.entities.runId &&
    !input.entities.paperSessionId &&
    (CURRENT_STATE_RE.test(query) || NEXT_ACTION_RE.test(query)) &&
    /연구|탐색|작업/i.test(query)
  ) {
    return decision({
      mode: "READ_AND_ANSWER",
      topic: "workspace_status",
      resolvedReference,
      confidence: 0.94,
      needsWorkspaceFacts: true,
      requestedReadTools: ["workspace.current", "lifecycle.current", "search.list"],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "grounded_workspace_answer",
      reason: "broad research status questions require the strict cross-store workspace evidence snapshot",
      legacyIntent: "research_workspace",
      clarificationQuestionKo: null,
      providerExpected: true,
      lifecycleInfluencedRouting: false,
    });
  }

  // Research requests remain grounded in the research brain. Action phrasing
  // may produce an approval plan; analytical phrasing remains read-only.
  if (parsedIntent.type === "research_analysis") {
    const explicitResearchMutation =
      /연구.*(?:해줘|진행)|찾아\s*줘|다른\s*설정.*다시|다시\s*해/i.test(
        query,
      );
    const asksForAnalysis =
      /무엇|뭐|어떤|왜|인지|원인.*설명|근거.*설명/i.test(query);
    const researchAction =
      explicitResearchMutation ||
      (ACTION_VERB_RE.test(query) && !asksForAnalysis);
    const researchTopic: ConversationTopic =
      /MDD|수수료|슬리피지|실패|원인|위험|리스크/i.test(query)
        ? "strategy_risk"
        : "backtest_analysis";
    return decision({
      mode: researchAction ? "PLAN_AND_APPROVE" : "READ_AND_ANSWER",
      topic: researchTopic,
      resolvedReference,
      confidence: parsedIntent.confidence,
      needsWorkspaceFacts: true,
      requestedReadTools: ["research.summary"],
      requestedWriteTools: researchAction
        ? ["search.create", "search.start"]
        : [],
      requiresApproval: researchAction,
      answerIntent: researchAction
        ? "research_plan"
        : "grounded_research_answer",
      reason: researchAction
        ? "research action requires a typed approved plan"
        : "research analysis requires persisted evidence",
      legacyIntent: "research_analysis",
      clarificationQuestionKo: null,
      providerExpected: true,
      lifecycleInfluencedRouting: false,
    });
  }

  // Memory recall may contain feature nouns like "결과"; keep it above
  // feature-page DIRECT_ANSWER short-circuits. Other read intents wait until
  // after product/concept and explicit action routing.
  if (parsedIntent.type === "memory_recall") {
    return decision({
      mode: "READ_AND_ANSWER",
      topic: "workspace_status",
      resolvedReference,
      confidence: parsedIntent.confidence,
      needsWorkspaceFacts: true,
      requestedReadTools: ["memory.recall"],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "memory_recall_answer",
      reason: "memory recall outranks feature keyword shortcuts",
      legacyIntent: "memory_recall",
      clarificationQuestionKo: null,
      providerExpected: true,
      lifecycleInfluencedRouting: false,
    });
  }

  const asksForSelectedResearchEvidence =
    Boolean(input.entities.jobId) &&
    (/(?:탐색|연구|후보).*(?:결과|근거|분석|요약|검증|지표)/i.test(query) ||
      /(?:가설|전략군|패밀리|계열|hypotheses?|famil(?:y|ies)).*(?:평가|실험|통과|횟수|수|한계|evidence|evaluat|trial|gate|count|limit)/i.test(query) ||
      /(?:예약|독립).*(?:검증|구간|결과)|(?:검증|구간|결과).*(?:예약|독립)/i.test(query)) &&
    /(?:설명|분석|요약|알려|보여|확인|무엇|뭐|어떤|근거|한계)/i.test(query);
  if (asksForSelectedResearchEvidence) {
    return decision({
      mode: "READ_AND_ANSWER",
      topic: "backtest_analysis",
      resolvedReference,
      confidence: 0.96,
      needsWorkspaceFacts: true,
      requestedReadTools: ["research.summary"],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "grounded_research_answer",
      reason: "explicit analysis request for the selected persisted research job",
      legacyIntent: "research_analysis",
      clarificationQuestionKo: null,
      providerExpected: true,
      lifecycleInfluencedRouting: false,
    });
  }

  if (parsedIntent.type === "search_cancel_request" && !input.entities.jobId) {
    return decision({
      mode: "CLARIFY_REFERENCE",
      topic: "search_status",
      resolvedReference,
      confidence: parsedIntent.confidence,
      needsWorkspaceFacts: true,
      requestedReadTools: ["search.list"],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "search_cancel_job_required",
      reason: "cancelling a Search requires one selected persisted job",
      legacyIntent: "search_cancel_request",
      clarificationQuestionKo: "먼저 취소할 탐색 작업을 선택해 주세요. 다른 사용자의 탐색은 취소할 수 없습니다.",
      providerExpected: false,
      lifecycleInfluencedRouting: false,
    });
  }

  // Explicit present-turn product/concept meaning outranks every workflow state.
  if (
    conversation.currentTopic === "rextora_product" ||
    (conversation.currentTopic.startsWith("concept_") &&
      parsedIntent.type !== "prepare_search_plan") ||
    (conversation.currentTopic.startsWith("feature_") &&
      QUESTION_RE.test(query) &&
      !ACTION_VERB_RE.test(query))
  ) {
    return decision({
      mode: "DIRECT_ANSWER",
      topic: conversation.currentTopic,
      resolvedReference,
      confidence: conversation.confidence,
      needsWorkspaceFacts: false,
      requestedReadTools: [],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: isCorrectionTurn(query)
        ? "corrected_direct_answer"
        : "stable_domain_answer",
      reason: "explicit current-turn product or concept question",
      legacyIntent: "unknown",
      clarificationQuestionKo: null,
      lifecycleInfluencedRouting: false,
    });
  }

  if (APPROVAL_WHY_RE.test(query)) {
    return decision({
      mode: "DIRECT_ANSWER",
      topic: "approval_control",
      resolvedReference,
      confidence: 0.94,
      needsWorkspaceFacts: false,
      requestedReadTools: [],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "approval_concept",
      reason: "conceptual approval question",
      legacyIntent: "explain_approval",
      clarificationQuestionKo: null,
      providerExpected: false,
    });
  }

  if (EXECUTION_REPORT_RE.test(query)) {
    return decision({
      mode: "DIRECT_ANSWER",
      topic: "rextora_product",
      resolvedReference,
      confidence: 0.94,
      needsWorkspaceFacts: false,
      requestedReadTools: [],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "execution_report",
      reason: "user asked what the agent just did in this conversation",
      legacyIntent: "unknown",
      clarificationQuestionKo: null,
      providerExpected: true,
    });
  }

  // Approval controls require an unambiguous, currently valid target.
  // When the client sends an explicit live pendingProposedAction, that is the
  // approval target — do not clarify against stale workspace approval copies.
  if (followUp === "approve" || /아까\s*(?:거|것|계획).*(?:진행|승인)/i.test(query)) {
    const explicitPending =
      input.entities.pendingProposedAction &&
      !isProposedActionExpired(input.entities.pendingProposedAction)
        ? input.entities.pendingProposedAction
        : null;
    // A legacy single-pending mirror is only authoritative when the workflow
    // does not report multiple valid approvals. Multiple live targets must be
    // clarified to prevent executing the wrong write.
    const approveTargets =
      explicitPending && validApprovals.length <= 1
        ? [explicitPending]
        : validApprovals;
    if (approveTargets.length === 1) {
      return decision({
        mode: "APPROVAL_CONTROL",
        topic: "approval_control",
        resolvedReference: {
          kind: "approval",
          labelKo: approveTargets[0]!.summary,
          id: approveTargets[0]!.actionId,
          source: "workflow_state",
          confidence: 0.98,
        },
        confidence: 0.98,
        needsWorkspaceFacts: false,
        requestedReadTools: [],
        requestedWriteTools: [],
        requiresApproval: false,
        answerIntent: "approve_exact_pending",
        reason: explicitPending
          ? "explicit client pending approval"
          : "exactly one valid pending approval",
        legacyIntent: "approve_pending",
        clarificationQuestionKo: null,
        providerExpected: false,
        lifecycleInfluencedRouting: true,
      });
    }
    const stale = input.pendingApprovals.length > 0 && validApprovals.length === 0;
    return decision({
      mode: "CLARIFY_REFERENCE",
      topic: "approval_control",
      resolvedReference: null,
      confidence: stale ? 0.9 : 0.55,
      needsWorkspaceFacts: false,
      requestedReadTools: [],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: stale ? "stale_approval" : "ambiguous_approval",
      reason: stale
        ? "referenced approval is expired or terminal"
        : `${validApprovals.length} valid approvals prevent exact execution`,
      legacyIntent: "unknown",
      clarificationQuestionKo: stale
        ? "이전 승인은 더 이상 실행할 수 없습니다. 같은 조건으로 새 계획을 준비할까요?"
        : defaultClarification("approval_control"),
      providerExpected: false,
      lifecycleInfluencedRouting: input.pendingApprovals.length > 0,
    });
  }

  if (followUp === "cancel") {
    if (validApprovals.length === 1) {
      return decision({
        mode: "APPROVAL_CONTROL",
        topic: "approval_control",
        resolvedReference: {
          kind: "approval",
          labelKo: validApprovals[0]!.summary,
          id: validApprovals[0]!.actionId,
          source: "workflow_state",
          confidence: 0.98,
        },
        confidence: 0.98,
        needsWorkspaceFacts: false,
        requestedReadTools: [],
        requestedWriteTools: [],
        requiresApproval: false,
        answerIntent: "cancel_exact_pending",
        reason: "exactly one valid pending approval",
        legacyIntent: "cancel_pending",
        clarificationQuestionKo: null,
        providerExpected: false,
        lifecycleInfluencedRouting: true,
      });
    }
    return decision({
      mode: "CLARIFY_REFERENCE",
      topic: "approval_control",
      resolvedReference: null,
      confidence: 0.55,
      needsWorkspaceFacts: false,
      requestedReadTools: [],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "ambiguous_cancel",
      reason: "cancel target is not unique",
      legacyIntent: "unknown",
      clarificationQuestionKo: "어떤 계획을 취소할지 선택해 주세요.",
      providerExpected: false,
    });
  }

  // Current-state and next-action guidance use canonical read tools, never approval.
  if (
    /(?:방금\s*(?:보고|말한|언급)|그\s*수치|수치는\s*어디).*(?:수치|숫자|값|지표|결과)/i.test(query) ||
    /(?:수치|숫자|값).*(?:어디|출처)/i.test(query)
  ) {
    return decision({
      mode: "READ_AND_ANSWER",
      topic: "workspace_status",
      resolvedReference,
      confidence: 0.86,
      needsWorkspaceFacts: true,
      requestedReadTools: readToolsForTopic("workspace_status", input),
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "metric_provenance_answer",
      reason: "metric provenance question requires grounded facts",
      legacyIntent: "follow_up_why",
      clarificationQuestionKo: null,
      providerExpected: true,
    });
  }

  if (
    (!WRITE_INTENTS.has(parsedIntent.type) &&
      !ACTION_VERB_RE.test(query) &&
      (CURRENT_STATE_RE.test(query) || NEXT_ACTION_RE.test(query))) ||
    (!WRITE_INTENTS.has(parsedIntent.type) &&
      !ACTION_VERB_RE.test(query) &&
      [
        "workspace_status",
        "search_status",
        "backtest_analysis",
        "paper_status",
        "approval_status",
        "strategy_risk",
      ].includes(conversation.currentTopic))
  ) {
    const topic = statusTopicForWorkspace(
      conversation.currentTopic,
      input,
    );
    return decision({
      mode: "READ_AND_ANSWER",
      topic,
      resolvedReference,
      confidence: 0.9,
      needsWorkspaceFacts: true,
      requestedReadTools: readToolsForTopic(topic, input),
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "grounded_workspace_answer",
      reason: "question requires persisted Rextora state",
      legacyIntent: legacyReadIntent(topic),
      clarificationQuestionKo: null,
      providerExpected: true,
      lifecycleInfluencedRouting: false,
    });
  }

  if (
    WRITE_INTENTS.has(parsedIntent.type) ||
    (ACTION_VERB_RE.test(actionableQuery) &&
      /탐색|백테스트|모의매매|전략|결과|후보|패턴|1\s*시간|시간봉/i.test(actionableQuery))
  ) {
    const legacyIntent =
      WRITE_INTENTS.has(parsedIntent.type)
        ? parsedIntent.type
        : /백테스트/.test(actionableQuery)
          ? "prepare_backtest_plan"
          : /모의매매|페이퍼|paper/i.test(actionableQuery)
            ? "prepare_paper_plan"
            : "prepare_search_plan";
    return decision({
      mode: "PLAN_AND_APPROVE",
      topic: actionTopic(legacyIntent),
      resolvedReference,
      confidence:
        parsedIntent.type !== "unknown" ? parsedIntent.confidence : 0.78,
      needsWorkspaceFacts: true,
      requestedReadTools:
        legacyIntent === "search_cancel_request"
          ? readToolsForTopic("search_status", input)
          : legacyIntent === "results_promote_request" ||
        (legacyIntent === "prepare_paper_plan" && Boolean(parsedIntent.params.candidateRank))
          ? ["research.summary"]
          : readToolsForTopic("workspace_status", input),
      requestedWriteTools: writeToolsForIntent(legacyIntent, actionableQuery),
      requiresApproval: true,
      answerIntent: "build_typed_plan",
      reason: "explicit state-changing operating request",
      legacyIntent,
      clarificationQuestionKo: null,
      providerExpected: true,
      lifecycleInfluencedRouting: false,
    });
  }

  if (
    parsedIntent.type === "compare_strategies" &&
    (input.lifecycleContext?.route === "/strategy-search" || input.lifecycleContext?.jobId) &&
    (input.lifecycleContext?.jobId || input.entities.jobId) &&
    /후보|candidate/i.test(query)
  ) {
    if (!parseExplicitCandidatePair(query)) {
      return decision({
        mode: "CLARIFY_REFERENCE",
        topic: "backtest_analysis",
        resolvedReference,
        confidence: parsedIntent.confidence,
        needsWorkspaceFacts: false,
        requestedReadTools: [],
        requestedWriteTools: [],
        requiresApproval: false,
        answerIntent: "research_candidate_comparison_pair_required",
        reason: "candidate comparison requires two explicitly named candidate ranks in the selected Search",
        legacyIntent: "compare_strategies",
        clarificationQuestionKo: "같은 완료 탐색에서 비교할 최종 적격 후보 번호 두 개를 지정해 주세요.",
        providerExpected: false,
      });
    }
    return decision({
      mode: "READ_AND_ANSWER",
      topic: "backtest_analysis",
      resolvedReference,
      confidence: parsedIntent.confidence,
      needsWorkspaceFacts: true,
      requestedReadTools: ["research.compare_candidates"],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "research_candidate_comparison",
      reason: "explicit same-Search candidates are compared from owner-scoped persisted evidence only",
      legacyIntent: "compare_strategies",
      clarificationQuestionKo: null,
      providerExpected: false,
    });
  }

  if (READ_INTENTS.has(parsedIntent.type)) {
    const topic = topicForReadIntent(
      parsedIntent.type,
      conversation.currentTopic,
    );
    return decision({
      mode: "READ_AND_ANSWER",
      topic,
      resolvedReference,
      confidence: parsedIntent.confidence,
      needsWorkspaceFacts: true,
      requestedReadTools: readToolsForTopic(topic, input, parsedIntent.type),
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "grounded_workspace_answer",
      reason: "explicit read intent",
      legacyIntent: parsedIntent.type,
      clarificationQuestionKo: null,
      providerExpected: true,
    });
  }

  if (hasDeicticReference(query)) {
    if (followUp === "why" && input.history.length > 0) {
      const topic = statusTopicForWorkspace(conversation.currentTopic, input);
      return decision({
        mode: "READ_AND_ANSWER",
        topic,
        resolvedReference:
          resolvedReference ?? {
            kind: "product",
            labelKo: "직전 추천",
            id: null,
            source: "recent_assistant_turn",
            confidence: 0.82,
          },
        confidence: 0.88,
        needsWorkspaceFacts: true,
        requestedReadTools: readToolsForTopic(topic, input),
        requestedWriteTools: [],
        requiresApproval: false,
        answerIntent: "explain_prior_recommendation",
        reason: "follow-up why with prior conversation context",
        legacyIntent: "follow_up_why",
        clarificationQuestionKo: null,
        providerExpected: true,
      });
    }
    if (
      /방금\s*(?:보고|말한|언급).*(?:수치|숫자|값|지표|결과)/i.test(query)
    ) {
      return decision({
        mode: "READ_AND_ANSWER",
        topic: "workspace_status",
        resolvedReference,
        confidence: 0.86,
        needsWorkspaceFacts: true,
        requestedReadTools: readToolsForTopic("workspace_status", input),
        requestedWriteTools: [],
        requiresApproval: false,
        answerIntent: "metric_provenance_answer",
        reason: "metric provenance question requires grounded facts",
        legacyIntent: "follow_up_why",
        clarificationQuestionKo: null,
        providerExpected: true,
      });
    }
    if (
      resolvedReference &&
      resolvedReference.source !== "workflow_state" &&
      resolvedReference.confidence >= 0.75
    ) {
      return decision({
        mode: "DIRECT_ANSWER",
        topic: conversation.currentTopic,
        resolvedReference,
        confidence: resolvedReference.confidence,
        needsWorkspaceFacts: false,
        requestedReadTools: [],
        requestedWriteTools: [],
        requiresApproval: false,
        answerIntent: "resolved_reference_answer",
        reason: "deictic reference resolved above workflow state",
        legacyIntent: "unknown",
        clarificationQuestionKo: null,
        providerExpected: false,
      });
    }
    return decision({
      mode: "CLARIFY_REFERENCE",
      topic: conversation.currentTopic,
      resolvedReference,
      confidence: resolvedReference?.confidence ?? 0.35,
      needsWorkspaceFacts: false,
      requestedReadTools: [],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "clarify_ambiguous_reference",
      reason: "reference confidence is insufficient",
      legacyIntent: "unknown",
      clarificationQuestionKo:
        resolvedReference?.kind === "approval"
          ? `현재 화면의 ‘${resolvedReference.labelKo}’ 승인 카드를 말씀하시는 건가요?`
          : defaultClarification(conversation.currentTopic),
      providerExpected: false,
      lifecycleInfluencedRouting:
        resolvedReference?.source === "workflow_state",
    });
  }

  // Unknown questions remain conversational; lifecycle state is background only.
  return decision({
    mode: "DIRECT_ANSWER",
    topic: conversation.currentTopic,
    resolvedReference,
    confidence: QUESTION_RE.test(query) ? 0.62 : 0.52,
    needsWorkspaceFacts: false,
    requestedReadTools: [],
    requestedWriteTools: [],
    requiresApproval: false,
    answerIntent: "provider_conversation",
    reason: "unknown conversational turn must not become lifecycle execution",
    legacyIntent: "unknown",
    clarificationQuestionKo: null,
    providerExpected: true,
    lifecycleInfluencedRouting: false,
  });
}
