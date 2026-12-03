import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaultDefinition } from "@/src/lib/rextora/strategy/definition/validator";
import { buildOrderBlockLongSequence } from "@/src/lib/rextora/strategy/definition/eventSequence";
import { createStrategy, getStrategyById, getStrategiesRoot, saveStrategy } from "@/src/lib/rextora/strategy/strategyStore";
import { overrideRextoraDataDir } from "./helpers/productionResearchBaseline";
import {
  readEventSequenceRiskValues,
  updateEventSequenceRiskValues,
} from "@/src/lib/rextora/strategy/definition/eventSequenceRiskEditor";

function definitionWithSequence() {
  const base = defaultDefinition({
    strategyId: "risk_editor_fixture",
    strategyName: "Risk editor fixture",
    strategyType: "condition_builder",
    timeframe: "15m",
  });
  const eventSequence = buildOrderBlockLongSequence({
    direction: "long",
    penetrationPct: 0.5,
    stopAtrMult: 1.5,
    tpAtrMult: 2.5,
    maxHoldBars: 80,
    zoneLookback: 20,
  });
  eventSequence.steps.find((step) => step.kind === "stop_loss")!.params.anchor = "zone_low";
  eventSequence.steps.find((step) => step.kind === "stop_loss")!.params.futureSchemaMarker = "preserve-me";
  eventSequence.steps.find((step) => step.kind === "max_hold_exit")!.params.ownerNote = "keep";
  if (eventSequence.combination) {
    eventSequence.combination.operator = "weighted_score";
    eventSequence.combination.weightedThreshold = eventSequence.combination.blocks.reduce((sum, block) => sum + block.weight, 0);
    eventSequence.combination.blocks[0]!.params.futureBlockMarker = true;
  }
  return { ...base, eventSequence };
}

describe("event-sequence risk editor", () => {
  it("reads effective executor values from step overrides", () => {
    expect(readEventSequenceRiskValues(definitionWithSequence())).toEqual({
      stopLossAtrMult: 1.5,
      takeProfitAtrMult: 2.5,
      maxHoldBars: 80,
    });
  });

  it("updates risk mirrors and only effective step params while preserving all other canonical fields", () => {
    const before = definitionWithSequence();
    const result = updateEventSequenceRiskValues(before, {
      stopLossAtrMult: 1.8,
      takeProfitAtrMult: 2.9,
      maxHoldBars: 95,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const { definition: after } = result;
    expect(after.risk).toMatchObject({ stopLossAtrMult: 1.8, takeProfitAtrMult: 2.9, maxHoldBars: 95 });
    expect(after.eventSequence?.steps.find((step) => step.kind === "stop_loss")?.params)
      .toMatchObject({ atrMult: 1.8, anchor: "zone_low", futureSchemaMarker: "preserve-me" });
    expect(after.eventSequence?.steps.find((step) => step.kind === "take_profit")?.params.atrMult).toBe(2.9);
    expect(after.eventSequence?.steps.find((step) => step.kind === "max_hold_exit")?.params)
      .toMatchObject({ maxHoldBars: 95, ownerNote: "keep" });
    expect(after.eventSequence?.combination).toEqual(before.eventSequence?.combination);
    expect(after.entryConditions).toEqual(before.entryConditions);
    expect(after.exitConditions).toEqual(before.exitConditions);
    expect(after.positionSizing).toEqual(before.positionSizing);
    expect(after.execution).toEqual(before.execution);
    expect(after.metadata).toEqual(before.metadata);
    expect(after.strategyId).toBe(before.strategyId);
    expect(after.sourceStrategyId).toBe(before.sourceStrategyId);
  });

  it.each([
    { stopLossAtrMult: 0, takeProfitAtrMult: 2, maxHoldBars: 10 },
    { stopLossAtrMult: 1, takeProfitAtrMult: Number.NaN, maxHoldBars: 10 },
    { stopLossAtrMult: 1, takeProfitAtrMult: 2, maxHoldBars: 1.5 },
    { stopLossAtrMult: 1, takeProfitAtrMult: 2, maxHoldBars: Number.MAX_SAFE_INTEGER + 1 },
  ])("rejects invalid risk values %#", (values) => {
    expect(updateEventSequenceRiskValues(definitionWithSequence(), values).ok).toBe(false);
  });

  it("persists a risk-only edit without changing canonical sequence, owner, or strategy identity", () => {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-sequence-risk-"));
    const restoreDataRoot = overrideRextoraDataDir(dataRoot);
    try {
      const definition = definitionWithSequence();
      const created = createStrategy({
        ownerUserId: "owner-sequence-risk",
        name: definition.strategyName,
        strategyType: "condition_builder",
        timeframe: "15m",
        definition,
      });
      const before = getStrategyById(created.id)!;
      const edited = updateEventSequenceRiskValues(before.definition!, {
        stopLossAtrMult: 1.75,
        takeProfitAtrMult: 2.75,
        maxHoldBars: 88,
      });
      expect(edited.ok).toBe(true);
      if (!edited.ok) return;

      const saved = saveStrategy(created.id, { definition: edited.definition });
      const reloaded = getStrategyById(created.id)!;
      const strategyRoot = getStrategiesRoot();
      const strategyFile = JSON.parse(fs.readFileSync(path.join(strategyRoot, `${created.id}.json`), "utf8"));
      const index = JSON.parse(fs.readFileSync(path.join(strategyRoot, "index.json"), "utf8")) as {
        strategies: Array<{ id: string; ownerUserId?: string; paramsHash: string; strategyHash: string }>;
      };
      const row = index.strategies.find((item) => item.id === created.id);

      expect(saved.id).toBe(before.id);
      expect(reloaded.ownerUserId).toBe(before.ownerUserId);
      expect(reloaded.strategyHash).not.toBe(before.strategyHash);
      expect(reloaded.paramsHash).not.toBe(before.paramsHash);
      expect(reloaded.definition?.risk).toMatchObject({ stopLossAtrMult: 1.75, takeProfitAtrMult: 2.75, maxHoldBars: 88 });
      expect(reloaded.definition?.eventSequence?.combination).toEqual(before.definition?.eventSequence?.combination);
      expect(reloaded.definition?.eventSequence?.steps.find((step) => step.kind === "stop_loss")?.params)
        .toMatchObject({ atrMult: 1.75, anchor: "zone_low", futureSchemaMarker: "preserve-me" });
      expect(strategyFile.definition).toEqual(reloaded.definition);
      expect(row).toMatchObject({ id: created.id, paramsHash: reloaded.paramsHash, strategyHash: reloaded.strategyHash });
      expect(reloaded.liveActive).toBe(false);
      expect(reloaded.liveEligible).toBe(false);
    } finally {
      restoreDataRoot();
      fs.rmSync(dataRoot, { recursive: true, force: true });
    }
  });
});
