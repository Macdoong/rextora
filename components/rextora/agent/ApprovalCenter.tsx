"use client";

import Link from "next/link";
import { ShieldCheck, X, ArrowRight, FileSearch, Play } from "lucide-react";
import type { ProposedAction } from "@/src/lib/rextora/agent/proposedAction";
import type { AgentPlanDraft } from "@/src/lib/rextora/agent/planDrafts";
import { searchRiskScreenScopeWarning } from "@/src/lib/rextora/strategySearch/riskConcentrationFeasibility";
import {
  MAX_RESEARCH_EXPERIMENTS,
  MAX_RESEARCH_RUNTIME_MS,
  MIN_RESEARCH_RUNTIME_MS,
} from "@/src/lib/rextora/researchExecutionBudget";
import { SEARCH_DEPTH_PROFILES } from "@/components/rextora/strategySearch/formDefaults";
import type { MissionTimeline } from "@/src/lib/rextora/agent/missionTimeline";
import type { PlanField } from "@/src/lib/rextora/agent/planDrafts";
import { sanitizePrimaryUserText } from "@/src/lib/rextora/agent/v2/reasoning/userVisibleSanitizer";

const SEARCH_PATTERN_LABELS: Record<string, string> = {
  order_block: "오더블럭",
  fvg: "FVG",
  trendline: "추세선",
  support_resistance: "지지·저항",
  supply_demand: "공급·수요",
};

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function percent(value: unknown): string | null {
  const ratio = finiteNumber(value);
  return ratio === null ? null : `${Number((ratio * 100).toFixed(6))}%`;
}

function utcDate(value: unknown): string | null {
  const timestamp = finiteNumber(value);
  return timestamp === null || !Number.isFinite(new Date(timestamp).getTime())
    ? null
    : new Date(timestamp).toISOString().slice(0, 10);
}

function durationLabel(milliseconds: number): string {
  if (milliseconds < 60_000) return `${Number((milliseconds / 1_000).toFixed(2))}초`;
  const minutes = milliseconds / 60_000;
  return `${Number(minutes.toFixed(2))}분`;
}

