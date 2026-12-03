/**
 * Structured planning objects for the AI Trading Employee.
 * Plans are drafts only — never execute Search / Backtest / Paper / Live.
 */

import type { FactItem } from "./types";
import {
  createProposedAction,
  type ProposedAction,
  type ProposedActionType,
} from "./proposedAction";
import {
  buildSearchPlanDraft,
  extractExplicitSearchPatternSpaceIds,
  searchPlanDraftToFacts,
  type SearchPlanDraft,
} from "./searchPlanDraft";
import { SEARCHABLE_PATTERN_SPACE_OPTIONS } from "@/components/rextora/strategySearch/formDefaults";
import { buildStrategySearchDraftHref } from "@/components/rextora/strategySearch/draftQuery";
import type { PipelineLifecycleStage } from "./lifecycleStage";
import { defaultBacktestOpenTimeRange } from "../backtest/backtestDateRange";
import { DEFAULT_BACKTEST_BALANCE } from "../backtest/backtestDefaults";
import {
  DEFAULT_APPLY_FUNDING,
  DEFAULT_APPLY_SPREAD,
  DEFAULT_COST_GUARD_K,
  DEFAULT_COST_STRESS_MULTIPLIERS,
  DEFAULT_FEE_RATE,
  DEFAULT_FUNDING_RATE,
  DEFAULT_SLIPPAGE_RATE,
  DEFAULT_SPREAD_RATE,
} from "../backtest/costAssumptions";
import { resolveTimeframe } from "../data/timeframes";
import {
  LIFECYCLE_LABEL_KO,
  LIFECYCLE_NEXT_MILESTONE_KO,
} from "./lifecycleStage";
import { createTypedCommand, type TypedCommand } from "./typedCommand";
import { normalizeSearchResearchHypotheses } from "../strategySearch/searchPlan";
import { searchRiskScreenScopeWarning } from "../strategySearch/riskConcentrationFeasibility";

export type AgentPlanKind =
  | "search_plan"
  | "backtest_plan"
  | "paper_plan"
  | "risk_review"
  | "research_summary"
  | "approval_draft";

export interface PlanField {
  key: string;
  labelKo: string;
  value: string;
}

export interface AgentPlanDraft {
  kind: AgentPlanKind;
  titleKo: string;
  summaryKo: string;
  fields: PlanField[];
  estimatedScopeKo: string;
  /** Explicit: no engine has been started. */
  executionStarted: false;
  requiresApproval: boolean;
  validationOk: boolean;
  validationIssues: string[];
  proposedAction: ProposedAction;
  /** Secondary deep-link for "Open expert screen" without implying start. */
  reviewRoute: string;
  openRoute: string;
  /** Optional typed command executed only after explicit approval. */
  typedCommand?: TypedCommand | null;
}

function fact(
  labelKo: string,
  value: string,
  source: FactItem["source"] = "system_status",
): FactItem {
  return {
    labelKo,
    value,
    source,
    fetchedAt: new Date().toISOString(),
  };
}

function normalizeSymbol(raw?: string | null): string {
  if (!raw) return "BTCUSDT";
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s.endsWith("USDT")) return s;
  if (["BTC", "ETH", "SOL", "BNB", "XRP"].includes(s)) return `${s}USDT`;
  return "BTCUSDT";
}

function normalizeTimeframe(raw?: string | null): string {
  const allowed = new Set(["1m", "5m", "15m", "1h", "4h", "1d"]);
  if (raw && allowed.has(raw)) return raw;
  return "15m";
}

function makeAction(
  actionType: ProposedActionType,
  summary: string,
  reason: string,
  targetRoute: string,
  scope: {
    strategyId?: string | null;
    jobId?: string | null;
    runId?: string | null;
    symbol?: string | null;
    timeframe?: string | null;
  },
  parameters: Record<string, unknown>,
  risk: ProposedAction["riskLevel"] = "low",
): ProposedAction {
  return createProposedAction({
    actionType,
    summary,
    reason,
    targetRoute,
    strategyId: scope.strategyId ?? null,
    jobId: scope.jobId ?? null,
    runId: scope.runId ?? null,
    symbol: scope.symbol ?? null,
    timeframe: scope.timeframe ?? null,
    parameters: { draft: true, executionStarted: false, ...parameters },
    requiresApproval: true,
    riskLevel: risk,
    blockedReason: null,
  });
}

