import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runnerMocks = vi.hoisted(() => ({ runAsync: vi.fn() }));
vi.mock("../src/lib/rextora/backtest/backtestExecutionJobRunner", () => ({
  runBacktestExecutionJob: runnerMocks.runAsync,
  requestBacktestJobCancellation: vi.fn(),
}));

import { POST } from "../app/api/rextora/backtest/run/route";
import { GET as getStrategies } from "../app/api/rextora/strategies/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import {
  buildBacktestJobRequestFromCanonicalConfig,
  resolveCanonicalBacktestConfig,
  validateBacktestConfigOverrides,
} from "../src/lib/rextora/backtest/canonicalBacktestConfig";
import {
  isBacktestJobHandle,
  type BacktestJobHandle,
} from "../src/lib/rextora/backtest/backtestJobClient";
import * as backtestEngine from "../src/lib/rextora/backtest/backtestEngine";
import { runConfiguredBacktest } from "../src/lib/rextora/backtest/backtestRunner";
import { getBacktestExecutionJob } from "../src/lib/rextora/backtest/backtestExecutionJobStore";
import {
  DEFAULT_APPLY_FUNDING,
  DEFAULT_APPLY_SPREAD,
  DEFAULT_COST_GUARD_K,
  DEFAULT_COST_STRESS_MULTIPLIERS,
  normalizeCostAssumptions,
} from "../src/lib/rextora/backtest/costAssumptions";
import { GENERIC_SEARCH_BASELINE_PARAMS } from "../src/lib/rextora/strategy/safeV44Params";
import {
  createStrategy,
  ensureStrategyStore,
  getStrategyById,
} from "../src/lib/rextora/strategy/strategyStore";
import { buildStrategyExecutionProvenance } from "../src/lib/rextora/strategy/strategyExecutionProvenance";
import { saveJobExecutionProfile } from "../src/lib/rextora/strategySearch/jobExecutionProfile";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { defaultDefinition } from "../src/lib/rextora/strategy/definition/validator";
import { emptyGroup } from "../src/lib/rextora/strategy/definition/types";

const REF_JOB_ID = "search_682251f1-5eba-189f-ea7c-39e3516d48f5";
const REF_CANDIDATE_ID =
  "search_682251f1-5eba-189f-ea7c-39e3516d48f5_candidate_00001857";
const REF_PARAMS_HASH = "f261f15e3d5b";
const REF_BASE_BAL_PCT = 0.1464;
const REF_COST_GUARD_K = 6.5141;
const REF_FEE_RATE = 0.0004;
const REF_SLIPPAGE_RATE = 0.0002;
const REF_SPREAD_RATE = 0.0001;
const REF_FUNDING_RATE = 0.0001;

let root = "";
let priorEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-step06d-"));
  for (const key of [
    "REXTORA_DATA_DIR",
    "REXTORA_STRATEGIES_DIR",
    "REXTORA_BACKTESTS_DIR",
    "REXTORA_BACKTEST_EXECUTION_MODE",
    "REXTORA_TEST_USE_EXPLICIT_STORE_ROOT",
    "REXTORA_LIVE_APPROVED",
  ]) {
    priorEnv[key] = process.env[key];
  }
  process.env.REXTORA_DATA_DIR = root;
  process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
  process.env.REXTORA_BACKTESTS_DIR = path.join(root, "backtests");
  process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
  process.env.REXTORA_BACKTEST_EXECUTION_MODE = "external_worker";
  invalidateJsonStoreCache();
  runnerMocks.runAsync.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  invalidateJsonStoreCache();
  for (const [key, value] of Object.entries(priorEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  priorEnv = {};
  fs.rmSync(root, { recursive: true, force: true });
});

async function makeActor(username: string) {
  const user = await createUser({
    username,
    displayName: username,
    role: "operator",
    password: `${username}-step06d-test-password`,
  });
  return {
    user,
    cookie: `${AUTH_SESSION_COOKIE}=${createSession(user.userId).token}`,
  };
}

