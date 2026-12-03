"use client";

import type { StrategySearchOperatorFormState } from "../formDefaults";
import { useState } from "react";
import {
  GUIDED_STEP1_FIELD_DEFAULTS,
  HISTORICAL_PERIOD_PRESETS,
  OPERATOR_SUPPORTED_SYMBOLS,
  OPERATOR_SUPPORTED_TIMEFRAMES,
  type HistoricalPeriodPresetId,
  type TradingStyleId,
} from "../formDefaults";
import { formatTimeframeCustomerKo } from "../completed/completedDisplayFormat";
import { StrategyAutoPresetPanel } from "./StrategyAutoPresetPanel";
import { StrategyPatternLayerPanel } from "./StrategyPatternLayerPanel";
import { StrategySearchModeSelector } from "./StrategySearchModeSelector";
import { StrategySearchScopeMap } from "./StrategySearchScopeMap";
import { StrategyTradeRulePanel } from "./StrategyTradeRulePanel";
import { GuidedCustomPeriodFields } from "../guided/GuidedCustomPeriodFields";
import { GuidedModeOutcomePanel } from "../guided/GuidedModeOutcomePanel";
import {
  guidedControlClass,
  guidedSelectClass,
} from "../guided/guidedFieldClass";
import {
  periodPresetHint,
  timeframeCandleHint,
} from "./searchVisualCopy";
import type { SearchScopeProgress } from "./searchScopeVisual";

const selectClass = "ss-input ss-visual-select ss-field-select mt-1";
const guidedMarketSelect = `${guidedSelectClass} ss-visual-select`;

export type StrategySearchVisualBuilderPanels = {
  mode?: boolean;
  /** When false, hides the post-mode selection summary (automatic time-budget step uses its own). */
  modeOutcome?: boolean;
  market?: boolean;
  /** Shorthand: both workspaceControls and scopeMap. */
  workspace?: boolean;
  workspaceControls?: boolean;
  scopeMap?: boolean;
};

const DEFAULT_PANELS = {
  mode: true,
  market: true,
  workspace: true,
  workspaceControls: true,
  scopeMap: true,
};

/** Resolves which visual-builder regions mount (exported for integration tests). */
export function resolveVisualBuilderPanels(
  panelsProp?: StrategySearchVisualBuilderPanels,
): {
  mode: boolean;
  modeOutcome: boolean;
  market: boolean;
  workspaceControls: boolean;
  scopeMap: boolean;
} {
  const merged = { ...DEFAULT_PANELS, ...panelsProp, modeOutcome: panelsProp?.modeOutcome ?? true };
  if (panelsProp?.workspace === false) {
    if (panelsProp.workspaceControls === undefined) {
      merged.workspaceControls = false;
    }
    if (panelsProp.scopeMap === undefined) {
      merged.scopeMap = false;
    }
  } else if (panelsProp?.workspace === true) {
    if (panelsProp.workspaceControls === undefined) {
      merged.workspaceControls = true;
    }
    if (panelsProp.scopeMap === undefined) {
      merged.scopeMap = true;
    }
  }
  return {
    mode: merged.mode,
    modeOutcome: merged.modeOutcome ?? true,
    market: merged.market,
    workspaceControls: merged.workspaceControls,
    scopeMap: merged.scopeMap,
  };
}

