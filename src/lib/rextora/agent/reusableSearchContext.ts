import { SEARCHABLE_PATTERN_SPACE_OPTIONS } from "@/components/rextora/strategySearch/formDefaults";
import { validateCreateSearchJobBody } from "@/src/lib/rextora/strategySearch/jobApiValidation";
import { buildSearchPlanDraft } from "@/src/lib/rextora/agent/searchPlanDraft";
import { buildStrategySearchDraftHref } from "@/components/rextora/strategySearch/draftQuery";

/**
 * Rebuild an approval draft from a verified prior Search while applying only
 * settings explicitly changed by the current follow-up request.
 */
export function applyReusableSearchContext(input: {
  draft: ReturnType<typeof buildSearchPlanDraft>;
  sourceBody: Record<string, unknown>;
  sourceKind?: "search" | "paper" | "backtest";
  sourceLabelKo?: string;
  objectiveKo: string | null;
  followUpRequestKo: string;
  explicitSymbol: string | null;
  explicitTimeframe: string | null;
}): void {
  const sourceLabelKo = input.sourceLabelKo ?? "완료된 Search";
  const explicitOverrides = buildSearchPlanDraft({
    requestedSymbol: input.explicitSymbol,
    requestedTimeframe: input.explicitTimeframe,
    researchObjectiveKo: input.followUpRequestKo,
  });
  const body = structuredClone(input.sourceBody);
  const operatorPlan = body.operatorPlan as Record<string, unknown> | undefined;
  const originalSymbols = Array.isArray(body.symbols) ? body.symbols.filter((item): item is string => typeof item === "string") : [];
  const symbols = input.explicitSymbol ? [input.explicitSymbol] : originalSymbols;
  const timeframe = input.explicitTimeframe ?? (typeof body.timeframe === "string" ? body.timeframe : input.draft.timeframe);
  body.symbols = symbols;
  body.timeframe = timeframe;

  // Only constraints written in this follow-up turn may replace saved gates.
  // The combined prior objective is context, not permission to reconstruct or
  // overwrite the authoritative values from the completed Search.
  const overrideBody = explicitOverrides.createBody as Record<string, unknown>;
  const parsedThresholds = (overrideBody.passPolicy as { thresholds?: Record<string, unknown> } | undefined)?.thresholds;
  const sourceThresholds = (body.passPolicy as { thresholds?: Record<string, unknown> } | undefined)?.thresholds;
  if (parsedThresholds && sourceThresholds) {
    for (const { key } of explicitOverrides.interpretedConstraints) {
      if (Object.prototype.hasOwnProperty.call(parsedThresholds, key)) sourceThresholds[key] = parsedThresholds[key];
    }
  }

  // A same-conditions follow-up inherits prior settings, but explicit new
  // requirements in the current turn must override only their own fields.
  const overrideCost = overrideBody.baseCostConfig as Record<string, unknown> | undefined;
  const sourceCost = body.baseCostConfig as Record<string, unknown> | undefined;
  for (const setting of explicitOverrides.whySettings) {
    if (setting.source !== "evidence") continue;
    if (["feeRate", "slippageRate", "spreadRate", "fundingRate"].includes(setting.key) && sourceCost && overrideCost) {
      sourceCost[setting.key] = overrideCost[setting.key];
      if (setting.key === "spreadRate") sourceCost.applySpread = overrideCost.applySpread;
      if (setting.key === "fundingRate" && typeof overrideCost.applyFunding === "boolean") {
        sourceCost.applyFunding = overrideCost.applyFunding;
      }
    }
  }

  if (explicitOverrides.explicitAnalysisPeriod) {
    body.evaluationWindows = overrideBody.evaluationWindows;
    const requestedDataRef = overrideBody.dataRef as Record<string, unknown> | undefined;
    const sourceDataRef = body.dataRef as Record<string, unknown> | undefined;
    if (requestedDataRef && sourceDataRef) {
      const holdoutWindows = [
        ...(Array.isArray(body.heldOutValidationWindows) ? body.heldOutValidationWindows : []),
        ...(body.heldOutValidationWindow && typeof body.heldOutValidationWindow === "object"
          ? [body.heldOutValidationWindow]
          : []),
      ].filter((window): window is Record<string, unknown> =>
        Boolean(window) && typeof window === "object" && !Array.isArray(window));
      const starts = [requestedDataRef.availableFrom, ...holdoutWindows.map((window) => window.fromOpenTime)]
        .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
      const ends = [requestedDataRef.availableTo, ...holdoutWindows.map((window) => window.toOpenTime)]
        .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
      if (starts.length > 0 && ends.length > 0) {
        sourceDataRef.availableFrom = Math.min(...starts);
        sourceDataRef.availableTo = Math.max(...ends);
      }
    }
  }

  if (operatorPlan) {
    const overridePlan = overrideBody.operatorPlan as Record<string, unknown> | undefined;
    const budgetSetting = explicitOverrides.whySettings.find((setting) => setting.key === "budget");
    if (budgetSetting && overridePlan) {
      if (budgetSetting.value.includes("후보 최대")) {
        operatorPlan.candidateBudget = overridePlan.candidateBudget;
      }
      if (budgetSetting.value.includes("실험")) {
        operatorPlan.maxExperiments = overridePlan.maxExperiments;
      }
    }
    if (explicitOverrides.whySettings.some((setting) => setting.key === "runtimeBudget") && overridePlan) {
      operatorPlan.maxRuntimeMs = overridePlan.maxRuntimeMs;
    }
  }

  try {
    validateCreateSearchJobBody(body);
  } catch (error) {
    input.draft.validationOk = false;
    input.draft.validationIssues = [
      error instanceof Error ? `저장된 설정 재사용 검증 실패: ${error.message}` : "저장된 설정 재사용 검증 실패",
    ];
  }

  const spaceIds = Array.isArray(operatorPlan?.selectedSpaceIds)
    ? operatorPlan!.selectedSpaceIds.filter((item): item is string => typeof item === "string")
    : [];
  const patternOptions = SEARCHABLE_PATTERN_SPACE_OPTIONS.filter((option) => spaceIds.includes(option.id));
  const windows = Array.isArray(body.evaluationWindows)
    ? body.evaluationWindows.filter((window): window is { fromOpenTime: number; toOpenTime: number } =>
        Boolean(window) && typeof window === "object" &&
        typeof (window as { fromOpenTime?: unknown }).fromOpenTime === "number" &&
        typeof (window as { toOpenTime?: unknown }).toOpenTime === "number")
    : [];
  const from = windows.length ? Math.min(...windows.map((window) => window.fromOpenTime)) : null;
  const to = windows.length ? Math.max(...windows.map((window) => window.toOpenTime)) : null;
  const period = from != null && to != null
    ? `${new Date(from).toISOString().slice(0, 10)} — ${new Date(to).toISOString().slice(0, 10)} UTC`
    : "확인 불가";
  const cost = body.baseCostConfig as Record<string, unknown> | undefined;
  const thresholds = (body.passPolicy as { thresholds?: Record<string, unknown> } | undefined)?.thresholds ?? {};
  const settings: typeof input.draft.whySettings = [
    { key: "symbol", value: symbols.join(", "), reasonKo: `${sourceLabelKo}의 저장 설정을 재사용했습니다.`, source: input.explicitSymbol ? "evidence" : "context" },
    { key: "timeframe", value: timeframe, reasonKo: `${sourceLabelKo}의 저장 설정을 재사용했습니다.`, source: input.explicitTimeframe ? "evidence" : "context" },
    { key: "patterns", value: patternOptions.map((option) => option.labelKo).join(" + ") || spaceIds.join(", ") || "미확인", reasonKo: `${sourceLabelKo} 후속 제안에 포함된 탐색 공간입니다.`, source: explicitOverrides.whySettings.some((setting) => setting.key === "patterns" && setting.source === "evidence") ? "evidence" : "context" },
    { key: "analysisPeriod", value: period, reasonKo: `${sourceLabelKo} 후속 제안에 포함된 분석 구간입니다.`, source: explicitOverrides.explicitAnalysisPeriod ? "evidence" : "context" },
  ];
  for (const key of ["feeRate", "slippageRate", "fundingRate", "spreadRate"] as const) {
    if (typeof cost?.[key] === "number") settings.push({ key, value: String(cost[key]), reasonKo: `${sourceLabelKo} 후속 제안의 비용 가정입니다.`, source: explicitOverrides.whySettings.some((setting) => setting.key === key && setting.source === "evidence") ? "evidence" : "context" });
  }
  for (const [key, label] of [["maxMdd", "maxMdd"], ["minTradeCount", "minTradeCount"], ["minTotalReturn", "minTotalReturn"], ["minWinRate", "minWinRate"]] as const) {
    const value = thresholds[key];
    if (typeof value === "number" && value !== 0) {
      const display = key === "maxMdd" ? String(Math.abs(value * 100)) : key === "minTradeCount" ? String(value) : String(value * 100);
      settings.push({ key: label, value: display, reasonKo: `${sourceLabelKo} 후속 제안의 통과 기준입니다.`, source: explicitOverrides.interpretedConstraints.some((constraint) => constraint.key === key) ? "evidence" : "context" });
    }
  }
  if (typeof operatorPlan?.candidateBudget === "number") settings.push({ key: "budget", value: `후보 최대 ${operatorPlan.candidateBudget}개`, reasonKo: `${sourceLabelKo} 후속 제안의 후보 한도입니다.`, source: explicitOverrides.whySettings.some((setting) => setting.key === "budget" && setting.source === "evidence") ? "evidence" : "context" });
  if (typeof operatorPlan?.maxRuntimeMs === "number") settings.push({ key: "runtimeBudget", value: `${Math.round(operatorPlan.maxRuntimeMs / 60_000)}분`, reasonKo: `${sourceLabelKo} 후속 제안의 시간 한도입니다.`, source: explicitOverrides.whySettings.some((setting) => setting.key === "runtimeBudget" && setting.source === "evidence") ? "evidence" : "context" });

  input.draft.createBody = body;
  input.draft.symbol = symbols.join(", ");
  input.draft.timeframe = timeframe;
  input.draft.patternSpaceIds = spaceIds;
  input.draft.patternLabelsKo = patternOptions.map((option) => option.labelKo);
  input.draft.patternConfigLevel = (operatorPlan?.patternConfigLevel as typeof input.draft.patternConfigLevel) ?? input.draft.patternConfigLevel;
  input.draft.leverageMode = (operatorPlan?.leverageMode as typeof input.draft.leverageMode) ?? input.draft.leverageMode;
  input.draft.depthProfile = String(operatorPlan?.depthProfile ?? input.draft.depthProfile);
  input.draft.whySettings = settings;
  input.draft.estimatedScopeKo = `${symbols.join(", ")} · ${timeframe} · ${period} · 패턴 ${spaceIds.length}개 · 깊이 ${String(operatorPlan?.depthProfile ?? "미확인")}`;
  input.draft.researchObjectiveKo = input.objectiveKo;
  input.draft.createBody = body;
  input.draft.proposedAction = {
    ...input.draft.proposedAction,
    symbol: symbols[0] ?? null,
    timeframe,
    targetRoute: buildStrategySearchDraftHref({
      symbol: symbols[0] ?? "",
      timeframe,
      spaces: spaceIds,
      createBody: body,
    }),
    parameters: {
      ...input.draft.proposedAction.parameters,
      symbol: symbols[0] ?? null,
      timeframe,
      patternSpaceIds: spaceIds,
      ...(input.sourceKind === "search" || input.sourceKind === undefined
        ? { reusedCompletedSearchSettings: true }
        : {}),
    },
  };
}
