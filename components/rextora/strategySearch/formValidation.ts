import type { StrategySearchCreateJobBody } from "./types";
import { PATTERN_PARAMETER_CATALOG } from "@/src/lib/rextora/patternParameterCatalog";
import { MAX_RESEARCH_RUNTIME_MS, MIN_RESEARCH_RUNTIME_MS } from "@/src/lib/rextora/researchExecutionBudget";
import {
  HISTORICAL_PERIOD_PRESETS,
  OPERATOR_SUPPORTED_SYMBOLS,
  OPERATOR_SUPPORTED_TIMEFRAMES,
  QUALIFICATION_PROFILES,
  SEARCHABLE_PATTERN_SPACE_OPTIONS,
  SEARCHABLE_SPACE_OPTIONS,
  getDepthProfile,
  isPatternFamilyId,
  isAutomaticQualifiedTargetMode,
  operatorFormToCreateBody,
  resolveCandidateBudget,
  resolveDepthProfileId,
  resolveMaxRuntimeMs,
  resolveQualifiedTarget,
  resolveStopWhenQualifiedTarget,
  resolveSymbol,
  lastOpenTimeForDate,
  buildSearchEvaluationWindows,
  type StrategySearchOperatorFormState,
} from "./formDefaults";
import { resolvePatternSelectionMode } from "@/src/lib/rextora/patternSelectionMode";
import {
  formatCustomerSearchValue,
  formatCustomerSearchValues,
  searchModeCustomerLabel,
  tradingStyleCustomerLabel,
} from "./customerDisplay";
import { formatDecimalRateAsPercentHint } from "./guided/formatDecimalRateHint";
import { expectedBarCount, resolveTimeframe } from "@/src/lib/rextora/data/timeframes";

const MAX_HELD_OUT_VALIDATION_CANDLES = 100_000;

export interface FormFieldError {
  field: string;
  message: string;
}

/** Customer-facing copy when direct selection has zero strategy families. */
export const SELECTED_SPACE_REQUIRED_KO =
  "탐색할 전략군을 1개 이상 선택하세요.";
export const LAUNCH_SETTINGS_CHECK_TITLE_KO = "설정 확인 필요";
export const LAUNCH_READY_TITLE_KO = "탐색 준비 완료";

const ALLOWED_SPACE_IDS = new Set<string>([
  ...SEARCHABLE_SPACE_OPTIONS.map((s) => s.id),
  ...SEARCHABLE_PATTERN_SPACE_OPTIONS.map((s) => s.id),
]);

const PATTERN_SPACE_IDS = new Set<string>(
  SEARCHABLE_PATTERN_SPACE_OPTIONS.map((s) => s.id),
);

/**
 * Validate selected strategy-family / pattern combination before Research start.
 * Blocks unknown ids and empty manual selections.
 */
export function validatePatternCombination(
  selectedSpaceIds: string[],
  opts?: { autoStrategyCombo?: boolean },
): FormFieldError[] {
  const errors: FormFieldError[] = [];
  if (opts?.autoStrategyCombo) return errors;
  if (!Array.isArray(selectedSpaceIds) || selectedSpaceIds.length === 0) {
    errors.push({
      field: "selectedSpaceIds",
      message: SELECTED_SPACE_REQUIRED_KO,
    });
    return errors;
  }
  const unknown = selectedSpaceIds.filter((id) => !ALLOWED_SPACE_IDS.has(id));
  if (unknown.length > 0) {
    errors.push({
      field: "selectedSpaceIds",
      message: `지원하지 않는 탐색 공간: ${unknown.join(", ")}`,
    });
  }
  // Contradictory: exclusive pattern-only short-circuit not needed; all four
  // patterns can co-exist with SafeV44. Reject duplicate-only empty after filter.
  const known = selectedSpaceIds.filter((id) => ALLOWED_SPACE_IDS.has(id));
  if (known.length === 0) {
    errors.push({
      field: "selectedSpaceIds",
      message: "지원되는 전략 계열/패턴이 없습니다.",
    });
  }
  // Pattern + indicator confirmation is allowed; flag only if patterns alone
  // request incompatible timeframe is handled elsewhere.
  void PATTERN_SPACE_IDS;
  return errors;
}

