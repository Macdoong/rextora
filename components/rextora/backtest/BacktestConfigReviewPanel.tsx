"use client";

import type { CanonicalBacktestConfigResolution } from "@/src/lib/rextora/backtest/canonicalBacktestConfig";
import { formatDecimalRateAsPercentLabel } from "@/src/lib/rextora/backtest/costAssumptions";
import { displayTimeframeLabel, formatShortHash } from "@/src/lib/rextora/displayLabels";

/**
 * Read-only pre-submission configuration review matching the exact Backtest
 * API request payload. Renders an explicit blocking alert when canonical
 * strategy configuration is missing, invalid, or contradictory.
 */
export function BacktestConfigReviewPanel({
  resolution,
}: {
  resolution: CanonicalBacktestConfigResolution;
}) {
  return (
    <section
      className="w-full basis-full rounded-xl border border-slate-700/80 bg-slate-900/70 p-4 text-sm text-slate-100"
      data-testid="backtest-config-review"
      aria-label="실행 설정 검토"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-100">실행 설정 검토</h2>
        {resolution.ok ? (
          <span
            className="font-mono text-xs text-slate-300"
            data-testid="backtest-review-config-fingerprint"
          >
            설정 지문: {resolution.config.configurationFingerprint}
          </span>
        ) : null}
      </div>
      {resolution.ok ? (
        <dl className="grid gap-x-5 gap-y-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          <div>
            <dt className="text-xs text-slate-400">전략</dt>
            <dd className="font-medium text-slate-100" data-testid="backtest-review-strategy">
              {resolution.config.strategyName}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">원본 후보</dt>
            <dd
              className="break-all font-mono text-xs text-slate-200"
              data-testid="backtest-review-source-candidate"
            >
              {resolution.config.sourceCandidateId ?? "직접 등록 전략"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">파라미터 지문</dt>
            <dd
              className="font-mono text-xs text-slate-200"
              data-testid="backtest-review-fingerprint"
            >
              {resolution.config.parameterFingerprint
                ? formatShortHash(resolution.config.parameterFingerprint)
                : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">시장 · 타임프레임</dt>
            <dd className="text-slate-100" data-testid="backtest-review-market">
              {resolution.config.symbol} · {displayTimeframeLabel(resolution.config.timeframe)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">평가 기간</dt>
            <dd className="text-slate-100" data-testid="backtest-review-period">
              {resolution.config.fromDate} → {resolution.config.toDate}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">초기 자본</dt>
            <dd className="tabular-nums text-slate-100" data-testid="backtest-review-balance">
              {resolution.config.balance.toLocaleString("en-US")} USDT
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">포지션 비중</dt>
            <dd
              className="tabular-nums text-slate-100"
              data-testid="backtest-review-base-bal-pct"
            >
              {resolution.config.baseBalPct != null
                ? `${(resolution.config.baseBalPct * 100).toFixed(2)}% (${resolution.config.baseBalPct})`
                : "전략 정의 기준"}
              {resolution.config.positionSizing.useVolTarget
                ? " · 변동성 타깃"
                : ""}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">동적 레버리지</dt>
            <dd
              className="tabular-nums text-slate-100"
              data-testid="backtest-review-leverage"
            >
              {resolution.config.dynamicLeverage.enabled
                ? `활성 (${resolution.config.dynamicLeverage.levMin ?? "—"}x–${resolution.config.dynamicLeverage.levMax ?? "—"}x · 기본 ${resolution.config.dynamicLeverage.levBase ?? "—"}x)`
                : "고정"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">수수료</dt>
            <dd className="tabular-nums text-slate-100" data-testid="backtest-review-fee">
              {formatDecimalRateAsPercentLabel(resolution.config.feeRate)} ({resolution.config.feeRate})
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">슬리피지</dt>
            <dd
              className="tabular-nums text-slate-100"
              data-testid="backtest-review-slippage"
            >
              {formatDecimalRateAsPercentLabel(resolution.config.slippageRate)} ({resolution.config.slippageRate})
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">스프레드</dt>
            <dd className="tabular-nums text-slate-100" data-testid="backtest-review-spread">
              {resolution.config.applySpread ? "적용" : "미적용"} ·{" "}
              {formatDecimalRateAsPercentLabel(resolution.config.spreadRate)} ({resolution.config.spreadRate})
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">펀딩비</dt>
            <dd className="tabular-nums text-slate-100" data-testid="backtest-review-funding">
              {resolution.config.applyFunding ? "적용" : "미적용"} ·{" "}
              {formatDecimalRateAsPercentLabel(resolution.config.fundingRate)} ({resolution.config.fundingRate})
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">비용 가드</dt>
            <dd
              className="tabular-nums text-slate-100"
              data-testid="backtest-review-cost-guard-k"
            >
              {resolution.config.costGuardEnabled ? "활성" : "비활성"} · k={resolution.config.costGuardK}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-400">비용 스트레스 배수</dt>
            <dd
              className="tabular-nums text-slate-100"
              data-testid="backtest-review-cost-stress"
            >
              {resolution.config.costStressMultipliers.map((m) => `${m}x`).join(", ")}
            </dd>
          </div>
        </dl>
      ) : (
        <div
          className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-100"
          role="alert"
          data-testid="backtest-config-validation-error"
        >
          <p className="font-medium">
            정본 실행 설정 검증 실패로 백테스트 실행이 차단되었습니다 ({resolution.code}).
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-rose-200">
            {resolution.errors.map((err) => (
              <li key={err}>{err}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
