import {
  OPERATOR_SUPPORTED_SYMBOLS,
  OPERATOR_SUPPORTED_TIMEFRAMES,
  SEARCHABLE_PATTERN_SPACE_OPTIONS,
  type LeverageModeId,
  type StrategySearchOperatorFormState,
} from "./formDefaults";
import {
  MAX_RESEARCH_EXPERIMENTS,
  MAX_RESEARCH_RUNTIME_MS,
  MIN_RESEARCH_RUNTIME_MS,
} from "@/src/lib/rextora/researchExecutionBudget";

export interface StrategySearchDraftQueryResult {
  hasDraft: boolean;
  formPatch: Partial<StrategySearchOperatorFormState> | null;
  issues: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Build a review URL from only the non-secret, user-reviewable Search contract. */
export function buildStrategySearchDraftHref(input: {
  symbol: string;
  timeframe: string;
  spaces: readonly string[];
  createBody: unknown;
}): string {
  const body = isRecord(input.createBody) ? input.createBody : {};
  const operator = isRecord(body.operatorPlan) ? body.operatorPlan : {};
  const passPolicy = isRecord(body.passPolicy) ? body.passPolicy : {};
  const thresholds = isRecord(passPolicy.thresholds) ? passPolicy.thresholds : {};
  const costs = isRecord(body.baseCostConfig) ? body.baseCostConfig : {};
  const windows = Array.isArray(body.evaluationWindows) ? body.evaluationWindows : [];
  const symbols = Array.isArray(body.symbols)
    ? body.symbols.filter((symbol): symbol is string => typeof symbol === "string")
    : [input.symbol];
  const validWindows = windows.filter((window): window is Record<string, unknown> =>
    isRecord(window) && typeof window.fromOpenTime === "number" && typeof window.toOpenTime === "number");
  const from = validWindows.length ? Math.min(...validWindows.map((window) => Number(window.fromOpenTime))) : null;
  const to = validWindows.length ? Math.max(...validWindows.map((window) => Number(window.toOpenTime))) : null;
  const params = new URLSearchParams({
    draftSymbol: input.symbol,
    draftTimeframe: input.timeframe,
  });
  if (input.spaces.length > 0) params.set("draftSpaces", input.spaces.join(","));
  if (symbols.length > 1) params.set("draftSymbols", symbols.join(","));
  const setNumber = (key: string, value: unknown) => {
    if (typeof value === "number" && Number.isFinite(value)) params.set(key, String(value));
  };
  const setBoolean = (key: string, value: unknown) => {
    if (typeof value === "boolean") params.set(key, String(value));
  };
  const setRatioPercent = (key: string, value: unknown, absolute = false) => {
    if (typeof value !== "number" || !Number.isFinite(value)) return;
    params.set(key, String(Number(((absolute ? Math.abs(value) : value) * 100).toFixed(6))));
  };
  if (typeof operator.leverageMode === "string") params.set("draftLeverageMode", operator.leverageMode);
  for (const key of ["leverageFixed", "leverageMin", "leverageMax"] as const) {
    setNumber(`draft${key[0]!.toUpperCase()}${key.slice(1)}`, operator[key]);
  }
  if (typeof operator.depthProfile === "string") params.set("draftDepthProfile", operator.depthProfile);
  if (typeof body.rankingObjective === "string" && body.rankingObjective !== "balanced_composite") {
    params.set("draftRankingObjective", body.rankingObjective);
  }
  setNumber("draftCandidateBudget", operator.candidateBudget);
  setNumber("draftMaxExperiments", operator.maxExperiments);
  setNumber("draftMaxRuntimeMs", operator.maxRuntimeMs);
  if (from != null && to != null) {
    params.set("draftFromDate", new Date(from).toISOString().slice(0, 10));
    params.set("draftToDate", new Date(to).toISOString().slice(0, 10));
  }
  setNumber("draftMinTradeCount", thresholds.minTradeCount);
  setRatioPercent("draftMaxMdd", thresholds.maxMdd, true);
  setRatioPercent("draftMinTotalReturn", thresholds.minTotalReturn);
  setRatioPercent("draftMinWinRate", thresholds.minWinRate);
  for (const key of ["feeRate", "slippageRate", "fundingRate", "spreadRate"] as const) {
    setNumber(`draft${key[0]!.toUpperCase()}${key.slice(1)}`, costs[key]);
  }
  setBoolean("draftApplyFunding", costs.applyFunding);
  setBoolean("draftApplySpread", costs.applySpread);
  return `/strategy-search?${params.toString()}`;
}

function boundedLeverage(value: string | null): number | null {
  if (value == null || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 1 && parsed <= 100 ? parsed : null;
}

/** Parse only the explicit, allowlisted fields emitted by AI Search plan links. */
export function parseStrategySearchDraftQuery(search: string): StrategySearchDraftQueryResult {
  const params = new URLSearchParams(search);
  const draftKeys = [
    "draftSymbol", "draftSymbols", "draftTimeframe", "draftSpaces", "draftLeverageMode",
    "draftLeverageFixed", "draftLeverageMin", "draftLeverageMax",
    "draftDepthProfile", "draftCandidateBudget", "draftMaxExperiments", "draftMaxRuntimeMs",
    "draftRankingObjective",
    "draftFromDate", "draftToDate", "draftMinTradeCount", "draftMaxMdd",
    "draftMinTotalReturn", "draftMinWinRate", "draftFeeRate", "draftSlippageRate",
    "draftFundingRate", "draftSpreadRate", "draftApplyFunding", "draftApplySpread",
  ];
  const hasDraft = draftKeys.some((key) => params.has(key));
  if (!hasDraft) return { hasDraft: false, formPatch: null, issues: [] };

  const patch: Partial<StrategySearchOperatorFormState> = {};
  const issues: string[] = [];
  const optionalNumber = (key: string, label: string, min: number, max: number): number | null => {
    const raw = params.get(key);
    if (raw == null) return null;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < min || value > max) {
      issues.push(label);
      return null;
    }
    return value;
  };
  const symbol = params.get("draftSymbol");
  if (symbol != null) {
    const normalized = symbol.trim().toUpperCase();
    if (!OPERATOR_SUPPORTED_SYMBOLS.includes(normalized as (typeof OPERATOR_SUPPORTED_SYMBOLS)[number])) {
      issues.push("심볼");
    } else {
      patch.symbol = normalized;
    }
  }

  const symbols = params.get("draftSymbols");
  if (symbols != null) {
    const normalized = symbols
      .split(/[\s,]+/)
      .map((item) => item.trim().toUpperCase())
      .filter(Boolean);
    const unique = [...new Set(normalized)];
    const firstSymbol = params.get("draftSymbol")?.trim().toUpperCase();
    if (
      unique.length < 2 || unique.length !== normalized.length ||
      unique.some((item) => !OPERATOR_SUPPORTED_SYMBOLS.includes(item as (typeof OPERATOR_SUPPORTED_SYMBOLS)[number])) ||
      firstSymbol !== unique[0]
    ) {
      issues.push("시장 범위");
    } else {
      patch.symbol = unique[0]!;
      patch.symbols = unique.join(", ");
    }
  }

  const timeframe = params.get("draftTimeframe");
  if (timeframe != null) {
    const normalized = timeframe.trim().toLowerCase();
    if (!OPERATOR_SUPPORTED_TIMEFRAMES.includes(normalized as (typeof OPERATOR_SUPPORTED_TIMEFRAMES)[number])) {
      issues.push("캔들 주기");
    } else {
      patch.timeframe = normalized;
    }
  }

  const spaces = params.get("draftSpaces");
  if (spaces != null) {
    const allowedSpaces = new Set<string>(SEARCHABLE_PATTERN_SPACE_OPTIONS.map((item) => item.id));
    const requested = [...new Set(spaces.split(",").map((item) => item.trim()).filter(Boolean))];
    if (requested.length === 0 || requested.some((item) => !allowedSpaces.has(item))) {
      issues.push("탐색 전략군");
    } else {
      patch.selectedSpaceIds = requested;
      patch.autoStrategyCombo = false;
      patch.patternConfigLevel = "basic";
    }
  }

  const depthProfile = params.get("draftDepthProfile");
  if (depthProfile != null) {
    if (depthProfile !== "fast" && depthProfile !== "standard" && depthProfile !== "deep") issues.push("탐색 깊이");
    else patch.depthProfile = depthProfile;
  }

  const rankingObjective = params.get("draftRankingObjective");
  if (rankingObjective != null) {
    const supportedRankingObjectives: StrategySearchOperatorFormState["rankingObjective"][] = [
      "balanced_composite",
      "maximize_total_return",
      "minimize_max_drawdown",
      "maximize_win_rate",
    ];
    if (!supportedRankingObjectives.includes(rankingObjective as StrategySearchOperatorFormState["rankingObjective"])) {
      issues.push("순위 기준");
    } else {
      patch.rankingObjective = rankingObjective as StrategySearchOperatorFormState["rankingObjective"];
    }
  }

  const fromDate = params.get("draftFromDate");
  const toDate = params.get("draftToDate");
  if (fromDate != null || toDate != null) {
    const validDate = (value: string | null) => Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00.000Z`)) && new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value);
    if (!validDate(fromDate) || !validDate(toDate) || fromDate! > toDate!) {
      issues.push("분석 기간");
    } else {
      patch.periodPreset = "custom";
      patch.availableFromDate = fromDate!;
      patch.availableToDate = toDate!;
    }
  }

  const thresholdFields = [
    ["draftMinTradeCount", "minTradeCount", "최소 거래 수", 0, 100_000],
    ["draftMaxMdd", "maxMdd", "최대 낙폭", 0, 100],
    ["draftMinTotalReturn", "minTotalReturn", "최소 수익률", -100, 1_000],
    ["draftMinWinRate", "minWinRate", "최소 승률", 0, 100],
  ] as const;
  for (const [queryKey, formKey, label, min, max] of thresholdFields) {
    const value = optionalNumber(queryKey, label, min, max);
    if (value != null) {
      patch[formKey] = formKey === "minTradeCount" ? String(Math.trunc(value)) : String(value);
      if (formKey === "maxMdd") {
        patch.mddPreset = [10, 15, 20, 25].includes(value) ? String(value) as StrategySearchOperatorFormState["mddPreset"] : "custom";
      }
    }
  }

  const costFields = [
    ["draftFeeRate", "feeRate", "수수료율"],
    ["draftSlippageRate", "slippageRate", "슬리피지율"],
    ["draftFundingRate", "fundingRate", "펀딩률"],
    ["draftSpreadRate", "spreadRate", "스프레드율"],
  ] as const;
  for (const [queryKey, formKey, label] of costFields) {
    const value = optionalNumber(queryKey, label, 0, 1);
    if (value != null) patch[formKey] = String(value);
  }
  for (const [queryKey, formKey, label] of [
    ["draftApplyFunding", "applyFunding", "펀딩 비용 적용"],
    ["draftApplySpread", "applySpread", "스프레드 적용"],
  ] as const) {
    const raw = params.get(queryKey);
    if (raw == null) continue;
    if (raw !== "true" && raw !== "false") issues.push(label);
    else patch[formKey] = raw === "true";
  }

  const candidateBudget = optionalNumber("draftCandidateBudget", "후보 수 제한", 1, MAX_RESEARCH_EXPERIMENTS);
  if (candidateBudget != null) patch.candidateBudgetOverride = String(Math.trunc(candidateBudget));
  const maxExperiments = optionalNumber("draftMaxExperiments", "실험 수 제한", 1, MAX_RESEARCH_EXPERIMENTS);
  if (maxExperiments != null) patch.maxExperimentsOverride = String(Math.trunc(maxExperiments));
  const maxRuntimeMs = optionalNumber("draftMaxRuntimeMs", "실행 시간 제한", MIN_RESEARCH_RUNTIME_MS, MAX_RESEARCH_RUNTIME_MS);
  if (maxRuntimeMs != null) patch.maxRuntimeMinutesOverride = String(maxRuntimeMs / 60_000);

  const modeRaw = params.get("draftLeverageMode");
  const leverageKeys = ["draftLeverageFixed", "draftLeverageMin", "draftLeverageMax"];
  const hasLeverageValues = leverageKeys.some((key) => params.has(key));
  if (modeRaw != null || hasLeverageValues) {
    const modes: LeverageModeId[] = ["automatic", "fixed", "range", "disabled"];
    if (!modeRaw || !modes.includes(modeRaw as LeverageModeId)) {
      issues.push("레버리지 설정");
    } else {
      const mode = modeRaw as LeverageModeId;
      const fixedRaw = params.get("draftLeverageFixed");
      const minRaw = params.get("draftLeverageMin");
      const maxRaw = params.get("draftLeverageMax");
      const fixed = boundedLeverage(fixedRaw);
      const min = boundedLeverage(minRaw);
      const max = boundedLeverage(maxRaw);
      const valid = mode === "fixed"
        ? fixed != null && (minRaw == null || min === fixed) && (maxRaw == null || max === fixed)
        : mode === "range" || mode === "automatic"
          ? min != null && max != null && min <= max
          : (fixedRaw == null || fixed === 1) && (minRaw == null || min === 1) && (maxRaw == null || max === 1);
      if (!valid) {
        issues.push("레버리지 설정");
      } else {
        patch.leverageMode = mode;
        if (mode === "fixed") {
          patch.leverageFixed = String(fixed);
        } else if (mode === "range" || mode === "automatic") {
          patch.leverageMin = String(min);
          patch.leverageMax = String(max);
        } else {
          patch.leverageMin = "1";
          patch.leverageMax = "1";
        }
      }
    }
  }

  return {
    hasDraft,
    formPatch: issues.length === 0 ? patch : null,
    issues,
  };
}