function isFiniteNumber(n: number): boolean {
  return typeof n === "number" && Number.isFinite(n);
}

const SYMBOL_SET = new Set<string>(OPERATOR_SUPPORTED_SYMBOLS);
const TIMEFRAME_SET = new Set<string>(OPERATOR_SUPPORTED_TIMEFRAMES);

export function validateStrategySearchForm(
  form: StrategySearchOperatorFormState,
): FormFieldError[] {
  const errors: FormFieldError[] = [];

  if (typeof form.symbols === "string") {
    const parts = form.symbols
      .split(/[\s,]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    if (parts.length === 0) {
      errors.push({ field: "symbols", message: "마켓(심볼)을 입력하세요." });
    } else if (parts.some((symbol) => !SYMBOL_SET.has(symbol))) {
      errors.push({ field: "symbols", message: "지원하지 않는 마켓이 포함되어 있습니다." });
    } else if (new Set(parts).size !== parts.length) {
      errors.push({ field: "symbols", message: "같은 마켓을 중복 선택할 수 없습니다." });
    }
  } else {
    const symbol = resolveSymbol(form);
    if (!symbol) {
      errors.push({ field: "symbol", message: "마켓을 선택하세요." });
    } else if (!SYMBOL_SET.has(symbol)) {
      errors.push({ field: "symbol", message: "지원하지 않는 마켓입니다." });
    }
  }

  if (!form.timeframe.trim()) {
    errors.push({ field: "timeframe", message: "타임프레임이 필요합니다." });
  } else if (!TIMEFRAME_SET.has(form.timeframe.trim())) {
    errors.push({
      field: "timeframe",
      message: "지원하지 않는 타임프레임입니다.",
    });
  }

  const availableFrom = Date.parse(`${form.availableFromDate}T00:00:00.000Z`);
  const availableTo = Date.parse(`${form.availableToDate}T23:59:59.999Z`);
  if (!Number.isFinite(availableFrom) || !Number.isFinite(availableTo)) {
    errors.push({ field: "dataRef", message: "데이터 기간이 올바르지 않습니다." });
  } else if (availableFrom > availableTo) {
    errors.push({
      field: "dataRef",
      message: "데이터 시작일이 종료일보다 늦을 수 없습니다.",
    });
  }

  if (form.heldOutValidationEnabled || form.walkForwardEnabled) {
    const periods = [
      { fromDate: form.heldOutFromDate, toDate: form.heldOutToDate, label: "독립 검증" },
      ...(form.walkForwardEnabled || form.heldOutSecondPeriodEnabled
        ? [{ fromDate: form.heldOutSecondFromDate, toDate: form.heldOutSecondToDate, label: "두 번째 독립 검증" }]
        : []),
    ];
    let previousEnd = availableTo;
    let totalCandles = 0;
    const today = new Date().toISOString().slice(0, 10);
    const intervalMs = TIMEFRAME_SET.has(form.timeframe.trim())
      ? resolveTimeframe(form.timeframe.trim()).intervalMs
      : null;
    for (const [index, period] of periods.entries()) {
      const periodStart = Date.parse(`${period.fromDate}T00:00:00.000Z`);
      const periodEnd = Date.parse(`${period.toDate}T23:59:59.999Z`);
      if (!Number.isFinite(periodStart) || !Number.isFinite(periodEnd)) {
        errors.push({
          field: "heldOutValidationWindow",
          message: `${period.label} 기간의 시작일과 종료일을 입력하세요.`,
        });
        continue;
      }
      if (periodStart > periodEnd) {
        errors.push({
          field: "heldOutValidationWindow",
          message: `${period.label} 시작일은 종료일보다 늦을 수 없습니다.`,
        });
        continue;
      }
      if (periodStart <= previousEnd) {
        errors.push({
          field: "heldOutValidationWindow",
          message: index === 0
            ? "독립 검증은 탐색 종료일 다음 날부터 시작해야 합니다."
            : "두 번째 검증 구간은 첫 번째 구간 종료일 다음부터 시작해야 합니다.",
        });
      }
      if (period.toDate > today) {
        errors.push({
          field: "heldOutValidationWindow",
          message: "독립 검증 종료일은 오늘 이후로 설정할 수 없습니다.",
        });
      }
      if (form.walkForwardEnabled && period.toDate >= today) {
        errors.push({
          field: "heldOutValidationWindow",
          message: "워크포워드 검증은 확정된 과거 구간만 사용할 수 있습니다.",
        });
      }
      if (intervalMs != null) totalCandles += expectedBarCount(periodStart, periodEnd, intervalMs);
      previousEnd = periodEnd;
    }
    if (totalCandles > MAX_HELD_OUT_VALIDATION_CANDLES) {
      errors.push({
        field: "heldOutValidationWindow",
        message: "독립 검증 기간 합계는 최대 100,000개 캔들까지 예약할 수 있습니다.",
      });
    }
    if (form.walkForwardEnabled) {
      if (form.availableToDate >= today) {
        errors.push({
          field: "heldOutValidationWindow",
          message: "워크포워드는 탐색과 검증 기간이 모두 확정된 과거 구간이어야 합니다.",
        });
      }
      const interval = intervalMs ?? resolveTimeframe("15m").intervalMs;
      for (const period of periods) {
        const from = Date.parse(`${period.fromDate}T00:00:00.000Z`);
        const to = lastOpenTimeForDate(period.toDate, interval);
        if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from > to) {
          errors.push({
            field: "heldOutValidationWindow",
            message: `${period.label}에 유효한 캔들 구간이 없습니다. 기간을 다시 선택하세요.`,
          });
        }
      }
      const walkForwardPlan = operatorFormToCreateBody(form).operatorPlan;
      if ((walkForwardPlan?.candidateBudget ?? 0) > 25_000) {
        errors.push({
          field: "candidateBudget",
          message: "2개 워크포워드 구간의 실험 한도는 구간당 최대 25,000회입니다.",
        });
      }
      if ((walkForwardPlan?.maxRuntimeMs ?? 0) > 6 * 60 * 60 * 1_000) {
        errors.push({
          field: "maxRuntime",
          message: "워크포워드 구간별 최대 실행 시간은 6시간입니다.",
        });
      }
      const thresholds = operatorFormToCreateBody(form).passPolicy.thresholds;
      if (!Number.isSafeInteger(thresholds.minTradeCount) || (thresholds.minTradeCount ?? 0) <= 0) {
        errors.push({
          field: "minTradeCount",
          message: "워크포워드는 구간별 최소 거래 수 기준이 필요합니다.",
        });
      }
      if (!Number.isFinite(thresholds.maxMdd) || (thresholds.maxMdd ?? 0) >= 0) {
        errors.push({
          field: "maxMdd",
          message: "워크포워드는 0%보다 엄격한 최대 낙폭 한도가 필요합니다.",
        });
      }
    }
  }

  if (form.qualifiedTargetPreset === "custom") {
    const n = Number(form.qualifiedTargetCustom);
    if (!Number.isInteger(n) || n < 1 || n > 50) {
      errors.push({
        field: "qualifiedTarget",
        message: "필요 합격 수는 1–50 정수여야 합니다.",
      });
    }
  } else {
    const qt = resolveQualifiedTarget(form);
    if (qt < 1 || qt > 50) {
      errors.push({
        field: "qualifiedTarget",
        message: "필요 합격 수가 올바르지 않습니다.",
      });
    }
  }

  if (typeof form.maxSearchCount === "string") {
    const maxSearch = Number(form.maxSearchCount);
    if (!Number.isInteger(maxSearch) || maxSearch < 1) {
      errors.push({
        field: "maxSearchCount",
        message: "최대 탐색 수는 1 이상의 정수여야 합니다.",
      });
    }
  }

  if (form.candidateBudgetOverride.trim() !== "") {
    const n = Number(form.candidateBudgetOverride);
    if (!Number.isInteger(n) || n < 1) {
      errors.push({
        field: "candidateBudget",
        message: "탐색 전략 한도는 1 이상의 정수여야 합니다.",
      });
    }
  }

  if (form.maxExperimentsOverride.trim() !== "") {
    const maxExperiments = Number(form.maxExperimentsOverride);
    if (!Number.isInteger(maxExperiments) || maxExperiments < 1 || maxExperiments > 50_000) {
      errors.push({
        field: "maxExperiments",
        message: "최대 실험 수는 1~50,000 사이의 정수여야 합니다.",
      });
    }
  }

  if (form.maxRuntimeMinutesOverride.trim() !== "") {
    const n = Number(form.maxRuntimeMinutesOverride);
    const runtimeMs = n * 60_000;
    if (
      !isFiniteNumber(n) ||
      !Number.isSafeInteger(runtimeMs) ||
      runtimeMs < MIN_RESEARCH_RUNTIME_MS ||
      runtimeMs > MAX_RESEARCH_RUNTIME_MS
    ) {
      errors.push({
        field: "maxRuntime",
        message: "최대 실행 시간(분)은 1초 이상 24시간 이하로 설정해 주세요.",
      });
    }
  }

  // Duration + advanced runtime must stay consistent when both set.
  if (
    form.durationPreset !== "custom" &&
    form.maxRuntimeMinutesOverride.trim() !== ""
  ) {
    const expected = Number(form.durationPreset);
    const actual = Number(form.maxRuntimeMinutesOverride);
    if (
      Number.isFinite(expected) &&
      Number.isFinite(actual) &&
      expected !== actual
    ) {
      errors.push({
        field: "maxRuntime",
        message: `탐색 시간(${expected}분)과 고급 실행 시간(${actual}분)이 일치하지 않습니다.`,
      });
    }
  }

  if (isAutomaticQualifiedTargetMode(form)) {
    const runtimeMs = resolveMaxRuntimeMs(form);
    if (runtimeMs == null || !Number.isFinite(runtimeMs) || runtimeMs <= 0) {
      errors.push({
        field: "maxRuntime",
        message: "목표 기준 탐색에는 유한한 최대 탐색 시간이 필요합니다.",
      });
    }
    if (
      form.durationPreset === "custom" &&
      (form.maxRuntimeMinutesOverride.trim() === "" ||
        !isFiniteNumber(Number(form.maxRuntimeMinutesOverride)) ||
        Number(form.maxRuntimeMinutesOverride) <= 0)
    ) {
      errors.push({
        field: "maxRuntime",
        message: "직접 설정한 최대 탐색 시간(분)은 0보다 커야 합니다.",
      });
    }
    if (form.minTotalReturn.trim() === "") {
      errors.push({
        field: "minTotalReturn",
        message: "목표 기준 탐색에는 최소 수익률이 필요합니다.",
      });
    }
    if (form.maxMdd.trim() === "") {
      errors.push({
        field: "maxMdd",
        message: "목표 기준 탐색에는 최대 낙폭이 필요합니다.",
      });
    }
    if (form.minTradeCount.trim() === "") {
      errors.push({
        field: "minTradeCount",
        message: "목표 기준 탐색에는 최소 거래 수가 필요합니다.",
      });
    }
  }

  if (form.minTradeCount.trim() !== "") {
    const n = Number(form.minTradeCount);
    if (!isFiniteNumber(n) || n < 0) {
      errors.push({
        field: "minTradeCount",
        message: "최소 거래 수는 0 이상이어야 합니다.",
      });
    }
  }
  if (form.maxMdd.trim() !== "") {
    const n = Number(form.maxMdd);
    if (!isFiniteNumber(n) || n <= 0 || n > 100) {
      errors.push({
        field: "maxMdd",
        message: "최대 낙폭(%)은 0보다 크고 100 이하여야 합니다 (예: 15).",
      });
    }
  }
  const minReturn =
    typeof form.targetReturn === "string"
      ? form.targetReturn
      : form.minTotalReturn;
  if (minReturn.trim() !== "") {
    const n = Number(minReturn);
    if (!isFiniteNumber(n)) {
      errors.push({
        field: "minTotalReturn",
        message: "최소 수익률(%)은 숫자여야 합니다.",
      });
    }
  }
  if (form.minWinRate.trim() !== "") {
    const n = Number(form.minWinRate);
    if (!isFiniteNumber(n) || n < 0 || n > 100) {
      errors.push({
        field: "minWinRate",
        message: "최소 승률(%)은 0–100 사이여야 합니다 (예: 45).",
      });
    }
  }
  if (form.minScore.trim() !== "") {
    const n = Number(form.minScore);
    if (!isFiniteNumber(n)) {
      errors.push({
        field: "minScore",
        message: "최소 점수는 숫자여야 합니다.",
      });
    }
  }

  const seed = Number(form.seed);
  if (!Number.isInteger(seed) || !Number.isFinite(seed)) {
    errors.push({ field: "seed", message: "시드는 유한한 정수여야 합니다." });
  }

  const fee = Number(form.feeRate);
  const slip = Number(form.slippageRate);
  if (!isFiniteNumber(fee) || fee < 0) {
    errors.push({ field: "feeRate", message: "수수료가 올바르지 않습니다." });
  }
  if (!isFiniteNumber(slip) || slip < 0) {
    errors.push({
      field: "slippageRate",
      message: "슬리피지가 올바르지 않습니다.",
    });
  }

  // Standard search requires robustness checks (stress and/or jitter).
  if (!form.stressEnabled && !form.jitterEnabled) {
    errors.push({
      field: "stressEnabled",
      message:
        "표준 탐색에는 비용 스트레스 또는 파라미터 지터 검증이 필요합니다.",
    });
  }

  errors.push(
    ...validatePatternCombination(form.selectedSpaceIds, {
      autoStrategyCombo: form.autoStrategyCombo,
    }),
  );

  const requestedCscvPartitions = form.cscvPartitionCount ?? "off";
  if (requestedCscvPartitions !== "off") {
    const mode = resolvePatternSelectionMode({
      patternConfigLevel: form.patternConfigLevel,
      autoStrategyCombo: form.autoStrategyCombo,
    });
    if (mode !== "manual" || form.selectedSpaceIds.length !== 1) {
      errors.push({
        field: "cscvPartitionCount",
        message: "CSCV 검증은 수동으로 선택한 단일 전략 탐색 공간에서만 사용할 수 있습니다.",
      });
    }
    if (resolveStopWhenQualifiedTarget(form)) {
      errors.push({
        field: "cscvPartitionCount",
        message: "CSCV 검증에는 결과 기준 조기 종료를 끄고 고정 예산 탐색을 선택해야 합니다.",
      });
    }
    try {
      const intervalMs = resolveTimeframe(form.timeframe).intervalMs;
      buildSearchEvaluationWindows({
        fromOpenTime: Date.parse(`${form.availableFromDate}T00:00:00.000Z`),
        toOpenTime: lastOpenTimeForDate(form.availableToDate, intervalMs),
        intervalMs,
        partitionCount: Number(requestedCscvPartitions),
      });
    } catch (error) {
      errors.push({
        field: "cscvPartitionCount",
        message: error instanceof Error ? error.message : "CSCV 구간 설정을 확인할 수 없습니다.",
      });
    }
  }

  const combinationFamilies = form.patternCombinationFamilies.filter(
    isPatternFamilyId,
  );
  const blocks = form.patternCombinationBlocks ?? [];
  if (combinationFamilies.length > 0) {
    if (blocks.length !== combinationFamilies.length) {
      errors.push({
        field: "patternCombinationBlocks",
        message: "선택한 패턴마다 저장 가능한 설정 블록이 필요합니다.",
      });
    } else {
      const orders = new Set<number>();
      const priorities = new Set<number>();
      let entryZones = 0;
      let totalWeight = 0;
      for (const block of blocks) {
        if (!combinationFamilies.includes(block.family)) {
          errors.push({
            field: "patternCombinationBlocks",
            message: `${block.family} 블록이 선택한 패턴과 일치하지 않습니다.`,
          });
          continue;
        }
        if (!Number.isInteger(block.order) || block.order < 0 || orders.has(block.order)) {
          errors.push({
            field: "patternCombinationBlocks",
            message: "패턴 블록 순서는 중복 없는 0 이상 정수여야 합니다.",
          });
        }
        orders.add(block.order);
        const priority = block.priority ?? block.order;
        if (
          !Number.isInteger(priority) ||
          priority < 0 ||
          (form.patternCombinationOperator === "priority" &&
            priorities.has(priority))
        ) {
          errors.push({
            field: "patternCombinationBlocks",
            message: "우선순위는 중복 없는 0 이상 정수여야 합니다.",
          });
        }
        priorities.add(priority);
        const weight = block.weight ?? 1;
        if (!Number.isFinite(weight) || weight <= 0 || weight > 100) {
          errors.push({
            field: "patternCombinationBlocks",
            message: "블록 가중치는 0보다 크고 100 이하여야 합니다.",
          });
        } else {
          totalWeight += weight;
        }
        if (block.role === "entry_zone") entryZones += 1;
        const catalog = PATTERN_PARAMETER_CATALOG[block.family];
        for (const entry of catalog) {
          const value = block.params[entry.key];
          const field = `patternBlock.${block.id}.${entry.key}`;
          if (value === undefined || value === null) {
            errors.push({ field, message: `${entry.labelKo} 값이 필요합니다.` });
            continue;
          }
          if (entry.type === "enum") {
            if (
              typeof value !== "string" ||
              !entry.allowedEnumValues?.includes(value)
            ) {
              errors.push({ field, message: `${entry.labelKo} 선택값이 올바르지 않습니다.` });
            }
          } else if (entry.type === "bool") {
            if (typeof value !== "boolean") {
              errors.push({ field, message: `${entry.labelKo} 값은 참/거짓이어야 합니다.` });
            }
          } else if (
            typeof value !== "number" ||
            !Number.isFinite(value) ||
            (typeof entry.min === "number" && value < entry.min) ||
            (typeof entry.max === "number" && value > entry.max) ||
            (entry.type === "int" && !Number.isInteger(value))
          ) {
            errors.push({
              field,
              message: `${entry.labelKo} 값은 ${String(entry.min)}–${String(entry.max)} 범위여야 합니다.`,
            });
          }
        }
      }
      if (entryZones !== 1) {
        errors.push({
          field: "patternCombinationBlocks",
          message: "조합에는 진입 존 역할이 정확히 하나 필요합니다.",
        });
      }
      if (
        (form.patternCombinationOperator === "or" ||
          form.patternCombinationOperator === "sequence") &&
        blocks.length < 2
      ) {
        errors.push({
          field: "patternCombinationOperator",
          message: "OR/SEQUENCE 조합은 패턴 블록이 두 개 이상 필요합니다.",
        });
      }
      if (form.patternCombinationOperator === "sequence") {
        const sorted = [...orders].sort((a, b) => a - b);
        if (sorted.some((order, index) => order !== index)) {
          errors.push({
            field: "patternCombinationBlocks",
            message: "SEQUENCE 순서는 0부터 연속이어야 합니다.",
          });
        }
      }
      if (form.patternCombinationOperator === "weighted_score") {
        const threshold = Number(form.patternCombinationWeightedThreshold);
        if (
          !Number.isFinite(threshold) ||
          threshold <= 0 ||
          threshold > totalWeight
        ) {
          errors.push({
            field: "patternCombinationWeightedThreshold",
            message: `가중 임계값은 0보다 크고 총 가중치(${totalWeight}) 이하여야 합니다.`,
          });
        }
      }
    }
  }

  if (typeof form.maxSearchCount !== "string") {
    const budget = resolveCandidateBudget(form);
    if (!Number.isInteger(budget) || budget < 1) {
      errors.push({
        field: "candidateBudget",
        message: "탐색 전략 한도를 확인할 수 없습니다.",
      });
    }
  }

  return errors;
}