/** Wrap existing SearchPlanDraft into unified AgentPlanDraft. */
export function searchPlanToAgentPlan(draft: SearchPlanDraft): AgentPlanDraft {
  const analysisPeriodValue =
    draft.whySettings.find((setting) => setting.key === "analysisPeriod")?.value ?? "미확인";
  const costAssumptionsValue = draft.whySettings
    .filter((setting) => ["feeRate", "slippageRate", "spreadRate", "fundingRate"].includes(setting.key))
    .map((setting) => {
      const labels: Record<string, string> = {
        feeRate: "수수료율",
        slippageRate: "슬리피지율",
        spreadRate: "스프레드율",
        fundingRate: "펀딩률",
      };
      const rate = Number(setting.value);
      return `${labels[setting.key]} ${Number.isFinite(rate) ? `${Number((rate * 100).toFixed(6)).toString()}%` : "미확인"} (${setting.reasonKo})`;
    })
    .join(" · ");
  const walkForwardSetting = draft.whySettings.find((setting) => setting.key === "walkForward");
  const riskScopeWarning = searchRiskScreenScopeWarning(draft.createBody);
  const typedCommand = draft.validationOk
    ? createTypedCommand({
        commandType: "create_strategy_search_job",
        parameters: {
          createBody: draft.createBody,
          settingSourceSnapshot: draft.whySettings.map((setting) => ({
            key: setting.key,
            value: setting.value,
            reasonKo: setting.reasonKo,
            source: setting.source,
            ...(setting.key === "patterns" ? { identifiers: [...draft.patternSpaceIds] } : {}),
          })),
          ...(draft.walkForwardProtocolRequest
            ? { walkForwardProtocolRequest: draft.walkForwardProtocolRequest }
            : {}),
          ...(draft.researchObjectiveKo ? { researchObjectiveKo: draft.researchObjectiveKo } : {}),
        },
        symbol: draft.symbol,
        timeframe: draft.timeframe,
        factsSnapshot: [
          { labelKo: draft.symbols.length > 1 ? "조사 시장" : "심볼", value: draft.symbols.join(", ") },
          { labelKo: "타임프레임", value: draft.timeframe },
          {
            labelKo: "패턴",
            value: draft.patternLabelsKo.join(" + "),
          },
          ...(draft.researchObjectiveKo
            ? [{ labelKo: "사용자 연구 목표", value: draft.researchObjectiveKo }]
            : []),
          { labelKo: "분석 기간", value: analysisPeriodValue },
          { labelKo: "비용 가정", value: costAssumptionsValue },
          ...(riskScopeWarning
            ? [{ labelKo: "검증 범위 한계", value: riskScopeWarning }]
            : []),
        ],
      })
    : null;
  return {
    kind: "search_plan",
    titleKo: "탐색 계획",
    summaryKo: `${draft.symbols.join(", ")} · ${draft.timeframe} 탐색 초안`,
    fields: [
      { key: "symbol", labelKo: draft.symbols.length > 1 ? "조사 시장" : "심볼", value: draft.symbols.join(", ") },
      { key: "timeframe", labelKo: "타임프레임", value: draft.timeframe },
      ...(draft.researchObjectiveKo
        ? [{ key: "objective", labelKo: "사용자 연구 목표", value: draft.researchObjectiveKo }]
        : []),
      {
        key: "analysisPeriod",
        labelKo: "분석 기간",
        value: analysisPeriodValue,
      },
      ...(riskScopeWarning
        ? [{ key: "riskScopeWarning", labelKo: "검증 범위 한계", value: riskScopeWarning }]
        : []),
      ...(walkForwardSetting
        ? [{ key: "walkForward", labelKo: "워크포워드 계획", value: walkForwardSetting.value }]
        : []),
      ...(draft.unresolvedPeriodTerms.length > 0
        ? [{
            key: "periodReview",
            labelKo: "기간 조건 확인",
            value: draft.validationIssues.find((issue) => issue.includes("분석 기간")) ?? "Search 화면에서 날짜 범위를 직접 확인해야 합니다.",
          }]
        : []),
      {
        key: "costAssumptions",
        labelKo: "비용 가정",
        value: costAssumptionsValue,
      },
      ...(draft.unresolvedCostTerms.length > 0
        ? [{
            key: "costReview",
            labelKo: "비용 조건 확인",
            value: draft.validationIssues.find((issue) => issue.includes("비용 설정")) ?? "Search 화면에서 비용 조건을 직접 확인해야 합니다.",
          }]
        : []),
      {
        key: "patterns",
        labelKo: "패턴",
        value: draft.patternLabelsKo.join(" + ") || "Order Block + FVG",
      },
      {
        key: "scope",
        labelKo: "예상 탐색 범위",
        value: draft.estimatedScopeKo,
      },
      {
        key: "started",
        labelKo: "실행 여부",
        value: "시작되지 않음",
      },
      {
        key: "command",
        labelKo: "승인 후 동작",
        value: typedCommand
          ? draft.walkForwardProtocolRequest
            ? "기존 Search API로 작업 생성, 승인된 워크포워드 일정 예약 후 연구 시작"
            : "기존 탐색 API로 작업 생성·시작"
          : "검증 실패 — 실행 불가",
      },
    ],
    estimatedScopeKo: draft.estimatedScopeKo,
    executionStarted: false,
    requiresApproval: true,
    validationOk: draft.validationOk,
    validationIssues: draft.validationIssues,
    proposedAction: draft.proposedAction,
    reviewRoute: draft.proposedAction.targetRoute,
    openRoute: "/strategy-search",
    typedCommand,
  };
}

