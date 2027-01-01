import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { admitAndTrackExecution } from "@/src/lib/rextora/runtimeMaintenanceGate";
import { rextoraDataRoot } from "@/src/lib/rextora/storage/runtimePaths";
import {
  BacktestPipelineError,
  runAndSaveBacktest,
  runConfiguredBacktest,
} from "@/src/lib/rextora/backtest/backtestRunner";
import {
  deleteSavedBacktest,
  getSavedBacktest,
  listSavedBacktests,
  listSavedBacktestsForStrategy,
} from "@/src/lib/rextora/backtest/backtestStore";
import {
  createBacktestExecutionJob,
  getBacktestExecutionJob,
  isBacktestExecutionWorkerAlive,
} from "@/src/lib/rextora/backtest/backtestExecutionJobStore";
import { runBacktestExecutionJob } from "@/src/lib/rextora/backtest/backtestExecutionJobRunner";
import {
  ensureStrategyStore,
  getStrategyById,
} from "@/src/lib/rextora/strategy/strategyStore";
import type { BacktestConfig, SavedBacktestResult } from "@/src/lib/rextora/backtest/backtestTypes";
import { DEFAULT_BACKTEST_BALANCE } from "@/src/lib/rextora/backtest/backtestDefaults";
import {
  CostAssumptionsError,
  DEFAULT_COST_STRESS_MULTIPLIERS,
  normalizeCostAssumptions,
  resolveEffectiveRates,
} from "@/src/lib/rextora/backtest/costAssumptions";
import { validateBacktestConfigOverrides } from "@/src/lib/rextora/backtest/canonicalBacktestConfig";
import { deriveCanonicalBacktestDefaultsForApi } from "@/src/lib/rextora/backtest/canonicalBacktestProfileServer";
import {
  HistoricalCandleLoadError,
  loadHistoricalCandles,
} from "@/src/lib/rextora/data/historicalCandleLoader";
import { BACKTEST_DATA_COVERAGE_INSUFFICIENT } from "@/src/lib/rextora/backtest/backtestDataCoverage";
import { probeAvailableCandleDateRange } from "@/src/lib/rextora/backtest/availableCandleRange";
import { isValidBacktestTimestamp, resolveEffectiveEndFromOpenTime } from "@/src/lib/rextora/backtest/backtestDateRange";
import { resolveChartEvidence } from "@/src/lib/rextora/backtest/chartEvidenceStore";
import {
  configuredBacktestSymbols,
  isSymbolAllowedForStrategy,
  resolveStrategySymbolCompatibility,
} from "@/src/lib/rextora/backtest/strategySymbolCompatibility";
import type { StoredStrategyV1 } from "@/src/lib/rextora/strategy/definition/bridge";
import { storedToDefinition } from "@/src/lib/rextora/strategy/definition/bridge";
import { computeStrategyHash } from "@/src/lib/rextora/strategy/strategyHash";
import { requireAuthenticatedUser, requirePermission } from "@/src/lib/rextora/auth/requireUser";
import {
  canExecuteStoredStrategy,
  canMutateOwnedResource,
  canReadOwnedResource,
  canReadStoredStrategy,
} from "@/src/lib/rextora/auth/searchResourceAccess";

function customerBacktestRecord(run: SavedBacktestResult): Omit<SavedBacktestResult, "agentExecutionRef"> {
  const projected = { ...run };
  delete projected.agentExecutionRef;
  return projected;
}

function backtestStoreUnavailableResponse() {
  return NextResponse.json(
    {
      ok: false,
      error: "백테스트 기록을 확인할 수 없습니다. 저장소 점검이 필요합니다.",
      code: "BACKTEST_STORE_UNAVAILABLE",
    },
    { status: 503 },
  );
}

