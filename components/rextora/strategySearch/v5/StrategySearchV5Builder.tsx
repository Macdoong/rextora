"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CryptoAssetIcon } from "@/components/rextora/dashboard/CryptoAssetIcon";
import { resolvePatternSelectionMode } from "@/src/lib/rextora/patternSelectionMode";
import { PatternCombinationEditor } from "./PatternCombinationEditor";
import type { ExchangeInstrument } from "@/src/lib/rextora/market/instrumentMetadata";
import {
  BEGINNER_PRESET_MAP,
  HISTORICAL_PERIOD_PRESETS,
  OPERATOR_SUPPORTED_SYMBOLS,
  TRADING_STYLE_MAP,
  createDefaultOperatorFormState,
  buildCatalogPatternBlocks,
  isPatternFamilyId,
  datesForPeriodPreset,
  depthFieldDefaults,
  generateDefaultSearchName,
  isSystemGeneratedSearchName,
  qualificationFieldDefaults,
  resolveQualifiedTarget,
  resolveSymbols,
  type BeginnerPresetId,
  type DurationPresetId,
  type HistoricalPeriodPresetId,
  type LeverageModeId,
  type QualificationProfileId,
  type SearchDepthProfileId,
  type StrategySearchOperatorFormState,
} from "../formDefaults";
import {
  validateStrategySearchForm,
  type FormFieldError,
} from "../formValidation";
import {
  Stage1MarketCanvas,
  Stage2ObjectiveDemoCanvas,
  Stage3CoverageTimelineCanvas,
  Stage4RiskCostLabCanvas,
} from "./StrategySearchV5Canvases";
import {
  EXECUTABLE_SYMBOL_SET,
  V5_BEGINNER_OBJECTIVES,
  V5_KNOWN_ASSET_META,
  V5_PATTERN_FAMILIES,
  V5_SAFE_FAMILIES,
  V5_TIMEFRAMES,
  detectMatchedBeginnerPreset,
  getPeriodSummaryV5,
  isV5ReducedMotion,
  resolveFormRuntimeLabelKo,
  resolveSearchSpaceSummaryV5,
  type V5BuilderStepId,
} from "./v5Constants";

function StrategyMiniSvg({ id }: { id: string }) {
  switch (id) {
    case "ema_core":
      return (
        <svg viewBox="0 0 112 40" width="100%" height="36" fill="none">
          <path d="M6 30 L26 24 L44 27 L66 14 L86 17 L106 8" stroke="#9da8b9" strokeWidth="1.3" />
          <path d="M6 32 C30 29, 58 20, 106 10" stroke="#1cd898" strokeWidth="2" />
          <path d="M6 35 C36 33, 68 27, 106 19" stroke="#78a9ff" strokeWidth="1.4" strokeDasharray="3 2" />
        </svg>
      );
    case "rsi_pullback":
      return (
        <svg viewBox="0 0 112 40" width="100%" height="36" fill="none">
          <line x1="4" y1="10" x2="108" y2="10" stroke="rgba(235,102,116,0.45)" strokeDasharray="3 2" />
          <line x1="4" y1="30" x2="108" y2="30" stroke="rgba(28,216,152,0.45)" strokeDasharray="3 2" />
          <path d="M6 19 L24 9 L44 23 L62 34 L82 16 L106 19" stroke="#1cd898" strokeWidth="1.8" />
          <circle cx="62" cy="34" r="3" fill="#1cd898" />
        </svg>
      );
    case "breakout":
      return (
        <svg viewBox="0 0 112 40" width="100%" height="36" fill="none">
          <rect x="8" y="15" width="54" height="15" fill="rgba(120,169,255,0.12)" stroke="rgba(120,169,255,0.45)" strokeDasharray="3 2" />
          <path d="M10 25 L24 19 L38 27 L56 18 L76 9 L104 6" stroke="#f3f5f9" strokeWidth="1.6" />
          <circle cx="62" cy="15" r="3" fill="#1cd898" />
        </svg>
      );
    case "risk_exits":
      return (
        <svg viewBox="0 0 112 40" width="100%" height="36" fill="none">
          <path d="M8 21 L32 13 L58 17 L84 9 L104 11" stroke="#f3f5f9" strokeWidth="1.6" />
          <line x1="32" y1="30" x2="88" y2="30" stroke="#eb6674" strokeWidth="1.4" strokeDasharray="3 2" />
          <line x1="46" y1="13" x2="46" y2="30" stroke="#e9b456" strokeWidth="1.5" />
        </svg>
      );
    case "full_safe":
      return (
        <svg viewBox="0 0 112 40" width="100%" height="36" fill="none">
          <path d="M8 30 L34 22 L58 24 L84 12 L106 8" stroke="#1cd898" strokeWidth="2" />
          <path d="M8 34 C36 31, 68 23, 106 16" stroke="#78a9ff" strokeWidth="1.3" />
        </svg>
      );
    case "order_block":
      return (
        <svg viewBox="0 0 112 40" width="100%" height="36" fill="none">
          <rect x="14" y="23" width="84" height="10" fill="rgba(167,146,248,0.18)" stroke="#a792f8" strokeWidth="1.2" />
          <rect x="18" y="24" width="8" height="8" fill="#eb6674" />
          <path d="M30 24 L48 9 L70 27 L96 10" stroke="#1cd898" strokeWidth="1.8" />
        </svg>
      );
    case "fvg":
      return (
        <svg viewBox="0 0 112 40" width="100%" height="36" fill="none">
          <rect x="26" y="11" width="66" height="11" fill="rgba(28,216,152,0.16)" stroke="rgba(28,216,152,0.5)" strokeDasharray="2 2" />
          <rect x="18" y="22" width="8" height="13" fill="#9da8b9" />
          <rect x="34" y="7" width="9" height="22" fill="#1cd898" />
          <rect x="51" y="5" width="8" height="6" fill="#9da8b9" />
        </svg>
      );
    case "trendline":
      return (
        <svg viewBox="0 0 112 40" width="100%" height="36" fill="none">
          <line x1="10" y1="35" x2="104" y2="9" stroke="#78a9ff" strokeWidth="1.6" />
          <path d="M12 32 L26 21 L40 27 L56 15 L72 18 L94 7" stroke="#f3f5f9" strokeWidth="1.4" />
        </svg>
      );
    case "support_resistance":
      return (
        <svg viewBox="0 0 112 40" width="100%" height="36" fill="none">
          <line x1="8" y1="9" x2="104" y2="9" stroke="#eb6674" strokeWidth="1.4" strokeDasharray="4 2" />
          <line x1="8" y1="31" x2="104" y2="31" stroke="#1cd898" strokeWidth="1.4" />
          <path d="M14 25 L30 11 L48 30 L68 12 L86 30 L102 17" stroke="#d4dae4" strokeWidth="1.4" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 112 40" width="100%" height="36" fill="none">
          <rect x="10" y="5" width="92" height="8" fill="rgba(235,102,116,0.16)" stroke="rgba(235,102,116,0.45)" />
          <rect x="10" y="27" width="92" height="8" fill="rgba(28,216,152,0.16)" stroke="rgba(28,216,152,0.45)" />
          <path d="M18 29 L42 10 L68 29 L92 11" stroke="#f3f5f9" strokeWidth="1.5" />
        </svg>
      );
  }
}

// Local execution allowlist is useful before the exchange catalogue responds.
// It is not a live exchange listing or a historical-data availability claim.
function supportedInstrumentChoices(query: string): ExchangeInstrument[] {
  const q = query.toLowerCase();
  return OPERATOR_SUPPORTED_SYMBOLS.filter((symbol) =>
    !q || symbol.toLowerCase().includes(q) || (V5_KNOWN_ASSET_META[symbol]?.ko ?? "").toLowerCase().includes(q),
  ).map((symbol) => ({
    symbol, baseAsset: symbol.replace(/USDT$/, ""), quoteAsset: "USDT",
    marketType: "USDT_M_PERPETUAL", marketLabel: "USDT 무기한 선물",
    status: "TRADING", available: true, pricePrecision: 2, tickSize: null,
    displayName: V5_KNOWN_ASSET_META[symbol]?.ko ?? symbol,
  }));
}

export interface StrategySearchV5BuilderProps {
  form: StrategySearchOperatorFormState;
  experienceMode: "guided" | "expert";
  step: V5BuilderStepId;
  canRunResearch: boolean;
  submitting: boolean;
  serverErrors: FormFieldError[];
  modifiedFields: Set<string>;
  onExperienceModeChange: (mode: "guided" | "expert") => void;
  onStepChange: (step: V5BuilderStepId) => void;
  onChange: (next: StrategySearchOperatorFormState, modifiedKey?: string) => void;
  onSubmit: () => void;
  onOpenConfigs: () => void;
  onOpenHelp: (topicKey: string) => void;
  onToast: (msg: string) => void;
}