/** Bind validated Search-family hypotheses to the exact typed approval. */
export function attachSearchHypothesesToPlan(
  plan: AgentPlanDraft,
  rawHypotheses: unknown,
): AgentPlanDraft {
  const command = plan.typedCommand;
  if (!command || command.commandType !== "create_strategy_search_job") return plan;
  const body = command.parameters.createBody;
  if (!body || typeof body !== "object" || Array.isArray(body)) return plan;
  const operatorPlan = (body as Record<string, unknown>).operatorPlan;
  if (!operatorPlan || typeof operatorPlan !== "object" || Array.isArray(operatorPlan)) return plan;
  const operator = operatorPlan as Record<string, unknown>;
  const selectedSpaceIds = operator.selectedSpaceIds;
  if (!Array.isArray(selectedSpaceIds) || !selectedSpaceIds.every((id) => typeof id === "string")) return plan;
  if (!Array.isArray(rawHypotheses) || rawHypotheses.length === 0) return plan;
  const researchObjective = typeof command.parameters.researchObjectiveKo === "string"
    ? command.parameters.researchObjectiveKo
    : null;
  const explicitlySelectedSpaceIds = extractExplicitSearchPatternSpaceIds(researchObjective);
  const explicitlySelectedSpaces = SEARCHABLE_PATTERN_SPACE_OPTIONS.filter((space) =>
    explicitlySelectedSpaceIds.includes(space.id),
  );
  const inferredExplicitSpaceIds = new Set<string>();
  const boundHypotheses = rawHypotheses.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    const value = item as Record<string, unknown>;
    const currentId = typeof value.patternSpaceId === "string"
      ? value.patternSpaceId.trim()
      : null;
    const hypothesisText = [
      value.titleKo,
      value.hypothesisKo,
      value.rationaleKo,
      value.testablePredictionKo,
      value.falsificationCriteriaKo,
    ].filter((part): part is string => typeof part === "string").join(" ");
    const explicitMatch = explicitlySelectedSpaces.find((space) =>
      hypothesisText.includes(space.labelKo) ||
      new RegExp(`(?:^|[^a-z0-9_])${space.id}(?:$|[^a-z0-9_])`, "i").test(hypothesisText),
    );
    const currentIdIsExplicit = currentId && explicitlySelectedSpaceIds.includes(currentId);
    if (explicitMatch && !inferredExplicitSpaceIds.has(explicitMatch.id)) {
      inferredExplicitSpaceIds.add(explicitMatch.id);
      return { ...value, patternSpaceId: explicitMatch.id };
    }
    if (currentId && (!explicitlySelectedSpaceIds.length || currentIdIsExplicit)) {
      return { ...value, patternSpaceId: currentId };
    }
    const { patternSpaceId: _unlinked, ...unmappedHypothesis } = value;
    return unmappedHypothesis;
  });
  const mappedIds = boundHypotheses.flatMap((item) =>
    item && typeof item === "object" && !Array.isArray(item) &&
    typeof (item as Record<string, unknown>).patternSpaceId === "string"
      ? [(item as Record<string, unknown>).patternSpaceId as string]
      : [],
  );
  const duplicateMappedIds = new Set(
    mappedIds.filter((id, index) => mappedIds.indexOf(id) !== index),
  );
  const supportedSpaceIds = new Set<string>(SEARCHABLE_PATTERN_SPACE_OPTIONS.map((space) => space.id));
  const linkedSpaceIds = mappedIds.filter((id) =>
    supportedSpaceIds.has(id) && !duplicateMappedIds.has(id),
  );
  const effectiveSpaceIds = explicitlySelectedSpaceIds.length > 0
    ? explicitlySelectedSpaceIds
    : linkedSpaceIds.length > 0
    ? [...new Set(linkedSpaceIds)]
    : selectedSpaceIds as string[];
  const selected = new Set(effectiveSpaceIds);
  const researchHypotheses = normalizeSearchResearchHypotheses(
    boundHypotheses.map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return item;
      const value = item as Record<string, unknown>;
      const patternSpaceId = typeof value.patternSpaceId === "string"
        ? value.patternSpaceId.trim()
        : null;
      if (!patternSpaceId || !selected.has(patternSpaceId) || duplicateMappedIds.has(patternSpaceId)) {
        const { patternSpaceId: _unlinked, ...unmappedHypothesis } = value;
        return unmappedHypothesis;
      }
      return { ...value, patternSpaceId };
    }),
    effectiveSpaceIds,
  );
  if (!researchHypotheses) return plan;
  const nextBody = structuredClone(body) as Record<string, unknown>;
  const nextOperator = nextBody.operatorPlan as Record<string, unknown>;
  if (linkedSpaceIds.length > 0 || explicitlySelectedSpaceIds.length > 0) {
    // A provider-linked hypothesis must target the same canonical family in
    // the user-approved Search command. Literal user-selected families take
    // precedence; other reviewed settings remain unchanged.
    nextOperator.selectedSpaceIds = effectiveSpaceIds;
    nextOperator.patternSelectionMode = "manual";
  }
  const patternSnapshotValue = SEARCHABLE_PATTERN_SPACE_OPTIONS
    .filter((space) => effectiveSpaceIds.includes(space.id))
    .map((space) => space.labelKo)
    .join(" + ");
  const existingSourceSnapshot = Array.isArray(command.parameters.settingSourceSnapshot)
    ? command.parameters.settingSourceSnapshot.filter((item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === "object" && !Array.isArray(item))
    : [];
  const patternSnapshot = {
    key: "patterns",
    value: patternSnapshotValue,
    identifiers: [...effectiveSpaceIds],
    reasonKo: explicitlySelectedSpaceIds.length > 0
      ? "사용자가 연구 목표에 명시한 패턴 공간입니다."
      : "연구 가설 검토 과정에서 선택된 탐색 범위이며 사용자 요구사항은 아닙니다.",
    source: explicitlySelectedSpaceIds.length > 0 ? "evidence" : "schema",
  };
  const nextSettingSourceSnapshot = [
    ...existingSourceSnapshot.filter((item) => item.key !== "patterns"),
    patternSnapshot,
  ];
  const typedCommand = createTypedCommand({
    commandType: command.commandType,
    parameters: {
      ...command.parameters,
      createBody: nextBody,
      researchHypotheses,
      settingSourceSnapshot: nextSettingSourceSnapshot,
    },
    strategyId: command.strategyId,
    strategyHash: command.strategyHash,
    symbol: command.symbol,
    timeframe: command.timeframe,
    factsSnapshot: command.factsSnapshot.map((fact) =>
      fact.labelKo === "패턴"
        ? {
            ...fact,
            value: SEARCHABLE_PATTERN_SPACE_OPTIONS
              .filter((space) => effectiveSpaceIds.includes(space.id))
              .map((space) => space.labelKo)
              .join(" + "),
          }
        : fact,
    ),
    parentCommandId: command.parentCommandId,
    ttlMs: Math.max(1, Date.parse(command.expiresAt) - Date.now()),
  });
  const patternLabel = SEARCHABLE_PATTERN_SPACE_OPTIONS
    .filter((space) => effectiveSpaceIds.includes(space.id))
    .map((space) => space.labelKo)
    .join(" + ");
  const targetRoute = buildStrategySearchDraftHref({
    symbol: command.symbol ?? "",
    timeframe: command.timeframe ?? "15m",
    spaces: effectiveSpaceIds,
    createBody: nextBody,
  });
  return {
    ...plan,
    fields: plan.fields.map((field) =>
      field.key === "patterns" ? { ...field, value: patternLabel || field.value } : field,
    ),
    estimatedScopeKo: linkedSpaceIds.length > 0
      ? plan.estimatedScopeKo.replace(/패턴\s+\d+개/, `패턴 ${effectiveSpaceIds.length}개`)
      : plan.estimatedScopeKo,
    proposedAction: {
      ...plan.proposedAction,
      targetRoute,
      parameters: {
        ...plan.proposedAction.parameters,
        patternSpaceIds: effectiveSpaceIds,
        createBodyPreview: {
          ...((plan.proposedAction.parameters.createBodyPreview as Record<string, unknown> | undefined) ?? {}),
          selectedSpaceIds: effectiveSpaceIds,
        },
      },
    },
    typedCommand,
  };
}