export async function GET(request: Request) {
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;

  const { searchParams } = new URL(request.url);
  const strategyId = searchParams.get("strategyId");
  const runId = searchParams.get("runId") ?? searchParams.get("id");
  const jobId = searchParams.get("jobId");
  const dataRange = searchParams.get("dataRange");
  const hydrateChart =
    searchParams.get("hydrateChart") === "1" ||
    searchParams.get("hydrateChart") === "true";
  if (jobId) {
    const job = getBacktestExecutionJob(jobId, auth.user.userId);
    if (!job) {
      return NextResponse.json(
        { ok: false, error: "백테스트 작업을 찾을 수 없습니다.", code: "BACKTEST_JOB_NOT_FOUND" },
        { status: 404 },
      );
    }
    return NextResponse.json({
      ok: true,
      data: {
        id: job.id,
        // Project a provably dead owner as interrupted without mutating from GET.
        // The owner can then repeat the idempotent POST to reclaim the job.
        status: (() => {
          const dead = isBacktestExecutionWorkerAlive(job.workerPid, job.workerHostId) === false;
          if (job.status === "cancel_requested" && dead) return "cancelled";
          if ((job.status === "running" || job.status === "finalizing") && dead) return "interrupted";
          return job.status;
        })(),
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
        startedAt: job.startedAt,
        completedAt: job.completedAt,
        attemptCount: job.attemptCount,
        symbols: [...job.config.symbols],
        inputSnapshotsReady: Object.keys(job.snapshots),
        savedRunId: job.savedRunId,
        errorCode: job.errorCode,
      },
    });
  }
  if (dataRange === "1" || dataRange === "true") {
    const symbol = (searchParams.get("symbol") ?? "BTCUSDT").toUpperCase();
    const timeframe = searchParams.get("timeframe") ?? "15m";
    const range = await probeAvailableCandleDateRange(symbol, timeframe);
    if (!range) {
      return NextResponse.json(
        {
          ok: false,
          error: "사용 가능한 캔들 기간을 조회하지 못했습니다.",
          code: "DATA_RANGE_UNAVAILABLE",
        },
        { status: 502 },
      );
    }
    return NextResponse.json({ ok: true, data: range });
  }
  if (runId) {
    let one: SavedBacktestResult | null;
    try {
      one = getSavedBacktest(runId);
    } catch {
      return backtestStoreUnavailableResponse();
    }
    if (!one || !canReadOwnedResource(auth.user, one)) {
      return NextResponse.json(
        { ok: false, error: "저장된 백테스트 실행을 찾을 수 없습니다." },
        { status: 404 },
      );
    }
    if (!hydrateChart) {
      return NextResponse.json({ ok: true, data: customerBacktestRecord(one) });
    }
    // Prefer persisted sidecar evidence (own path or chartEvidenceRef).
    // Never re-executes strategy or places orders.
    const evidence = resolveChartEvidence({
      runId,
      chartEvidenceRef: one.chartEvidenceRef,
    });
    if (evidence && evidence.candles.length > 0) {
      return NextResponse.json({
        ok: true,
        data: {
          run: customerBacktestRecord(one),
          chartCandles: evidence.candles,
          equityCurve: evidence.equityCurve,
          drawdownCurve: evidence.drawdownCurve,
          chartSamplingApplied: evidence.chartSamplingApplied,
          processedCandleCount: evidence.processedCandleCount,
          chartSource: "persisted" as const,
          reproducibilityGuaranteed: true,
        },
      });
    }
    // Legacy runs: best-effort remote hydrate (not guaranteed identical).
    try {
      const symbol = (one.config.symbols?.[0] ?? one.report.symbol ?? "BTCUSDT").toUpperCase();
      const fromOpenTime =
        one.config.fromOpenTime ??
        (one.report.actualFirstCandleTime
          ? Date.parse(one.report.actualFirstCandleTime)
          : one.report.fromDate
            ? Date.parse(`${one.report.fromDate}T00:00:00.000Z`)
            : NaN);
      const toOpenTime =
        one.config.toOpenTime ??
        (one.report.actualLastCandleTime
          ? Date.parse(one.report.actualLastCandleTime)
          : one.report.toDate
            ? Date.parse(`${one.report.toDate}T23:59:59.999Z`)
            : NaN);
      if (!Number.isFinite(fromOpenTime) || !Number.isFinite(toOpenTime)) {
        return NextResponse.json(
          {
            ok: false,
            error: "저장된 실행에 차트 복원에 필요한 기간이 없습니다.",
            code: "CHART_HYDRATE_RANGE_MISSING",
            data: {
              run: customerBacktestRecord(one),
              chartCandles: [],
              equityCurve: [],
              chartSamplingApplied: false,
              processedCandleCount: 0,
              chartSource: "legacy_remote_hydrate" as const,
              reproducibilityGuaranteed: false,
            },
          },
          { status: 422 },
        );
      }
      const loaded = await loadHistoricalCandles({
        symbol,
        timeframe: one.config.timeframe,
        fromOpenTime,
        toOpenTime,
      });
      return NextResponse.json({
        ok: true,
        data: {
          run: customerBacktestRecord(one),
          chartCandles: loaded.candles,
          equityCurve: [],
          chartSamplingApplied: false,
          processedCandleCount: loaded.candles.length,
          chartSource: "legacy_remote_hydrate" as const,
          reproducibilityGuaranteed: false,
          reproducibilityWarningKo:
            "이 실행에는 저장된 차트 증거가 없어 원격 데이터로 복원했습니다. 캔들·자산곡선이 당시와 완전히 같지 않을 수 있습니다.",
        },
      });
    } catch (error) {
      const message =
        error instanceof HistoricalCandleLoadError
          ? error.userMessage
          : error instanceof Error
            ? error.message
            : "차트 캔들을 불러오지 못했습니다.";
      return NextResponse.json(
        {
          ok: false,
          error: message,
          code: "CHART_HYDRATE_FAILED",
          data: {
            run: customerBacktestRecord(one),
            chartCandles: [],
            equityCurve: [],
            chartSamplingApplied: false,
            processedCandleCount: 0,
            chartSource: "legacy_remote_hydrate" as const,
            reproducibilityGuaranteed: false,
          },
        },
        { status: 502 },
      );
    }
  }
  if (strategyId) {
    let strategy;
    try {
      strategy = getStrategyById(strategyId);
    } catch {
      strategy = null;
    }
    if (!strategy || !canReadStoredStrategy(auth.user, strategy)) {
      return NextResponse.json(
        { ok: false, error: "전략을 찾을 수 없습니다." },
        { status: 404 },
      );
    }
    const symbolFilter = searchParams.get("symbol");
    const allSymbols = searchParams.get("allSymbols") === "1";
    let runs: SavedBacktestResult[];
    try {
      runs = listSavedBacktestsForStrategy(strategyId, 40, {
        symbol: allSymbols ? null : symbolFilter,
        strict: true,
      }).filter((run) => canReadOwnedResource(auth.user, run));
    } catch {
      return backtestStoreUnavailableResponse();
    }
    return NextResponse.json({
      ok: true,
      data: runs.map(customerBacktestRecord),
    });
  }
  let visible: SavedBacktestResult[];
  try {
    visible = listSavedBacktests(200, { strict: true })
      .filter((run) => canReadOwnedResource(auth.user, run))
      .slice(0, 30);
  } catch {
    return backtestStoreUnavailableResponse();
  }
  return NextResponse.json({ ok: true, data: visible.map(customerBacktestRecord) });
}