export type ConfigValidationSummary = {
  status: "ok" | "needs_fix" | "auto_correctable";
  labelKo: string;
  errors: FormFieldError[];
};

export function summarizeStrategySearchConfig(
  form: StrategySearchOperatorFormState,
): ConfigValidationSummary {
  const errors = validateStrategySearchForm(form);
  if (errors.length === 0) {
    return { status: "ok", labelKo: "정상", errors: [] };
  }
  const auto =
    errors.length > 0 &&
    errors.every(
      (e) =>
        e.field === "maxRuntime" ||
        e.message.includes("일치하지 않습니다"),
    );
  return {
    status: auto ? "auto_correctable" : "needs_fix",
    labelKo: auto ? "자동 보정 가능" : "수정 필요",
    errors,
  };
}

export function selectedSpaceIdsError(
  errors: readonly FormFieldError[],
): FormFieldError | undefined {
  return errors.find((error) => error.field === "selectedSpaceIds");
}

/**
 * Idle launch-panel presentation derived from canonical form validation.
 * Does not introduce a second rule: blocked only when selectedSpaceIds fails.
 */
export function launchIdleCopy(summary: ConfigValidationSummary): {
  titleKo: string;
  detailKo: string | null;
  startDisabled: boolean;
  showReady: boolean;
} {
  const blocking = selectedSpaceIdsError(summary.errors);
  if (blocking) {
    return {
      titleKo: LAUNCH_SETTINGS_CHECK_TITLE_KO,
      detailKo: blocking.message,
      startDisabled: true,
      showReady: false,
    };
  }
  return {
    titleKo: LAUNCH_READY_TITLE_KO,
    detailKo: null,
    startDisabled: false,
    showReady: true,
  };
}