export function buildBacktestPlanDraft(input: {
  strategyId?: string | null;
  strategyLabel?: string | null;
  symbol?: string | null;
  timeframe?: string | null;
  runId?: string | null;
  fromOpenTime?: number | null;
  toOpenTime?: number | null;
}): AgentPlanDraft {
  const symbol = normalizeSymbol(input.symbol ?? "BTCUSDT");
  const timeframe = normalizeTimeframe(input.timeframe);
  const defaultRange = defaultBacktestOpenTimeRange(timeframe);
  const fromOpenTime = input.fromOpenTime ?? defaultRange.fromOpenTime;
  const toOpenTime = input.toOpenTime ?? defaultRange.toOpenTime;
  const intervalMs = resolveTimeframe(timeframe).intervalMs;
  const periodValid =
    Number.isFinite(fromOpenTime) &&
    Number.isFinite(toOpenTime) &&
    fromOpenTime < toOpenTime &&
    fromOpenTime % intervalMs === 0 &&
    toOpenTime % intervalMs === 0;
  const strategyLabel = input.strategyLabel?.trim() || "선택 전략";
  const strategyId = input.strategyId?.trim() || null;
  const executionConfig = {
    strategyId,
    symbols: [symbol],
    timeframe,
    fromOpenTime,
    toOpenTime,
    balance: DEFAULT_BACKTEST_BALANCE,
    feeRate: DEFAULT_FEE_RATE,
    slippageRate: DEFAULT_SLIPPAGE_RATE,
    fundingRate: DEFAULT_FUNDING_RATE,
    applyFunding: DEFAULT_APPLY_FUNDING,
    applySpread: DEFAULT_APPLY_SPREAD,
    spreadRate: DEFAULT_SPREAD_RATE,
    costStressMultipliers: [...DEFAULT_COST_STRESS_MULTIPLIERS],
    costGuardK: DEFAULT_COST_GUARD_K,
    dataMode: "binance" as const,
    save: true,
  };
  const routeParams = new URLSearchParams({
    symbol,
    ...(strategyId ? { strategyId } : {}),
  });
  const href = `/backtest?${routeParams.toString()}`;

  const proposedAction = makeAction(
    "open_backtest",
    "백테스트 계획 검토",
    "승인하면 기존 백테스트 API로 실행·저장합니다. 자동 실행되지 않습니다.",
    href,
    { strategyId, symbol, timeframe, runId: input.runId },
    {
      planKind: "backtest_plan",
      strategyLabel,
      ...executionConfig,
    },
  );

  const typedCommand = strategyId
    ? createTypedCommand({
        commandType: "run_backtest",
        strategyId,
        symbol,
        timeframe,
        parameters: executionConfig,
        factsSnapshot: [
          { labelKo: "전략", value: strategyLabel },
          { labelKo: "시장 범위", value: `${symbol} · ${timeframe}` },
          {
            labelKo: "백테스트 기간 (UTC)",
            value: `${new Date(fromOpenTime).toISOString()} ~ ${new Date(toOpenTime).toISOString()}`,
          },
          { labelKo: "초기 잔고", value: `${DEFAULT_BACKTEST_BALANCE.toLocaleString("en-US")} USDT` },
          {
            labelKo: "수수료 · 슬리피지 설정",
            value: `${(DEFAULT_FEE_RATE * 100).toFixed(2)}% · ${(DEFAULT_SLIPPAGE_RATE * 100).toFixed(2)}%`,
          },
          {
            labelKo: "비용 모델",
            value: `펀딩·스프레드 미적용 · Binance 캔들 · 비용 스트레스 ${DEFAULT_COST_STRESS_MULTIPLIERS.join("× / ")}×`,
          },
        ],
      })
    : null;

  return {
    kind: "backtest_plan",
    titleKo: "백테스트 계획",
    summaryKo: `${strategyLabel} · ${symbol} ${timeframe}`,
    fields: [
      { key: "strategy", labelKo: "전략", value: strategyLabel },
      { key: "scope", labelKo: "시장 범위", value: `${symbol} · ${timeframe}` },
      {
        key: "period",
        labelKo: "기간 (UTC)",
        value: `${new Date(fromOpenTime).toISOString()} ~ ${new Date(toOpenTime).toISOString()}`,
      },
      {
        key: "balance",
        labelKo: "초기 잔고",
        value: `${DEFAULT_BACKTEST_BALANCE.toLocaleString("en-US")} USDT`,
      },
      {
        key: "costRates",
        labelKo: "수수료 · 슬리피지 설정",
        value: `${(DEFAULT_FEE_RATE * 100).toFixed(2)}% · ${(DEFAULT_SLIPPAGE_RATE * 100).toFixed(2)}%`,
      },
      {
        key: "costModel",
        labelKo: "비용 모델 · 데이터",
        value: `펀딩·스프레드 미적용 · Binance 캔들 · 비용 스트레스 ${DEFAULT_COST_STRESS_MULTIPLIERS.join("× / ")}×`,
      },
      {
        key: "started",
        labelKo: "실행 상태",
        value: "시작되지 않음",
      },
      {
        key: "command",
        labelKo: "승인 후 동작",
        value: typedCommand
          ? "기존 백테스트 엔진으로 실행·저장"
          : "전략 선택 필요",
      },
    ],
    estimatedScopeKo: `${symbol} · ${timeframe} · ${new Date(fromOpenTime).toISOString()} ~ ${new Date(toOpenTime).toISOString()}`,
    executionStarted: false,
    requiresApproval: true,
    validationOk: Boolean(strategyId) && periodValid,
    validationIssues: [
      ...(!strategyId ? ["strategyId가 필요합니다"] : []),
      ...(!periodValid ? ["백테스트 기간이 시간봉 경계에 맞지 않거나 올바르지 않습니다"] : []),
    ],
    proposedAction,
    reviewRoute: href,
    openRoute: "/backtest",
    typedCommand,
  };
}

