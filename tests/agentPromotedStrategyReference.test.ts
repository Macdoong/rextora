import { describe, expect, it } from "vitest";
import { buildBacktestPlanDraft } from "../src/lib/rextora/agent/planDrafts";
import { promotedStrategyReference } from "../src/lib/rextora/agent/v2/reasoning/promotedStrategyReference";

describe("approved research promotion reference", () => {
  it("resolves the single promoted strategy without exposing hashes", () => {
    expect(promotedStrategyReference([{
      toolId: "results.promote",
      result: {
        ok: true,
        data: {
          mode: "top",
          promotedCount: 1,
          promoted: [{
            strategyId: "strategy_123",
            strategyName: "BTC trend candidate",
            strategyHash: "internal-hash",
            paramsHash: "internal-params-hash",
          }],
        },
      },
    }])).toEqual({
      strategyId: "strategy_123",
      strategyName: "BTC trend candidate",
    });
  });

  it("does not select a strategy for failed, empty, or multi-candidate promotion results", () => {
    const base = {
      toolId: "results.promote",
      result: { ok: true, data: { mode: "top", promotedCount: 0, promoted: [] } },
    };
    expect(promotedStrategyReference([base])).toBeNull();
    expect(promotedStrategyReference([{
      ...base,
      result: {
        ok: true,
        data: {
          mode: "top",
          promotedCount: 2,
          promoted: [
            { strategyId: "a", strategyName: "A" },
            { strategyId: "b", strategyName: "B" },
          ],
        },
      },
    }])).toBeNull();
    expect(promotedStrategyReference([{
      ...base,
      result: { ok: false, data: { mode: "single", strategyId: "a", strategyName: "A" } },
    }])).toBeNull();
  });

  it("lets a later Backtest plan resolve the retained candidate without starting execution", () => {
    const promoted = promotedStrategyReference([{
      toolId: "results.promote",
      result: {
        ok: true,
        data: {
          mode: "top",
          promotedCount: 1,
          promoted: [{ strategyId: "strategy_456", strategyName: "ETH pullback" }],
        },
      },
    }]);
    expect(promoted).not.toBeNull();

    const draft = buildBacktestPlanDraft({
      strategyId: promoted!.strategyId,
      strategyLabel: promoted!.strategyName,
    });
    expect(draft.typedCommand?.strategyId).toBe("strategy_456");
    const backtestRange = draft.typedCommand?.parameters as {
      fromOpenTime?: number;
      toOpenTime?: number;
    } | undefined;
    expect(backtestRange?.fromOpenTime).toEqual(expect.any(Number));
    expect(backtestRange?.toOpenTime).toEqual(expect.any(Number));
    expect(draft.fields.find((field) => field.key === "period")?.value).toContain(" ~ ");
    expect(draft.executionStarted).toBe(false);
    expect(draft.requiresApproval).toBe(true);
  });
});
