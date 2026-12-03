"use client";

import type { ReactNode } from "react";
import {
  QUALIFICATION_PROFILES,
  type LeverageModeId,
  type MddPresetId,
  type QualificationProfileId,
  type StrategySearchOperatorFormState,
} from "../formDefaults";
import { fieldOriginLabel } from "../customerDisplay";
import { StrategySearchFieldHelp } from "./StrategySearchFieldHelp";
import { qualifiedTargetComparisonProfileLabel } from "./qualifiedTargetComparisonProfileDisplay";
import {
  STEP4_BAND_LABELS,
  STEP4_JITTER_RECHECK_BRIEF_KO,
  step4BandDescription,
  step4WorkspaceHeadCopy,
} from "./step4ValidationPresentation";
import { GuidedValidationTargetKpis } from "./GuidedValidationTargetKpis";
import { Step4LeverageRangeVisual } from "../visual/Step4LeverageRangeVisual";
import { formatDecimalRateAsPercentHint } from "./formatDecimalRateHint";
import {
  COST_STRESS_HELP,
  COST_STRESS_LABEL,
} from "../visual/searchVisualCopy";

const gridClass = "grid gap-4 md:grid-cols-2 xl:grid-cols-3";

function ValidationField(props: {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  helpFieldId?: string;
  origin?: "editable" | "auto" | "preset" | "readonly";
  children: ReactNode;
}) {
  const originText = fieldOriginLabel(props.origin ?? "editable");
  return (
    <label
      className={
        "ss-field block" +
        (props.origin === "editable" || !props.origin
          ? " ss-field--editable"
          : " ss-field--readonly")
      }
      htmlFor={props.id}
      data-field-origin={props.origin ?? "editable"}
    >
      <span className="ss-field-label mb-1 flex items-center gap-2">
        {props.label}
        {props.helpFieldId ? (
          <StrategySearchFieldHelp fieldId={props.helpFieldId} />
        ) : null}
        {originText ? (
          <em className="ss-field-origin">{originText}</em>
        ) : null}
      </span>
      {props.children}
      {props.hint ? (
        <span className="ss-helper mt-1 block">{props.hint}</span>
      ) : null}
      {props.error ? (
        <span className="mt-1 block text-xs text-red-300" role="alert">
          {props.error}
        </span>
      ) : null}
    </label>
  );
}

function ValidationBand(props: {
  band: "evaluation" | "risk" | "cost";
  enterIndex: number;
  sectionId: string;
  srTitle: string;
  automaticTargetMode: boolean;
  children: ReactNode;
}) {
  const description = step4BandDescription(props.band, props.automaticTargetMode);
  return (
    <div
      className="ss-step4-band ss-step4-enter"
      data-band={props.band}
      style={{ ["--ss-step4-enter-i" as string]: props.enterIndex }}
    >
      <header className="ss-step4-band__head">
        <p
          className="ss-guided-validation-band__title"
          data-band={props.band}
        >
          {STEP4_BAND_LABELS[props.band]}
        </p>
        {description ? (
          <p className="ss-step4-band__desc">{description}</p>
        ) : null}
      </header>
      <section
        id={props.sectionId}
        className="ss-section-card ss-step4-band__body scroll-mt-24 space-y-4"
        aria-labelledby={`${props.sectionId}-sr-title`}
      >
        <h3 id={`${props.sectionId}-sr-title`} className="sr-only">
          {props.srTitle}
        </h3>
        <div className={gridClass}>{props.children}</div>
      </section>
    </div>
  );
}