function makeRequest(
  pathname: string,
  cookie: string | null,
  body?: unknown,
): Request {
  const headers: Record<string, string> = { Origin: "http://localhost" };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  return new Request(`http://localhost${pathname}`, {
    method: body === undefined ? "GET" : "POST",
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function canonicalProvenance(overrides?: {
  applySpread?: boolean;
  spreadRate?: number;
  applyFunding?: boolean;
  fundingRate?: number;
  configuredK?: number | null;
}) {
  const applySpread = overrides?.applySpread ?? true;
  const spreadRate = overrides?.spreadRate ?? REF_SPREAD_RATE;
  const applyFunding = overrides?.applyFunding ?? false;
  const fundingRate = overrides?.fundingRate ?? REF_FUNDING_RATE;
  const configuredK =
    overrides?.configuredK !== undefined
      ? overrides.configuredK
      : REF_COST_GUARD_K;
  return buildStrategyExecutionProvenance({
    engineCostModel: "safe_execution_price_v1",
    rankingCompatibilityGroup: "safe_execution_price_v1",
    researchEvaluationHash: "a".repeat(64),
    sourceResearchJobId: REF_JOB_ID,
    sourceIteration: 1857,
    candidateParamsHash: REF_PARAMS_HASH,
    reconstructed: false,
    costAssumptions: {
      version: "cost_assumptions_v1",
      fee: {
        configuredEnabled: true,
        configuredRate: REF_FEE_RATE,
        engineApplied: true,
        effectiveRate: REF_FEE_RATE,
      },
      slippage: {
        configuredEnabled: true,
        configuredRate: REF_SLIPPAGE_RATE,
        engineApplied: true,
        effectiveRate: REF_SLIPPAGE_RATE,
        model: "safe_execution_price_v1",
      },
      spread: {
        configuredEnabled: applySpread,
        configuredRate: spreadRate,
        engineApplied: applySpread,
        effectiveRate: applySpread ? spreadRate : 0,
      },
      funding: {
        configuredEnabled: applyFunding,
        configuredRate: fundingRate,
        engineApplied: applyFunding,
        effectiveRate: applyFunding ? fundingRate : 0,
      },
      costGuard: {
        configuredK,
        engineApplied: true,
        effectiveK: configuredK,
      },
    },
  })!;
}

function seedExecutionProfile(balance = 10_000, feeMultiplier = 1.5) {
  saveJobExecutionProfile(
    REF_JOB_ID,
    {
      version: 1,
      balance,
      baseCostConfig: {
        feeRate: REF_FEE_RATE,
        slippageRate: REF_SLIPPAGE_RATE,
        applySpread: true,
        spreadRate: REF_SPREAD_RATE,
        applyFunding: false,
        fundingRate: REF_FUNDING_RATE,
      },
      passPolicy: { thresholds: {} },
      scoreWeights: {
        returnWeight: 1,
        mddWeight: 1,
        profitFactorWeight: 0.5,
        winRateWeight: 0.5,
        tradeAdequacyWeight: 0.5,
        negativeMonthWeight: 0.5,
        consistencyWeight: 0.5,
      },
      costStressScenarios: [
        {
          id: "stress_1_5x",
          label: "비용 1.5배",
          requiredForPass: true,
          feeMultiplier,
          slippageMultiplier: feeMultiplier,
          fundingMultiplier: 1,
          spreadMultiplier: feeMultiplier,
          costGuardKMultiplier: 1,
        },
      ],
      jitterConfig: {
        enabled: false,
        sampleCount: 0,
        mutationScale: 0,
        seed: 1,
        minimumPassRate: 0.5,
        maximumScoreDropRatio: 0.5,
        parameterRanges: [],
      },
      dataRef: {
        availableFrom: Date.UTC(2026, 7, 27),
        availableTo: Date.UTC(2026, 11, 25),
        source: "binance_historical",
      },
    },
    { rootDir: path.join(root, "strategy-search") },
  );
}

function createCanonicalStrategy(
  ownerUserId: string,
  overrides?: {
    baseBalPct?: number;
    costGuardK?: number;
    applySpread?: boolean;
    spreadRate?: number;
    applyFunding?: boolean;
    fundingRate?: number;
    configuredK?: number | null;
    omitProvenance?: boolean;
  },
) {
  return createStrategy({
    ownerUserId,
    name: "Canonical Step 06-D Strategy",
    description:
      `전략 탐색 · sourceResearchJobId=${REF_JOB_ID}` +
      ` · sourceTrialIteration=1857` +
      ` · candidateId=${REF_CANDIDATE_ID}` +
      ` · candidateParamsHash=${REF_PARAMS_HASH}`,
    timeframe: "15m",
    strategyType: "safe_params",
    sourceParamsHash: REF_PARAMS_HASH,
    params: {
      ...GENERIC_SEARCH_BASELINE_PARAMS,
      base_bal_pct: overrides?.baseBalPct ?? REF_BASE_BAL_PCT,
      cost_guard: true,
      cost_guard_k: overrides?.costGuardK ?? REF_COST_GUARD_K,
    },
    ...(overrides?.omitProvenance
      ? {}
      : {
          executionProvenance: canonicalProvenance({
            applySpread: overrides?.applySpread,
            spreadRate: overrides?.spreadRate,
            applyFunding: overrides?.applyFunding,
            fundingRate: overrides?.fundingRate,
            configuredK: overrides?.configuredK,
          }),
        }),
  });
}

describe("RELEASE_01_STEP_06_D canonical backtest configuration preservation", () => {
  it("1. transmits complete canonical configuration from UI resolver through strategies API and backtest job route", async () => {
    ensureStrategyStore();
    const owner = await makeActor("step06d_owner_1");
    seedExecutionProfile(10_000, 1.5);
    const strategy = createCanonicalStrategy(owner.user.userId);

    const strategiesRes = await getStrategies(
      makeRequest(`/api/rextora/strategies?id=${encodeURIComponent(strategy.id)}`, owner.cookie),
    );
    expect(strategiesRes.status).toBe(200);
    const strategiesJson = (await strategiesRes.json()) as {
      data: typeof strategy & {
        canonicalBacktestProfile?: { balance?: number; costStressMultipliers?: number[] };
      };
    };
    expect(strategiesJson.data.canonicalBacktestProfile).toEqual({
      balance: 10_000,
      costStressMultipliers: [1, 1.5],
      sourceResearchJobId: REF_JOB_ID,
    });

    const resolved = resolveCanonicalBacktestConfig({
      strategy: strategiesJson.data,
      symbol: "BTCUSDT",
      fromDate: "2026-10-26",
      toDate: "2026-12-25",
      feeRate: 0.0004,
      slippageRate: 0.0002,
      canonicalProfile: strategiesJson.data.canonicalBacktestProfile,
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) throw new Error("expected ok");
    expect(resolved.config).toMatchObject({
      strategyId: strategy.id,
      sourceCandidateId: REF_CANDIDATE_ID,
      parameterFingerprint: REF_PARAMS_HASH,
      balance: 10_000,
      feeRate: REF_FEE_RATE,
      slippageRate: REF_SLIPPAGE_RATE,
      applySpread: true,
      spreadRate: REF_SPREAD_RATE,
      applyFunding: false,
      fundingRate: REF_FUNDING_RATE,
      costGuardEnabled: true,
      costGuardK: REF_COST_GUARD_K,
      baseBalPct: REF_BASE_BAL_PCT,
      costStressMultipliers: [1, 1.5],
      configSource: "strategy_provenance",
    });

    const jobReq = buildBacktestJobRequestFromCanonicalConfig({
      config: resolved.config,
      fromOpenTime: Date.UTC(2026, 9, 26),
      toOpenTime: Date.UTC(2026, 11, 25),
      idempotencyKey: "step06d-canonical-job-1",
    });
    const handle: BacktestJobHandle = {
      version: 1,
      jobId: null,
      idempotencyKey: jobReq.idempotencyKey,
      request: jobReq,
      savedAt: Date.now(),
    };
    expect(isBacktestJobHandle(handle)).toBe(true);
    expect(jobReq.baseBalPct).toBe(0.1464);
    expect(jobReq.baseBalPct).not.toBe(0.1712);
    expect(jobReq.costGuardK).toBe(6.5141);
    expect(jobReq.applySpread).toBe(true);
    expect(jobReq.spreadRate).toBe(0.0001);
    expect(jobReq.applyFunding).toBe(false);
    expect(jobReq.fundingRate).toBe(0.0001);
    expect(jobReq.costStressMultipliers).toEqual([1, 1.5]);

    const res = await POST(makeRequest("/api/rextora/backtest/run", owner.cookie, jobReq));
    expect(res.status).toBe(202);
    const created = (await res.json()) as { data: { id: string } };
    const persistedJob = getBacktestExecutionJob(created.data.id, owner.user.userId);
    expect(persistedJob?.config).toMatchObject({
      balance: 10_000,
      feeRate: REF_FEE_RATE,
      slippageRate: REF_SLIPPAGE_RATE,
      applySpread: true,
      spreadRate: REF_SPREAD_RATE,
      applyFunding: false,
      fundingRate: REF_FUNDING_RATE,
      costGuardK: REF_COST_GUARD_K,
      baseBalPct: REF_BASE_BAL_PCT,
      costStressMultipliers: [1, 1.5],
    });
  });

  it("2. preserves exact baseBalPct=0.1464 (not 0.1712, not 0.02) through runner to engine and keeps stored params immutable", async () => {
    ensureStrategyStore();
    const owner = await makeActor("step06d_owner_2");
    const strategy = createCanonicalStrategy(owner.user.userId);
    const spy = vi.spyOn(backtestEngine, "runSafeV44Backtest");

    const result = await runConfiguredBacktest({
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: Date.UTC(2026, 9, 26),
      toOpenTime: Date.UTC(2026, 10, 5),
      balance: 10_000,
      feeRate: REF_FEE_RATE,
      slippageRate: REF_SLIPPAGE_RATE,
      applySpread: true,
      spreadRate: REF_SPREAD_RATE,
      applyFunding: false,
      fundingRate: REF_FUNDING_RATE,
      costGuardK: REF_COST_GUARD_K,
      baseBalPct: REF_BASE_BAL_PCT,
      costStressMultipliers: [1, 1.5],
      costAssumptions: normalizeCostAssumptions({
        feeRate: REF_FEE_RATE,
        slippageRate: REF_SLIPPAGE_RATE,
        applySpread: true,
        spreadRate: REF_SPREAD_RATE,
        applyFunding: false,
        fundingRate: REF_FUNDING_RATE,
        costGuardK: REF_COST_GUARD_K,
      }),
      dataMode: "synthetic-test",
    });

    // Primary call + 2 stress calls ([1, 1.5])
    expect(spy).toHaveBeenCalledTimes(3);
    for (const [callArg] of spy.mock.calls) {
      expect(callArg.params?.base_bal_pct).toBe(0.1464);
      expect(callArg.params?.base_bal_pct).not.toBe(0.1712);
      expect(callArg.params?.base_bal_pct).not.toBe(0.02);
      expect(Object.isFrozen(callArg.params)).toBe(true);
    }
    const storedAfter = getStrategyById(strategy.id);
    expect(storedAfter?.params.base_bal_pct).toBe(0.1464);
    expect(storedAfter?.params.cost_guard_k).toBe(6.5141);
    expect(result.report.costStress).toHaveLength(2);
  });

  it("3. preserves exact costGuardK=6.5141 (never default 3) in primary run, stress rows, and report provenance", async () => {
    ensureStrategyStore();
    const owner = await makeActor("step06d_owner_3");
    const strategy = createCanonicalStrategy(owner.user.userId);
    const spy = vi.spyOn(backtestEngine, "runSafeV44Backtest");

    const result = await runConfiguredBacktest({
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: Date.UTC(2026, 9, 26),
      toOpenTime: Date.UTC(2026, 10, 5),
      balance: 10_000,
      feeRate: REF_FEE_RATE,
      slippageRate: REF_SLIPPAGE_RATE,
      applySpread: true,
      spreadRate: REF_SPREAD_RATE,
      applyFunding: false,
      fundingRate: REF_FUNDING_RATE,
      costGuardK: REF_COST_GUARD_K,
      baseBalPct: REF_BASE_BAL_PCT,
      costStressMultipliers: [1, 1.5],
      costAssumptions: normalizeCostAssumptions({
        feeRate: REF_FEE_RATE,
        slippageRate: REF_SLIPPAGE_RATE,
        applySpread: true,
        spreadRate: REF_SPREAD_RATE,
        applyFunding: false,
        fundingRate: REF_FUNDING_RATE,
        costGuardK: REF_COST_GUARD_K,
      }),
      dataMode: "synthetic-test",
    });

    for (const [callArg] of spy.mock.calls) {
      expect(callArg.costGuardK).toBe(6.5141);
      expect(callArg.params?.cost_guard_k).toBe(6.5141);
    }
    expect(result.report.costAssumptions?.costGuard.k).toBe(6.5141);
    expect(result.report.costStress?.map((row) => row.costGuardK)).toEqual([
      6.5141,
      6.5141,
    ]);
  });

  it("4. preserves spread enabled and disabled cases accurately", async () => {
    ensureStrategyStore();
    const owner = await makeActor("step06d_owner_4");
    const strategyOn = createCanonicalStrategy(owner.user.userId, {
      applySpread: true,
      spreadRate: 0.0001,
    });
    const strategyOff = createCanonicalStrategy(owner.user.userId, {
      applySpread: false,
      spreadRate: 0.0001,
      baseBalPct: 0.1234,
    });

    const runSpread = (strategyId: string, applySpread: boolean) =>
      runConfiguredBacktest({
        strategyId,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromOpenTime: Date.UTC(2026, 9, 26),
        toOpenTime: Date.UTC(2026, 10, 5),
        balance: 10_000,
        feeRate: REF_FEE_RATE,
        slippageRate: REF_SLIPPAGE_RATE,
        applySpread,
        spreadRate: 0.0001,
        applyFunding: false,
        fundingRate: 0.0001,
        costGuardK: REF_COST_GUARD_K,
        baseBalPct: REF_BASE_BAL_PCT,
        costStressMultipliers: [1, 1.5],
        costAssumptions: normalizeCostAssumptions({
          feeRate: REF_FEE_RATE,
          slippageRate: REF_SLIPPAGE_RATE,
          applySpread,
          spreadRate: 0.0001,
          applyFunding: false,
          fundingRate: 0.0001,
          costGuardK: REF_COST_GUARD_K,
        }),
        dataMode: "synthetic-test",
      });

    const enabled = await runSpread(strategyOn.id, true);
    expect(enabled.report.validation.spreadApplied).toBe(true);
    expect(enabled.report.costAssumptions?.spread.enabled).toBe(true);
    expect(enabled.report.costAssumptions?.spread.effectiveRate).toBe(0.0001);
    expect(enabled.report.costStress?.[1]?.spreadRate).toBeCloseTo(0.00015, 10);

    const disabled = await runSpread(strategyOff.id, false);
    expect(disabled.report.validation.spreadApplied).toBe(false);
    expect(disabled.report.spreadTotal).toBe(0);
    expect(disabled.report.costAssumptions?.spread.enabled).toBe(false);
    expect(disabled.report.costAssumptions?.spread.effectiveRate).toBe(0);
    expect(disabled.report.costStress?.[1]?.spreadRate).toBe(0);
  });

  it("5. preserves funding enabled and disabled cases accurately", async () => {
    ensureStrategyStore();
    const owner = await makeActor("step06d_owner_5");
    const strategyOff = createCanonicalStrategy(owner.user.userId, {
      applyFunding: false,
      fundingRate: 0.0001,
    });
    const strategyOn = createCanonicalStrategy(owner.user.userId, {
      applyFunding: true,
      fundingRate: 0.0001,
      baseBalPct: 0.1357,
    });

    const runFunding = (strategyId: string, applyFunding: boolean) =>
      runConfiguredBacktest({
        strategyId,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromOpenTime: Date.UTC(2026, 9, 26),
        toOpenTime: Date.UTC(2026, 10, 5),
        balance: 10_000,
        feeRate: REF_FEE_RATE,
        slippageRate: REF_SLIPPAGE_RATE,
        applySpread: true,
        spreadRate: 0.0001,
        applyFunding,
        fundingRate: 0.0001,
        costGuardK: REF_COST_GUARD_K,
        baseBalPct: REF_BASE_BAL_PCT,
        costStressMultipliers: [1, 1.5],
        costAssumptions: normalizeCostAssumptions({
          feeRate: REF_FEE_RATE,
          slippageRate: REF_SLIPPAGE_RATE,
          applySpread: true,
          spreadRate: 0.0001,
          applyFunding,
          fundingRate: 0.0001,
          costGuardK: REF_COST_GUARD_K,
        }),
        dataMode: "synthetic-test",
      });

    const disabled = await runFunding(strategyOff.id, false);
    expect(disabled.report.validation.fundingApplied).toBe(false);
    expect(disabled.report.fundingTotal).toBe(0);
    expect(disabled.report.costAssumptions?.funding.enabled).toBe(false);
    expect(disabled.report.costAssumptions?.funding.configuredRate).toBe(0.0001);
    expect(disabled.report.costAssumptions?.funding.effectiveRate).toBe(0);

    const enabled = await runFunding(strategyOn.id, true);
    expect(enabled.report.validation.fundingApplied).toBe(true);
    expect(enabled.report.costAssumptions?.funding.enabled).toBe(true);
    expect(enabled.report.costAssumptions?.funding.effectiveRate).toBe(0.0001);
  });

  it("6. preserves costStressMultipliers=[1, 1.5] and custom arrays verbatim", async () => {
    ensureStrategyStore();
    const owner = await makeActor("step06d_owner_6");
    const strategy = createCanonicalStrategy(owner.user.userId);

    const canonical = await runConfiguredBacktest({
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: Date.UTC(2026, 9, 26),
      toOpenTime: Date.UTC(2026, 10, 5),
      balance: 10_000,
      feeRate: REF_FEE_RATE,
      slippageRate: REF_SLIPPAGE_RATE,
      applySpread: true,
      spreadRate: 0.0001,
      applyFunding: false,
      fundingRate: 0.0001,
      costGuardK: REF_COST_GUARD_K,
      baseBalPct: REF_BASE_BAL_PCT,
      costStressMultipliers: [1, 1.5],
      costAssumptions: normalizeCostAssumptions({
        feeRate: REF_FEE_RATE,
        slippageRate: REF_SLIPPAGE_RATE,
        applySpread: true,
        spreadRate: 0.0001,
        applyFunding: false,
        fundingRate: 0.0001,
        costGuardK: REF_COST_GUARD_K,
      }),
      dataMode: "synthetic-test",
    });
    expect(canonical.report.costStress?.map((r) => r.multiplier)).toEqual([1, 1.5]);

    const customRes = await POST(
      makeRequest("/api/rextora/backtest/run", owner.cookie, {
        strategyId: strategy.id,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromOpenTime: Date.UTC(2026, 9, 26),
        toOpenTime: Date.UTC(2026, 10, 5),
        costStressMultipliers: [1, 1.25, 2],
        save: true,
        asyncJob: true,
        idempotencyKey: "step06d-custom-stress",
      }),
    );
    expect(customRes.status).toBe(202);
    const customJson = (await customRes.json()) as { data: { id: string } };
    expect(
      getBacktestExecutionJob(customJson.data.id, owner.user.userId)?.config
        .costStressMultipliers,
    ).toEqual([1, 1.25, 2]);
  });

  it("7. rejects missing, invalid, or contradictory canonical configurations without substituting defaults", async () => {
    ensureStrategyStore();
    const owner = await makeActor("step06d_owner_7");

    // Missing executionProvenance on a research-promoted strategy
    const missingProv = createCanonicalStrategy(owner.user.userId, {
      omitProvenance: true,
    });
    const uiMissing = resolveCanonicalBacktestConfig({
      strategy: missingProv,
      symbol: "BTCUSDT",
      fromDate: "2026-10-26",
      toDate: "2026-12-25",
      feeRate: 0.0004,
      slippageRate: 0.0002,
    });
    expect(uiMissing.ok).toBe(false);
    if (!uiMissing.ok) {
      expect(uiMissing.code).toBe("CANONICAL_CONFIGURATION_MISSING");
    }

    const apiMissing = await POST(
      makeRequest("/api/rextora/backtest/run", owner.cookie, {
        strategyId: missingProv.id,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromOpenTime: Date.UTC(2026, 9, 26),
        toOpenTime: Date.UTC(2026, 10, 5),
        save: true,
        asyncJob: true,
        idempotencyKey: "step06d-missing-prov",
      }),
    );
    expect(apiMissing.status).toBe(400);
    expect((await apiMissing.json()).code).toBe("CANONICAL_CONFIGURATION_MISSING");

    // Contradictory costGuardK between executionProvenance and strategy.params
    const contradictory = createCanonicalStrategy(owner.user.userId, {
      costGuardK: 6.5141,
      configuredK: 3,
      baseBalPct: 0.1411,
    });
    const uiContradictory = resolveCanonicalBacktestConfig({
      strategy: contradictory,
      symbol: "BTCUSDT",
      fromDate: "2026-10-26",
      toDate: "2026-12-25",
      feeRate: 0.0004,
      slippageRate: 0.0002,
    });
    expect(uiContradictory.ok).toBe(false);
    if (!uiContradictory.ok) {
      expect(uiContradictory.code).toBe("CANONICAL_CONFIGURATION_CONTRADICTORY");
    }
    const apiContradictory = await POST(
      makeRequest("/api/rextora/backtest/run", owner.cookie, {
        strategyId: contradictory.id,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromOpenTime: Date.UTC(2026, 9, 26),
        toOpenTime: Date.UTC(2026, 10, 5),
        save: true,
        asyncJob: true,
        idempotencyKey: "step06d-contradictory",
      }),
    );
    expect(apiContradictory.status).toBe(400);
    expect((await apiContradictory.json()).code).toBe(
      "CANONICAL_CONFIGURATION_CONTRADICTORY",
    );

    // Invalid override values rejected at API and validator boundary
    const validStrategy = createCanonicalStrategy(owner.user.userId, {
      baseBalPct: 0.1422,
    });
    const badPayloads = [
      { baseBalPct: 0 },
      { baseBalPct: 1.5 },
      { costGuardK: -1 },
      { applySpread: "yes" },
      { applyFunding: 1 },
      { spreadRate: -0.0001 },
      { fundingRate: -0.0001 },
      { balance: 0 },
      { costStressMultipliers: [] },
      { costStressMultipliers: [1, -1] },
      { costStressMultipliers: [1, 1] },
    ];
    for (const [idx, bad] of badPayloads.entries()) {
      expect(validateBacktestConfigOverrides(bad).ok).toBe(false);
      const res = await POST(
        makeRequest("/api/rextora/backtest/run", owner.cookie, {
          strategyId: validStrategy.id,
          symbols: ["BTCUSDT"],
          timeframe: "15m",
          fromOpenTime: Date.UTC(2026, 9, 26),
          toOpenTime: Date.UTC(2026, 10, 5),
          save: true,
          asyncJob: true,
          idempotencyKey: `step06d-bad-${idx}`,
          ...bad,
        }),
      );
      expect(res.status).toBe(400);
    }

    // BacktestJobHandle rejects invalid optional canonical fields
    expect(
      isBacktestJobHandle({
        version: 1,
        jobId: null,
        idempotencyKey: "k",
        savedAt: Date.now(),
        request: {
          strategyId: "s",
          strategyHash: "h",
          symbols: ["BTCUSDT"],
          timeframe: "15m",
          fromOpenTime: 1,
          toOpenTime: 2,
          feeRate: 0.0004,
          slippageRate: 0.0002,
          baseBalPct: 1.2,
          save: true,
          asyncJob: true,
          idempotencyKey: "k",
        },
      }),
    ).toBe(false);
  });

  it("8. ensures explicit values override generic defaults and canonical provenance when omitted preserves canonical values", async () => {
    ensureStrategyStore();
    const owner = await makeActor("step06d_owner_8");
    const strategy = createCanonicalStrategy(owner.user.userId);

    // Omitting overrides on POST must preserve canonical strategy/provenance values — NOT generic defaults
    const omittedRes = await POST(
      makeRequest("/api/rextora/backtest/run", owner.cookie, {
        strategyId: strategy.id,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromOpenTime: Date.UTC(2026, 9, 26),
        toOpenTime: Date.UTC(2026, 10, 5),
        save: true,
        asyncJob: true,
        idempotencyKey: "step06d-omitted-preserves-canonical",
      }),
    );
    expect(omittedRes.status).toBe(202);
    const omittedId = ((await omittedRes.json()) as { data: { id: string } }).data.id;
    const omittedJob = getBacktestExecutionJob(omittedId, owner.user.userId);
    expect(omittedJob?.config).toMatchObject({
      baseBalPct: 0.1464,
      costGuardK: 6.5141,
      applySpread: true,
      spreadRate: 0.0001,
      applyFunding: false,
      fundingRate: 0.0001,
      costStressMultipliers: [1, 1.5],
    });
    expect(omittedJob?.config.costGuardK).not.toBe(DEFAULT_COST_GUARD_K);
    expect(omittedJob?.config.applySpread).not.toBe(DEFAULT_APPLY_SPREAD);

    // Explicit overrides on POST win over generic defaults and canonical values
    const explicitRes = await POST(
      makeRequest("/api/rextora/backtest/run", owner.cookie, {
        strategyId: strategy.id,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromOpenTime: Date.UTC(2026, 9, 26),
        toOpenTime: Date.UTC(2026, 10, 5),
        feeRate: 0.0005,
        slippageRate: 0.0003,
        applySpread: true,
        spreadRate: 0.0002,
        applyFunding: true,
        fundingRate: 0.00015,
        costGuardK: 4.25,
        baseBalPct: 0.09,
        costStressMultipliers: [1, 1.5],
        save: true,
        asyncJob: true,
        idempotencyKey: "step06d-explicit-override",
      }),
    );
    expect(explicitRes.status).toBe(202);
    const explicitId = ((await explicitRes.json()) as { data: { id: string } }).data.id;
    const explicitJob = getBacktestExecutionJob(explicitId, owner.user.userId);
    expect(explicitJob?.config).toMatchObject({
      feeRate: 0.0005,
      slippageRate: 0.0003,
      applySpread: true,
      spreadRate: 0.0002,
      applyFunding: true,
      fundingRate: 0.00015,
      costGuardK: 4.25,
      baseBalPct: 0.09,
      costStressMultipliers: [1, 1.5],
    });
  });

  it("9. enforces strategy ownership isolation (401 unauthenticated, 404 foreign user)", async () => {
    ensureStrategyStore();
    const owner = await makeActor("step06d_owner_9");
    const foreign = await makeActor("step06d_foreign_9");
    const strategy = createCanonicalStrategy(owner.user.userId);
    const payload = {
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: Date.UTC(2026, 9, 26),
      toOpenTime: Date.UTC(2026, 10, 5),
      save: true,
      asyncJob: true,
      idempotencyKey: "step06d-ownership",
    };

    const unauth = await POST(makeRequest("/api/rextora/backtest/run", null, payload));
    expect(unauth.status).toBe(401);

    const forbidden = await POST(
      makeRequest("/api/rextora/backtest/run", foreign.cookie, payload),
    );
    expect(forbidden.status).toBe(404);
  });

  it("10. preserves existing default backtest compatibility for non-promoted safe_params and condition_builder strategies", async () => {
    ensureStrategyStore();
    const owner = await makeActor("step06d_owner_10");
    const safeStrategy = createStrategy({
      ownerUserId: owner.user.userId,
      name: "Plain Default Safe Strategy",
      timeframe: "15m",
      strategyType: "safe_params",
      params: { ...GENERIC_SEARCH_BASELINE_PARAMS },
    });
    const cbStrategy = createStrategy({
      ownerUserId: owner.user.userId,
      name: "Plain Default Condition Builder",
      timeframe: "15m",
      strategyType: "condition_builder",
      definition: defaultDefinition({
        strategyId: "pending",
        strategyName: "Plain Default Condition Builder",
        strategyType: "condition_builder",
        timeframe: "15m",
        entryConditions: {
          long: { ...emptyGroup("AND"), id: "grp_cb_long_e" },
          short: { ...emptyGroup("AND"), id: "grp_cb_short_e" },
        },
        exitConditions: {
          long: { ...emptyGroup("OR"), id: "grp_cb_long_x" },
          short: { ...emptyGroup("OR"), id: "grp_cb_short_x" },
        },
      }),
    });

    const safeRes = await POST(
      makeRequest("/api/rextora/backtest/run", owner.cookie, {
        strategyId: safeStrategy.id,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromOpenTime: Date.UTC(2026, 9, 26),
        toOpenTime: Date.UTC(2026, 10, 5),
        save: true,
        asyncJob: true,
        idempotencyKey: "step06d-default-safe",
      }),
    );
    expect(safeRes.status).toBe(202);
    const safeId = ((await safeRes.json()) as { data: { id: string } }).data.id;
    const safeJob = getBacktestExecutionJob(safeId, owner.user.userId);
    expect(safeJob?.config).toMatchObject({
      applySpread: DEFAULT_APPLY_SPREAD,
      applyFunding: DEFAULT_APPLY_FUNDING,
      costGuardK: DEFAULT_COST_GUARD_K,
      baseBalPct: GENERIC_SEARCH_BASELINE_PARAMS.base_bal_pct,
      costStressMultipliers: [...DEFAULT_COST_STRESS_MULTIPLIERS],
    });

    const cbRes = await POST(
      makeRequest("/api/rextora/backtest/run", owner.cookie, {
        strategyId: cbStrategy.id,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromOpenTime: Date.UTC(2026, 9, 26),
        toOpenTime: Date.UTC(2026, 10, 5),
        save: true,
        asyncJob: true,
        idempotencyKey: "step06d-default-cb",
      }),
    );
    expect(cbRes.status).toBe(202);
    const cbId = ((await cbRes.json()) as { data: { id: string } }).data.id;
    const cbJob = getBacktestExecutionJob(cbId, owner.user.userId);
    expect(cbJob?.config.costStressMultipliers).toEqual([
      ...DEFAULT_COST_STRESS_MULTIPLIERS,
    ]);
  });

  it("11. prevents duplicate job submission and rejects reused idempotency keys with altered canonical config", async () => {
    ensureStrategyStore();
    const owner = await makeActor("step06d_owner_11");
    const strategy = createCanonicalStrategy(owner.user.userId);
    const basePayload = {
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: Date.UTC(2026, 9, 26),
      toOpenTime: Date.UTC(2026, 10, 5),
      balance: 10_000,
      feeRate: REF_FEE_RATE,
      slippageRate: REF_SLIPPAGE_RATE,
      applySpread: true,
      spreadRate: REF_SPREAD_RATE,
      applyFunding: false,
      fundingRate: REF_FUNDING_RATE,
      costGuardK: REF_COST_GUARD_K,
      baseBalPct: REF_BASE_BAL_PCT,
      costStressMultipliers: [1, 1.5],
      save: true,
      asyncJob: true,
      idempotencyKey: "step06d-idempotency-1",
    };

    const first = await POST(makeRequest("/api/rextora/backtest/run", owner.cookie, basePayload));
    expect(first.status).toBe(202);
    const firstData = ((await first.json()) as { data: { id: string; created: boolean } }).data;
    expect(firstData.created).toBe(true);

    const replay = await POST(makeRequest("/api/rextora/backtest/run", owner.cookie, basePayload));
    expect(replay.status).toBe(202);
    const replayData = ((await replay.json()) as { data: { id: string; created: boolean } }).data;
    expect(replayData.id).toBe(firstData.id);
    expect(replayData.created).toBe(false);

    const conflictGuard = await POST(
      makeRequest("/api/rextora/backtest/run", owner.cookie, {
        ...basePayload,
        costGuardK: 3,
      }),
    );
    expect(conflictGuard.status).toBe(409);
    expect((await conflictGuard.json()).code).toBe("IDEMPOTENCY_CONFLICT");

    const conflictBal = await POST(
      makeRequest("/api/rextora/backtest/run", owner.cookie, {
        ...basePayload,
        baseBalPct: 0.1712,
      }),
    );
    expect(conflictBal.status).toBe(409);
    expect((await conflictBal.json()).code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("12. keeps Live trading safety gates intact and blocks live_order actions", async () => {
    ensureStrategyStore();
    const owner = await makeActor("step06d_owner_12");
    const strategy = createCanonicalStrategy(owner.user.userId);

    const liveRes = await POST(
      makeRequest("/api/rextora/backtest/run", owner.cookie, {
        action: "live_order",
        strategyId: strategy.id,
      }),
    );
    expect(liveRes.status).toBe(400);
    expect((await liveRes.json()).code).toBe("LIVE_ORDER_BLOCKED");

    const runRes = await runConfiguredBacktest({
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: Date.UTC(2026, 9, 26),
      toOpenTime: Date.UTC(2026, 10, 5),
      balance: 10_000,
      feeRate: REF_FEE_RATE,
      slippageRate: REF_SLIPPAGE_RATE,
      applySpread: true,
      spreadRate: REF_SPREAD_RATE,
      applyFunding: false,
      fundingRate: REF_FUNDING_RATE,
      costGuardK: REF_COST_GUARD_K,
      baseBalPct: REF_BASE_BAL_PCT,
      costStressMultipliers: [1, 1.5],
      costAssumptions: normalizeCostAssumptions({
        feeRate: REF_FEE_RATE,
        slippageRate: REF_SLIPPAGE_RATE,
        applySpread: true,
        spreadRate: REF_SPREAD_RATE,
        applyFunding: false,
        fundingRate: REF_FUNDING_RATE,
        costGuardK: REF_COST_GUARD_K,
      }),
      dataMode: "synthetic-test",
    });
    expect(runRes.report.validation.noRealOrders).toBe(true);
    expect(process.env.REXTORA_LIVE_APPROVED).not.toBe("true");
  });

  it("renders all 14 configuration review fields and blocks invalid submissions in BacktestReviewWorkbench", () => {
    const panel = fs.readFileSync(
      path.join(process.cwd(), "components/rextora/backtest/BacktestConfigReviewPanel.tsx"),
      "utf8",
    );
    const wb = fs.readFileSync(
      path.join(process.cwd(), "components/rextora/backtest/BacktestReviewWorkbench.tsx"),
      "utf8",
    );
    for (const testId of [
      "backtest-config-review",
      "backtest-review-config-fingerprint",
      "backtest-review-strategy",
      "backtest-review-source-candidate",
      "backtest-review-fingerprint",
      "backtest-review-market",
      "backtest-review-period",
      "backtest-review-balance",
      "backtest-review-base-bal-pct",
      "backtest-review-leverage",
      "backtest-review-fee",
      "backtest-review-slippage",
      "backtest-review-spread",
      "backtest-review-funding",
      "backtest-review-cost-guard-k",
      "backtest-review-cost-stress",
      "backtest-config-validation-error",
    ]) {
      expect(panel).toContain(`data-testid="${testId}"`);
    }
    expect(wb).toContain("<BacktestConfigReviewPanel");
    expect(wb).toContain("buildBacktestJobRequestFromCanonicalConfig");
    expect(wb).toContain("if (!canonicalConfigResolution.ok)");
  });
});
