import crypto from "node:crypto";
import type { ResearchResultsSummary } from "@/src/lib/rextora/strategySearch/researchResultsSummary";
import type { ResearchConfiguration, ResearchEvidence } from "./researchTypes";

export function configurationKey(configuration: ResearchConfiguration): string {
  return JSON.stringify({
    symbol: configuration.symbol.toUpperCase(),
    timeframe: configuration.timeframe.toLowerCase(),
    patternIds: [...configuration.patternIds].sort(),
    parametersHash: configuration.parametersHash,
  });
}

export function matchesResearchMarketConfiguration(
  candidate: Pick<ResearchConfiguration, "symbol" | "timeframe"> | null,
  execution: { symbols: string[]; timeframe: string },
): boolean {
  return Boolean(
    candidate &&
    execution.symbols.length === 1 &&
    execution.symbols[0]?.trim().toUpperCase() === candidate.symbol.trim().toUpperCase() &&
    execution.timeframe.trim().toLowerCase() === candidate.timeframe.trim().toLowerCase(),
  );
}

export function evidenceFromResearchSummary(
  summary: ResearchResultsSummary,
  recordedAt: string | null = null,
): ResearchEvidence[] {
  return summary.top10.map((card) => {
    const symbols = [...new Set(
      (card.symbols ?? summary.symbols ?? [card.symbol])
        .map((symbol) => symbol.trim().toUpperCase())
        .filter(Boolean),
    )];
    const singleMarket = symbols.length === 1;
    return {
      evidenceId: `evidence_${crypto.createHash("sha256").update(`${summary.jobId}:${card.iteration}`).digest("hex").slice(0, 16)}`,
      kind: "top_result" as const,
      sourceId: `${summary.jobId}#${card.iteration}`,
      verified: true as const,
      rankingCompatibilityGroup: card.rankingCompatibilityGroup ?? null,
      configuration: singleMarket ? {
        symbol: symbols[0]!,
        timeframe: card.timeframe,
        patternIds: card.patternStack
          ? card.patternStack.split(/[+·,]/).map((item) => item.trim()).filter(Boolean)
          : [],
        parametersHash: card.paramsHash,
      } : null,
      // The legacy card metrics describe only its first window. Do not project
      // them as aggregate multi-market evidence without per-market aggregation.
      metrics: singleMarket ? {
        totalReturn: card.netReturn,
        mdd: card.maxDrawdown,
        tradeCount: card.tradeCount,
        profitFactor: card.profitFactor,
        totalCost: card.totalCost,
      } : null,
      status: singleMarket && card.finalRecommendable ? "recommendable" as const : "reviewed" as const,
      rejectionReasons: !singleMarket
        ? ["여러 심볼에 대한 단일 통합 지표로 확인할 수 없어 단일시장 연구 근거로 투영하지 않았습니다."]
        : card.finalRecommendable ? [] : [card.primaryWeakness].filter(Boolean),
      recordedAt,
    };
  });
}

export interface LinkedBacktestEvidenceInput {
  runId: string;
  iteration: number;
  paramsHash: string;
  createdAt: string;
  status: string;
  totalReturn: number | null;
  mdd: number | null;
  tradeCount: number | null;
  profitFactor: number | null;
  totalCostUsdt: number | null;
  symbols?: string[];
  timeframe?: string;
}

/** Add only already owner/strategy/hash-verified persisted Backtests to Brain evidence. */
export function evidenceFromLinkedBacktests(
  candidates: ResearchEvidence[],
  backtests: LinkedBacktestEvidenceInput[],
): ResearchEvidence[] {
  return backtests.flatMap((backtest) => {
    if (backtest.status !== "completed" || !backtest.paramsHash) return [];
    const candidate = candidates.find(
      (item) =>
        item.kind === "top_result" &&
        item.sourceId.endsWith(`#${backtest.iteration}`) &&
        item.configuration?.parametersHash === backtest.paramsHash &&
        matchesResearchMarketConfiguration(item.configuration, {
          symbols: backtest.symbols ?? [],
          timeframe: backtest.timeframe ?? "",
        }),
    );
    if (!candidate) return [];
    return [{
      evidenceId: `backtest_${crypto.createHash("sha256").update(backtest.runId).digest("hex").slice(0, 16)}`,
      kind: "backtest" as const,
      sourceId: backtest.runId,
      verified: true as const,
      rankingCompatibilityGroup: candidate.rankingCompatibilityGroup ?? null,
      configuration: candidate.configuration,
      metrics: {
        totalReturn: backtest.totalReturn,
        mdd: backtest.mdd,
        tradeCount: backtest.tradeCount,
        profitFactor: backtest.profitFactor,
        totalCost: backtest.totalCostUsdt,
      },
      status: backtest.status,
      rejectionReasons: [],
      recordedAt: backtest.createdAt,
      relatedEvidenceId: candidate.evidenceId,
    }];
  });
}

export function testedConfigurationKeys(evidence: ResearchEvidence[]): Set<string> {
  return new Set(
    evidence
      .filter((item) => item.configuration)
      .map((item) => configurationKey(item.configuration!)),
  );
}