export function GuidedValidationStep(props: {
  form: StrategySearchOperatorFormState;
  automaticTargetMode: boolean;
  inputDisabled: boolean;
  inputClass: string;
  err: (field: string) => string | undefined;
  set: <K extends keyof StrategySearchOperatorFormState>(
    key: K,
    value: StrategySearchOperatorFormState[K],
  ) => void;
  setMany: (patch: Partial<StrategySearchOperatorFormState>) => void;
  applyQualification: (profile: QualificationProfileId) => void;
  applyMddPreset: (preset: MddPresetId) => void;
  onEditStep2: () => void;
}) {
  const head = step4WorkspaceHeadCopy(props.automaticTargetMode);
  const feeHint = formatDecimalRateAsPercentHint(props.form.feeRate);
  const slipHint = formatDecimalRateAsPercentHint(props.form.slippageRate);

  return (
    <div
      className="ss-adv-section ss-adv-group ss-guided-validation-layout ss-step4-workspace"
      data-adv-group="criteria"
      data-testid="ss-step4-workspace"
    >
      <header className="ss-adv-section__head ss-step4-enter" style={{ ["--ss-step4-enter-i" as string]: 0 }}>
        <span className="ss-adv-section__icon" aria-hidden="true">
          ▣
        </span>
        <div>
          <h3 className="ss-adv-section__title">{head.title}</h3>
          <p className="ss-adv-section__desc">{head.description}</p>
        </div>
      </header>

      {props.automaticTargetMode ? (
        <GuidedValidationTargetKpis
          form={props.form}
          onEditStep={props.onEditStep2}
        />
      ) : null}

      <ValidationBand
        band="evaluation"
        enterIndex={1}
        sectionId="ss-section-validation"
        srTitle="후보 평가"
        automaticTargetMode={props.automaticTargetMode}
      >
        <ValidationField
          id="ss-ranking-objective"
          label="후보 순위 기준"
          hint="순위만 바꾸며 합격 게이트는 완화하지 않습니다. 비용 모델이 다른 후보는 직접 비교하지 않습니다."
        >
          <select
            id="ss-ranking-objective"
            data-testid="ss-ranking-objective"
            className={props.inputClass}
            value={props.form.rankingObjective}
            disabled={props.inputDisabled}
            onChange={(event) => props.set(
              "rankingObjective",
              event.target.value as StrategySearchOperatorFormState["rankingObjective"],
            )}
          >
            <option value="balanced_composite">균형 종합 평가 (기본)</option>
            <option value="maximize_total_return">필수 구간 평균 총수익률 우선</option>
            <option value="minimize_max_drawdown">필수 구간 평균 최대 낙폭 최소화</option>
            <option value="maximize_win_rate">필수 구간 평균 승률 우선</option>
          </select>
        </ValidationField>
        {props.automaticTargetMode ? (
          <div className="ss-step4-setting-cards md:col-span-2 xl:col-span-3">
            <div className="ss-step4-setting-card">
              <ValidationField
                id="ss-comparison-profile"
                label="후보 비교 기준"
                helpFieldId="candidateComparisonProfile"
                hint="합격 여부는 2단계에서 설정한 목표 조건으로 판단하며, 이 설정은 목표 조건 자체를 변경하지 않습니다."
              >
                <select
                  id="ss-comparison-profile"
                  data-testid="ss-comparison-profile"
                  className={props.inputClass}
                  value={props.form.qualificationProfile}
                  disabled={props.inputDisabled}
                  onChange={(e) =>
                    props.set(
                      "qualificationProfile",
                      e.target.value as QualificationProfileId,
                    )
                  }
                >
                  <option value="conservative">
                    {QUALIFICATION_PROFILES.conservative.labelKo}
                  </option>
                  <option value="balanced">
                    {QUALIFICATION_PROFILES.balanced.labelKo}
                  </option>
                  <option value="aggressive">
                    {QUALIFICATION_PROFILES.aggressive.labelKo}
                  </option>
                  <option value="custom">
                    {qualifiedTargetComparisonProfileLabel("custom")}
                  </option>
                </select>
              </ValidationField>
            </div>
            <div
              className="ss-step4-setting-card ss-step4-setting-card--toggle ss-step4-setting-card--jitter"
              data-state={props.form.jitterEnabled ? "enabled" : "disabled"}
            >
              <label className="ss-step4-setting-card__toggle ss-field-label flex items-center gap-2.5">
                <input
                  data-testid="ss-jitter-enabled"
                  type="checkbox"
                  className="h-4 w-4 accent-[var(--accent)]"
                  checked={props.form.jitterEnabled}
                  disabled={props.inputDisabled}
                  onChange={(e) =>
                    props.set("jitterEnabled", e.target.checked)
                  }
                />
                <span className="ss-step4-setting-card__toggle-label">
                  파라미터를 조금 바꿔 다시 확인
                </span>
                <StrategySearchFieldHelp fieldId="jitterEnabled" />
              </label>
              <p
                className="ss-step4-setting-card__toggle-brief"
                data-testid="ss-jitter-recheck-brief"
              >
                {STEP4_JITTER_RECHECK_BRIEF_KO}
              </p>
              <p className="ss-step4-setting-card__toggle-meta">
                {props.form.jitterEnabled ? "사용" : "사용 안 함"}
              </p>
            </div>
          </div>
        ) : (
          <>
            <ValidationField
              id="ss-qualification"
              label="합격 기준"
              helpFieldId="qualificationProfile"
              hint="최대 낙폭 한도는 아래에서 별도로 설정합니다."
            >
              <select
                id="ss-qualification"
                className={props.inputClass}
                value={props.form.qualificationProfile}
                disabled={props.inputDisabled}
                onChange={(e) =>
                  props.applyQualification(
                    e.target.value as QualificationProfileId,
                  )
                }
              >
                <option value="conservative">
                  {QUALIFICATION_PROFILES.conservative.labelKo}
                </option>
                <option value="balanced">
                  {QUALIFICATION_PROFILES.balanced.labelKo}
                </option>
                <option value="aggressive">
                  {QUALIFICATION_PROFILES.aggressive.labelKo}
                </option>
                <option value="custom">직접 설정</option>
              </select>
            </ValidationField>
            <ValidationField
              id="ss-min-trades"
              label="최소 거래 수"
              error={props.err("minTradeCount")}
            >
              <input
                id="ss-min-trades"
                data-testid="ss-min-trades"
                className={`${props.inputClass} ss-guided-field-primary`}
                type="number"
                value={props.form.minTradeCount}
                disabled={props.inputDisabled}
                onChange={(e) => props.set("minTradeCount", e.target.value)}
              />
            </ValidationField>
            <ValidationField
              id="ss-min-return"
              label="최소 수익률(%)"
              error={props.err("minTotalReturn")}
              hint="비우면 제한 없음 · 예: 10 = 10%"
            >
              <input
                id="ss-min-return"
                data-testid="ss-target-return"
                className={`${props.inputClass} ss-guided-field-primary`}
                type="number"
                step="0.01"
                value={props.form.minTotalReturn}
                disabled={props.inputDisabled}
                onChange={(e) => props.set("minTotalReturn", e.target.value)}
              />
            </ValidationField>
            <div
              className="ss-step4-setting-card ss-step4-setting-card--toggle ss-step4-setting-card--jitter md:col-span-2 xl:col-span-1"
              data-state={props.form.jitterEnabled ? "enabled" : "disabled"}
            >
              <label className="ss-step4-setting-card__toggle ss-field-label flex items-center gap-2.5">
                <input
                  data-testid="ss-jitter-enabled"
                  type="checkbox"
                  className="h-4 w-4 accent-[var(--accent)]"
                  checked={props.form.jitterEnabled}
                  disabled={props.inputDisabled}
                  onChange={(e) =>
                    props.set("jitterEnabled", e.target.checked)
                  }
                />
                <span className="ss-step4-setting-card__toggle-label">
                  파라미터를 조금 바꿔 다시 확인
                </span>
                <StrategySearchFieldHelp fieldId="jitterEnabled" />
              </label>
              <p
                className="ss-step4-setting-card__toggle-brief"
                data-testid="ss-jitter-recheck-brief"
              >
                {STEP4_JITTER_RECHECK_BRIEF_KO}
              </p>
              <p className="ss-step4-setting-card__toggle-meta">
                {props.form.jitterEnabled ? "사용" : "사용 안 함"}
              </p>
            </div>
          </>
        )}
      </ValidationBand>

      <section
        className="ss-step4-setting-card md:col-span-2 xl:col-span-3"
        data-testid="ss-cscv-settings"
      >
        <ValidationField
          id="ss-cscv-partition-count"
          label="CSCV 과적합 진단 구간"
          error={props.err("cscvPartitionCount")}
          hint="선택한 분석 기간을 시간순의 서로 겹치지 않는 필수 탐색 구간으로 나눕니다. 고정 예산을 끝까지 완료하고 전체 데이터 근거가 저장된 경우에만 PBO를 계산합니다."
        >
          <select
            id="ss-cscv-partition-count"
            data-testid="ss-cscv-partition-count"
            className={props.inputClass}
            value={props.form.cscvPartitionCount ?? "off"}
            disabled={props.inputDisabled}
            onChange={(event) =>
              props.set(
                "cscvPartitionCount",
                event.target.value as StrategySearchOperatorFormState["cscvPartitionCount"],
              )
            }
          >
            <option value="off">사용 안 함 · 전체 구간 한 번 평가</option>
            <option value="4">4개 구간 · 최대 6개 조합</option>
            <option value="6">6개 구간 · 최대 20개 조합</option>
            <option value="8">8개 구간 · 최대 70개 조합</option>
          </select>
        </ValidationField>
        <p className="mt-2 text-xs text-slate-300" role="note">
          사용 시 수동으로 선택한 단일 탐색 공간과 고정 예산 완료가 필요합니다. 후보마다 구간별 평가를 반복하므로 실행 시간이 늘며, 구간별 기준은 모두 적용됩니다. 표본이나 데이터 근거가 불충분하면 결과는 충분한 근거 없음으로 남고, CSCV는 독립 OOS·워크포워드 검증을 대체하지 않습니다.
        </p>
      </section>

      <section
        className="ss-step4-setting-card md:col-span-2 xl:col-span-3"
        data-testid="ss-heldout-reservation"
      >
        <div className="mb-4 rounded-xl border border-slate-700/70 bg-slate-950/40 p-3">
          <label className="flex items-start gap-3 text-sm font-medium text-slate-100">
            <input
              type="checkbox"
              data-testid="ss-walk-forward-enabled"
              className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
              checked={props.form.walkForwardEnabled}
              disabled={props.inputDisabled}
              onChange={(event) => props.setMany({ walkForwardEnabled: event.target.checked })}
            />
            <span>
              확장 구간 워크포워드 검증 (선택)
              <span className="mt-1 block text-xs font-normal text-slate-300">
                과거 데이터에서 탐색·재학습 구간을 늘려가며 2개 이후 구간을 순서대로 확인합니다. 각 구간은 별도 실행되며 결과만으로 추천이나 미래 성과를 보장하지 않습니다.
              </span>
            </span>
          </label>
          {props.form.walkForwardEnabled ? (
            <div className="mt-4 grid gap-3 sm:grid-cols-2" data-testid="ss-walk-forward-settings">
              <label className="grid gap-1 text-sm text-slate-200" htmlFor="ss-walk-forward-ranking-group">
                평가 기준
                <select
                  id="ss-walk-forward-ranking-group"
                  data-testid="ss-walk-forward-ranking-group"
                  className={props.inputClass}
                  value={props.form.walkForwardRankingGroup}
                  disabled={props.inputDisabled}
                  onChange={(event) => props.set("walkForwardRankingGroup", event.target.value as StrategySearchOperatorFormState["walkForwardRankingGroup"])}
                >
                  <option value="safe_execution_price_v1">기본 가격 체결 기준</option>
                  <option value="event_sequence_execution_price_v1">이벤트 체결 기준</option>
                </select>
              </label>
              <p className="self-end text-xs text-slate-300" role="note">
                평가 기준은 결과를 비교하는 체결·비용 모델입니다. 두 구간의 데이터와 실험 한도는 아래 설정을 따르며, 실패한 기준을 통과로 바꾸지 않습니다.
              </p>
            </div>
          ) : null}
        </div>
        {!props.form.walkForwardEnabled ? <label className="flex items-start gap-3 text-sm font-medium text-slate-100">
          <input
            type="checkbox"
            data-testid="ss-heldout-enabled"
            className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
            checked={props.form.heldOutValidationEnabled}
            disabled={props.inputDisabled}
            onChange={(event) =>
              props.set("heldOutValidationEnabled", event.target.checked)
            }
          />
          <span>
            독립 검증 구간 예약 (선택)
            <span className="mt-1 block text-xs font-normal text-slate-300">
              탐색에 사용하지 않은 이후 기간을 예약합니다. 예약 구간은 탐색 점수·순위·합격 판정에 포함되지 않으며, 탐색 완료 후 후보 하나를 고정한 뒤 별도로 평가합니다.
            </span>
          </span>
        </label> : <p className="text-sm text-slate-200" role="note">첫 번째 테스트 구간은 워크포워드 일정에 따라 별도로 예약됩니다.</p>}
        {props.form.heldOutValidationEnabled || props.form.walkForwardEnabled ? (
          <div className="mt-4 grid gap-3 sm:grid-cols-2" data-testid="ss-heldout-date-fields">
            <label className="grid gap-1 text-sm text-slate-200" htmlFor="ss-heldout-from">
              {props.form.walkForwardEnabled ? "첫 번째 테스트 시작일" : "독립 검증 시작일"}
              <input
                id="ss-heldout-from"
                data-testid="ss-heldout-from"
                className={props.inputClass}
                type="date"
                max={new Date().toISOString().slice(0, 10)}
                value={props.form.heldOutFromDate}
                disabled={props.inputDisabled}
                aria-describedby="ss-heldout-guidance"
                onChange={(event) => props.set("heldOutFromDate", event.target.value)}
              />
            </label>
            <label className="grid gap-1 text-sm text-slate-200" htmlFor="ss-heldout-to">
              {props.form.walkForwardEnabled ? "첫 번째 테스트 종료일" : "독립 검증 종료일"}
              <input
                id="ss-heldout-to"
                data-testid="ss-heldout-to"
                className={props.inputClass}
                type="date"
                max={new Date().toISOString().slice(0, 10)}
                value={props.form.heldOutToDate}
                disabled={props.inputDisabled}
                aria-describedby="ss-heldout-guidance"
                onChange={(event) => props.set("heldOutToDate", event.target.value)}
              />
            </label>
            {!props.form.walkForwardEnabled ? <label className="flex items-center gap-2 text-sm text-slate-200 sm:col-span-2">
              <input
                type="checkbox"
                data-testid="ss-heldout-multiple-enabled"
                className="h-4 w-4 accent-[var(--accent)]"
                checked={props.form.heldOutSecondPeriodEnabled}
                disabled={props.inputDisabled}
                onChange={(event) => props.set("heldOutSecondPeriodEnabled", event.target.checked)}
              />
              검증 기간을 하나 더 예약해 구간별 결과를 확인
            </label> : null}
            {props.form.walkForwardEnabled || props.form.heldOutSecondPeriodEnabled ? (
              <>
                <label className="grid gap-1 text-sm text-slate-200" htmlFor="ss-heldout-second-from">
                  {props.form.walkForwardEnabled ? "두 번째 테스트 시작일" : "두 번째 검증 시작일"}
                  <input
                    id="ss-heldout-second-from"
                    data-testid="ss-heldout-second-from"
                    className={props.inputClass}
                    type="date"
                    max={new Date().toISOString().slice(0, 10)}
                    value={props.form.heldOutSecondFromDate}
                    disabled={props.inputDisabled}
                    aria-describedby="ss-heldout-guidance"
                    onChange={(event) => props.set("heldOutSecondFromDate", event.target.value)}
                  />
                </label>
                <label className="grid gap-1 text-sm text-slate-200" htmlFor="ss-heldout-second-to">
                  {props.form.walkForwardEnabled ? "두 번째 테스트 종료일" : "두 번째 검증 종료일"}
                  <input
                    id="ss-heldout-second-to"
                    data-testid="ss-heldout-second-to"
                    className={props.inputClass}
                    type="date"
                    max={new Date().toISOString().slice(0, 10)}
                    value={props.form.heldOutSecondToDate}
                    disabled={props.inputDisabled}
                    aria-describedby="ss-heldout-guidance"
                    onChange={(event) => props.set("heldOutSecondToDate", event.target.value)}
                  />
                </label>
              </>
            ) : null}
            <p
              id="ss-heldout-guidance"
              data-testid="ss-heldout-guidance"
              className="text-xs text-slate-300 sm:col-span-2"
              role="note"
            >
              {props.form.walkForwardEnabled
                ? "탐색 구간 다음의 과거 검증 날짜 두 개를 시간순으로 선택하세요. 두 번째 학습 구간은 첫 번째 테스트 구간까지 확장됩니다. 모든 구간을 별도로 실행하며 추천을 보장하지 않습니다."
                : "탐색 기간 이후의 서로 겹치지 않는 기간을 시간순으로 선택하세요. 각 구간 결과를 따로 확인합니다. 예약은 추천을 보장하지 않으며, 다중 기간 검증은 walk-forward 평가가 아닙니다. 표본이 부족하면 충분한 근거 없음으로 표시됩니다."}
            </p>
            {props.err("heldOutValidationWindow") ? (
              <p className="text-xs text-red-300 sm:col-span-2" role="alert">
                {props.err("heldOutValidationWindow")}
              </p>
            ) : null}
          </div>
        ) : null}
      </section>

      <ValidationBand
        band="risk"
        enterIndex={2}
        sectionId="ss-section-risk"
        srTitle="위험 · 레버리지"
        automaticTargetMode={props.automaticTargetMode}
      >
        <ValidationField
          id="ss-leverage-mode"
          label="레버리지"
          helpFieldId="leverageMode"
          origin="editable"
        >
          <select
            id="ss-leverage-mode"
            data-testid="ss-leverage-mode"
            className={props.inputClass}
            value={props.form.leverageMode}
            disabled={props.inputDisabled}
            onChange={(e) =>
              props.set("leverageMode", e.target.value as LeverageModeId)
            }
          >
            <option value="automatic">자동 추천</option>
            <option value="fixed">고정</option>
            <option value="range">범위 탐색</option>
            <option value="disabled">사용 안 함</option>
          </select>
        </ValidationField>
        {props.form.leverageMode === "fixed" ? (
          <ValidationField id="ss-leverage-fixed" label="고정 배율">
            <input
              id="ss-leverage-fixed"
              data-testid="ss-leverage-fixed"
              className={props.inputClass}
              type="number"
              min={1}
              max={20}
              step={1}
              value={props.form.leverageFixed}
              disabled={props.inputDisabled}
              onChange={(e) => props.set("leverageFixed", e.target.value)}
            />
          </ValidationField>
        ) : null}
        {props.form.leverageMode === "range" ||
        props.form.leverageMode === "automatic" ? (
          <div
            className="ss-step4-leverage-minmax-row sm:col-span-2 xl:col-span-3"
            data-testid="ss-step4-leverage-minmax-row"
          >
            <ValidationField id="ss-leverage-min" label="최소 배율">
              <input
                id="ss-leverage-min"
                data-testid="ss-leverage-min"
                className={props.inputClass}
                type="number"
                min={1}
                max={20}
                value={props.form.leverageMin}
                disabled={props.inputDisabled}
                onChange={(e) => props.set("leverageMin", e.target.value)}
              />
            </ValidationField>
            <ValidationField id="ss-leverage-max" label="최대 배율">
              <input
                id="ss-leverage-max"
                data-testid="ss-leverage-max"
                className={props.inputClass}
                type="number"
                min={1}
                max={20}
                value={props.form.leverageMax}
                disabled={props.inputDisabled}
                onChange={(e) => props.set("leverageMax", e.target.value)}
              />
            </ValidationField>
          </div>
        ) : null}
        {props.form.leverageMode === "disabled" ? (
          <p className="text-sm text-slate-400 sm:col-span-2 xl:col-span-3">
            레버리지 사용 안 함 — 모든 후보를 1x로 고정합니다.
          </p>
        ) : null}
        <div className="ss-step4-leverage-stack sm:col-span-2 xl:col-span-3">
          <Step4LeverageRangeVisual
            leverageMode={props.form.leverageMode}
            leverageFixed={props.form.leverageFixed}
            leverageMin={props.form.leverageMin}
            leverageMax={props.form.leverageMax}
          />
          <p
            className="ss-guided-notice ss-guided-notice--compact"
            data-testid="ss-leverage-warning"
            role="note"
          >
            레버리지는 수익과 손실을 동시에 확대합니다.
          </p>
        </div>
        {props.automaticTargetMode ? null : (
          <>
            <ValidationField
              id="ss-max-mdd"
              label="최대 허용 낙폭"
              error={props.err("maxMdd")}
              origin={
                props.form.mddPreset === "custom" ? "editable" : "preset"
              }
            >
              <select
                id="ss-max-mdd"
                data-testid="ss-max-mdd"
                className={props.inputClass}
                value={props.form.mddPreset}
                disabled={props.inputDisabled}
                onChange={(e) =>
                  props.applyMddPreset(e.target.value as MddPresetId)
                }
              >
                <option value="10">10%</option>
                <option value="15">15%</option>
                <option value="20">20%</option>
                <option value="25">25%</option>
                <option value="custom">직접 설정</option>
              </select>
            </ValidationField>
            {props.form.mddPreset === "custom" ? (
              <ValidationField
                id="ss-max-mdd-custom"
                label="최대 낙폭(%)"
                error={props.err("maxMdd")}
                hint="예: 15 = 15%"
              >
                <input
                  id="ss-max-mdd-custom"
                  data-testid="ss-max-mdd-custom"
                  className={props.inputClass}
                  type="number"
                  step="0.01"
                  value={props.form.maxMdd}
                  disabled={props.inputDisabled}
                  onChange={(e) => props.set("maxMdd", e.target.value)}
                />
              </ValidationField>
            ) : null}
          </>
        )}
      </ValidationBand>

      <ValidationBand
        band="cost"
        enterIndex={3}
        sectionId="ss-section-cost-guided"
        srTitle="거래 비용"
        automaticTargetMode={props.automaticTargetMode}
      >
        <div className="ss-step4-cost-group md:col-span-2 xl:col-span-3">
          <div className="ss-step4-cost-group__rates">
            <ValidationField
              id="ss-fee"
              label="수수료율"
              helpFieldId="feeRate"
              error={props.err("feeRate")}
            >
              <input
                id="ss-fee"
                data-testid="ss-fee"
                className={props.inputClass}
                type="number"
                step="0.0001"
                value={props.form.feeRate}
                disabled={props.inputDisabled}
                onChange={(e) => props.set("feeRate", e.target.value)}
              />
              {feeHint ? (
                <span className="ss-step4-rate-hint">≈ {feeHint}</span>
              ) : null}
            </ValidationField>
            <ValidationField
              id="ss-slippage"
              label="슬리피지율"
              helpFieldId="slippageRate"
              error={props.err("slippageRate")}
            >
              <input
                id="ss-slippage"
                data-testid="ss-slippage"
                className={props.inputClass}
                type="number"
                step="0.0001"
                value={props.form.slippageRate}
                disabled={props.inputDisabled}
                onChange={(e) => props.set("slippageRate", e.target.value)}
              />
              {slipHint ? (
                <span className="ss-step4-rate-hint">≈ {slipHint}</span>
              ) : null}
            </ValidationField>
          </div>
          <div
            className="ss-step4-setting-card ss-step4-setting-card--toggle ss-step4-cost-stress"
            data-state={props.form.stressEnabled ? "enabled" : "disabled"}
          >
            <label className="ss-step4-setting-card__toggle ss-field-label flex items-center gap-2.5">
              <input
                data-testid="ss-stress-enabled"
                type="checkbox"
                className="h-4 w-4 accent-[var(--accent)]"
                checked={props.form.stressEnabled}
                disabled={props.inputDisabled}
                onChange={(e) => props.set("stressEnabled", e.target.checked)}
              />
              <span className="ss-step4-setting-card__toggle-label">
                {COST_STRESS_LABEL}
              </span>
              <StrategySearchFieldHelp fieldId="stressEnabled" />
            </label>
            <p className="ss-helper ss-step4-cost-stress__help">{COST_STRESS_HELP}</p>
          </div>
        </div>
      </ValidationBand>
    </div>
  );
}