export function buildPaperPlanDraft(input: {
  strategyId?: string | null;
  strategyHash?: string | null;
  strategyLabel?: string | null;
  symbol?: string | null;
  timeframe?: string | null;
  backtestRunId?: string | null;
  sourceResearchJobId?: string | null;
  sourceTrialIteration?: number | null;
}): AgentPlanDraft {
  const strategyLabel = input.strategyLabel?.trim() || "Paper 후보 전략";
  const strategyId = input.strategyId?.trim() || null;
  const symbol = input.symbol ? normalizeSymbol(input.symbol) : null;
  const timeframe = input.timeframe?.trim() || null;
  const backtestRunId = input.backtestRunId?.trim() || null;
  const sourceResearchJobId = input.sourceResearchJobId?.trim() || null;
  const sourceTrialIteration = Number.isSafeInteger(input.sourceTrialIteration) &&
    (input.sourceTrialIteration ?? -1) >= 0
    ? input.sourceTrialIteration!
    : null;
  const candidateProvenance = sourceResearchJobId && sourceTrialIteration !== null
    ? { sourceResearchJobId, sourceTrialIteration }
    : null;
  const href = strategyId
    ? `/paper-trading?strategyId=${encodeURIComponent(strategyId)}`
    : "/paper-trading";

  const proposedAction = makeAction(
    "open_paper_approval",
    "모의매매 계획 검토",
    "승인하면 대기 상태 Paper 세션만 준비합니다. 이 승인은 AI 추천이나 독립 검증 통과를 의미하지 않으며, Paper 실행기도 시작하지 않습니다.",
    href,
    { strategyId, symbol },
    { planKind: "paper_plan", strategyLabel },
    "medium",
  );

  const typedCommand = strategyId && input.strategyHash
    ? createTypedCommand({
        commandType: "prepare_paper_session",
        strategyId,
        strategyHash: input.strategyHash,
        symbol,
        timeframe,
        parameters: {
          strategyId,
          strategyHash: input.strategyHash,
          symbol,
          timeframe,
          backtestRunId,
          ...(candidateProvenance ?? {}),
        },
        factsSnapshot: [
          { labelKo: "전략", value: strategyLabel },
          { labelKo: "심볼", value: symbol ?? "전략 기본값" },
          ...(candidateProvenance
            ? [{
                labelKo: "선택 탐색 후보 출처",
                value: `보고서 후보 반복 ${candidateProvenance.sourceTrialIteration} · ${candidateProvenance.sourceResearchJobId}`,
              }]
            : []),
          {
            labelKo: "저장 백테스트 연결",
            value: backtestRunId
              ? `저장 실행 ID ${backtestRunId}를 Paper 근거로 연결합니다.`
              : "확인된 저장 실행이 없어 연결하지 않습니다.",
          },
        ],
      })
    : null;

  return {
    kind: "paper_plan",
    titleKo: "모의매매 계획",
    summaryKo: `${strategyLabel} 모의매매 승인 초안`,
    fields: [
      { key: "strategy", labelKo: "전략", value: strategyLabel },
      {
        key: "symbol",
        labelKo: "심볼",
        value: symbol ?? "전략 기본값",
      },
      {
        key: "backtestEvidence",
        labelKo: "저장 백테스트",
        value: backtestRunId
          ? `저장 실행을 Paper 근거로 연결 · 실행 ID ${backtestRunId}`
          : "확인된 실행 없음 · Paper 근거로 연결하지 않음",
      },
      {
        key: "command",
        labelKo: "승인 후 동작",
        value: typedCommand
          ? "Paper pending_approval 세션 준비"
          : "전략 선택 필요",
      },
      {
        key: "started",
        labelKo: "실행 여부",
        value: "시작되지 않음",
      },
      {
        key: "live",
        labelKo: "실전 주문",
        value: "차단",
      },
      {
        key: "evidence",
        labelKo: "연구 근거",
        value: "이 준비 승인은 AI 추천이나 독립 검증 통과를 의미하지 않습니다.",
      },
    ],
    estimatedScopeKo: "승인 게이트 통과 후에만 세션 시작 가능",
    executionStarted: false,
    requiresApproval: true,
    validationOk: Boolean(strategyId && input.strategyHash),
    validationIssues: [
      ...(!strategyId ? ["strategyId가 필요합니다"] : []),
      ...(strategyId && !input.strategyHash ? ["승인할 전략 정의를 확인할 수 없습니다"] : []),
    ],
    proposedAction,
    reviewRoute: href,
    openRoute: "/paper-trading",
    typedCommand,
  };
}