export type AppliedSettingsPreviewRow = {
  labelKo: string;
  valueKo: string;
  hintKo?: string;
  origin?: "editable" | "auto" | "preset" | "readonly";
};

export function formatRuntimeKo(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return "—";
  const minutes = Math.round(ms / 60_000);
  if (minutes >= 60 && minutes % 60 === 0) {
    return `${minutes / 60}시간`;
  }
  if (minutes >= 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m > 0 ? `${h}시간 ${m}분` : `${h}시간`;
  }
  return `${minutes}분`;
}

function qualificationCustomerLabel(id: string): string {
  if (id === "custom") return "직접 입력";
  if (id === "conservative" || id === "balanced" || id === "aggressive") {
    return QUALIFICATION_PROFILES[id].labelKo;
  }
  return formatCustomerSearchValue(id);
}

function periodCustomerLabel(form: StrategySearchOperatorFormState): string {
  if (form.periodPreset === "custom") {
    const from = form.availableFromDate.trim() || "—";
    const to = form.availableToDate.trim() || "—";
    return `${from} ~ ${to}`;
  }
  return HISTORICAL_PERIOD_PRESETS[form.periodPreset].labelKo;
}

/** Review display only. Stored ratio stays unchanged. */
function formatStoredRateReview(rate: string): string {
  const raw = rate.trim();
  if (!raw) return "—";
  const hint = formatDecimalRateAsPercentHint(raw);
  return hint ? `${raw} (≈ ${hint})` : raw;
}

