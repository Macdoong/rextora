import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../../components/rextora/strategySearch/formDefaults";

const dateAtUtc = (date: Date, hour = 0, minute = 0) => Date.UTC(
  date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), hour, minute,
);
const shiftUtcDate = (date: Date, days: number) => {
  const shifted = new Date(date);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted;
};

type Candidate = {
  iteration?: number;
  paramsHash?: string;
  finalRecommendable?: boolean;
};

type FixtureRef = {
  jobId: string;
  ownerUserId: string;
};

type CandidateVerification =
  | { valid: true; candidate: Candidate | null }
  | { valid: false; reason: string };

async function completedCandidateIsUsable(input: {
  page: Page;
  origin: string;
  dataRoot: string;
  fixture: FixtureRef;
  ownerUserId: string;
  requireFinalRecommendable?: boolean;
}): Promise<CandidateVerification> {
  if (input.fixture.ownerUserId !== input.ownerUserId) {
    return { valid: false, reason: "fixture owner mismatch" };
  }
  const jobResponse = await input.page.request.get(
    `${input.origin}/api/rextora/strategy-search/${encodeURIComponent(input.fixture.jobId)}`,
  );
  if (!jobResponse.ok()) return { valid: false, reason: `job HTTP ${jobResponse.status()}` };
  const jobEnvelope = await jobResponse.json() as {
    data?: { id?: string; ownerUserId?: string; status?: string };
  };
  if (!jobEnvelope.data || jobEnvelope.data.id !== input.fixture.jobId ||
      jobEnvelope.data.ownerUserId !== input.ownerUserId || jobEnvelope.data.status !== "completed") {
    return { valid: false, reason: "job is not completed and owner-matched" };
  }

  const summaryResponse = await input.page.request.get(
    `${input.origin}/api/rextora/strategy-search/${encodeURIComponent(input.fixture.jobId)}/results-summary`,
  );
  if (!summaryResponse.ok()) return { valid: false, reason: `summary HTTP ${summaryResponse.status()}` };
  const summaryEnvelope = await summaryResponse.json() as {
    data?: { counts?: { evaluatedStrategies?: number }; top10?: Candidate[] };
  };
  const candidate = summaryEnvelope.data?.top10?.[0];
  if (summaryEnvelope.data?.counts?.evaluatedStrategies !== 20) {
    return { valid: false, reason: `summary evaluated count=${summaryEnvelope.data?.counts?.evaluatedStrategies ?? "missing"}, expected=20` };
  }
  if (candidate && (!Number.isSafeInteger(candidate.iteration) ||
      !/^[a-f0-9]{12,64}$/i.test(candidate.paramsHash ?? ""))) {
    return { valid: false, reason: "top candidate identity is incomplete" };
  }

  const trialResponse = await input.page.request.get(
    `${input.origin}/api/rextora/strategy-search/${encodeURIComponent(input.fixture.jobId)}/trials`,
  );
  if (!trialResponse.ok()) return { valid: false, reason: `trials HTTP ${trialResponse.status()}` };
  const trialEnvelope = await trialResponse.json() as {
    data?: { trials?: Array<{ iteration?: number; paramsHash?: string; passed?: boolean; stressPassed?: boolean; jitterPassed?: boolean }> };
  };
  const persistedTrials = trialEnvelope.data?.trials ?? [];
  if (persistedTrials.length !== 20) {
    return {
      valid: false,
      reason: `persisted trial count=${persistedTrials.length}; expected=20`,
    };
  }
  const passedTrials = persistedTrials.filter((trial) => trial.passed === true);
  const matchingTrial = candidate && persistedTrials.find((trial) =>
    trial.iteration === candidate.iteration && trial.paramsHash === candidate.paramsHash &&
    trial.passed === true,
  );
  if (!candidate && passedTrials.length > 0) {
    return {
      valid: false,
      reason: `summary has no top candidate despite ${passedTrials.length} persisted Search-gate-passed trials`,
    };
  }
  if (candidate && !matchingTrial) {
    return { valid: false, reason: "top candidate does not link to a persisted Search-gate-passed trial" };
  }
  if (candidate?.finalRecommendable &&
      (matchingTrial?.stressPassed !== true || matchingTrial.jitterPassed !== true)) {
    return { valid: false, reason: "recommendable candidate is missing stress/jitter pass evidence" };
  }

  const evidenceDir = path.join(input.dataRoot, "strategy-search", "jobs", `${input.fixture.jobId}.data-evidence`);
  if (!fs.existsSync(evidenceDir)) {
    const searchRoot = path.join(input.dataRoot, "strategy-search");
    return {
      valid: false,
      reason: `persisted data evidence directory is missing (root=${path.basename(input.dataRoot)}, runtimeSearchRoot=${process.env.REXTORA_STRATEGY_SEARCH_DIR ?? "unset"}, searchRootExists=${fs.existsSync(searchRoot)}, jobRecordExists=${fs.existsSync(path.join(searchRoot, "jobs", `${input.fixture.jobId}.json`))})`,
    };
  }
  const hasCapturedHistoricalEvidence = fs.readdirSync(evidenceDir)
    .filter((name) => name.endsWith(".json"))
    .some((name) => {
      try {
        const evidence = JSON.parse(fs.readFileSync(path.join(evidenceDir, name), "utf8")) as {
          source?: string;
          status?: string;
          windows?: Array<{ candleCount?: number; candleSha256?: string }>;
        };
        return evidence.source === "binance_historical" && evidence.status === "captured" &&
          evidence.windows?.some((window) => (window.candleCount ?? 0) > 0 &&
            /^[a-f0-9]{64}$/i.test(window.candleSha256 ?? ""));
      } catch {
        return false;
      }
    });
  if (!hasCapturedHistoricalEvidence) {
    return { valid: false, reason: "captured Binance historical candle/hash evidence is missing" };
  }
  return {
    valid: true,
    candidate: candidate && (input.requireFinalRecommendable === false || candidate.finalRecommendable === true)
      ? candidate
      : null,
  };
}