export function buildRiskReviewDraft(input: {
  mdd?: string | null;
  totalReturn?: string | null;
  symbol?: string | null;
  strategyLabel?: string | null;
}): AgentPlanDraft {
  const symbol = input.symbol ? normalizeSymbol(input.symbol) : "—";
  const mdd = input.mdd?.trim() || "검증 데이터 없음";
  const totalReturn = input.totalReturn?.trim() || "검증 데이터 없음";
  const strategyLabel = input.strategyLabel?.trim() || "대상 전략";
  const href = "/backtest";

  const proposedAction = makeAction(
    "open_backtest",
    "리스크 검토 열기",
    "저장된 백테스트 증거로 리스크를 검토합니다. 실행은 하지 않습니다.",
    href,
    { symbol: input.symbol },
    { planKind: "risk_review" },
  );

  return {
    kind: "risk_review",
    titleKo: "리스크 리뷰",
    summaryKo: `${strategyLabel} 리스크 요약`,
    fields: [
      { key: "strategy", labelKo: "전략", value: strategyLabel },
      { key: "symbol", labelKo: "심볼", value: symbol },
      { key: "return", labelKo: "총 수익률", value: totalReturn },
      { key: "mdd", labelKo: "최대 낙폭(MDD)", value: mdd },
      {
        key: "note",
        labelKo: "안내",
        value:
          totalReturn === "검증 데이터 없음"
            ? "검증된 증거가 없습니다."
            : "저장된 백테스트 수치만 사용합니다.",
      },
    ],
    estimatedScopeKo: "읽기 전용 리스크 검토",
    executionStarted: false,
    requiresApproval: false,
    validationOk: true,
    validationIssues: [],
    proposedAction,
    reviewRoute: href,
    openRoute: "/backtest",
  };
}

