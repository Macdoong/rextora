import type {
  ResearchResultCardView,
  ResearchResultsSummaryView,
  StrategySearchJobDetail,
  StrategySearchTrialRow,
} from "../types";

const CANONICAL_FAMILY_LABEL_KO: Record<string, string> = {
  volatility_breakout: "변동성 돌파",
  ema_trend: "EMA 추세",
  rsi_mean_reversion: "RSI 되돌림",
  mixed_safe: "SAFE 종합",
  order_block: "Order Block",
  fvg: "Fair Value Gap",
  trendline: "Trendline",
  support_resistance: "Support / Resistance",
  supply_demand: "Supply / Demand",
};

/**
 * Authoritative display label from canonical `StrategyFamilyId`.
 * Never invents a family name or substitutes generic placeholders like "표준 계열".
 */
export function canonicalStrategyFamilyLabelKo(
  strategyFamily?: string | null,
  fallbackLabel?: string | null,
): string | null {
  const familyKey = strategyFamily?.trim().toLowerCase() ?? "";
  if (familyKey && familyKey in CANONICAL_FAMILY_LABEL_KO) {
    return CANONICAL_FAMILY_LABEL_KO[familyKey]!;
  }
  const fallback = fallbackLabel?.trim() ?? "";
  return fallback.length > 0 ? fallback : null;
}

export function candidateCompositeKey(identity: {
  candidateId?: string | null;
  iteration?: number | null;
  paramsHash?: string | null;
}): string | null {
  const candidateId = identity.candidateId?.trim() ?? "";
  const paramsHash = identity.paramsHash?.trim() ?? "";
  const iteration = identity.iteration;
  if (
    !candidateId ||
    !paramsHash ||
    typeof iteration !== "number" ||
    !Number.isSafeInteger(iteration) ||
    iteration < 0
  ) {
    return null;
  }
  return `${candidateId}|${iteration}|${paramsHash}`;
}

function mapRegistrationState(
  card: ResearchResultCardView,
): StrategySearchTrialRow["registrationState"] {
  if (card.registrationState === "등록됨" || card.registeredStrategyId) {
    return "registered";
  }
  if (card.registrationState === "중복") return "duplicate";
  if (card.registrationState === "등록 실패") return "registration_failed";
  return "not_registered";
}

function mapLiveTop10RegistrationState(
  value?: string | null,
): StrategySearchTrialRow["registrationState"] {
  if (value === "등록됨" || value === "registered") return "registered";
  if (value === "중복" || value === "duplicate") return "duplicate";
  if (value === "등록 실패" || value === "registration_failed") return "registration_failed";
  if (value === "미등록" || value === "not_registered") return "not_registered";
  return null;
}

function cardToTrialRow(
  card: ResearchResultCardView,
  matchingTrial: StrategySearchTrialRow | null,
  jitterEnabled?: boolean | null,
): StrategySearchTrialRow {
  const rankingGroup =
    card.rankingCompatibilityGroup ??
    matchingTrial?.rankingCompatibilityGroup ??
    null;
  const strategyFamily = card.strategyFamily || matchingTrial?.strategyFamily || null;
  const strategyFamilyLabelKo = canonicalStrategyFamilyLabelKo(
    strategyFamily,
    matchingTrial?.strategyFamilyLabelKo ?? null,
  );
  const hasCanonicalGroup = Boolean(
    rankingGroup && rankingGroup !== "unknown_legacy",
  );
  return {
    iteration: card.iteration,
    candidateId: card.candidateId,
    paramsHash: card.paramsHash,
    score: card.score,
    passed: true,
    generatorType: matchingTrial?.generatorType ?? "canonical_summary",
    durationMs: matchingTrial?.durationMs ?? 0,
    failureReasonCodes: matchingTrial?.failureReasonCodes ?? [],
    readableName: card.readableName || matchingTrial?.readableName || null,
    strategyFamily,
    strategyFamilyLabelKo,
    marketResults: card.marketResults ?? matchingTrial?.marketResults,
    totalReturn: card.netReturn,
    mdd: card.maxDrawdown,
    trades: card.tradeCount,
    winRate: card.winRate ?? null,
    sharpe: card.sharpe ?? null,
    profitFactor: card.profitFactor,
    stressPassed: card.stressPassed,
    jitterPassed: card.jitterPassed,
    jitterEnabled: matchingTrial?.jitterEnabled ?? jitterEnabled ?? null,
    params: matchingTrial?.params ?? null,
    researchEvaluationHash: matchingTrial?.researchEvaluationHash ?? null,
    engineCostModel: matchingTrial?.engineCostModel ?? null,
    rankingCompatibilityGroup: rankingGroup,
    rankingEligible: matchingTrial?.rankingEligible ?? hasCanonicalGroup,
    promotionEligible:
      matchingTrial?.promotionEligible ??
      (card.finalRecommendable && hasCanonicalGroup),
    provenanceStatus: matchingTrial?.provenanceStatus ?? null,
    registeredStrategyId: card.registeredStrategyId ?? null,
    registrationState: mapRegistrationState(card),
  };
}

/**
 * Reconcile authoritative candidate rows for `/strategy-search` using strict
 * composite identity (`candidateId|iteration|paramsHash`) and exact job boundary.
 * Never infers identity from return values or merges metrics across different IDs.
 */