export function StrategySearchVisualBuilder({
  form,
  automatic,
  disabled,
  symbolError,
  symbolsError,
  timeframeError,
  periodError,
  progress,
  panels: panelsProp,
  showDefaultBadges = false,
  onSelectAutomatic,
  onSelectDirect,
  onSymbol,
  onSymbols,
  onTimeframe,
  onPeriod,
  onTradingStyle,
  onDirection,
  onToggleLayer,
  onCustomPeriodFrom,
  onCustomPeriodTo,
}: {
  form: StrategySearchOperatorFormState;
  automatic: boolean;
  disabled?: boolean;
  symbolError?: string;
  symbolsError?: string;
  timeframeError?: string;
  periodError?: string;
  progress?: SearchScopeProgress | null;
  panels?: StrategySearchVisualBuilderPanels;
  showDefaultBadges?: boolean;
  onSelectAutomatic: () => void;
  onSelectDirect: () => void;
  onSymbol: (symbol: string) => void;
  onSymbols: (symbols: string[]) => void;
  onTimeframe: (timeframe: string) => void;
  onPeriod: (preset: HistoricalPeriodPresetId) => void;
  onTradingStyle: (style: TradingStyleId) => void;
  onDirection: (value: "both" | "long" | "short") => void;
  onToggleLayer: (id: string, next: boolean) => void;
  onCustomPeriodFrom?: (value: string) => void;
  onCustomPeriodTo?: (value: string) => void;
}) {
  const resolved = resolveVisualBuilderPanels(panelsProp);
  const showDefaults = showDefaultBadges === true;
  const showControls = resolved.workspaceControls;
  const showMap = resolved.scopeMap;
  const panels = resolved;
  const selectedSymbols = typeof form.symbols === "string"
    ? form.symbols.split(/[\s,]+/).map((symbol) => symbol.trim().toUpperCase()).filter(Boolean)
    : [form.symbol.trim().toUpperCase()].filter(Boolean);
  const [marketScopeOpen, setMarketScopeOpen] = useState(selectedSymbols.length > 1);
  return (
    <div
      className="ss-visual-builder"
      data-testid="ss-visual-builder"
      data-selection-mode={automatic ? "automatic" : "manual"}
    >
      {panels.mode ? (
        <>
          <StrategySearchModeSelector
            automatic={automatic}
            disabled={disabled}
            onSelectAutomatic={onSelectAutomatic}
            onSelectDirect={onSelectDirect}
          />
          {panels.modeOutcome !== false ? (
            <GuidedModeOutcomePanel mode={automatic ? "automatic" : "manual"} />
          ) : null}
        </>
      ) : null}

      {panels.market ? (
      <div className="ss-visual-market">
        <label className="block" htmlFor="ss-symbol">
          <span className="ss-field-label mb-1 block ss-field-label-row">
            코인
            {showDefaults &&
            form.symbol.trim().toUpperCase() ===
              GUIDED_STEP1_FIELD_DEFAULTS.symbol ? (
              <span className="ss-guided-default-badge" data-testid="ss-default-badge-symbol">
                기본값
              </span>
            ) : null}
          </span>
          <select
            id="ss-symbol"
            data-testid="ss-symbols"
            className={panels.market ? guidedMarketSelect : selectClass}
            value={form.symbol}
            disabled={disabled}
            onChange={(event) => onSymbol(event.target.value)}
          >
            {OPERATOR_SUPPORTED_SYMBOLS.map((symbol) => (
              <option key={symbol} value={symbol}>
                {symbol}
              </option>
            ))}
          </select>
          {symbolError ? (
            <span className="mt-1 block text-xs text-red-300" role="alert">
              {symbolError}
            </span>
          ) : null}
        </label>

        <details
          className="ss-market-scope"
          data-testid="ss-market-scope"
          open={marketScopeOpen}
          onToggle={(event) => setMarketScopeOpen(event.currentTarget.open)}
        >
          <summary className="cursor-pointer select-none text-sm font-medium text-slate-200">
            여러 시장 함께 조사
            {selectedSymbols.length > 1
              ? ` · ${selectedSymbols.join(", ")} (${selectedSymbols.length}개)`
              : ""}
          </summary>
          <fieldset className="mt-3 space-y-2">
            <legend className="text-xs font-medium text-slate-300">조사 대상 시장</legend>
            <p className="text-xs text-slate-400">
              시장별 결과를 따로 저장합니다. 서로 다른 시장의 성과를 하나로 합산하거나 단일 추천으로 만들지 않습니다.
            </p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {OPERATOR_SUPPORTED_SYMBOLS.map((market) => {
                const checked = selectedSymbols.includes(market);
                return (
                  <label key={market} className="flex min-h-9 items-center gap-2 rounded-md border border-slate-700 px-2 text-xs text-slate-200">
                    <input
                      type="checkbox"
                      value={market}
                      checked={checked}
                      disabled={disabled || (checked && selectedSymbols.length === 1)}
                      onChange={(event) => {
                        const next = event.target.checked
                          ? [...selectedSymbols, market]
                          : selectedSymbols.filter((symbol) => symbol !== market);
                        onSymbols(next);
                      }}
                      aria-label={`${market} 조사 ${checked ? "포함" : "추가"}`}
                      data-testid={`ss-market-option-${market}`}
                    />
                    {market}
                  </label>
                );
              })}
            </div>
            {symbolsError ? <span className="block text-xs text-red-300" role="alert">{symbolsError}</span> : null}
          </fieldset>
        </details>

        <label className="block" htmlFor="ss-timeframe">
          <span className="ss-field-label mb-1 block ss-field-label-row">
            타임프레임
            {showDefaults &&
            form.timeframe === GUIDED_STEP1_FIELD_DEFAULTS.timeframe ? (
              <span
                className="ss-guided-default-badge"
                data-testid="ss-default-badge-timeframe"
              >
                기본값
              </span>
            ) : null}
          </span>
          <select
            id="ss-timeframe"
            data-testid="ss-timeframe"
            className={panels.market ? guidedMarketSelect : selectClass}
            value={form.timeframe}
            disabled={disabled}
            onChange={(event) => onTimeframe(event.target.value)}
          >
            {OPERATOR_SUPPORTED_TIMEFRAMES.map((timeframe) => (
              <option key={timeframe} value={timeframe}>
                {formatTimeframeCustomerKo(timeframe)}
              </option>
            ))}
          </select>
          <span className="ss-helper mt-1 block" data-testid="ss-timeframe-hint">
            {timeframeCandleHint(form.timeframe)}
          </span>
          {timeframeError ? (
            <span className="mt-1 block text-xs text-red-300" role="alert">
              {timeframeError}
            </span>
          ) : null}
        </label>

        <label className="block" htmlFor="ss-period">
          <span className="ss-field-label mb-1 block ss-field-label-row">
            분석 기간
            {showDefaults &&
            form.periodPreset === GUIDED_STEP1_FIELD_DEFAULTS.periodPreset ? (
              <span className="ss-guided-default-badge" data-testid="ss-default-badge-period">
                기본값
              </span>
            ) : null}
          </span>
          <select
            id="ss-period"
            data-testid="ss-period"
            className={panels.market ? guidedMarketSelect : selectClass}
            value={form.periodPreset}
            disabled={disabled}
            onChange={(event) =>
              onPeriod(event.target.value as HistoricalPeriodPresetId)
            }
          >
            <option value="short">
              {HISTORICAL_PERIOD_PRESETS.short.labelKo}
            </option>
            <option value="standard">
              {HISTORICAL_PERIOD_PRESETS.standard.labelKo}
            </option>
            <option value="long">
              {HISTORICAL_PERIOD_PRESETS.long.labelKo}
            </option>
            <option value="extended">
              {HISTORICAL_PERIOD_PRESETS.extended.labelKo}
            </option>
            <option value="custom">직접 지정</option>
          </select>
          <span className="ss-helper mt-1 block" data-testid="ss-period-hint">
            {periodPresetHint(form.periodPreset)}
          </span>
          {periodError ? (
            <span className="mt-1 block text-xs text-red-300" role="alert">
              {periodError}
            </span>
          ) : null}
        </label>
        {form.periodPreset === "custom" &&
        onCustomPeriodFrom &&
        onCustomPeriodTo ? (
          <GuidedCustomPeriodFields
            availableFromDate={form.availableFromDate}
            availableToDate={form.availableToDate}
            disabled={disabled}
            fromError={periodError}
            onFromChange={onCustomPeriodFrom}
            onToChange={onCustomPeriodTo}
          />
        ) : null}
      </div>
      ) : null}

      {showControls || showMap ? (
      <div className="ss-visual-workspace">
        {showControls ? (
        <div className="ss-visual-controls">
          {automatic ? (
            <StrategyAutoPresetPanel
              tradingStyle={form.tradingStyle}
              disabled={disabled}
              onSelect={onTradingStyle}
            />
          ) : (
            <>
              <StrategyPatternLayerPanel
                selectedIds={form.selectedSpaceIds}
                disabled={disabled || automatic}
                onToggle={onToggleLayer}
              />
              <StrategyTradeRulePanel
                direction={form.patternDirection}
                disabled={disabled}
                onDirectionChange={onDirection}
              />
            </>
          )}
        </div>
        ) : null}

        {showMap ? (
        <StrategySearchScopeMap
          form={form}
          automatic={automatic}
          progress={progress}
        />
        ) : null}
      </div>
      ) : null}
    </div>
  );
}
