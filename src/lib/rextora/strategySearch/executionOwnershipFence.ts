import fs from "node:fs";
import path from "node:path";
import { withAgentSessionWriteLock } from "../agent/v2/session/sessionPersistence";

/** Shared lock serializes lease replacement against fenced execution writes. */
export const SEARCH_EXECUTION_OWNERSHIP_LOCK =
  "agent_strategy_search_execution_capacity";

export class SearchExecutionOwnershipLostError extends Error {
  readonly code = "EXECUTION_OWNERSHIP_LOST" as const;

  constructor(jobId: string) {
    super(`strategy-search execution ownership was lost: ${jobId}`);
    this.name = "SearchExecutionOwnershipLostError";
  }
}

export function withSearchExecutionOwnershipFence<T>(input: {
  rootDir: string;
  jobId: string;
  ownerId: string;
  work: () => T;
}): T {
  return withAgentSessionWriteLock(
    SEARCH_EXECUTION_OWNERSHIP_LOCK,
    () => {
      const ownerPath = path.join(
        input.rootDir,
        "owners",
        `${input.jobId}.owner.json`,
      );
      let current: { jobId?: unknown; ownerId?: unknown; releasedAt?: unknown };
      try {
        current = JSON.parse(fs.readFileSync(ownerPath, "utf8")) as typeof current;
      } catch {
        throw new SearchExecutionOwnershipLostError(input.jobId);
      }
      if (
        current.jobId !== input.jobId ||
        current.ownerId !== input.ownerId ||
        current.releasedAt != null
      ) {
        throw new SearchExecutionOwnershipLostError(input.jobId);
      }
      return input.work();
    },
    input.rootDir,
  );
}
