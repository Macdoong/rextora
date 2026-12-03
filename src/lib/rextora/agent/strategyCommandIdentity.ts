import {
  canExecuteStoredStrategy,
  type ResourceActor,
} from "@/src/lib/rextora/auth/searchResourceAccess";
import { getStrategyById } from "@/src/lib/rextora/strategy/strategyStore";
import { computeStrategyHash } from "@/src/lib/rextora/strategy/strategyHash";
import { storedToDefinition } from "@/src/lib/rextora/strategy/definition/bridge";

/** Resolve an execution identity only from a strategy the actor may execute. */
export function resolveExecutableStrategyHash(
  strategyId: string | null | undefined,
  actor: ResourceActor | null | undefined,
): string | null {
  const id = strategyId?.trim();
  if (!id || !actor?.userId?.trim()) return null;
  const strategy = getStrategyById(id);
  if (!strategy || !canExecuteStoredStrategy(actor, strategy)) return null;
  return strategy.strategyHash ?? computeStrategyHash(storedToDefinition(strategy));
}