/** Build review fields from the exact payload the pending approval will execute. */
function searchApprovalReviewFields(
  action: ProposedAction | null,
  typedCommand?: unknown,
): PlanField[] {
  const commandParameters = recordOf(recordOf(typedCommand)?.parameters);
  let args = commandParameters;
  let body = recordOf(commandParameters?.createBody);
  if (!body) {
    const steps = action?.parameters?.toolPlan;
    if (!Array.isArray(steps)) return [];
    const step = steps.find((item) => {
      const candidate = recordOf(item);
      return candidate?.toolId === "search.create" && candidate.requiresApproval === true;
    });
    args = recordOf(recordOf(step)?.arguments);
    body = recordOf(args?.createBody);
  }
  if (!body) return [];

  const fields: PlanField[] = [];
  const add = (key: string, labelKo: string, value: string | null) => {
    if (value) fields.push({ key, labelKo, value });
  };
  const symbols = Array.isArray(body.symbols)
    ? body.symbols.filter((item): item is string => typeof item === "string")
    : typeof body.symbols === "string" ? [body.symbols] : [];
  add("symbols", symbols.length > 1 ? "조사 시장" : "심볼", symbols.length ? symbols.join(" · ") : null);
  add("timeframe", "타임프레임", typeof body.timeframe === "string" ? body.timeframe : null);
  add("objective", "연구 목표", typeof args?.researchObjectiveKo === "string" ? args.researchObjectiveKo : null);

  const windows = Array.isArray(body.evaluationWindows) ? body.evaluationWindows : [];
  add(
    "riskScopeWarning",
    "검증 범위 한계",
    searchRiskScreenScopeWarning(body),
  );
  const analysisRanges = windows.flatMap((window, index) => {
    const range = recordOf(window);
    const from = utcDate(range?.fromOpenTime);
    const to = utcDate(range?.toOpenTime);
    if (!from || !to) return [];
    const label = typeof range?.label === "string" ? range.label : `구간 ${index + 1}`;
    return [`${label}: ${from} ~ ${to}`];
  });
  add(
    "analysisPeriod",
    "분석 기간",
    analysisRanges.length
      ? analysisRanges.join(" · ")
      : windows.length ? "기간 정보 확인 필요" : "요청에 포함되지 않음",
  );
  const heldOutWindows = [
    ...(recordOf(body.heldOutValidationWindow) ? [body.heldOutValidationWindow] : []),
    ...(Array.isArray(body.heldOutValidationWindows) ? body.heldOutValidationWindows : []),
  ];
  const heldOutRanges = heldOutWindows.flatMap((window) => {
    const range = recordOf(window);
    const start = utcDate(range?.fromOpenTime);
    const end = utcDate(range?.toOpenTime);
    return start && end ? [`${start} ~ ${end}`] : [];
  });
  add("holdoutPeriod", "별도 검증 기간", heldOutRanges.length ? heldOutRanges.join(" · ") : null);

  const thresholds = recordOf(recordOf(body.passPolicy)?.thresholds);
  const gateLabels = [
    ["minTradeCount", "최소 거래"],
    ["minTotalReturn", "최소 총수익"],
    ["maxMdd", "최대 낙폭"],
    ["minWinRate", "최소 승률"],
  ] as const;
  const gates = thresholds
    ? gateLabels.flatMap(([key, label]) => {
        const value = finiteNumber(thresholds[key]);
        if (value === null) return [];
        const rendered = key === "minTradeCount"
          ? `${value}회`
          : percent(key === "maxMdd" ? Math.abs(value) : value);
        return rendered ? [`${label} ${rendered}`] : [];
      }).join(" · ")
    : "";
  add("passThresholds", "통과 기준", gates || "별도 기준 미설정");

  const operatorPlan = recordOf(body.operatorPlan);
  const candidateBudget = finiteNumber(operatorPlan?.candidateBudget);
  add("candidateBudget", "초기 후보 예산", candidateBudget === null ? "요청에 포함되지 않음" : `${candidateBudget}개`);
  const rawMaxExperiments = operatorPlan?.maxExperiments;
  const maxExperimentsOmitted = rawMaxExperiments == null || rawMaxExperiments === "";
  const parsedMaxExperiments = finiteNumber(rawMaxExperiments);
  const requestedMaxExperiments = parsedMaxExperiments !== null &&
    Number.isInteger(parsedMaxExperiments) && parsedMaxExperiments >= 1 &&
    parsedMaxExperiments <= MAX_RESEARCH_EXPERIMENTS
    ? parsedMaxExperiments
    : null;
  const maxExperiments = !operatorPlan
    ? null
    : maxExperimentsOmitted
      ? MAX_RESEARCH_EXPERIMENTS
      : requestedMaxExperiments;
  add(
    "maxExperiments",
    "최대 실험 수",
    maxExperiments === null
      ? operatorPlan ? "설정 확인 필요" : "요청에 포함되지 않음"
      : maxExperimentsOmitted
        ? `${maxExperiments.toLocaleString("ko-KR")}회 (기본 상한)`
        : `${maxExperiments.toLocaleString("ko-KR")}회`,
  );
  const rawMaxRuntimeMs = operatorPlan?.maxRuntimeMs;
  const maxRuntimeOmitted = rawMaxRuntimeMs == null;
  const parsedMaxRuntimeMs = finiteNumber(rawMaxRuntimeMs);
  const requestedMaxRuntimeMs = parsedMaxRuntimeMs !== null &&
    Number.isSafeInteger(parsedMaxRuntimeMs) &&
    parsedMaxRuntimeMs >= MIN_RESEARCH_RUNTIME_MS &&
    parsedMaxRuntimeMs <= MAX_RESEARCH_RUNTIME_MS
    ? parsedMaxRuntimeMs
    : null;
  const depthProfile = operatorPlan?.depthProfile;
  const inheritedRuntimeMs = operatorPlan && maxRuntimeOmitted &&
    (depthProfile === "fast" || depthProfile === "standard" || depthProfile === "deep")
    ? SEARCH_DEPTH_PROFILES[depthProfile].maxRuntimeMs
    : null;
  const maxRuntimeMs = maxRuntimeOmitted ? inheritedRuntimeMs : requestedMaxRuntimeMs;
  add(
    "maxRuntime",
    "최대 실행 시간",
    maxRuntimeMs === null
      ? !operatorPlan ? "요청에 포함되지 않음" : maxRuntimeOmitted ? "기본값 확인 필요" : "설정 확인 필요"
      : maxRuntimeOmitted
        ? `${durationLabel(maxRuntimeMs)} (${SEARCH_DEPTH_PROFILES[depthProfile as "fast" | "standard" | "deep"].labelKo} 기본)`
        : durationLabel(maxRuntimeMs),
  );
  if (
    operatorPlan && candidateBudget !== null && maxExperiments !== null &&
    maxRuntimeMs !== null && candidateBudget <= maxExperiments
  ) {
    const mayStopAtQualifiedTarget = operatorPlan.stopWhenQualifiedTarget === true;
    const executionBehavior = candidateBudget === maxExperiments
      ? `초기 후보 예산이 최대 실험 수와 같아 추가 증액되지 않습니다. 실행은 최대 실행 시간에 도달하거나 탐색 공간이 소진되면 종료됩니다.${mayStopAtQualifiedTarget ? " 목표 후보 수를 채우면 조기 종료합니다." : ""}`
      : `후보 예산은 초기 배정량입니다. 이후 단계별 증액으로 최대 ${maxExperiments.toLocaleString("ko-KR")}회 또는 ${durationLabel(maxRuntimeMs)}까지 실행할 수 있으며, 탐색 공간 소진 시 먼저 종료됩니다.${mayStopAtQualifiedTarget ? " 목표 후보 수를 채우면 조기 종료합니다." : ""}`;
    add(
      "executionBudgetBehavior",
      "실행 한도 안내",
      executionBehavior,
    );
  }

  const selectionMode = operatorPlan?.patternSelectionMode;
  if (selectionMode === "automatic") {
    add("patterns", "패턴 범위", "자동 선택");
  } else if (selectionMode === "manual") {
    const ids = Array.isArray(operatorPlan?.selectedSpaceIds)
      ? operatorPlan.selectedSpaceIds.filter((item): item is string => typeof item === "string")
      : [];
    const labels = ids.map((id) => SEARCH_PATTERN_LABELS[id]).filter(Boolean);
    const unknownCount = ids.length - labels.length;
    add("patterns", "패턴 범위", [...labels, ...(unknownCount ? [`확인 필요 ${unknownCount}개`] : [])].join(" · ") || "선택 항목 없음");
  } else {
    add("patterns", "패턴 범위", "요청에 포함되지 않음");
  }

  const costs = recordOf(body.baseCostConfig);
  const costLabels = [
    ["feeRate", "수수료"],
    ["slippageRate", "슬리피지"],
    ["spreadRate", "스프레드"],
    ["fundingRate", "펀딩"],
  ] as const;
  const costSummary = costs
    ? costLabels.flatMap(([key, label]) => {
        if (key === "spreadRate" && costs.applySpread === false) return ["스프레드 미적용"];
        if (key === "fundingRate" && costs.applyFunding === false) return ["펀딩 미적용"];
        const formatted = percent(costs[key]);
        return formatted ? [`${label} ${formatted}`] : [];
      }).join(" · ")
    : "";
  add("costAssumptions", "비용 가정", costSummary || "요청에 포함되지 않음");
  add(
    "computeCostStatus",
    "탐색 계산 비용",
    "별도 가격 미산정 · 0원으로 간주하지 마세요",
  );

  const walkForward = recordOf(commandParameters?.walkForwardProtocolRequest);
  if (walkForward) {
    const group = walkForward.rankingCompatibilityGroup === "event_sequence_execution_price_v1"
      ? "패턴 이벤트 실행 모델"
      : walkForward.rankingCompatibilityGroup === "safe_execution_price_v1"
        ? "기본 전략 실행 모델"
        : "확인 필요";
    add("walkForwardGroup", "후보 비교 기준", group);
    const folds = Array.isArray(walkForward.folds) ? walkForward.folds : [];
    const schedule = folds.flatMap((value, index) => {
      const fold = recordOf(value);
      const training = recordOf(fold?.training);
      const test = recordOf(fold?.test);
      const trainingFrom = utcDate(training?.fromOpenTime);
      const trainingTo = utcDate(training?.toOpenTime);
      const testFrom = utcDate(test?.fromOpenTime);
      const testTo = utcDate(test?.toOpenTime);
      if (!trainingFrom || !trainingTo || !testFrom || !testTo) return [];
      return [`폴드 ${index + 1} 학습 ${trainingFrom}~${trainingTo}`, `검증 ${testFrom}~${testTo}`];
    });
    add("walkForwardSchedule", "워크포워드 일정", schedule.join(" · ") || "기간 확인 필요");
    const acceptance = recordOf(walkForward.acceptance);
    const minimumTrades = finiteNumber(acceptance?.minimumTradesPerSymbolPerFold);
    const maximumDrawdown = finiteNumber(acceptance?.maximumDrawdown);
    const acceptanceSummary = [
      minimumTrades === null ? null : `폴드별 최소 거래 ${minimumTrades}회`,
      maximumDrawdown === null ? null : `폴드별 최대 낙폭 ${percent(Math.abs(maximumDrawdown))}`,
    ].filter(Boolean).join(" · ");
    add("walkForwardAcceptance", "폴드별 기준", acceptanceSummary || "기준 확인 필요");
    const executionBudget = recordOf(walkForward.executionBudget);
    const maxExperimentsPerFold = finiteNumber(executionBudget?.maxExperimentsPerFold);
    const maxRuntimeMsPerFold = finiteNumber(executionBudget?.maxRuntimeMsPerFold);
    add(
      "walkForwardBudget",
      "워크포워드 실행 한도",
      `${maxExperimentsPerFold === null ? "실험 한도 확인 필요" : `폴드당 최대 ${maxExperimentsPerFold}회`} · ${maxRuntimeMsPerFold === null ? "시간 한도 확인 필요" : `폴드당 최대 ${durationLabel(maxRuntimeMsPerFold)}`} · 동시 실행 1 · 자동 재시도 없음`,
    );
  }

  return fields;
}