/** Reuses or creates one real, bounded Search candidate in the disposable E2E store. */
export async function ensureNaturalSearchCandidate(input: {
  page: Page;
  origin: string;
  dataRoot: string;
  ownerUserId: string;
  periodEndOffsetDays?: number;
  trainingDays?: number;
  validationFoldDays?: number;
  requireFinalRecommendable?: boolean;
}): Promise<{ jobId: string; candidate: Candidate | null }> {
  const fixtureDir = path.join(input.dataRoot, "strategy-search", "e2e-fixtures");
  const fixturePath = path.join(fixtureDir, "natural-candidate.json");
  if (fs.existsSync(fixturePath)) {
    try {
      const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as FixtureRef;
      const verified = await completedCandidateIsUsable({ ...input, fixture });
      if (verified.valid) return { jobId: fixture.jobId, candidate: verified.candidate };
    } catch {
      // Invalid fixture metadata is not evidence; create and verify a fresh Search.
    }
  }

  const periodEndOffsetDays = input.periodEndOffsetDays ?? 0;
  if (!Number.isSafeInteger(periodEndOffsetDays) || periodEndOffsetDays < 0) {
    throw new Error("The isolated Search window offset must be a non-negative whole number of days.");
  }
  const trainingDays = input.trainingDays ?? 60;
  const validationFoldDays = input.validationFoldDays ?? 30;
  if (!Number.isSafeInteger(trainingDays) || trainingDays < 30 ||
      !Number.isSafeInteger(validationFoldDays) || validationFoldDays < 15) {
    throw new Error("The isolated Search window lengths are outside their supported bounds.");
  }
  const foldTwoEndDate = shiftUtcDate(new Date(), -(19 + periodEndOffsetDays));
  const foldTwoStartDate = shiftUtcDate(foldTwoEndDate, -(validationFoldDays - 1));
  const foldOneEndDate = shiftUtcDate(foldTwoStartDate, -1);
  const foldOneStartDate = shiftUtcDate(foldOneEndDate, -(validationFoldDays - 1));
  const trainingEndDate = shiftUtcDate(foldOneStartDate, -1);
  const trainingStartDate = shiftUtcDate(trainingEndDate, -(trainingDays - 1));
  const trainingStart = dateAtUtc(trainingStartDate);
  const trainingEnd = dateAtUtc(trainingEndDate, 23, 45);
  const foldOneStart = dateAtUtc(foldOneStartDate);

  const form = createDefaultOperatorFormState();
  form.searchName = "[격리 실행] 실제 후보 Backtest 승인 게이트";
  form.symbol = "BTCUSDT";
  form.timeframe = "15m";
  form.periodPreset = "custom";
  form.availableFromDate = trainingStartDate.toISOString().slice(0, 10);
  form.availableToDate = trainingEndDate.toISOString().slice(0, 10);
  form.depthProfile = "fast";
  form.qualificationProfile = "balanced";
  form.candidateBudgetOverride = "20";
  form.maxExperimentsOverride = "20";
  form.maxRuntimeMinutesOverride = "5";
  form.stressEnabled = true;
  form.jitterEnabled = true;
  form.jitterSamples = 2;
  const body = operatorFormToCreateBody(form) as Record<string, unknown>;
  body.heldOutValidationWindow = {
    fromOpenTime: foldOneStart,
    toOpenTime: dateAtUtc(foldOneEndDate, 23, 45),
  };
  const dataRef = body.dataRef as Record<string, unknown> | undefined;
  if (dataRef) dataRef.availableTo = dateAtUtc(foldTwoEndDate, 23, 45);
  body.researchObjectiveKo =
    `격리 균형형 연구: BTCUSDT 15분봉, 최소 거래 10회, 최소 수익률 0% 이상, 최대 낙폭 25% 이하. ` +
    `${trainingDays}일 학습 데이터에서 비용 스트레스와 파라미터 민감도를 포함해 최대 20회, 5분 이내 탐색합니다.`;

  const create = await input.page.request.post(`${input.origin}/api/rextora/strategy-search`, {
    data: body,
    headers: { "Idempotency-Key": `e2e-natural-search-${randomUUID()}` },
  });
  const createText = await create.text();
  if (create.status() !== 201) throw new Error(`Isolated Search creation failed: HTTP ${create.status()} ${createText}`);
  const created = JSON.parse(createText) as { data?: { id?: string; ownerUserId?: string } };
  const jobId = created.data?.id;
  if (!jobId || created.data?.ownerUserId !== input.ownerUserId) {
    throw new Error("Created Search is missing its expected owner-scoped identity.");
  }

  const start = await input.page.request.post(
    `${input.origin}/api/rextora/strategy-search/${encodeURIComponent(jobId)}/start`,
  );
  const startText = await start.text();
  if (!start.ok()) throw new Error(`Isolated Search start failed: HTTP ${start.status()} ${startText}`);

  let terminal: { status?: string; failureMessage?: string | null } | null = null;
  await expect.poll(async () => {
    const response = await input.page.request.get(
      `${input.origin}/api/rextora/strategy-search/${encodeURIComponent(jobId)}`,
    ).catch((error: unknown) => {
      if (error instanceof Error && error.message.includes("ECONNRESET")) return null;
      throw error;
    });
    if (!response?.ok()) return response ? `http-${response.status()}` : "transient-reset";
    const envelope = await response.json() as { data?: typeof terminal };
    terminal = envelope.data ?? null;
    return terminal?.status ?? "missing";
  }, { timeout: 330_000, intervals: [500, 1000, 2000] }).toBe("completed");
  if (terminal?.status !== "completed") {
    throw new Error(terminal?.failureMessage ?? "The bounded Search did not complete.");
  }

  const fixture: FixtureRef = { jobId, ownerUserId: input.ownerUserId };
  const verified = await completedCandidateIsUsable({ ...input, fixture });
  if (!verified.valid) {
    throw new Error(`Completed Search evidence could not be verified: ${verified.reason}.`);
  }

  fs.mkdirSync(fixtureDir, { recursive: true });
  fs.writeFileSync(fixturePath, JSON.stringify(fixture), { flag: "w", mode: 0o600 });
  return { jobId, candidate: verified.candidate };
}
