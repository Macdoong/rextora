import {
  canReadStoredStrategy,
  type ResourceActor,
} from "../auth/searchResourceAccess";
import { storedToDefinition } from "../strategy/definition/bridge";
import { computeParamsHash, computeStrategyHash } from "../strategy/strategyHash";
import { getStrategyById } from "../strategy/strategyStore";

/** Immutable identity proof for a Strategy-sourced Search follow-up. */
export type StrategyResearchBasisSnapshot = {
  version: 1;
  source: "strategy";
  suggestedResearchBasisId: "improve_best";
  strategyId: string;
  strategyHash: string;
  paramsHash: string;
  strategyName: string;
  sourceOwnerUserId: string | null;
  strategyType: string;
  timeframe: string;
  symbols: string[];
};

export class StrategyResearchBasisError extends Error {
  constructor(
    message: string,
    readonly code: "NOT_FOUND" | "STRATEGY_CHANGED" | "INVALID_SOURCE",
    readonly httpStatus: number,
  ) {
    super(message);
    this.name = "StrategyResearchBasisError";
  }
}

function notFound(): StrategyResearchBasisError {
  return new StrategyResearchBasisError("전략을 찾을 수 없습니다.", "NOT_FOUND", 404);
}

/** Resolve the current owner-authorized canonical strategy identity. */
export function loadStrategyResearchBasis(
  strategyId: string,
  actor: ResourceActor,
): StrategyResearchBasisSnapshot {
  const id = strategyId.trim();
  if (!id || id.length > 120 || !actor.userId) throw notFound();

  let strategy;
  try {
    strategy = getStrategyById(id);
  } catch {
    throw notFound();
  }
  if (!strategy || !canReadStoredStrategy(actor, strategy)) throw notFound();

  let canonicalDefinition: ReturnType<typeof storedToDefinition>;
  let strategyHash: string;
  try {
    canonicalDefinition = storedToDefinition(strategy);
    strategyHash = computeStrategyHash(canonicalDefinition);
  } catch {
    throw new StrategyResearchBasisError(
      "전략의 canonical 정의를 확인할 수 없어 후속 탐색을 차단했습니다.",
      "STRATEGY_CHANGED",
      409,
    );
  }
  const paramsHash = computeParamsHash(strategy.params);
  if (
    !/^[a-f0-9]{64}$/.test(strategyHash) ||
    !/^[a-f0-9]{12}$/.test(paramsHash) ||
    (strategy.strategyHash != null && strategy.strategyHash !== strategyHash) ||
    strategy.paramsHash !== paramsHash
  ) {
    throw new StrategyResearchBasisError(
      "전략의 저장된 identity가 canonical 정의와 일치하지 않아 후속 탐색을 차단했습니다.",
      "STRATEGY_CHANGED",
      409,
    );
  }

  return {
    version: 1,
    source: "strategy",
    suggestedResearchBasisId: "improve_best",
    strategyId: strategy.id,
    strategyHash,
    paramsHash,
    strategyName: strategy.name,
    sourceOwnerUserId: strategy.ownerUserId?.trim() || null,
    strategyType: canonicalDefinition.strategyType,
    timeframe: canonicalDefinition.timeframe,
    symbols: canonicalDefinition.symbols,
  };
}

/** Re-resolve a proposed Strategy source at the Search creation boundary. */
export function resolveStrategyResearchBasisForCreate(
  body: unknown,
  actor: ResourceActor,
): StrategyResearchBasisSnapshot | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const record = body as Record<string, unknown>;
  const rawBasis = record.researchBasis;
  if (!rawBasis || typeof rawBasis !== "object" || Array.isArray(rawBasis) ||
    (rawBasis as Record<string, unknown>).source !== "strategy") return null;
  if (!record.operatorPlan || typeof record.operatorPlan !== "object" || Array.isArray(record.operatorPlan)) {
    throw new StrategyResearchBasisError(
      "전략 후속 탐색 근거를 저장할 작업 계획이 필요합니다.",
      "INVALID_SOURCE",
      400,
    );
  }

  const basis = rawBasis as Record<string, unknown>;
  const strategyId = typeof basis.strategyId === "string" ? basis.strategyId.trim() : "";
  const expectedStrategyHash = typeof basis.strategyHash === "string" ? basis.strategyHash.trim() : "";
  const expectedParamsHash = typeof basis.paramsHash === "string" ? basis.paramsHash.trim() : "";
  if (!strategyId || !/^[a-f0-9]{64}$/.test(expectedStrategyHash) || !/^[a-f0-9]{12}$/.test(expectedParamsHash)) {
    throw new StrategyResearchBasisError(
      "전략 후속 탐색에는 제안 당시의 canonical identity가 필요합니다.",
      "INVALID_SOURCE",
      400,
    );
  }

  const current = loadStrategyResearchBasis(strategyId, actor);
  if (current.strategyHash !== expectedStrategyHash || current.paramsHash !== expectedParamsHash) {
    throw new StrategyResearchBasisError(
      "제안 이후 전략 정의가 변경되었습니다. 최신 전략으로 후속 탐색을 다시 준비해 주세요.",
      "STRATEGY_CHANGED",
      409,
    );
  }
  return current;
}