interface ApprovalCenterProps {
  pendingAction: ProposedAction | null;
  pendingPlan?: AgentPlanDraft | null;
  toolPlanExecutionAvailable?: boolean;
  /** Prevent approval until the current session snapshot has finished syncing. */
  busy?: boolean;
  timeline: MissionTimeline;
  onCancel?: () => void;
  onExplain?: () => void;
  /** Explicit approve → typed command execution via chat approve_pending. */
  onApprove?: () => void;
}

/**
 * Compact Approval Center — one primary pending action.
 * Executable typed commands and validated V2 tool plans expose one approval.
 * Navigation-only proposals keep review/open/cancel actions.
 */
export function ApprovalCenter({
  pendingAction,
  pendingPlan = null,
  toolPlanExecutionAvailable = false,
  busy = false,
  timeline: _timeline,
  onCancel,
  onExplain,
  onApprove,
}: ApprovalCenterProps) {
  const title =
    pendingAction?.summary ??
    pendingPlan?.titleKo ??
    null;
  const hasTypedCommand = Boolean(pendingPlan?.typedCommand);
  const hasToolPlan = Boolean(
    pendingAction?.requiresApproval &&
      Array.isArray(pendingAction.parameters?.toolPlan) &&
      pendingAction.parameters.toolPlan.some(
        (step) =>
          step &&
          typeof step === "object" &&
          "requiresApproval" in step &&
          step.requiresApproval === true,
      ),
  );
  const hasExecutableApproval = hasTypedCommand || hasToolPlan;
  const approvalExecutionAvailable =
    hasTypedCommand || (hasToolPlan && toolPlanExecutionAvailable);
  const canExecuteApproval = approvalExecutionAvailable && !busy;
  const isPaperPreparationApproval =
    pendingAction?.actionType === "open_paper_approval" ||
    pendingPlan?.kind === "paper_plan" ||
    pendingPlan?.typedCommand?.commandType === "prepare_paper_session" ||
    (Array.isArray(pendingAction?.parameters?.toolPlan) &&
      pendingAction.parameters.toolPlan.some(
        (step) =>
          step &&
          typeof step === "object" &&
          "toolId" in step &&
          step.toolId === "paper.prepare",
      ));
  const isCandidatePromotionApproval = Array.isArray(pendingAction?.parameters?.toolPlan) &&
    pendingAction.parameters.toolPlan.some(
      (step) =>
        step &&
        typeof step === "object" &&
        "toolId" in step &&
        step.toolId === "results.promote",
    );
  const cancelLabel = isCandidatePromotionApproval
    ? "후보 등록 제안 거절"
    : "취소";
  const approvalReviewFields =
    pendingPlan &&
    (pendingPlan.typedCommand?.commandType === "run_backtest" || isPaperPreparationApproval)
      ? pendingPlan.fields.filter((field) => !["plan", "started", "approve"].includes(field.key))
      : searchApprovalReviewFields(pendingAction, pendingPlan?.typedCommand);

  // Timeline recommendations must not open Approval Center without a live pending
  // action/plan — otherwise status reads resurrect stale awaiting_approval rows.
  if (!pendingAction && !pendingPlan) {
    return (
      <div
        className="rounded-xl border border-white/10 bg-[#0c1017] px-4 py-3 text-[13.5px] text-[#a0a9b8]"
        data-testid="agent-approval-center-empty"
      >
        대기 중인 승인 없음
      </div>
    );
  }

  if (!title) {
    return (
      <div
        className="rounded-xl border border-white/10 bg-[#0c1017] px-4 py-3 text-[13.5px] text-[#a0a9b8]"
        data-testid="agent-approval-center-empty"
      >
        대기 중인 승인 없음
      </div>
    );
  }

  const reviewHref =
    pendingPlan?.reviewRoute ??
    pendingAction?.targetRoute ??
    undefined;
  const openHref =
    pendingPlan?.openRoute ??
    pendingAction?.targetRoute ??
    undefined;

  return (
    <section
      className="space-y-4 rounded-xl border border-[#e9b456]/35 bg-gradient-to-b from-[#e9b456]/[0.08] to-[#121722]/95 px-5 py-5"
      data-testid="agent-approval-center"
      aria-label="통합 승인 센터"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-[13.5px] font-semibold text-[#fde3ad]">
            <ShieldCheck className="size-4" />
            {isPaperPreparationApproval ? "승인 센터 · 대기 Paper 준비 승인" : "승인 센터 · 1회 한정 실행 승인"}
          </p>
          <h3 className="mt-1.5 text-[19px] font-semibold tracking-[-0.02em] text-[#f1f3f7]" data-testid="agent-approval-title">
            {sanitizePrimaryUserText(title)}
          </h3>
          <p
            id="agent-approval-unavailable"
            className="mt-1.5 text-[14px] leading-relaxed text-[#c8ced8]"
            data-testid="agent-approval-policy"
          >
            {isPaperPreparationApproval
              ? approvalExecutionAvailable
                ? "승인하면 대기 상태 Paper 세션만 준비합니다. AI 추천이나 독립 검증 통과를 의미하지 않으며, 실제 Paper 시작에는 별도 승인이 필요합니다."
                : hasToolPlan
                  ? "AI 실행 기능이 꺼져 있어 Paper 세션을 준비할 수 없습니다. 계획만 검토할 수 있습니다."
                  : "Paper 준비 계획을 검토하세요. 이 승인은 AI 추천이나 독립 검증 통과를 의미하지 않습니다."
              : approvalExecutionAvailable
                ? "승인하면 아래 고정된 조건과 한도 범위로 표시된 계획을 단 1회 실행합니다. 실전 진입은 실행되지 않습니다."
                : hasToolPlan
                  ? "AI 실행 기능이 꺼져 있어 지금은 실행할 수 없습니다. 계획은 검토할 수 있습니다."
                  : "승인하면 관련 화면을 엽니다."}
          </p>
          {approvalReviewFields.length > 0 ? (
            <dl
              className="mt-3.5 grid grid-cols-1 gap-x-6 gap-y-3 border-y border-white/10 py-3.5 sm:grid-cols-2 lg:grid-cols-3"
              data-testid="agent-approval-plan-fields"
              aria-label={pendingPlan?.typedCommand?.commandType === "run_backtest" ? "승인할 백테스트 설정" : "승인할 탐색 설정"}
            >
              {approvalReviewFields.map((field) => (
                <div key={field.key} className="min-w-0">
                  <dt className="text-[13px] font-medium text-[#a0a9b8]">{sanitizePrimaryUserText(field.labelKo)}</dt>
                  <dd className="mt-0.5 break-words text-[14.5px] font-medium leading-snug text-[#f1f3f7]">{sanitizePrimaryUserText(field.value)}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
        {onExplain ? (
          <button
            type="button"
            onClick={onExplain}
            className="min-h-9 shrink-0 rounded-lg border border-white/15 bg-transparent px-3 py-1.5 text-[13.5px] font-medium text-[#c8ced8] hover:bg-white/[0.06] hover:text-[#f1f3f7]"
            data-testid="agent-approval-explain"
          >
            왜 대기?
          </button>
        ) : null}
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        {hasExecutableApproval && onApprove ? (
          <button
            type="button"
            onClick={onApprove}
            disabled={!canExecuteApproval}
            aria-describedby={!canExecuteApproval ? "agent-approval-unavailable" : undefined}
            className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-[#1cd898] px-4 py-2 text-[14px] font-semibold text-[#041d15] hover:bg-[#36e4a8] disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-300"
            data-testid="agent-approval-approve"
          >
            <Play className="size-3.5" />
            {busy ? "승인 정보 저장 중" : canExecuteApproval ? "승인하고 실행" : "현재 실행할 수 없음"}
          </button>
        ) : null}
        {reviewHref ? (
          <Link
            href={reviewHref}
            className={`inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-[14px] font-semibold ${
              hasExecutableApproval
                ? "border border-white/15 bg-[#121722] text-[#f1f3f7] hover:bg-[#181e2c]"
                : "bg-[#1cd898] text-[#041d15] hover:bg-[#36e4a8]"
            }`}
            data-testid="agent-approval-review"
          >
            <FileSearch className="size-3.5" />
            계획 검토
          </Link>
        ) : null}
        {openHref ? (
          <Link
            href={openHref}
            className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-white/10 px-4 py-2 text-[14px] font-semibold text-[#c8ced8] hover:bg-white/[0.06] hover:text-[#f1f3f7]"
            data-testid="agent-approval-open"
          >
            화면 열기
            <ArrowRight className="size-3.5" />
          </Link>
        ) : null}
        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-[#eb6674]/45 px-4 py-2 text-[14px] font-semibold text-[#ffccd2] hover:bg-[#eb6674]/10 sm:ml-auto"
            data-testid="agent-approval-cancel"
          >
            <X className="size-3.5" />
            {cancelLabel}
          </button>
        ) : null}
      </div>
    </section>
  );
}