export function buildResearchSummaryDraft(input: {
  stage: PipelineLifecycleStage;
  jobsTotal?: string | null;
  jobsCompleted?: string | null;
  jobsRunning?: string | null;
  topStrategy?: string | null;
  riskNote?: string | null;
  openApprovals?: string | null;
  blockedActions?: string | null;
}): AgentPlanDraft {
  const stageLabel = LIFECYCLE_LABEL_KO[input.stage];
  const milestone = LIFECYCLE_NEXT_MILESTONE_KO[input.stage];
  const top = input.topStrategy?.trim() || "검증된 주목 전략 없음";
  const evidenceUnavailable = input.stage === "unknown";
  const href = evidenceUnavailable ? "/ai-desk" :
    input.stage === "results_review" || input.stage === "search_running"
      ? "/results"
      : input.stage === "paper_ready" || input.stage === "paper_active"
        ? "/paper-trading"
        : input.stage === "backtest_review" || input.stage === "backtest_needed"
          ? "/backtest"
          : "/strategy-search";

  const proposedAction = evidenceUnavailable
    ? createProposedAction({
        actionType: "navigate",
        summary: "저장 근거 확인",
        reason: "저장된 연구 근거를 읽을 수 없어 빈 상태나 다음 단계를 판단할 수 없습니다.",
        targetRoute: href,
        strategyId: null,
        jobId: null,
        runId: null,
        symbol: null,
        timeframe: null,
        parameters: { planKind: "research_summary", stage: input.stage, executionStarted: false },
        requiresApproval: false,
        riskLevel: "low",
        blockedReason: null,
      })
    : makeAction(
        href.includes("/results")
          ? "open_results"
          : href.includes("/paper")
            ? "open_paper_approval"
            : href.includes("/backtest")
              ? "open_backtest"
              : "open_search",
        "연구 요약 다음 단계",
        milestone,
        href,
        {},
        { planKind: "research_summary", stage: input.stage },
      );

  return {
    kind: "research_summary",
    titleKo: "연구 요약",
    summaryKo: evidenceUnavailable
      ? "저장된 근거를 읽지 못해 데이터가 비어 있다고 판단하지 않았습니다."
      : `현재 단계: ${stageLabel}`,
    fields: [
      { key: "stage", labelKo: "라이프사이클", value: stageLabel },
      {
        key: "jobs",
        labelKo: "탐색 작업",
        value: `전체 ${input.jobsTotal ?? "—"} · 완료 ${input.jobsCompleted ?? "—"} · 실행 중 ${input.jobsRunning ?? "—"}`,
      },
      { key: "top", labelKo: "상위 전략", value: top },
      {
        key: "risk",
        labelKo: "리스크",
        value: input.riskNote?.trim() || "검증된 리스크 요약 없음",
      },
      {
        key: "approvals",
        labelKo: "열린 승인",
        value: input.openApprovals?.trim() || "없음",
      },
      {
        key: "blocked",
        labelKo: "차단된 작업",
        value:
          input.blockedActions?.trim() ||
          "실전 주문 · SAFE 수정 · 자동 실행",
      },
      { key: "milestone", labelKo: "다음 마일스톤", value: milestone },
    ],
    estimatedScopeKo: milestone,
    executionStarted: false,
    requiresApproval: !evidenceUnavailable,
    validationOk: true,
    validationIssues: [],
    proposedAction,
    reviewRoute: href,
    openRoute: href,
  };
}