/** Cap equity points for chart payload; preserve first + last. Trades are never truncated. */
function sampleEquityCurve(equity: number[], limit = 800): number[] {
  if (equity.length <= limit) return equity;
  const step = Math.ceil(equity.length / limit);
  const sampled: number[] = [];
  for (let i = 0; i < equity.length; i += step) {
    sampled.push(equity[i]);
  }
  const last = equity[equity.length - 1];
  if (sampled[sampled.length - 1] !== last) sampled.push(last);
  return sampled;
}

function serializeSymbolResult(
  r: Awaited<ReturnType<typeof runConfiguredBacktest>>["symbolResults"][number],
) {
  return {
    symbol: r.symbol,
    status: r.status,
    error: r.error ?? null,
    report: r.report,
    /** Full canonical ledger — do not slice; timeline/coverage need every trade. */
    trades: r.trades,
    tradesReturned: r.trades.length,
    equityCurve: sampleEquityCurve(r.equityCurve),
    candles: r.chartCandles,
    chartCandles: r.chartCandles,
    chartSamplingApplied: r.chartSamplingApplied,
    processedCandleCount: r.processedCandleCount,
  };
}

export async function POST(request: Request) {
  const auth = requirePermission(request, "backtest:run");
  if (!auth.ok) return auth.response;
  const started = Date.now();
  ensureStrategyStore();
  try {
    const body = (await request.json()) as Partial<BacktestConfig> & {
      save?: boolean;
      asyncJob?: boolean;
      idempotencyKey?: string;
      action?: string;
      dataMode?: string;
      strategyHash?: string;
      ownerUserId?: unknown;
    };

    if (body.action === "live_order") {
      return NextResponse.json(
        {
          ok: false,
          error: "backtest cannot place live orders",
          code: "LIVE_ORDER_BLOCKED",
        },
        { status: 400 },
      );
    }

    if (!body.strategyId?.trim()) {
      return NextResponse.json(
        {
          ok: false,
          error: "strategyId가 필요합니다. SAFE로 자동 대체하지 않습니다.",
          code: "STRATEGY_ID_REQUIRED",
        },
        { status: 400 },
      );
    }

    let strategy;
    try {
      strategy = getStrategyById(body.strategyId);
    } catch {
      strategy = null;
    }
    if (!strategy || !canExecuteStoredStrategy(auth.user, strategy)) {
      return NextResponse.json(
        { ok: false, error: "전략을 찾을 수 없습니다.", code: "STRATEGY_NOT_FOUND" },
        { status: 404 },
      );
    }
    if (
      body.strategyHash &&
      (strategy.strategyHash ?? strategy.paramsHash) &&
      body.strategyHash !== (strategy.strategyHash ?? strategy.paramsHash)
    ) {
      return NextResponse.json(
        {
          ok: false,
          error: "전략 해시가 저장된 전략과 일치하지 않습니다.",
          code: "STRATEGY_HASH_MISMATCH",
        },
        { status: 400 },
      );
    }
    const nowMs = Date.now();
    if ((body.fromOpenTime != null && !isValidBacktestTimestamp(body.fromOpenTime)) ||
        (body.toOpenTime != null && !isValidBacktestTimestamp(body.toOpenTime))) {
      return NextResponse.json({ ok: false, error: "기간이 올바르지 않습니다.", code: "INVALID_DATE_RANGE" }, { status: 400 });
    }
    let effectiveToOpenTime = body.toOpenTime;
    if (body.toOpenTime != null) {
      const end = resolveEffectiveEndFromOpenTime(body.toOpenTime, nowMs);
      if (!end.ok) {
        return NextResponse.json(
          {
            ok: false,
            error: end.error,
            code: end.code,
          },
          { status: 400 },
        );
      }
      effectiveToOpenTime = end.endOpenTime;
    }
    if (
      body.fromOpenTime != null &&
      effectiveToOpenTime != null &&
      body.fromOpenTime >= effectiveToOpenTime
    ) {
      return NextResponse.json(
        {
          ok: false,
          error: "시작일은 종료일보다 이전이어야 합니다.",
          code: "INVALID_DATE_RANGE",
        },
        { status: 400 },
      );
    }

    const overrideValidation = validateBacktestConfigOverrides({
      balance: body.balance,
      feeRate: body.feeRate,
      slippageRate: body.slippageRate,
      applySpread: body.applySpread,
      spreadRate: body.spreadRate,
      applyFunding: body.applyFunding,
      fundingRate: body.fundingRate,
      costGuardK: body.costGuardK,
      baseBalPct: body.baseBalPct,
      costStressMultipliers: body.costStressMultipliers,
    });
    if (!overrideValidation.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: overrideValidation.error,
          code: overrideValidation.code,
        },
        { status: 400 },
      );
    }

    const canonicalResult = deriveCanonicalBacktestDefaultsForApi(strategy);
    if (!canonicalResult.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: canonicalResult.error,
          code: canonicalResult.code,
        },
        { status: 400 },
      );
    }
    const canonicalDefaults = canonicalResult.defaults;

    let costAssumptions;
    try {
      costAssumptions = normalizeCostAssumptions({
        feeRate: body.feeRate ?? canonicalDefaults.feeRate,
        slippageRate: body.slippageRate ?? canonicalDefaults.slippageRate,
        fundingRate: body.fundingRate ?? canonicalDefaults.fundingRate,
        applyFunding: body.applyFunding ?? canonicalDefaults.applyFunding,
        applySpread: body.applySpread ?? canonicalDefaults.applySpread,
        spreadRate: body.spreadRate ?? canonicalDefaults.spreadRate,
        costGuardK: body.costGuardK ?? canonicalDefaults.costGuardK,
      });
    } catch (error) {
      const message =
        error instanceof CostAssumptionsError
          ? error.message
          : "비용 가정이 유효하지 않습니다.";
      return NextResponse.json(
        { ok: false, error: message, code: "INVALID_COST_ASSUMPTIONS" },
        { status: 400 },
      );
    }
    const rates = resolveEffectiveRates(costAssumptions);

    const config: BacktestConfig = {
      strategyId: body.strategyId,
      symbols: body.symbols?.length ? body.symbols : ["BTCUSDT"],
      timeframe:
        body.timeframe ??
        (strategy.timeframe !== "unknown" ? strategy.timeframe : "15m"),
      fromOpenTime: body.fromOpenTime,
      toOpenTime: effectiveToOpenTime,
      balance: body.balance ?? canonicalDefaults.balance ?? DEFAULT_BACKTEST_BALANCE,
      feeRate: rates.feeRate,
      slippageRate: rates.slippageRate,
      fundingRate: rates.fundingRate,
      applyFunding: rates.applyFunding,
      applySpread: rates.applySpread,
      spreadRate: rates.spreadRate,
      costStressMultipliers:
        body.costStressMultipliers !== undefined
          ? [...body.costStressMultipliers]
          : canonicalDefaults.costStressMultipliers?.length
            ? [...canonicalDefaults.costStressMultipliers]
            : [...DEFAULT_COST_STRESS_MULTIPLIERS],
      costGuardK: rates.costGuardK,
      costAssumptions,
      baseBalPct: body.baseBalPct ?? canonicalDefaults.baseBalPct,
      maxConcurrent: body.maxConcurrent,
      dataMode: "binance",
    };

    const provider = configuredBacktestSymbols();
    const requestedSymbols = config.symbols.map((s) => s.toUpperCase());
    for (const sym of requestedSymbols) {
      if (!provider.includes(sym)) {
        return NextResponse.json(
          {
            ok: false,
            error: `${sym}은(는) 설정된 마켓 데이터에서 지원하지 않습니다.`,
            code: "SYMBOL_UNSUPPORTED",
          },
          { status: 400 },
        );
      }
      if (
        !isSymbolAllowedForStrategy(
          strategy as StoredStrategyV1,
          sym,
          provider,
        )
      ) {
        const compat = resolveStrategySymbolCompatibility(
          strategy as StoredStrategyV1,
          provider,
        );
        return NextResponse.json(
          {
            ok: false,
            error:
              compat.reasonKo ??
              `${sym}은(는) 이 전략에서 사용할 수 없습니다.`,
            code: "SYMBOL_STRATEGY_INCOMPATIBLE",
          },
          { status: 400 },
        );
      }
    }
    config.symbols = requestedSymbols;

    if (body.asyncJob === true) {
      if (body.save !== true) {
        return NextResponse.json(
          { ok: false, error: "복구 가능한 백테스트 작업은 저장 실행만 지원합니다.", code: "BACKTEST_JOB_SAVE_REQUIRED" },
          { status: 400 },
        );
      }
      const canonicalStrategyHash =
        strategy.strategyHash && /^[a-f0-9]{64}$/.test(strategy.strategyHash)
          ? strategy.strategyHash
          : computeStrategyHash(storedToDefinition(strategy as StoredStrategyV1));
      const queueAdmitted = admitAndTrackExecution("backtest-enqueue", body.idempotencyKey ?? "enqueue");
      if (!queueAdmitted.allowed) {
        return NextResponse.json({ ok: false, error: queueAdmitted.message, code: queueAdmitted.code }, { status: 503 });
      }
      let created: ReturnType<typeof createBacktestExecutionJob>;
      try {
        created = createBacktestExecutionJob({
          ownerUserId: auth.user.userId,
          idempotencyKey: body.idempotencyKey ?? "",
          strategyHash: canonicalStrategyHash,
          config,
        });
      } catch (error) {
        const code = error instanceof Error && "code" in error ? String(error.code) : "BACKTEST_JOB_CREATE_FAILED";
        return NextResponse.json(
          { ok: false, error: error instanceof Error ? error.message : "백테스트 작업을 만들지 못했습니다.", code },
          { status: code === "IDEMPOTENCY_CONFLICT" || code === "UNRESOLVED_MATCHING_BACKTEST" ? 409 : code === "OWNER_PENDING_LIMIT" ? 429 : 400 },
        );
      } finally {
        queueAdmitted.finish();
      }
      // Default mode preserves the existing inline execution behavior. A
      // dedicated worker deployment can set this route to external_worker and
      // run the separate poller against the same durable store volume.
      if (process.env.REXTORA_BACKTEST_EXECUTION_MODE !== "external_worker") {
        void runBacktestExecutionJob(created.job.id, auth.user.userId).catch(() => undefined);
      }
      return NextResponse.json({
        ok: true,
        data: {
          id: created.job.id,
          status: created.job.status,
          created: created.created,
          statusUrl: `/api/rextora/backtest/run?jobId=${encodeURIComponent(created.job.id)}`,
        },
      }, { status: 202 });
    }

    const explicitIdempotencyKey =
      body.idempotencyKey?.trim() || request.headers.get("Idempotency-Key")?.trim() || "";
    // D3: Durable idempotency replay requires persisted Backtest results (matching asyncJob contract).
    if (explicitIdempotencyKey && body.save !== true) {
      return NextResponse.json(
        {
          ok: false,
          error: "멱등 재실행 보호(idempotencyKey)는 저장 실행(save=true)에서만 지원됩니다.",
          code: "DIRECT_BACKTEST_IDEMPOTENCY_REQUIRES_SAVE",
        },
        { status: 400 },
      );
    }

    const directAdmitted = admitAndTrackExecution("backtest-direct", explicitIdempotencyKey || "inline");
    if (!directAdmitted.allowed) {
      return NextResponse.json({ ok: false, error: directAdmitted.message, code: directAdmitted.code }, { status: 503 });
    }

    const MAX_RECEIPT_BYTES = 16 * 1024;
    const stableJson = (value: unknown): string => {
      if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
      if (value && typeof value === "object") {
        const record = value as Record<string, unknown>;
        return `{${Object.keys(record).sort().map((k) => `${JSON.stringify(k)}:${stableJson(record[k])}`).join(",")}}`;
      }
      return JSON.stringify(value) ?? "null";
    };
    const isPidAlive = (pid: number): boolean => {
      if (!Number.isSafeInteger(pid) || pid <= 0) return false;
      try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
    };

    type DirectReceipt = {
      version: 1;
      ownerUserId: string;
      requestHash: string;
      status: "active" | "completed" | "failed" | "interrupted";
      pid: number;
      savedRunId: string | null;
      startedAt: string;
      finishedAt: string | null;
    };

    const readReceiptBounded = (fp: string): DirectReceipt | null => {
      let rfd: number | undefined;
      try {
        const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
        rfd = fs.openSync(fp, flags);
        const st = fs.fstatSync(rfd);
        if (!st.isFile() || st.size > MAX_RECEIPT_BYTES) return null;
        const parsed = JSON.parse(fs.readFileSync(rfd, "utf8")) as DirectReceipt;
        if (parsed.version !== 1 || !parsed.ownerUserId || !parsed.requestHash || !parsed.status) return null;
        return parsed;
      } catch {
        return null;
      } finally {
        if (rfd !== undefined) { try { fs.closeSync(rfd); } catch {} }
      }
    };

    const writeReceiptAtomic = (fp: string, rec: DirectReceipt) => {
      fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
      const tmp = `${fp}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
      try {
        fs.writeFileSync(tmp, JSON.stringify(rec, null, 2) + "\n", { mode: 0o600 });
        fs.renameSync(tmp, fp);
      } catch (err) {
        try { fs.unlinkSync(tmp); } catch {}
        throw err;
      }
    };

    let shouldReleaseLease = true;
    let receiptPath: string | null = null;
    let receiptClaimed = false;
    let requestHash: string | null = null;

    const result = await (async () => {
      try {
        if (explicitIdempotencyKey) {
          const canonicalStrategyHash =
            strategy.strategyHash && /^[a-f0-9]{64}$/.test(strategy.strategyHash)
              ? strategy.strategyHash
              : computeStrategyHash(storedToDefinition(strategy as StoredStrategyV1));
          const keyDigest = crypto.createHash("sha256").update(JSON.stringify([auth.user.userId, explicitIdempotencyKey])).digest("hex");
          requestHash = crypto.createHash("sha256").update(stableJson({ strategyHash: canonicalStrategyHash, config, save: true })).digest("hex");
          receiptPath = path.join(rextoraDataRoot(), "backtests", "direct-idempotency", `${keyDigest}.json`);
          fs.mkdirSync(path.dirname(receiptPath), { recursive: true, mode: 0o700 });
          let fd: number | undefined;
          let fileCreatedByUs = false;
          try {
            fd = fs.openSync(receiptPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
            fileCreatedByUs = true;
            const initial: DirectReceipt = {
              version: 1,
              ownerUserId: auth.user.userId,
              requestHash,
              status: "active",
              pid: process.pid,
              savedRunId: null,
              startedAt: new Date().toISOString(),
              finishedAt: null,
            };
            fs.writeFileSync(fd, JSON.stringify(initial, null, 2) + "\n", "utf8");
            receiptClaimed = true;
          } catch (err) {
            const code = (err as NodeJS.ErrnoException).code;
            if (fileCreatedByUs) {
              // Partial write before business execution started: remove corrupt stub so lease releases cleanly.
              try { fs.closeSync(fd!); fd = undefined; } catch {}
              try { fs.unlinkSync(receiptPath); } catch {}
              throw err;
            }
            if (code !== "EEXIST") {
              throw err;
            }
            const existing = readReceiptBounded(receiptPath);
            if (!existing || existing.ownerUserId !== auth.user.userId) {
              return { earlyResponse: NextResponse.json({ ok: false, error: "이전 직접 백테스트 실행 상태를 확인할 수 없습니다.", code: "DIRECT_BACKTEST_OUTCOME_UNKNOWN" }, { status: 409 }) };
            }
            if (existing.requestHash !== requestHash) {
              return { earlyResponse: NextResponse.json({ ok: false, error: "동일한 idempotency 키가 다른 백테스트 입력으로 재사용되었습니다.", code: "IDEMPOTENCY_CONFLICT" }, { status: 409 }) };
            }
            if (existing.status === "completed" && existing.savedRunId) {
              let priorSaved: SavedBacktestResult | null = null;
              try {
                priorSaved = getSavedBacktest(existing.savedRunId);
              } catch {
                priorSaved = null;
              }
              if (priorSaved && canReadOwnedResource(auth.user, priorSaved)) {
                return {
                  earlyResponse: NextResponse.json({
                    ok: true,
                    idempotentReplay: true,
                    data: {
                      report: priorSaved.report,
                      trades: priorSaved.trades ?? [],
                      tradesReturned: priorSaved.trades?.length ?? 0,
                      equityCurve: sampleEquityCurve(
                        resolveChartEvidence({ runId: priorSaved.id, chartEvidenceRef: priorSaved.chartEvidenceRef })?.equityCurve ?? [],
                      ),
                      saved: customerBacktestRecord(priorSaved),
                      note: "No live orders are placed by backtest.",
                      dataSource: priorSaved.report.dataSource,
                    },
                    meta: {
                      source: priorSaved.report.dataSource,
                      durationMs: Date.now() - started,
                      cached: true,
                      updatedAt: new Date().toISOString(),
                    },
                  }),
                };
              }
              return { earlyResponse: NextResponse.json({ ok: false, error: "완료된 직접 백테스트 저장 결과를 확인할 수 없습니다.", code: "DIRECT_BACKTEST_OUTCOME_UNKNOWN" }, { status: 409 }) };
            }
            if (existing.status === "active" && isPidAlive(existing.pid)) {
              return { earlyResponse: NextResponse.json({ ok: false, error: "동일한 직접 백테스트가 이미 실행 중입니다.", code: "DIRECT_BACKTEST_IN_PROGRESS" }, { status: 409 }) };
            }
            if (existing.status === "active" && !isPidAlive(existing.pid)) {
              try {
                writeReceiptAtomic(receiptPath, { ...existing, status: "interrupted", finishedAt: new Date().toISOString() });
              } catch {
                // Keep outcome explicitly unknown even if interrupted marker update fails.
              }
            }
            return { earlyResponse: NextResponse.json({ ok: false, error: "이전 직접 백테스트 실행이 중단되었거나 실패했습니다.", code: "DIRECT_BACKTEST_OUTCOME_UNKNOWN" }, { status: 409 }) };
          } finally {
            if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
          }
        }

        let engineRes: Awaited<ReturnType<typeof runAndSaveBacktest>> | Awaited<ReturnType<typeof runConfiguredBacktest>>;
        try {
          engineRes = body.save
            ? await runAndSaveBacktest(config, { ownerUserId: auth.user.userId })
            : await runConfiguredBacktest(config);
        } catch (err) {
          if (receiptClaimed && receiptPath && requestHash) {
            try {
              writeReceiptAtomic(receiptPath, {
                version: 1,
                ownerUserId: auth.user.userId,
                requestHash,
                status: "failed",
                pid: process.pid,
                savedRunId: null,
                startedAt: new Date(started).toISOString(),
                finishedAt: new Date().toISOString(),
              });
            } catch {
              // Unknown terminal receipt state: retain lease so drain never reports false quiescence.
              shouldReleaseLease = false;
            }
          }
          throw err;
        }

        if (receiptClaimed && receiptPath && requestHash) {
          const saved = (engineRes as Awaited<ReturnType<typeof runAndSaveBacktest>>).saved;
          try {
            writeReceiptAtomic(receiptPath, {
              version: 1,
              ownerUserId: auth.user.userId,
              requestHash,
              status: "completed",
              pid: process.pid,
              savedRunId: saved.id,
              startedAt: new Date(started).toISOString(),
              finishedAt: new Date().toISOString(),
            });
          } catch {
            // D2: Business result was persisted, receipt publication failed — do NOT mark failed and do NOT release lease!
            shouldReleaseLease = false;
            return {
              earlyResponse: NextResponse.json(
                {
                  ok: false,
                  error: "백테스트 결과는 저장되었으나 멱등 영수증 발행에 실패하여 상태가 미확정입니다.",
                  code: "DIRECT_BACKTEST_RECEIPT_PUBLICATION_FAILED",
                  savedRunId: saved.id,
                },
                { status: 500 },
              ),
            };
          }
        }

        return { engineRes };
      } finally {
        if (shouldReleaseLease) {
          directAdmitted.finish();
        }
      }
    })();

    if ("earlyResponse" in result) {
      return result.earlyResponse;
    }
    const execResult = result.engineRes;
    const savedRun = body.save
      ? (execResult as Awaited<ReturnType<typeof runAndSaveBacktest>>).saved
      : null;

    return NextResponse.json({
      ok: true,
      data: {
        report: execResult.report,
        /** Full canonical ledger — never truncated (fixes May timeline cutoff). */
        trades: execResult.trades,
        tradesReturned: execResult.trades.length,
        equityCurve: sampleEquityCurve(execResult.equityCurve),
        candles: execResult.chartCandles,
        processedCandleCount: execResult.processedCandleCount,
        chartSamplingApplied: execResult.chartSamplingApplied,
        chartCandles: execResult.chartCandles,
        symbolResults: execResult.symbolResults.map(serializeSymbolResult),
        combinedReport: execResult.combinedReport,
        requestedSymbols: execResult.requestedSymbols,
        successSymbols: execResult.successSymbols,
        failedSymbols: execResult.failedSymbols,
        saved: savedRun ? customerBacktestRecord(savedRun) : null,
        note: "No live orders are placed by backtest.",
        dataSource: execResult.report.dataSource,
      },
      meta: {
        source: execResult.report.dataSource,
        durationMs: Date.now() - started,
        cached: false,
        updatedAt: new Date().toISOString(),
      },
    });
  } catch (error) {
    if (
      error instanceof BacktestPipelineError &&
      error.code === BACKTEST_DATA_COVERAGE_INSUFFICIENT
    ) {
      const payload = error.toJSON();
      return NextResponse.json(
        {
          ok: false,
          error: error.userMessage,
          code: BACKTEST_DATA_COVERAGE_INSUFFICIENT,
          details: payload,
          data: null,
          meta: {
            source: "rextora",
            durationMs: Date.now() - started,
            cached: false,
            updatedAt: new Date().toISOString(),
          },
        },
        { status: 422 },
      );
    }
    if (
      error instanceof BacktestPipelineError ||
      error instanceof HistoricalCandleLoadError
    ) {
      const payload =
        error instanceof BacktestPipelineError
          ? error.toJSON()
          : error.toJSON();
      return NextResponse.json(
        {
          ok: false,
          error: error.userMessage,
          code: error.code,
          details: payload,
          data: null,
          meta: {
            source: "rextora",
            durationMs: Date.now() - started,
            cached: false,
            updatedAt: new Date().toISOString(),
          },
        },
        { status: 422 },
      );
    }
    return NextResponse.json(
      {
        ok: false,
        error:
          error instanceof Error
            ? error.message
            : "백테스트를 실행하지 못했습니다.",
        code: "ENGINE_FAILURE",
        data: null,
        meta: {
          source: "rextora",
          durationMs: Date.now() - started,
          cached: false,
          updatedAt: new Date().toISOString(),
        },
      },
      { status: 500 },
    );
  }
}

/** Delete a saved Backtest Run. Never touches SAFE or live order endpoints. */
export async function DELETE(request: Request) {
  const auth = requirePermission(request, "backtest:run");
  if (!auth.ok) return auth.response;
  const { searchParams } = new URL(request.url);
  const runId = searchParams.get("runId") ?? searchParams.get("id");
  if (!runId) {
    return NextResponse.json(
      { ok: false, error: "runId가 필요합니다.", code: "MISSING_RUN_ID" },
      { status: 400 },
    );
  }
  const existing = getSavedBacktest(runId);
  if (!existing || !canMutateOwnedResource(auth.user, existing)) {
    return NextResponse.json(
      { ok: false, error: "저장된 백테스트 실행을 찾을 수 없습니다.", code: "NOT_FOUND" },
      { status: 404 },
    );
  }
  const result = deleteSavedBacktest(runId);
  if (!result.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: "백테스트 실행을 삭제하지 못했습니다.",
        code: result.reason ?? "DELETE_FAILED",
      },
      { status: 500 },
    );
  }
  return NextResponse.json({
    ok: true,
    data: {
      deletedRunId: runId,
      strategyId: existing.strategyId ?? existing.report.strategyId ?? null,
    },
  });
}
