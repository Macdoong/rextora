import { patchSearchCheckpoint, resolveStrategySearchStoreRoot, type StrategySearchStoreOptions } from "./jobStore";
import { withSearchExecutionOwnershipFence } from "./executionOwnershipFence";
import { readResearchOperations, RESEARCH_OPERATION_LIMIT, type ResearchOperationInput } from "./researchOperations";

/** Observability must never determine a research outcome. Use the existing locked checkpoint. */
export function recordResearchOperation(jobId: string, input: ResearchOperationInput, store?: StrategySearchStoreOptions) {
  try {
    const write = () => patchSearchCheckpoint(jobId, checkpoint => {
      const previous = readResearchOperations(checkpoint.researchOperations);
      return { researchOperations: readResearchOperations([...previous, {
        ...input, sequence: (previous.at(-1)?.sequence ?? 0) + 1, at: new Date().toISOString(),
      }].slice(-RESEARCH_OPERATION_LIMIT)) };
    }, store);
    if (store?.executionOwnerId) withSearchExecutionOwnershipFence({
      rootDir: resolveStrategySearchStoreRoot(store), jobId, ownerId: store.executionOwnerId, work: write,
    });
    else write();
  } catch { /* telemetry is best effort; never fail an evaluation */ }
}