function leverageCustomerLabel(form: StrategySearchOperatorFormState): string {
  if (form.leverageMode === "fixed") return `고정 ${form.leverageFixed}x`;
  if (form.leverageMode === "range") {
    return `범위 ${form.leverageMin}x–${form.leverageMax}x`;
  }
  if (form.leverageMode === "disabled") return "사용 안 함 (1x)";
  return "자동 추천";
}

/** Operator-facing applied settings preview (no internal resource ceilings). */
export function buildAppliedSettingsPreview(
  form: StrategySearchOperatorFormState,
): {
  summary: ConfigValidationSummary;
  rows: AppliedSettingsPreviewRow[];
  detailRows: AppliedSettingsPreviewRow[];
} {
  const summary = summarizeStrategySearchConfig(form);
  const depth = getDepthProfile(resolveDepthProfileId(form));
  const candidateBudget = resolveCandidateBudget(form);
  const selectionMode = resolvePatternSelectionMode({
    patternConfigLevel: form.patternConfigLevel,
    autoStrategyCombo: form.autoStrategyCombo,
  });
  const selectedIds =
    selectionMode === "automatic"
      ? SEARCHABLE_SPACE_OPTIONS.map((space) => space.id)
      : form.selectedSpaceIds;
  const rows: AppliedSettingsPreviewRow[] = [
    {
      labelKo: "코인",
      valueKo: form.symbol || "—",
      origin: form.marketMode === "recommended" ? "auto" : "editable",
    },
    {
      labelKo: "타임프레임",
      valueKo: form.timeframe || "—",
    },
    {
      labelKo: "분석 기간",
      valueKo: periodCustomerLabel(form),
    },
    {
      labelKo: "탐색 방식",
      valueKo: searchModeCustomerLabel(selectionMode),
    },
    {
      labelKo: "탐색 프리셋",
      valueKo: tradingStyleCustomerLabel(form.tradingStyle),
      origin: "preset",
    },
    {
      labelKo: "전략군 수",
      valueKo: String(selectedIds.length),
    },
    {
      labelKo: "선택 전략군",
      valueKo:
        selectionMode === "automatic"
          ? "자동 조합"
          : formatCustomerSearchValues(selectedIds, "선택 없음"),
      origin: selectionMode === "automatic" ? "auto" : "editable",
    },
    {
      labelKo: "탐색 방향",
      valueKo: formatCustomerSearchValue(form.patternDirection),
    },
    {
      labelKo: "최대 허용 낙폭",
      valueKo: form.maxMdd.trim()
        ? `${Number(form.maxMdd).toFixed(1)}%`
        : "프리셋 기본",
      origin: form.mddPreset === "custom" ? "editable" : "preset",
    },
    {
      labelKo: "최소 거래 수",
      valueKo: form.minTradeCount.trim() || "프리셋 기본",
    },
    {
      labelKo: "최소 수익률",
      valueKo: form.minTotalReturn.trim()
        ? `${Number(form.minTotalReturn).toFixed(1)}%`
        : "프리셋 기본",
    },
    {
      labelKo: "수수료율",
      valueKo: formatStoredRateReview(form.feeRate),
    },
    {
      labelKo: "슬리피지율",
      valueKo: formatStoredRateReview(form.slippageRate),
    },
    {
      labelKo: "비용 검증",
      valueKo: form.stressEnabled ? "사용" : "미사용",
    },
    {
      labelKo: "레버리지",
      valueKo: leverageCustomerLabel(form),
    },
    {
      labelKo: "합격 목표",
      valueKo: String(resolveQualifiedTarget(form)),
    },
  ];
  const detailRows: AppliedSettingsPreviewRow[] = [
    {
      labelKo: "연구 시간",
      valueKo: formatRuntimeKo(resolveMaxRuntimeMs(form)),
    },
    {
      labelKo: "합격 기준",
      valueKo: qualificationCustomerLabel(form.qualificationProfile),
    },
    {
      labelKo: "파라미터 재확인",
      valueKo: form.jitterEnabled
        ? "파라미터 재확인: 사용"
        : "파라미터 재확인: 사용 안 함",
    },
    {
      labelKo: "패턴 설정",
      valueKo:
        form.patternConfigLevel === "automatic"
          ? "자동 적용"
          : [
              formatCustomerSearchValue(form.patternDirection),
              `재시험 ${formatCustomerSearchValue(form.patternRetestMode)}`,
              `강도 ${formatCustomerSearchValue(form.patternStrength)}`,
              `확인 ${formatCustomerSearchValue(form.patternConfirmationMode)}`,
            ].join(" · "),
      origin: form.patternConfigLevel === "automatic" ? "auto" : "editable",
    },
    {
      labelKo: "세대당 생성 수",
      valueKo: String(depth.stageBatchSize),
      origin: "auto",
    },
    {
      labelKo: "초기 평가 묶음",
      valueKo: String(candidateBudget),
      hintKo:
        "마감 시간 모드에서는 예산이 소진되면 추가 묶음으로 보충될 수 있습니다. 총 평가 수가 아닙니다.",
    },
    {
      labelKo: "장기 저장 결과",
      valueKo: "TOP 10",
    },
  ];
  if (form.candidateBudgetOverride.trim() !== "") {
    detailRows.splice(
      detailRows.findIndex((r) => r.labelKo === "초기 평가 묶음") + 1,
      0,
      {
        labelKo: "초기 평가 묶음(재정의)",
        valueKo: form.candidateBudgetOverride.trim(),
      },
    );
  }
  return { summary, rows, detailRows };
}

export function buildCreateBodyIfValid(
  form: StrategySearchOperatorFormState,
):
  | { ok: true; body: StrategySearchCreateJobBody }
  | { ok: false; errors: FormFieldError[] } {
  const errors = validateStrategySearchForm(form);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, body: operatorFormToCreateBody(form) };
}