export function buildApprovalDraft(plan: AgentPlanDraft): AgentPlanDraft {
  const visiblePlanFields = plan.kind === "backtest_plan"
    ? plan.fields
    : plan.kind === "search_plan"
      ? plan.fields.filter((field) => [
          "symbol",
          "timeframe",
          "objective",
          "analysisPeriod",
          "riskScopeWarning",
          "patterns",
        ].includes(field.key))
      : plan.fields.slice(0, 5);
  return {
    kind: "approval_draft",
    titleKo: "승인 초안",
    summaryKo: `${plan.titleKo} 승인 대기`,
    fields: [
      { key: "plan", labelKo: "대상 계획", value: plan.titleKo },
      ...visiblePlanFields,
      {
        key: "started",
        labelKo: "실행 여부",
        value: "시작되지 않음",
      },
      {
        key: "approve",
        labelKo: "승인 안내",
        value: plan.typedCommand
          ? "승인 시 기존 API로 정확히 한 번 실행 (Live/실주문 없음)"
          : "전문가 화면에서 확인 후 진행",
      },
    ],
    estimatedScopeKo: plan.estimatedScopeKo,
    executionStarted: false,
    requiresApproval: true,
    validationOk: plan.validationOk,
    validationIssues: plan.validationIssues,
    proposedAction: plan.proposedAction,
    reviewRoute: plan.reviewRoute,
    openRoute: plan.openRoute,
    typedCommand: plan.typedCommand ?? null,
  };
}

export function planDraftToFacts(plan: AgentPlanDraft): FactItem[] {
  const facts: FactItem[] = [
    fact("계획 종류", plan.titleKo),
    fact("계획 요약", plan.summaryKo),
    fact("계획 범위", plan.estimatedScopeKo),
    fact("실행 여부", "시작되지 않음"),
    fact(
      "계획 검증",
      plan.validationOk ? "통과" : `실패: ${plan.validationIssues[0] ?? "오류"}`,
    ),
    fact("권장 다음 작업", plan.proposedAction.summary),
    fact("권장 이동 경로", plan.reviewRoute),
    fact(
      "권장 작업 키",
      plan.kind === "search_plan"
        ? "open_search"
        : plan.kind === "backtest_plan" || plan.kind === "risk_review"
          ? "open_backtest"
          : plan.kind === "paper_plan"
            ? "open_paper"
            : "navigate",
    ),
    fact(
      "권장 사유",
      "에이전트는 엔진을 자동 실행하지 않습니다. 계획 검토 후 기존 화면에서 승인하세요.",
    ),
  ];
  for (const field of plan.fields) {
    facts.push(fact(`계획:${field.labelKo}`, field.value));
  }
  return facts;
}

/** Convenience: build search plan + unified wrapper. */
export function buildUnifiedSearchPlan(input: {
  requestedSymbol?: string | null;
  requestedTimeframe?: string | null;
  missingSymbolHint?: string | null;
}): { search: SearchPlanDraft; plan: AgentPlanDraft; facts: FactItem[] } {
  const search = buildSearchPlanDraft(input);
  const plan = searchPlanToAgentPlan(search);
  const approval = buildApprovalDraft(plan);
  return {
    search,
    plan: approval,
    facts: [...searchPlanDraftToFacts(search), ...planDraftToFacts(approval)],
  };
}