export function reconcileTerminalCandidates(input: {
  jobId: string;
  resultsSummary: ResearchResultsSummaryView | null;
  liveTop10Entries?: NonNullable<StrategySearchJobDetail["liveTop10"]>["entries"] | null;
  trials: StrategySearchTrialRow[] | null;
  jitterEnabled?: boolean | null;
}): StrategySearchTrialRow[] {
  const { jobId, resultsSummary, liveTop10Entries, trials, jitterEnabled } = input;
  const rowsByKey = new Map<string, StrategySearchTrialRow>();
  const trialByKey = new Map<string, StrategySearchTrialRow>();
  const unkeyedTrials: StrategySearchTrialRow[] = [];

  for (const trial of trials ?? []) {
    const normalizedFamily = canonicalStrategyFamilyLabelKo(
      trial.strategyFamily,
      trial.strategyFamilyLabelKo,
    );
    const normalized: StrategySearchTrialRow = {
      ...trial,
      strategyFamilyLabelKo: normalizedFamily,
    };
    const key = candidateCompositeKey(normalized);
    if (key) {
      if (!trialByKey.has(key)) trialByKey.set(key, normalized);
    } else {
      unkeyedTrials.push(normalized);
    }
  }

  let ingestedSummaryCards = 0;
  if (resultsSummary && resultsSummary.jobId === jobId) {
    const candidateCards: Array<ResearchResultCardView | null | undefined> = [
      resultsSummary.topRecommend,
      resultsSummary.topProfit,
      ...(resultsSummary.top10 ?? []),
      ...(resultsSummary.representatives ?? []),
    ];
    for (const card of candidateCards) {
      if (!card || card.sourceResearchJobId !== jobId) continue;
      const key = candidateCompositeKey(card);
      if (!key || rowsByKey.has(key)) continue;
      const matchingTrial = trialByKey.get(key) ?? null;
      rowsByKey.set(key, cardToTrialRow(card, matchingTrial, jitterEnabled));
      ingestedSummaryCards += 1;
    }
  }

  if (ingestedSummaryCards === 0 && liveTop10Entries?.length) {
    for (const entry of liveTop10Entries) {
      if (entry.sourceResearchJobId !== jobId) continue;
      const key = candidateCompositeKey({
        candidateId: entry.candidateId,
        iteration: entry.sourceTrialIteration,
        paramsHash: entry.strategyHash,
      });
      if (!key || rowsByKey.has(key)) continue;
      const matchingTrial = trialByKey.get(key) ?? null;
      const strategyFamily =
        entry.strategyFamily ?? matchingTrial?.strategyFamily ?? null;
      rowsByKey.set(key, {
        iteration: entry.sourceTrialIteration!,
        candidateId: entry.candidateId!,
        paramsHash: entry.strategyHash,
        score: entry.score ?? null,
        passed: true,
        generatorType: matchingTrial?.generatorType ?? "live_top10",
        durationMs: matchingTrial?.durationMs ?? 0,
        failureReasonCodes: matchingTrial?.failureReasonCodes ?? [],
        readableName: entry.readableName || entry.displayAlias || null,
        strategyFamily,
        strategyFamilyLabelKo: canonicalStrategyFamilyLabelKo(
          strategyFamily,
          matchingTrial?.strategyFamilyLabelKo ?? null,
        ),
        totalReturn: entry.netReturn,
        mdd: entry.maxDrawdown,
        trades: entry.tradeCount,
        winRate: entry.winRate ?? null,
        sharpe: entry.sharpe ?? null,
        profitFactor: entry.profitFactor,
        stressPassed: matchingTrial?.stressPassed ?? null,
        jitterPassed: matchingTrial?.jitterPassed ?? null,
        jitterEnabled: matchingTrial?.jitterEnabled ?? jitterEnabled ?? null,
        params: matchingTrial?.params ?? null,
        researchEvaluationHash: matchingTrial?.researchEvaluationHash ?? null,
        engineCostModel: matchingTrial?.engineCostModel ?? null,
        rankingCompatibilityGroup:
          matchingTrial?.rankingCompatibilityGroup ?? null,
        rankingEligible: matchingTrial?.rankingEligible,
        promotionEligible: matchingTrial?.promotionEligible ?? false,
        provenanceStatus: matchingTrial?.provenanceStatus ?? null,
        registeredStrategyId: matchingTrial?.registeredStrategyId ?? null,
        registrationState:
          mapLiveTop10RegistrationState(entry.registrationState) ??
          matchingTrial?.registrationState ??
          null,
      });
    }
  }

  for (const [key, trial] of trialByKey) {
    if (!rowsByKey.has(key)) {
      rowsByKey.set(key, trial);
    }
  }

  return [...rowsByKey.values(), ...unkeyedTrials];
}

/**
 * Select the Holdout target candidate by authoritative canonical identity:
 * topRecommend -> topProfit -> top10[0] -> highest net-return passed trial.
 */
export function selectPrimaryHoldoutCandidate(input: {
  reconciledTrials: StrategySearchTrialRow[];
  resultsSummary: ResearchResultsSummaryView | null;
}): StrategySearchTrialRow | null {
  const { reconciledTrials, resultsSummary } = input;
  const byKey = new Map<string, StrategySearchTrialRow>();
  for (const row of reconciledTrials) {
    if (!row.passed) continue;
    const key = candidateCompositeKey(row);
    if (key && !byKey.has(key)) byKey.set(key, row);
  }
  const preferredRefs: Array<ResearchResultCardView | null | undefined> = [
    resultsSummary?.topRecommend,
    resultsSummary?.topProfit,
    resultsSummary?.top10?.[0],
  ];
  for (const ref of preferredRefs) {
    if (!ref) continue;
    const key = candidateCompositeKey(ref);
    if (key && byKey.has(key)) return byKey.get(key)!;
  }
  const passed = reconciledTrials.filter((row) => row.passed);
  if (passed.length === 0) return null;
  return [...passed].sort(
    (a, b) => (b.totalReturn ?? -Infinity) - (a.totalReturn ?? -Infinity),
  )[0]!;
}
