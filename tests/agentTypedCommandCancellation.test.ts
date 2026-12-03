import { beforeEach, describe, expect, it, vi } from "vitest";

const search = vi.hoisted(() => ({
  create: vi.fn(),
  start: vi.fn(),
}));

vi.mock("../src/lib/rextora/strategySearch/jobApiService", () => ({
  createStrategySearchJobApi: search.create,
  startStrategySearchJobApi: search.start,
}));

import { cancelPendingCommand, getCommand, saveCommand } from "../src/lib/rextora/agent/commandStore";
import { executeApprovedCommand } from "../src/lib/rextora/agent/commandExecutor";
import { createTypedCommand } from "../src/lib/rextora/agent/typedCommand";

describe("typed command cancellation", () => {
  const owner = { userId: "typed-cancel-owner", role: "operator" as const };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("cancels only the pending owner command and fences a stale approval from execution", async () => {
    const command = createTypedCommand({
      commandType: "create_strategy_search_job",
      parameters: { createBody: { symbols: ["BTCUSDT"], timeframe: "15m" } },
    });
    saveCommand(command, owner.userId);

    const cancelled = cancelPendingCommand(command.commandId, owner.userId);
    expect(cancelled).toMatchObject({
      commandId: command.commandId,
      approvalStatus: "cancelled",
      executionStatus: "not_started",
      errorCode: "USER_CANCELLED",
    });
    expect(getCommand(command.commandId, owner.userId)?.approvalStatus).toBe("cancelled");
    expect(cancelPendingCommand(command.commandId, owner.userId)).toBeNull();
    expect(cancelPendingCommand(command.commandId, "different-owner")).toBeNull();

    const staleApproval = await executeApprovedCommand(command, owner);
    expect(staleApproval.command.approvalStatus).toBe("cancelled");
    expect(staleApproval.command.executionStatus).toBe("not_started");
    expect(search.create).not.toHaveBeenCalled();
    expect(search.start).not.toHaveBeenCalled();
  });

  it("does not cancel a command that has already left pending approval", () => {
    const command = createTypedCommand({
      commandType: "create_strategy_search_job",
      parameters: { createBody: { symbols: ["ETHUSDT"], timeframe: "1h" } },
    });
    saveCommand({ ...command, approvalStatus: "approved", executionStatus: "running" }, owner.userId);

    expect(cancelPendingCommand(command.commandId, owner.userId)).toBeNull();
    expect(getCommand(command.commandId, owner.userId)).toMatchObject({
      approvalStatus: "approved",
      executionStatus: "running",
    });
  });
});