export function StrategySearchV5Builder(props: StrategySearchV5BuilderProps) {
  const {
    form,
    experienceMode,
    step,
    canRunResearch,
    submitting,
    onExperienceModeChange,
    onStepChange,
    onChange,
    onSubmit,
    onOpenConfigs,
    onOpenHelp,
    onToast,
  } = props;

  const isGuided = experienceMode === "guided";
  const [multiMarket, setMultiMarket] = useState<boolean>(
    () => typeof form.symbols === "string" && form.symbols.trim().length > 0,
  );
  const [instQuery, setInstQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const composingRef = useRef(false);

  const [catalogList, setCatalogList] = useState<ExchangeInstrument[]>(() => supportedInstrumentChoices(""));
  const [catalogTotal, setCatalogTotal] = useState<number | null>(null);
  const [catalogSourceNote, setCatalogSourceNote] = useState<string>("기본 지원 목록 · 거래소 카탈로그 확인 중");
  const [s2ReplayNonce, setS2ReplayNonce] = useState(0);
  const [s2Caption, setS2Caption] = useState<string>("");
  const [s2Pct, setS2Pct] = useState<number>(0);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [sweepProgress, setSweepProgress] = useState<number>(0);

  // Sync Korean-IME safe search query
  useEffect(() => {
    const t = window.setTimeout(() => {
      if (!composingRef.current) setDebouncedQuery(instQuery.trim());
    }, 180);
    return () => window.clearTimeout(t);
  }, [instQuery]);

  // Fetch actual exchange catalog via /api/rextora/market/catalog
  useEffect(() => {
    let cancelled = false;
    let timedOut = false;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 8_000);
    const buildExecutableFallback = supportedInstrumentChoices;

    const run = async () => {
      try {
        const qParam = encodeURIComponent(debouncedQuery);
        const res = await fetch(
          `/api/rextora/market/catalog?q=${qParam}&limit=100`,
          { cache: "no-store", signal: controller.signal },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        const items = Array.isArray(json?.data?.instruments)
          ? (json.data.instruments as ExchangeInstrument[])
          : [];
        const total =
          typeof json?.data?.totalAvailable === "number"
            ? json.data.totalAvailable
            : items.length;
        if (!cancelled) {
          // Ensure all 10 executable strategy-search symbols always appear cleanly at the top
          // (Binance alphabetical top-100 slice omits ETH/SOL/XRP/etc. when query is empty),
          // while preserving every matching live catalog symbol right below them.
          const bySym = new Map<string, ExchangeInstrument>();
          for (const execInst of buildExecutableFallback(debouncedQuery)) {
            bySym.set(execInst.symbol, execInst);
          }
          for (const item of items) {
            bySym.set(item.symbol, item);
          }
          const merged = Array.from(bySym.values()).sort((a, b) => {
            const aExec = EXECUTABLE_SYMBOL_SET.has(a.symbol) ? 0 : 1;
            const bExec = EXECUTABLE_SYMBOL_SET.has(b.symbol) ? 0 : 1;
            if (aExec !== bExec) return aExec - bExec;
            if (aExec === 0 && bExec === 0) {
              return (
                OPERATOR_SUPPORTED_SYMBOLS.indexOf(a.symbol as (typeof OPERATOR_SUPPORTED_SYMBOLS)[number]) -
                OPERATOR_SUPPORTED_SYMBOLS.indexOf(b.symbol as (typeof OPERATOR_SUPPORTED_SYMBOLS)[number])
              );
            }
            return a.symbol.localeCompare(b.symbol);
          });
          setCatalogList(merged);
          setCatalogTotal(total);
          setCatalogSourceNote(`거래소 선물 카탈로그 (${total.toLocaleString("ko-KR")}종 조회됨)`);
        }
      } catch (err) {
        if (cancelled || (!timedOut && err instanceof DOMException && err.name === "AbortError")) return;
        const fallback = buildExecutableFallback(debouncedQuery);
        setCatalogList(fallback);
        setCatalogTotal(fallback.length);
        setCatalogSourceNote("실시간 거래소 목록 조회 불가 · 기본 지원 10종 표시");
      } finally {
        window.clearTimeout(timeout);
      }
    };
    void run();
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [debouncedQuery]);

  // Step 5 Sequential Verification Sweep Animation
  useEffect(() => {
    if (step !== "review") {
      const resetTimer = window.setTimeout(() => setSweepProgress(0), 0);
      return () => window.clearTimeout(resetTimer);
    }
    if (isV5ReducedMotion()) {
      const instantTimer = window.setTimeout(() => setSweepProgress(4), 0);
      return () => window.clearTimeout(instantTimer);
    }
    const timers = [
      window.setTimeout(() => setSweepProgress(0), 0),
      ...[1, 2, 3, 4].map((stageCount, idx) =>
        window.setTimeout(() => setSweepProgress(stageCount), 140 + idx * 180),
      ),
    ];
    return () => timers.forEach((id) => window.clearTimeout(id));
  }, [step]);

  const selectedSymbols = useMemo(() => resolveSymbols(form), [form]);
  const primarySymbol = selectedSymbols[0] || form.symbol || "BTCUSDT";
  const matchedPreset = useMemo(() => detectMatchedBeginnerPreset(form), [form]);
  const periodInfo = useMemo(() => getPeriodSummaryV5(form), [form]);
  const spaceSummary = useMemo(() => resolveSearchSpaceSummaryV5(form), [form]);

  const validationErrors = useMemo(
    () => validateStrategySearchForm(form),
    [form],
  );
  const allErrors = useMemo(
    () => [...validationErrors, ...props.serverErrors.filter((se) => !validationErrors.some((ve) => ve.field === se.field))],
    [validationErrors, props.serverErrors],
  );

  const stepHasError = (id: V5BuilderStepId): boolean => {
    if (allErrors.length === 0) return false;
    for (const e of allErrors) {
      if (id === "market" && (e.field === "symbol" || e.field === "symbols" || e.field === "timeframe")) return true;
      if (id === "strategy" && (e.field === "dataRef" || e.field === "selectedSpaceIds" || e.field === "heldOutValidationWindow")) return true;
      if (id === "validation" && (e.field === "maxMdd" || e.field === "minTradeCount" || e.field === "baseCostConfig" || e.field === "leverage")) return true;
    }
    return false;
  };

  const applySymbolPick = (sym: string) => {
    if (!EXECUTABLE_SYMBOL_SET.has(sym)) {
      onToast(`${sym}은(는) 거래소 카탈로그 참고 종목이며 현재 전략 탐색 실행은 주요 10종을 지원합니다.`);
      return;
    }
    let nextSymbolsList: string[];
    if (multiMarket) {
      if (selectedSymbols.includes(sym)) {
        nextSymbolsList =
          selectedSymbols.length > 1
            ? selectedSymbols.filter((s) => s !== sym)
            : selectedSymbols;
      } else {
        nextSymbolsList = [...selectedSymbols, sym];
      }
    } else {
      nextSymbolsList = [sym];
    }
    const nextPrimary = nextSymbolsList[0] ?? sym;
    const autoTitle = isSystemGeneratedSearchName(
      form.searchName,
      form.symbol,
      form.timeframe,
    )
      ? generateDefaultSearchName(nextPrimary, form.timeframe)
      : form.searchName;
    onChange(
      {
        ...form,
        symbol: nextPrimary,
        symbols: multiMarket ? nextSymbolsList.join(", ") : undefined,
        marketMode: "manual",
        searchName: autoTitle,
      },
      "symbol",
    );
  };

  const handleMultiMarketToggle = (checked: boolean) => {
    setMultiMarket(checked);
    if (checked) {
      onChange(
        {
          ...form,
          symbols: (selectedSymbols.length ? selectedSymbols : [primarySymbol]).join(", "),
          marketMode: "manual",
        },
        "symbol",
      );
    } else {
      onChange(
        {
          ...form,
          symbol: primarySymbol,
          symbols: undefined,
        },
        "symbol",
      );
    }
  };

  const handleTimeframeSelect = (tfId: string) => {
    const autoTitle = isSystemGeneratedSearchName(
      form.searchName,
      form.symbol,
      form.timeframe,
    )
      ? generateDefaultSearchName(primarySymbol, tfId)
      : form.searchName;
    onChange(
      { ...form, timeframe: tfId, searchName: autoTitle },
      "timeframe",
    );
  };

  const handleApplyBeginnerObjective = (presetId: BeginnerPresetId) => {
    const presetMeta = V5_BEGINNER_OBJECTIVES[presetId];
    const ts = BEGINNER_PRESET_MAP[presetId].tradingStyle;
    const mapped = TRADING_STYLE_MAP[ts];
    const qual = qualificationFieldDefaults(mapped.qualification);
    const depth = depthFieldDefaults(mapped.depth);
    const dates = datesForPeriodPreset(presetMeta.periodPreset);
    const autoTitle = isSystemGeneratedSearchName(
      form.searchName,
      form.symbol,
      form.timeframe,
    )
      ? generateDefaultSearchName(primarySymbol, presetMeta.timeframe)
      : form.searchName;

    onChange(
      {
        ...form,
        tradingStyle: ts,
        qualificationProfile: mapped.qualification,
        depthProfile: mapped.depth,
        timeframe: presetMeta.timeframe,
        periodPreset: presetMeta.periodPreset,
        availableFromDate: dates.from,
        availableToDate: dates.to,
        ...qual,
        ...depth,
        durationPreset: presetMeta.durationPreset,
        maxRuntimeMinutesOverride: presetMeta.durationPreset,
        mddPreset:
          presetMeta.maxMdd === 15
            ? "15"
            : presetMeta.maxMdd === 25
              ? "25"
              : "custom",
        autoStrategyCombo: true,
        patternConfigLevel: "automatic",
        searchName: autoTitle,
      },
      "approach",
    );
    setS2ReplayNonce((n) => n + 1);
    onToast(`탐색 목표 적용됨: ${presetMeta.title}`);
  };

  const handlePeriodPreset = (preset: HistoricalPeriodPresetId) => {
    if (preset === "custom") {
      onChange({ ...form, periodPreset: "custom" }, "period");
      return;
    }
    const dates = datesForPeriodPreset(preset);
    onChange(
      {
        ...form,
        periodPreset: preset,
        availableFromDate: dates.from,
        availableToDate: dates.to,
      },
      "period",
    );
  };

  const handleRuntimeBudgetSelect = (durId: DurationPresetId) => {
    onChange(
      {
        ...form,
        durationPreset: durId,
        maxRuntimeMinutesOverride: durId === "custom" ? form.maxRuntimeMinutesOverride : durId,
      },
      "budget",
    );
  };

  const handleToggleSpace = (spaceId: string) => {
    const exists = form.selectedSpaceIds.includes(spaceId);
    const nextIds = exists
      ? form.selectedSpaceIds.filter((s) => s !== spaceId)
      : [...form.selectedSpaceIds, spaceId];
    const patterns = nextIds.filter(isPatternFamilyId);
    if (!exists && isPatternFamilyId(spaceId) && patterns.length > 4) return;
    const template = patterns.length > 1 && form.patternCombinationTemplate === "single"
      ? "confluence" : patterns.length <= 1 ? "single" : form.patternCombinationTemplate;
    onChange(
      {
        ...form,
        autoStrategyCombo: false,
        patternConfigLevel: "basic",
        selectedSpaceIds: nextIds,
        ...(isPatternFamilyId(spaceId) ? {
          patternCombinationTemplate: template,
          patternCombinationFamilies: patterns,
          patternCombinationBlocks: buildCatalogPatternBlocks(patterns, template, form.patternCombinationBlocks),
        } : {}),
      },
      "spaces",
    );
  };

  const isAutoCombo =
    resolvePatternSelectionMode({
      patternConfigLevel: form.patternConfigLevel,
      autoStrategyCombo: form.autoStrategyCombo,
    }) === "automatic";

  const tfSpec =
    V5_TIMEFRAMES.find((t) => t.id === form.timeframe) ?? V5_TIMEFRAMES[3];
  const tfIndex = Math.max(
    0,
    V5_TIMEFRAMES.findIndex((t) => t.id === form.timeframe),
  );
  const objKey: BeginnerPresetId =
    matchedPreset === "custom" ? "balanced" : matchedPreset;
  const activeObjMeta = V5_BEGINNER_OBJECTIVES[objKey];

  const feePct = (Number(form.feeRate) || 0) * 100;
  const slipPct = (Number(form.slippageRate) || 0) * 100;
  const sideCostPct = feePct + slipPct;
  const roundTripPct = sideCostPct * 2;
  const stressCostPct = roundTripPct * (Number(form.stressFeeMultiplier) || 1.5);
  const maxAxis = Math.max(0.28, stressCostPct * 1.25);
  const maxMddNum = Math.max(5, Math.min(80, Number(form.maxMdd) || 25));

  const stepDefs: Array<[V5BuilderStepId, string, string]> = isGuided
    ? [
        [
          "market",
          "대상 시장",
          `${multiMarket ? `${selectedSymbols.length}개 시장` : primarySymbol} · ${form.timeframe}`,
        ],
        [
          "approach",
          "탐색 목표",
          matchedPreset === "custom"
            ? "사용자 맞춤"
            : V5_BEGINNER_OBJECTIVES[matchedPreset].shortTag,
        ],
        [
          "strategy",
          "기간 · 예산",
          `${periodInfo.label} · ${resolveFormRuntimeLabelKo(form)}`,
        ],
        [
          "validation",
          "위험 · 비용",
          `MDD ≤ ${form.maxMdd || 25}% · ${form.stressEnabled ? "1.5x 비용" : "기본 비용"}`,
        ],
        [
          "review",
          "최종 확인",
          allErrors.length === 0 ? "실행 가능" : "확인 필요",
        ],
      ]
    : [
        [
          "market",
          "분석 대상",
          `${multiMarket ? selectedSymbols.join("+") : primarySymbol} · ${form.timeframe}`,
        ],
        [
          "approach",
          "탐색 방식",
          `${isAutoCombo ? "자동 적응형" : "직접 범위"} · ${resolveFormRuntimeLabelKo(form)}`,
        ],
        [
          "strategy",
          "전략군·범위",
          `${isAutoCombo ? "자동 조합" : `${form.selectedSpaceIds.length}개 계열`}`,
        ],
        [
          "validation",
          "검증·비용",
          `MDD ≤ ${form.maxMdd || 25}% · 편도 ${feePct.toFixed(2)}%`,
        ],
        [
          "review",
          "최종 확인",
          allErrors.length === 0 ? "준비 완료" : "오류 있음",
        ],
      ];

  const activeIdx = stepDefs.findIndex(([id]) => id === step);

  const renderTimelineControls = () => (
    <>
      <div className="field">
        <div className="field-label">
          <span>과거 데이터 기간 프리셋 및 인터랙티브 타임라인</span>
        </div>
        <div className="choice-row">
          {(
            [
              ["short", "30일"],
              ["standard", "60일"],
              ["long", "120일"],
              ["extended", "365일 (장기)"],
              ["custom", "직접 지정"],
            ] as const
          ).map(([id, lbl]) => (
            <button
              key={id}
              type="button"
              className={`choice-pill ${form.periodPreset === id ? "is-selected" : ""}`}
              onClick={() => handlePeriodPreset(id)}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      <div className="field">
        <Stage3CoverageTimelineCanvas
          fromDate={form.availableFromDate}
          toDate={form.availableToDate}
          onRangeChange={(from, to) =>
            onChange(
              {
                ...form,
                periodPreset: "custom",
                availableFromDate: from,
                availableToDate: to,
              },
              "period",
            )
          }
        />
      </div>

      {form.periodPreset === "custom" ? (
        <div className="form-split">
          <div className="field">
            <div className="field-label">
              <span>시작일</span>
            </div>
            <input
              type="date"
              className="input tnum"
              value={form.availableFromDate}
              onChange={(e) =>
                onChange({ ...form, availableFromDate: e.target.value }, "period")
              }
            />
          </div>
          <div className="field">
            <div className="field-label">
              <span>종료일</span>
            </div>
            <input
              type="date"
              className="input tnum"
              value={form.availableToDate}
              onChange={(e) =>
                onChange({ ...form, availableToDate: e.target.value }, "period")
              }
            />
          </div>
        </div>
      ) : null}
    </>
  );

  const renderFooter = (
    prev: V5BuilderStepId | null,
    next: V5BuilderStepId | null,
    isFinal = false,
  ) => (
    <div className="plane-foot">
      <div className="tnum" style={{ fontSize: 13, color: "var(--ss-muted)" }}>
        {isGuided ? (
          <>
            현재 목표:{" "}
            <strong style={{ color: "var(--ss-ink-2)" }}>
              {matchedPreset === "custom"
                ? "사용자 맞춤 설정"
                : V5_BEGINNER_OBJECTIVES[matchedPreset].title}
            </strong>
          </>
        ) : (
          spaceSummary.formulaText
        )}
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {prev ? (
          <button
            type="button"
            className="btn btn-neutral btn-sm"
            onClick={() => onStepChange(prev)}
          >
            ← 이전 단계
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn-neutral btn-sm"
          onClick={onOpenConfigs}
        >
          설정 저장 · 불러오기
        </button>
        {isFinal ? (
          <button
            type="button"
            className="btn btn-primary"
            data-testid="ss-create-submit"
            disabled={!canRunResearch || allErrors.length > 0 || submitting}
            onClick={onSubmit}
          >
            {submitting ? "탐색 시작 중…" : "탐색 시작"}
          </button>
        ) : next ? (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            data-testid="ss-guided-next"
            onClick={() => onStepChange(next)}
          >
            다음 단계 →
          </button>
        ) : null}
      </div>
    </div>
  );

  const renderRobustnessOptions = () => (
    <div className="robustness-options">
      <div className="robustness-heading">
        <strong>표본 외 검증 설정</strong>
        <span>선택 · 실제 예약 시에만 실행</span>
      </div>
      <label className="field"><span className="field-label">CSCV 분할 수</span>
        <select className="input" value={form.cscvPartitionCount ?? "off"}
          onChange={(e) => onChange({ ...form, cscvPartitionCount: e.target.value as typeof form.cscvPartitionCount }, "validation")}>
          <option value="off">사용 안 함</option>
          <option value="4">4개 구간</option><option value="6">6개 구간</option><option value="8">8개 구간</option>
        </select>
      </label>
      <label className="robustness-check">
        <input type="checkbox" checked={form.walkForwardEnabled}
          onChange={(e) => onChange({ ...form, walkForwardEnabled: e.target.checked }, "validation")} />
        <span><strong>워크포워드 검증</strong><small>두 테스트 구간을 순서대로 평가하고 학습 구간을 확장합니다.</small></span>
      </label>
      {!form.walkForwardEnabled ? (
        <label className="robustness-check">
          <input type="checkbox" checked={form.heldOutValidationEnabled}
            onChange={(e) => onChange({ ...form, heldOutValidationEnabled: e.target.checked }, "validation")} />
          <span><strong>독립 Holdout 예약</strong><small>탐색에 사용하지 않은 기간을 지정합니다.</small></span>
        </label>
      ) : null}
      {form.walkForwardEnabled || form.heldOutValidationEnabled ? (
        <>
          <div className="robustness-dates">
            {([
              ["heldOutFromDate", "첫 검증 시작"], ["heldOutToDate", "첫 검증 종료"],
              ...(form.walkForwardEnabled ? [
                ["heldOutSecondFromDate", "두 번째 검증 시작"], ["heldOutSecondToDate", "두 번째 검증 종료"],
              ] as const : []),
            ] as const).map(([key, label]) => (
              <label key={key} className="field"><span className="field-label">{label}</span>
                <input className="input tnum" type="date" value={form[key]}
                  onChange={(e) => onChange({ ...form, [key]: e.target.value }, "validation")} />
              </label>
            ))}
          </div>
          {form.walkForwardEnabled ? (
            <label className="field"><span className="field-label">순위 호환 기준</span>
              <select className="input" value={form.walkForwardRankingGroup}
                onChange={(e) => onChange({ ...form, walkForwardRankingGroup: e.target.value as typeof form.walkForwardRankingGroup }, "validation")}>
                <option value="safe_execution_price_v1">SAFE 실행 가격</option>
                <option value="event_sequence_execution_price_v1">이벤트 순서 실행 가격</option>
              </select>
            </label>
          ) : null}
          <small>탐색 종료 이후의 겹치지 않는 과거 날짜를 순서대로 입력하세요. 검증 결과는 추천을 보장하지 않습니다.</small>
        </>
      ) : null}
    </div>
  );

  return (
    <section id="strategy-search-create" data-experience={experienceMode} style={{ display: "flex", flexDirection: "column", gap: 0 }} aria-label="전략 탐색 구성">
      {/* 5-Stage Horizontal Progress Rail */}
      <nav className="step-rail" aria-label="탐색 구성 5단계">
        {stepDefs.map(([id, title, val], idx) => {
          const hasErr = stepHasError(id);
          const cls = hasErr
            ? "is-error"
            : id === step
              ? "is-active"
              : idx < activeIdx
                ? "is-done"
                : "";
          return (
            <button
              key={id}
              type="button"
              className={`step-node ${cls}`}
              data-step={id}
              onClick={() => onStepChange(id)}
            >
              <div className="step-node-head">
                <span className="step-num tnum">0{idx + 1}</span>
                <span>{title}</span>
              </div>
              <span className="step-sval tnum">{val}</span>
            </button>
          );
        })}
      </nav>

      {/* Split Editorial Studio: Left Forms + Right Persistent Interactive Lab */}
      <div className="config-split" data-active-step={step}>
        <div key={`${experienceMode}-${step}`} className="config-left is-entering">
          {step === "market" ? (
            <>
              <div className="section-head">
                <div>
                  <h2>
                    {isGuided
                      ? "1. 어떤 시장을 탐색할까요?"
                      : "1. 분석 대상 시장 및 캔들 시간 단위"}
                  </h2>
                  <p>
                    {isGuided
                      ? "거래소 카탈로그에서 종목과 캔들 단위를 고르면 우측 프리뷰가 재구성됩니다."
                      : "실시간 거래소 카탈로그 심볼과 5종 캔들 시간 단위를 설정합니다."}
                  </p>
                </div>
                <span className="tnum" style={{ fontSize: 12.5, color: "var(--ss-muted)" }}>
                  {catalogSourceNote}
                </span>
              </div>

              <div className="inst-toolbar">
                <div className="inst-search-wrap">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="11" cy="11" r="7" />
                    <path d="m20 20-3.5-3.5" />
                  </svg>
                  <input
                    type="search"
                    className="inst-search-input"
                    data-testid="ss-v5-symbol-search"
                    value={instQuery}
                    placeholder="거래소 카탈로그 검색 (예: BTC, SOL, 이더리움)…"
                    onCompositionStart={() => {
                      composingRef.current = true;
                    }}
                    onCompositionEnd={(e) => {
                      composingRef.current = false;
                      const v = (e.target as HTMLInputElement).value;
                      setInstQuery(v);
                      setDebouncedQuery(v.trim());
                    }}
                    onChange={(e) => setInstQuery(e.target.value)}
                  />
                </div>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 14, color: "var(--ss-ink-2)", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={multiMarket}
                    onChange={(e) => handleMultiMarketToggle(e.target.checked)}
                  />
                  <span>여러 시장 함께 조사</span>
                </label>
              </div>

              {multiMarket ? (
                <div className="multi-chip-tray" aria-label="선택된 여러 시장">
                  {selectedSymbols.map((sym) => (
                    <span key={sym} className="sym-chip tnum">
                      <CryptoAssetIcon symbol={sym} size={14} />
                      <span>{sym}</span>
                      <button
                        type="button"
                        aria-label={`${sym} 제거`}
                        onClick={() => applySymbolPick(sym)}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}

              <div className="inst-grid" role="listbox" aria-label="탐색 대상 거래 종목">
                {catalogList.length === 0 ? (
                  <div style={{ padding: 16, color: "var(--ss-muted)", fontSize: 13.5, gridColumn: "1 / -1" }}>
                    일치하는 종목이 없습니다.
                  </div>
                ) : (
                  catalogList.map((inst) => {
                    const executable = EXECUTABLE_SYMBOL_SET.has(inst.symbol);
                    const isSel = selectedSymbols.includes(inst.symbol);
                    const meta = V5_KNOWN_ASSET_META[inst.symbol];
                    const subLabel = executable
                      ? `${meta?.ko ?? inst.displayName} · ${inst.marketLabel}`
                      : `${inst.displayName} · 카탈로그 참고 (실행 미지원)`;
                    return (
                      <button
                        key={inst.symbol}
                        type="button"
                        className={`inst-row ${isSel ? "is-selected" : ""} ${!executable ? "is-catalog-only" : ""}`}
                        data-sym={inst.symbol}
                        aria-pressed={isSel}
                        onClick={() => applySymbolPick(inst.symbol)}
                      >
                        <span className="inst-left">
                          <CryptoAssetIcon
                            symbol={inst.symbol}
                            baseAsset={inst.baseAsset}
                            quoteAsset={inst.quoteAsset}
                            marketType={inst.marketType}
                            size={25}
                          />
                          <span className="inst-name">
                            <strong>{inst.symbol}</strong>
                            <span>{subLabel}</span>
                          </span>
                        </span>
                        <span className="inst-check" aria-hidden="true">
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6">
                            <path d="M20 6 9 17l-5-5" />
                          </svg>
                        </span>
                      </button>
                    );
                  })
                )}
              </div>

              <div className="form-split">
                <div className="field">
                  <div className="field-label">
                    <span>캔들 시간 단위 (5종 지원)</span>
                  </div>
                  <div className="tf-strip" role="group" aria-label="캔들 시간 단위">
                    <div
                      className="tf-glide"
                      style={{ transform: `translateX(${tfIndex * 100}%)` }}
                    />
                    {V5_TIMEFRAMES.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        className={`tf-btn ${form.timeframe === t.id ? "is-active" : ""}`}
                        data-tf={t.id}
                        onClick={() => handleTimeframeSelect(t.id)}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="field">
                  <div className="field-label">
                    <span>탐색 작업 이름 (선택)</span>
                  </div>
                  <input
                    type="text"
                    className="input"
                    value={form.searchName}
                    onChange={(e) =>
                      onChange({ ...form, searchName: e.target.value }, "searchName")
                    }
                    placeholder="비워두면 종목·시간 단위로 자동 생성"
                  />
                </div>
              </div>

              {!isGuided ? renderTimelineControls() : null}
              {renderFooter(null, "approach")}
            </>
          ) : step === "approach" ? (
            isGuided ? (
              <>
                <div className="section-head">
                  <div>
                    <h2>2. 어떤 매매 기회를 찾아볼까요?</h2>
                    <p>목표를 선택하면 우측에서 해당 탐색 방식의 캔들 구조 시연이 재생됩니다.</p>
                  </div>
                  <button
                    type="button"
                    className="inline-link"
                    onClick={() => onExperienceModeChange("expert")}
                  >
                    세부 전략군 직접 고르기 →
                  </button>
                </div>

                {matchedPreset === "custom" ? (
                  <div className="notice-strip">
                    <div>
                      <strong>사용자 맞춤 설정 유지 중</strong>
                      <span>
                        현재 설정({form.timeframe}, {resolveFormRuntimeLabelKo(form)}, MDD ≤ {form.maxMdd || 25}%)은 기본 3종 목표와 다릅니다.
                      </span>
                    </div>
                  </div>
                ) : null}

                <div className="obj-ledger" role="radiogroup" aria-label="탐색 목표 선택">
                  {Object.values(V5_BEGINNER_OBJECTIVES).map((p) => {
                    const active = matchedPreset === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={`obj-row ${active ? "is-active" : ""}`}
                        data-objective={p.id}
                        aria-pressed={active}
                        onClick={() => handleApplyBeginnerObjective(p.id)}
                      >
                        <span className="obj-radio" aria-hidden="true" />
                        <div>
                          <div className="obj-row-title">{p.title}</div>
                          <p className="obj-row-desc">{p.summary}</p>
                          <div className="obj-row-legacy">{p.badge}</div>
                        </div>
                        <div className="obj-row-kpis tnum">
                          <strong>
                            {p.timeframe} · MDD ≤ {p.maxMdd}%
                          </strong>
                          <span>최대 {p.budgetHours}시간 예산</span>
                        </div>
                      </button>
                    );
                  })}
                </div>
                {renderFooter("market", "strategy")}
              </>
            ) : (
              <>
                <div className="section-head">
                  <div>
                    <h2>2. 탐색 방식 및 실행 예산</h2>
                    <p>자동 적응형 탐색과 직접 전략군 선택 중 선택합니다.</p>
                  </div>
                </div>
                <div className="obj-ledger">
                  <button
                    type="button"
                    className={`obj-row ${isAutoCombo ? "is-active" : ""}`}
                    onClick={() =>
                      onChange(
                        { ...form, autoStrategyCombo: true, patternConfigLevel: "automatic",
                          patternCombinationFamilies: [], patternCombinationBlocks: [] },
                        "spaces",
                      )
                    }
                  >
                    <span className="obj-radio" />
                    <div>
                      <div className="obj-row-title">자동 탐색 (적응형 엔진)</div>
                      <p className="obj-row-desc">
                        시간 예산과 깊이 프로필 내에서 전략군과 파라미터를 적응형으로 탐색합니다.
                      </p>
                    </div>
                    <div className="obj-row-kpis">
                      <strong>총 모수 미고정</strong>
                      <span>적응형</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    className={`obj-row ${!isAutoCombo ? "is-active" : ""}`}
                    onClick={() =>
                      onChange(
                        { ...form, autoStrategyCombo: false, patternConfigLevel: "basic" },
                        "spaces",
                      )
                    }
                  >
                    <span className="obj-radio" />
                    <div>
                      <div className="obj-row-title">전략군 · 패턴 직접 선택</div>
                      <p className="obj-row-desc">
                        원하는 SAFE/PATTERN 전략군과 탐색 깊이·예산을 직접 지정합니다.
                      </p>
                    </div>
                    <div className="obj-row-kpis">
                      <strong>직접 조합</strong>
                      <span>{form.selectedSpaceIds.length}개 선택됨</span>
                    </div>
                  </button>
                </div>

                <div className="form-split">
                  <div className="field">
                    <div className="field-label">
                      <span>최대 탐색 시간 예산</span>
                    </div>
                    <div className="choice-row">
                      {(
                        [
                          ["60", "1시간"],
                          ["180", "3시간"],
                          ["360", "6시간"],
                          ["720", "12시간"],
                          ["1440", "24시간"],
                        ] as const
                      ).map(([durId, lbl]) => (
                        <button
                          key={durId}
                          type="button"
                          className={`choice-pill tnum ${form.durationPreset === durId ? "is-selected" : ""}`}
                          onClick={() => handleRuntimeBudgetSelect(durId)}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="field">
                    <div className="field-label">
                      <span>탐색 깊이 프로필</span>
                    </div>
                    <div className="choice-row">
                      {(
                        [
                          ["fast", "빠른 탐색"],
                          ["standard", "표준 탐색"],
                          ["deep", "심층 탐색"],
                        ] as [SearchDepthProfileId, string][]
                      ).map(([dId, lbl]) => (
                        <button
                          key={dId}
                          type="button"
                          className={`choice-pill ${form.depthProfile === dId ? "is-selected" : ""}`}
                          onClick={() =>
                            onChange(
                              {
                                ...form,
                                depthProfile: dId,
                                ...depthFieldDefaults(dId),
                                maxRuntimeMinutesOverride: form.maxRuntimeMinutesOverride,
                              },
                              "budget",
                            )
                          }
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
                {renderFooter("market", "strategy")}
              </>
            )
          ) : step === "strategy" ? (
            isGuided ? (
              <>
                <div className="section-head">
                  <div>
                    <h2>3. 과거 데이터를 얼마나 살펴볼까요?</h2>
                    <p>과거 데이터 기간 타임라인과 실행 시간 예산을 설정합니다.</p>
                  </div>
                </div>
                {renderTimelineControls()}
                <div className="field">
                  <div className="field-label">
                    <span>최대 실행 시간 예산</span>
                  </div>
                  <div className="choice-row">
                    {(
                      [
                        ["60", "1시간"],
                        ["180", "3시간"],
                        ["360", "6시간"],
                        ["720", "12시간"],
                        ["1440", "24시간"],
                      ] as const
                    ).map(([durId, lbl]) => (
                      <button
                        key={durId}
                        type="button"
                        className={`choice-pill tnum ${form.durationPreset === durId ? "is-selected" : ""}`}
                        onClick={() => handleRuntimeBudgetSelect(durId)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
                {renderFooter("approach", "validation")}
              </>
            ) : (
              <>
                <div className="section-head">
                  <div>
                    <h2>
                      3. 전략군 · 가격 패턴 선택{" "}
                      <button
                        type="button"
                        className="info-btn"
                        aria-label="전략군 파라미터 도움말"
                        onClick={() => onOpenHelp("params")}
                      >
                        ?
                      </button>
                    </h2>
                    <p>SAFE 지표 계열과 PATTERN 가격 패턴 계열을 선택합니다.</p>
                  </div>
                  <div style={{ display: "flex", gap: 6 }}>
                    <button
                      type="button"
                      className="top-btn"
                      onClick={() =>
                        onChange(
                          {
                            ...form,
                            autoStrategyCombo: false,
                            patternConfigLevel: "basic",
                            selectedSpaceIds: [
                              ...V5_SAFE_FAMILIES.map((s) => s.id),
                              ...V5_PATTERN_FAMILIES.map((p) => p.id),
                            ],
                            patternCombinationFamilies: [],
                            patternCombinationBlocks: [],
                          },
                          "spaces",
                        )
                      }
                    >
                      전체 선택
                    </button>
                    <button
                      type="button"
                      className="top-btn"
                      onClick={() =>
                        onChange(
                          {
                            ...form,
                            autoStrategyCombo: false,
                            patternConfigLevel: "basic",
                            selectedSpaceIds: [],
                            patternCombinationFamilies: [],
                            patternCombinationBlocks: [],
                          },
                          "spaces",
                        )
                      }
                    >
                      전체 해제
                    </button>
                  </div>
                </div>

                <div className="field">
                  <div className="field-label">
                    <span>기술 지표 전략군 (SAFE)</span>
                  </div>
                  <div className="strategy-grid">
                    {V5_SAFE_FAMILIES.map((s) => {
                      const sel = form.selectedSpaceIds.includes(s.id);
                      return (
                        <div key={s.id} className={`strategy-btn ${sel ? "is-selected" : ""}`}>
                          <button
                            type="button"
                            style={{ border: 0, background: "transparent", padding: 0, textAlign: "left", display: "grid", gap: 4, width: "100%" }}
                            onClick={() => handleToggleSpace(s.id)}
                          >
                            <div className="strategy-svg-box">
                              <StrategyMiniSvg id={s.id} />
                            </div>
                            <strong style={{ fontSize: 13 }}>{s.label}</strong>
                            <span style={{ fontSize: 11.5, color: "var(--ss-muted)" }}>{s.sub}</span>
                          </button>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                            <span style={{ fontSize: 11.5, color: sel ? "var(--ss-brand)" : "var(--ss-muted)", fontWeight: 600 }}>
                              {sel ? "적용" : "제외"}
                            </span>
                            <button
                              type="button"
                              className="info-btn"
                              aria-label={`${s.label} 설명`}
                              onClick={() => onOpenHelp(s.id)}
                            >
                              ?
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="field">
                  <div className="field-label">
                    <span>가격 패턴 전략군 (PATTERN · 독립 순위)</span>
                  </div>
                  <div className="strategy-grid">
                    {V5_PATTERN_FAMILIES.map((p) => {
                      const sel = form.selectedSpaceIds.includes(p.id);
                      return (
                        <div key={p.id} className={`strategy-btn ${sel ? "is-selected" : ""}`}>
                          <button
                            type="button"
                            style={{ border: 0, background: "transparent", padding: 0, textAlign: "left", display: "grid", gap: 4, width: "100%" }}
                            onClick={() => handleToggleSpace(p.id)}
                          >
                            <div className="strategy-svg-box">
                              <StrategyMiniSvg id={p.id} />
                            </div>
                            <strong style={{ fontSize: 13 }}>{p.label}</strong>
                            <span style={{ fontSize: 11.5, color: "var(--ss-muted)" }}>{p.sub}</span>
                          </button>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                            <span style={{ fontSize: 11.5, color: sel ? "var(--ss-brand)" : "var(--ss-muted)", fontWeight: 600 }}>
                              {sel ? "적용" : "제외"}
                            </span>
                            <button
                              type="button"
                              className="info-btn"
                              aria-label={`${p.label} 설명`}
                              onClick={() => onOpenHelp(p.id)}
                            >
                              ?
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <PatternCombinationEditor form={form} onChange={(next) => onChange(next, "spaces")} />
                <div className="form-split-3">
                  <div className="field">
                    <div className="field-label">
                      <span>레버리지 모드</span>
                    </div>
                    <select
                      className="input"
                      value={form.leverageMode}
                      onChange={(e) =>
                        onChange(
                          { ...form, leverageMode: e.target.value as LeverageModeId },
                          "spaces",
                        )
                      }
                    >
                      <option value="automatic">자동 적응 (1~5x)</option>
                      <option value="fixed">고정 배율</option>
                      <option value="range">범위 탐색</option>
                      <option value="disabled">1x (레버리지 미사용)</option>
                    </select>
                  </div>
                  <div className="field">
                    <div className="field-label">
                      <span>패턴 결합 방식</span>
                    </div>
                    <select
                      className="input"
                      value={form.patternCombinationOperator}
                      onChange={(e) =>
                        onChange(
                          {
                            ...form,
                            patternCombinationOperator: e.target.value as StrategySearchOperatorFormState["patternCombinationOperator"],
                          },
                          "spaces",
                        )
                      }
                    >
                      <option value="and">AND (동시 충족)</option>
                      <option value="or">OR (선택 충족)</option>
                      <option value="sequence">SEQUENCE (순차 발동)</option>
                      <option value="weighted_score">WEIGHTED (가중 점수)</option>
                      <option value="priority">PRIORITY (우선순위)</option>
                    </select>
                  </div>
                  <div className="field">
                    <div className="field-label">
                      <span>목표 합격 수</span>
                    </div>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      className="input tnum"
                      value={resolveQualifiedTarget(form)}
                      onChange={(e) =>
                        onChange(
                          {
                            ...form,
                            qualifiedTargetPreset: "custom",
                            qualifiedTargetCustom: e.target.value,
                          },
                          "spaces",
                        )
                      }
                    />
                  </div>
                </div>
                {renderFooter("approach", "validation")}
              </>
            )
          ) : step === "validation" ? (
            isGuided ? (
              <>
                <div className="section-head">
                  <div>
                    <h2>
                      4. 검증 · 위험 및 거래 비용 조건{" "}
                      <button
                        type="button"
                        className="info-btn"
                        aria-label="위험 및 비용 도움말"
                        onClick={() => onOpenHelp("costs_val")}
                      >
                        ?
                      </button>
                    </h2>
                    <p>슬라이더로 최대 하락폭(MDD) 필터를 조절하면 우측 위험 연구실이 즉시 반응합니다.</p>
                  </div>
                  <button
                    type="button"
                    className="inline-link"
                    onClick={() => onExperienceModeChange("expert")}
                  >
                    비용·임계값 직접 입력 →
                  </button>
                </div>

                <div className="field">
                  <div className="field-label" style={{ justifyContent: "space-between" }}>
                    <span>최대 하락폭 필터 조절</span>
                    <strong className="tnum" style={{ color: "var(--ss-brand)" }}>
                      MDD ≤ {form.maxMdd || 25}%
                    </strong>
                  </div>
                  <input
                    type="range"
                    className="mdd-range-slider"
                    data-testid="ss-v5-mdd-slider"
                    min={5}
                    max={60}
                    step={1}
                    value={maxMddNum}
                    onChange={(e) =>
                      onChange(
                        {
                          ...form,
                          qualificationProfile: "custom",
                          mddPreset: "custom",
                          maxMdd: e.target.value,
                        },
                        "mdd",
                      )
                    }
                  />
                  <div className="choice-row">
                    {[15, 25, 40].map((v) => (
                      <button
                        key={v}
                        type="button"
                        className={`choice-pill tnum ${Math.round(maxMddNum) === v ? "is-selected" : ""}`}
                        onClick={() =>
                          onChange(
                            {
                              ...form,
                              qualificationProfile: "custom",
                              mddPreset: String(v) as StrategySearchOperatorFormState["mddPreset"],
                              maxMdd: String(v),
                            },
                            "mdd",
                          )
                        }
                      >
                        최대 {v}%
                      </button>
                    ))}
                  </div>
                </div>

                <div className="obj-ledger">
                  <div className="obj-row" style={{ cursor: "default" }}>
                    <span className="status-dot is-mint" style={{ marginTop: 7 }} />
                    <div>
                      <div className="obj-row-title">최소 거래 표본</div>
                      <p className="obj-row-desc">
                        과거 구간에서 최소 거래 횟수 이상 발생한 전략만 1차 통과시킵니다.
                      </p>
                    </div>
                    <div className="obj-row-kpis tnum">
                      <strong>최소 {form.minTradeCount || "10"}회</strong>
                    </div>
                  </div>
                  <div className="obj-row" style={{ cursor: "default" }}>
                    <span className="status-dot is-amber" style={{ marginTop: 7 }} />
                    <div>
                      <div className="obj-row-title">비용 1.5x 악화 · 파라미터 민감도</div>
                      <p className="obj-row-desc">
                        편도 수수료 {feePct.toFixed(2)}%·슬리피지 {slipPct.toFixed(2)}%의 1.5배 비용 및 인접 설정 재확인을 적용합니다.
                      </p>
                    </div>
                    <div className="obj-row-kpis">
                      <strong>{form.stressEnabled && form.jitterEnabled ? "모두 적용" : "일부 적용"}</strong>
                    </div>
                  </div>
                  <div className="obj-row" style={{ cursor: "default" }}>
                    <span className="status-dot is-sky" style={{ marginTop: 7 }} />
                    <div>
                      <div className="obj-row-title">독립 검증 기간 예약 (선택)</div>
                      <p className="obj-row-desc">
                        완료 후 표본 외 Holdout / Walk-Forward 검증을 진행할 수 있습니다.
                      </p>
                    </div>
                    <div className="obj-row-kpis">
                      <strong>{form.walkForwardEnabled ? "워크포워드" : form.heldOutValidationEnabled ? "Holdout 예약" : "선택 안 함"}</strong>
                    </div>
                  </div>
                </div>
                {renderRobustnessOptions()}
                {renderFooter("strategy", "review")}
              </>
            ) : (
              <>
                <div className="section-head">
                  <div>
                    <h2>
                      4. 검증 기준 · 위험 한도 및 거래 비용{" "}
                      <button
                        type="button"
                        className="info-btn"
                        aria-label="위험 및 비용 도움말"
                        onClick={() => onOpenHelp("costs_val")}
                      >
                        ?
                      </button>
                    </h2>
                    <p>수수료·슬리피지(편도 기준)와 1차 통과 게이트 조건을 직접 설정합니다.</p>
                  </div>
                </div>

                <div className="form-split-3">
                  <div className="field">
                    <div className="field-label">
                      <span>군 내 순위 기준</span>
                    </div>
                    <select
                      className="input"
                      value={form.rankingObjective}
                      onChange={(e) =>
                        onChange({
                          ...form,
                          rankingObjective: e.target.value as StrategySearchOperatorFormState["rankingObjective"],
                        })
                      }
                    >
                      <option value="balanced_composite">균형 종합 평가</option>
                      <option value="net_return">순수익률 우선</option>
                      <option value="min_mdd">최대 하락폭 최소화</option>
                      <option value="calmar">위험 대비 수익(Calmar)</option>
                      <option value="profit_factor">손익비(PF) 우선</option>
                    </select>
                  </div>

                  <div className="field">
                    <div className="field-label">
                      <span>합격 프로필</span>
                    </div>
                    <select
                      className="input"
                      value={form.qualificationProfile}
                      onChange={(e) => {
                        const q = e.target.value as QualificationProfileId;
                        onChange({
                          ...form,
                          qualificationProfile: q,
                          ...qualificationFieldDefaults(q),
                        });
                      }}
                    >
                      <option value="conservative">안정형 (MDD 15%)</option>
                      <option value="balanced">균형형 (MDD 25%)</option>
                      <option value="aggressive">공격형 (MDD 40%)</option>
                      <option value="custom">사용자 지정</option>
                    </select>
                  </div>

                  <div className="field">
                    <div className="field-label">
                      <span>최대 하락폭 한도 (MDD %)</span>
                    </div>
                    <input
                      type="number"
                      className="input tnum"
                      value={form.maxMdd}
                      onChange={(e) =>
                        onChange(
                          {
                            ...form,
                            qualificationProfile: "custom",
                            mddPreset: "custom",
                            maxMdd: e.target.value,
                          },
                          "mdd",
                        )
                      }
                    />
                  </div>

                  <div className="field">
                    <div className="field-label">
                      <span>최소 거래 횟수</span>
                    </div>
                    <input
                      type="number"
                      className="input tnum"
                      value={form.minTradeCount}
                      onChange={(e) =>
                        onChange({
                          ...form,
                          qualificationProfile: "custom",
                          minTradeCount: e.target.value,
                        })
                      }
                    />
                  </div>

                  <div className="field">
                    <div className="field-label">
                      <span>편도 수수료 (%)</span>
                    </div>
                    <input
                      type="number"
                      step="0.01"
                      className="input tnum"
                      value={feePct.toFixed(2)}
                      onChange={(e) => {
                        const pct = Math.max(0, Number(e.target.value) || 0);
                        onChange({ ...form, feeRate: String(pct / 100) }, "cost");
                      }}
                    />
                  </div>

                  <div className="field">
                    <div className="field-label">
                      <span>편도 슬리피지 (%)</span>
                    </div>
                    <input
                      type="number"
                      step="0.01"
                      className="input tnum"
                      value={slipPct.toFixed(2)}
                      onChange={(e) => {
                        const pct = Math.max(0, Number(e.target.value) || 0);
                        onChange({ ...form, slippageRate: String(pct / 100) }, "cost");
                      }}
                    />
                  </div>
                </div>

                <button
                  type="button"
                  className="disclosure-toggle"
                  aria-expanded={advancedOpen}
                  onClick={() => setAdvancedOpen((v) => !v)}
                >
                  <span>고급 실행 한도 · 오류 자동 일시정지 · 엔진 시드</span>
                  <span>{advancedOpen ? "접기 ▴" : "펼치기 ▾"}</span>
                </button>
                {advancedOpen ? (
                  <div className="form-split-3">
                    <div className="field">
                      <div className="field-label">
                        <span>최대 실험 상한 (≤ 50,000)</span>
                      </div>
                      <input
                        type="number"
                        min={1}
                        max={50000}
                        className="input tnum"
                        placeholder="기본 한도"
                        value={form.maxExperimentsOverride}
                        onChange={(e) =>
                          onChange({ ...form, maxExperimentsOverride: e.target.value })
                        }
                      />
                    </div>
                    <div className="field">
                      <div className="field-label">
                        <span>오류 자동 일시정지 비율</span>
                      </div>
                      <input
                        type="number"
                        step="0.05"
                        className="input tnum"
                        value={form.errorAutoPauseRate}
                        onChange={(e) =>
                          onChange({ ...form, errorAutoPauseRate: e.target.value })
                        }
                      />
                    </div>
                    <div className="field">
                      <div className="field-label">
                        <span>엔진 시드</span>
                      </div>
                      <input
                        type="number"
                        className="input tnum"
                        value={form.seed}
                        onChange={(e) => onChange({ ...form, seed: e.target.value })}
                      />
                    </div>
                  </div>
                ) : null}
                {renderRobustnessOptions()}
                {renderFooter("strategy", "review")}
              </>
            )
          ) : (
            <>
              <div className="section-head">
                <div>
                  <h2>5. 최종 확인 및 탐색 시작</h2>
                  <p>설정된 조건을 단계별 검증한 뒤 안전하게 탐색을 시작합니다.</p>
                </div>
                <span className="status-inline">
                  <span
                    className={`status-dot ${allErrors.length === 0 ? "is-mint" : "is-danger"}`}
                  />
                  <span>{allErrors.length === 0 ? "입력 조건 유효 · 데이터는 실행 시 검증" : "오류 확인 필요"}</span>
                </span>
              </div>

              {allErrors.length > 0 ? (
                <div className="notice-strip is-danger" role="alert">
                  <div>
                    <strong>입력 설정 확인 필요 ({allErrors.length}건)</strong>
                    <span>{allErrors.map((e) => e.message).join(" · ")}</span>
                  </div>
                </div>
              ) : null}

              <div className="blueprint-list">
                {[
                  {
                    id: "bpMarket",
                    title: "시장 · 캔들 단위",
                    mod: props.modifiedFields.has("symbol") || props.modifiedFields.has("timeframe"),
                    hasErr: stepHasError("market"),
                    desc: `${selectedSymbols.join(", ")} · ${form.timeframe} (${form.searchName || "자동 이름"})`,
                    target: "market" as V5BuilderStepId,
                  },
                  {
                    id: "bpPeriod",
                    title: "과거 기간 · 실행 예산",
                    mod: props.modifiedFields.has("period") || props.modifiedFields.has("budget"),
                    hasErr: stepHasError(isGuided ? "strategy" : "approach"),
                    desc: `${periodInfo.label} (${periodInfo.from} ~ ${periodInfo.to}) · 약 ${periodInfo.candlesFormatted}캔들 · ${resolveFormRuntimeLabelKo(form)}`,
                    target: (isGuided ? "strategy" : "approach") as V5BuilderStepId,
                  },
                  {
                    id: "bpStrategy",
                    title: "전략 구성 · 탐색 범위",
                    mod: props.modifiedFields.has("spaces") || props.modifiedFields.has("approach"),
                    hasErr: stepHasError("strategy"),
                    desc: spaceSummary.formulaText,
                    target: (isGuided ? "approach" : "strategy") as V5BuilderStepId,
                  },
                  {
                    id: "bpRisk",
                    title: "연구용 낙폭 기준 · 거래 비용",
                    mod: props.modifiedFields.has("mdd") || props.modifiedFields.has("cost"),
                    hasErr: stepHasError("validation"),
                    desc: `MDD ≤ ${form.maxMdd || 25}% · 편도 ${feePct.toFixed(2)}% / ${slipPct.toFixed(2)}% (왕복 ${roundTripPct.toFixed(2)}% · 1.5x ${stressCostPct.toFixed(2)}%)`,
                    target: "validation" as V5BuilderStepId,
                  },
                ].map((row, idx) => {
                  const swept = !row.hasErr && sweepProgress > idx;
                  const cls = row.hasErr
                    ? "is-sweep-error"
                    : swept
                      ? "is-sweep-verified"
                      : "";
                  return (
                    <div key={row.id} className={`blueprint-row ${cls}`}>
                      <span className="sweep-badge">
                        {row.hasErr ? (
                          <span aria-hidden="true">!</span>
                        ) : swept ? (
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                            <path d="M20 6 9 17l-5-5" />
                          </svg>
                        ) : <span aria-hidden="true">·</span>}
                      </span>
                      <div>
                        <strong style={{ fontSize: 14.5 }}>
                          {row.title}
                          {row.mod ? <span className="mod-tag">사용자 변경</span> : null}
                        </strong>
                        <div className="tnum" style={{ fontSize: 13.5, color: "var(--ss-muted)" }}>
                          {row.desc}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="inline-link"
                        onClick={() => onStepChange(row.target)}
                      >
                        수정
                      </button>
                    </div>
                  );
                })}
              </div>

              <details style={{ paddingTop: 6 }}>
                <summary style={{ cursor: "pointer", fontSize: 13.5, fontWeight: 620, color: "var(--ss-muted)" }}>
                  기술 파라미터 세부 정보 펼치기 (읽기 전용)
                </summary>
                <pre
                  style={{
                    margin: "8px 0 0",
                    padding: 12,
                    borderRadius: 7,
                    background: "var(--ss-bg-1)",
                    border: "1px solid var(--ss-hairline)",
                    fontFamily: "ui-monospace, monospace",
                    fontSize: 12,
                    color: "var(--ss-ink-2)",
                    whiteSpace: "pre-wrap",
                  }}
                >
                  {JSON.stringify(
                    {
                      symbols: selectedSymbols,
                      timeframe: form.timeframe,
                      period: `${form.availableFromDate} ~ ${form.availableToDate}`,
                      depthProfile: form.depthProfile,
                      qualificationProfile: form.qualificationProfile,
                      maxMddPct: maxMddNum,
                      feePerSidePct: Number(feePct.toFixed(4)),
                      slippagePerSidePct: Number(slipPct.toFixed(4)),
                      roundTripCostPct: Number(roundTripPct.toFixed(4)),
                      stress1_5xPct: Number(stressCostPct.toFixed(4)),
                      autoCombo: isAutoCombo,
                      liveOrderBlocked: true,
                    },
                    null,
                    2,
                  )}
                </pre>
              </details>
              {renderFooter("validation", null, true)}
            </>
          )}
        </div>

        {/* Right Persistent Interactive Canvas Theater Panel */}
        <div className="config-right">
          <div className="theater-panel">
            {step === "market" ? (
              <>
                <div className="theater-head">
                  <div className="theater-title-wrap">
                    <CryptoAssetIcon symbol={primarySymbol} size={24} />
                    <div>
                      <strong>
                        {primarySymbol} · {V5_KNOWN_ASSET_META[primarySymbol]?.ko ?? primarySymbol} ({tfSpec.ko})
                      </strong>
                      <div style={{ fontSize: 12, color: "var(--ss-muted)" }}>
                        {V5_KNOWN_ASSET_META[primarySymbol]?.note ?? "USDT 무기한 선물"}
                      </div>
                    </div>
                  </div>
                  <span className="theater-badge">교육용 캔들 밀도 프리뷰 · 실시간 시세 아님</span>
                </div>
                <Stage1MarketCanvas symbol={primarySymbol} timeframe={form.timeframe} />
                <div style={{ fontSize: 13.5, color: "var(--ss-ink-2)" }}>{tfSpec.desc}</div>
                <div className="theater-kpis tnum">
                  <div>
                    <span>선택 시장</span>
                    <strong>{multiMarket ? `${selectedSymbols.length}개 시장` : primarySymbol}</strong>
                  </div>
                  <div>
                    <span>일일 캔들 수</span>
                    <strong>{tfSpec.perDay.toLocaleString("ko-KR")}개 / 일</strong>
                  </div>
                  <div>
                    <span>실행 한도</span>
                    <strong>{resolveFormRuntimeLabelKo(form)}</strong>
                  </div>
                </div>
              </>
            ) : step === "approach" ? (
              <>
                <div className="theater-head">
                  <div className="theater-title-wrap">
                    <div>
                      <strong>{activeObjMeta.title}</strong>
                      <div style={{ fontSize: 12, color: "var(--ss-muted)" }}>{activeObjMeta.badge}</div>
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span className="theater-badge">교육용 개념 시연 · 수익 보장 아님</span>
                    <button
                      type="button"
                      className="top-btn"
                      style={{ height: 26, fontSize: 12 }}
                      onClick={() => setS2ReplayNonce((n) => n + 1)}
                    >
                      다시 재생
                    </button>
                  </div>
                </div>
                <Stage2ObjectiveDemoCanvas
                  objective={objKey}
                  replayNonce={s2ReplayNonce}
                  onStepChange={(cap, pct) => {
                    setS2Caption(cap);
                    setS2Pct(pct);
                  }}
                />
                <div className="demo-progress-row">
                  <span className="demo-step-caption">{s2Caption || activeObjMeta.stepsKo[0]}</span>
                  <div className="demo-bar-track">
                    <div className="demo-bar-fill" style={{ width: `${s2Pct}%` }} />
                  </div>
                </div>
                <div className="demo-story-rail" aria-label="교육용 시연 단계">
                  {["시장 구조", "설정 형성", "진입 가정", "무효화 기준"].map((label, index) => (
                    <span key={label} className={s2Pct >= index * 25 ? "is-reached" : ""}>
                      <small>0{index + 1}</small>{label}
                    </span>
                  ))}
                </div>
                <div className="theater-kpis tnum">
                  <div>
                    <span>기본 캔들</span>
                    <strong>{form.timeframe}</strong>
                  </div>
                  <div>
                    <span>실행 예산</span>
                    <strong>{resolveFormRuntimeLabelKo(form)}</strong>
                  </div>
                  <div>
                    <span>과거 MDD 필터</span>
                    <strong>최대 {form.maxMdd || 25}%</strong>
                  </div>
                </div>
              </>
            ) : step === "strategy" ? (
              isGuided ? (
                <>
                  <div className="theater-head">
                    <div className="theater-title-wrap">
                      <div>
                        <strong>과거 기간 · 캔들 표본 요약</strong>
                      </div>
                    </div>
                    <span className="theater-badge">실행 시 서버 캔들 무결성 검증</span>
                  </div>
                  <div style={{ padding: "8px 0", fontSize: 13.5, color: "var(--ss-ink-2)" }}>
                    좌측 타임라인 핸들을 드래그하거나 프리셋을 클릭하면 분석 기간과 예상 캔들 표본 수가 즉시 동기화됩니다.
                  </div>
                  <div style={{ display: "grid", gap: 9 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}>
                      <span>선택 기간</span>
                      <strong className="tnum">
                        {periodInfo.from} ~ {periodInfo.to} ({periodInfo.days}일)
                      </strong>
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}>
                      <span>예상 캔들 표본 수</span>
                      <strong className="tnum" style={{ color: "var(--ss-brand)" }}>
                        {periodInfo.candlesFormatted}개 ({form.timeframe})
                      </strong>
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}>
                      <span>확인된 데이터 기간</span>
                      <strong>미확인 · 실행 시 검증</strong>
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}>
                      <span>실제 불러온 표본</span>
                      <strong>실행 전 미확인</strong>
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 14 }}>
                      <span>실행 시간 예산</span>
                      <strong className="tnum">{resolveFormRuntimeLabelKo(form)}</strong>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="theater-head">
                    <div className="theater-title-wrap">
                      <div>
                        <strong>전략군별 적용 파라미터 요약</strong>
                      </div>
                    </div>
                    <span className="theater-badge">
                      {spaceSummary.isAutomatic ? "적응형 탐색" : "직접 선택"}
                    </span>
                  </div>
                  <div style={{ fontSize: 13.5, color: "var(--ss-ink-2)", lineHeight: 1.55 }}>
                    각 전략군(SAFE / PATTERN)은 실제로 사용하는 파라미터만 적용됩니다. 범위를 넓히면 시간 예산 내에서 우선순위에 따라 탐색합니다.
                  </div>
                  <div className="space-formula-bar tnum">{spaceSummary.formulaText}</div>
                </>
              )
            ) : step === "validation" ? (
              <>
                <div className="theater-head">
                  <div className="theater-title-wrap">
                    <div>
                      <strong>인터랙티브 위험(MDD) · 비용 스트레스 연구실</strong>
                    </div>
                  </div>
                  <span className="theater-badge">하락폭 규모 0–80%</span>
                </div>
                <Stage4RiskCostLabCanvas maxMddPct={maxMddNum} />
                <div style={{ display: "grid", gap: 7, fontSize: 13 }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>
                      진입 / 청산 편도 비용 (수수료 {feePct.toFixed(2)}% + 슬리피지 {slipPct.toFixed(2)}%)
                    </span>
                    <strong className="tnum">{sideCostPct.toFixed(2)}% × 2</strong>
                  </div>
                  <div className="cost-bar-track">
                    <div
                      className="cost-bar-fill"
                      style={{
                        width: `${Math.min(100, Math.round((sideCostPct / maxAxis) * 100))}%`,
                        background: "var(--ss-muted)",
                      }}
                    />
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>기본 왕복 합계 (1회 매매 완결)</span>
                    <strong className="tnum" style={{ color: "var(--ss-sky)" }}>
                      {roundTripPct.toFixed(2)}%
                    </strong>
                  </div>
                  <div className="cost-bar-track">
                    <div
                      className="cost-bar-fill"
                      style={{
                        width: `${Math.min(100, Math.round((roundTripPct / maxAxis) * 100))}%`,
                        background: "var(--ss-sky)",
                      }}
                    />
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>1.5x 악화 스트레스 왕복 비용</span>
                    <strong className="tnum" style={{ color: "var(--ss-warn-ink)" }}>
                      {stressCostPct.toFixed(2)}%
                    </strong>
                  </div>
                  <div className="cost-bar-track">
                    <div
                      className="cost-bar-fill"
                      style={{
                        width: `${Math.min(100, Math.round((stressCostPct / maxAxis) * 100))}%`,
                        background: "var(--ss-warn)",
                      }}
                    />
                  </div>
                </div>
                <div style={{ fontSize: 12, color: "var(--ss-muted)" }}>
                  과거 MDD 한도는 연구 통과 필터이며 미래 실전 손실 상한 보장이 아닙니다.
                </div>
              </>
            ) : (
              <>
                <div className="theater-head">
                  <div className="theater-title-wrap">
                    <div>
                      <strong>실행 안전 경계 · 독립 검증 정책</strong>
                    </div>
                  </div>
                  <span style={{ fontSize: 12.5, color: "var(--ss-brand)", fontWeight: 650 }}>
                    실주문 차단됨
                  </span>
                </div>
                <div style={{ display: "grid", gap: 9, fontSize: 13.5 }}>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>실전 · 모의 주문</span>
                    <strong style={{ color: "var(--ss-brand)" }}>비활성 (연구 전용)</strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>계열별 순위 정책</span>
                    <strong>SAFE / PATTERN 독립 보존</strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>결손 캔들 처리</span>
                    <strong>보간 금지 · 무결성 중단</strong>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between" }}>
                    <span>탐색 범위</span>
                    <strong className="tnum">
                      {spaceSummary.isAutomatic ? "적응형 탐색" : `${spaceSummary.spaceCount}개 전략군`}
                    </strong>
                  </div>
                </div>
                <div style={{ fontSize: 12.5, color: "var(--ss-muted)" }}>
                  우측 하단 <strong>탐색 시작</strong>을 클릭하면 실제 서버 연구가 시작되고 실행 터미널로 전환됩니다.
                </div>
                <button
                  type="button"
                  className="btn btn-neutral btn-sm"
                  onClick={() => onChange(createDefaultOperatorFormState())}
                >
                  초기 기본값으로 복원
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
