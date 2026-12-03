import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import {
  evaluateBuilderSignal,
  evaluateConditionNode,
} from "../src/lib/rextora/strategy/conditions/evaluator";
import {
  detectSupportResistance,
  type SrParams,
} from "../src/lib/rextora/strategy/conditions/supportResistance";
import {
  defaultDefinition,
  validateCanonicalDefinition,
} from "../src/lib/rextora/strategy/definition/validator";

function candlesFrom(rows: Array<[number, number, number, number]>): OhlcvCandle[] {
  return rows.map(([open, high, low, close], index) => ({
    openTime: index * 60_000,
    closeTime: (index + 1) * 60_000 - 1,
    open,
    high,
    low,
    close,
    volume: 1_000,
  }));
}

function supportZoneCase() {
  const rows = Array.from({ length: 28 }, () => [107, 110, 105, 107] as [number, number, number, number]);
  rows[5] = [101, 102, 100, 101];
  rows[12] = [101, 102, 100.1, 101];
  rows[19] = [90, 93, 89, 90];
  rows[22] = [100.2, 101, 99.9, 100.2];
  const candles = candlesFrom(rows);
  const params: SrParams = {
    lookback: 20,
    minTouches: 2,
    tolerancePct: 0.2,
    zoneWidthPct: 0.2,
    volumeConfirmation: false,
    breakoutConfirmation: true,
    maxAgeBars: 100,
  };
  const definition = defaultDefinition({
    strategyId: "support-zone-breakout-boundary",
    strategyName: "Support-zone breakout boundary",
  });
  definition.entryConditions.long.children = [{
    id: "support-zone-breakout-boundary-leaf",
    type: "support_zone",
    category: "support_resistance",
    enabled: true,
    parameters: {
      lookback: params.lookback,
      min_touches: params.minTouches,
      tolerance_pct: params.tolerancePct,
      zone_width_pct: params.zoneWidthPct,
      volume_confirmation: params.volumeConfirmation,
      breakout_confirmation: params.breakoutConfirmation,
      max_age_bars: params.maxAgeBars,
    },
    comparison: "true",
    value: true,
    validationStatus: "ok",
  }];
  const baseline = detectSupportResistance(candles, 22, "support_zone", {
    ...params,
    breakoutConfirmation: false,
  });
  if (!baseline.zone) throw new Error("Expected the deterministic fixture to produce a support zone.");
  return { candles, params, definition, zone: baseline.zone };
}

describe("support-zone breakout confirmation acceptance", () => {
  it("uses the authored boolean from canonical validation through evaluator and detector", () => {
    const { candles, params, definition } = supportZoneCase();
    expect(validateCanonicalDefinition(definition).ok).toBe(true);

    const ordinaryTouch = detectSupportResistance(candles, 22, "support_zone", {
      ...params,
      breakoutConfirmation: false,
    });
    const confirmedOnly = detectSupportResistance(candles, 22, "support_zone", params);
    expect(ordinaryTouch.hit).toBe(true);
    expect(confirmedOnly.hit).toBe(false);
    expect(evaluateConditionNode(definition.entryConditions.long.children[0]!, {
      candles,
      bar: 22,
    })).toBe(false);
    expect(evaluateBuilderSignal(definition, { candles, bar: 22 })).toBe("FLAT");
  });

  it("requires a strict close beyond the lower zone edge; a wick-only break is insufficient", () => {
    const { candles, params, definition, zone } = supportZoneCase();
    const wickOnly = [...candles];
    wickOnly[22] = {
      ...wickOnly[22]!,
      open: zone.low + 0.2,
      high: zone.low + 0.4,
      low: zone.low - 0.5,
      close: zone.low,
    };
    expect(wickOnly[22]!.low).toBeLessThan(zone.low);
    expect(wickOnly[22]!.close).toBe(zone.low);
    expect(detectSupportResistance(wickOnly, 22, "support_zone", params).hit).toBe(false);
    expect(evaluateConditionNode(definition.entryConditions.long.children[0]!, {
      candles: wickOnly,
      bar: 22,
    })).toBe(false);
    expect(evaluateBuilderSignal(definition, { candles: wickOnly, bar: 22 })).toBe("FLAT");

    const closeBeyond = [...wickOnly];
    closeBeyond[22] = { ...closeBeyond[22]!, close: zone.low - 0.000001 };
    expect(detectSupportResistance(closeBeyond, 22, "support_zone", params).hit).toBe(true);
    expect(evaluateConditionNode(definition.entryConditions.long.children[0]!, {
      candles: closeBeyond,
      bar: 22,
    })).toBe(true);
    expect(evaluateBuilderSignal(definition, { candles: closeBeyond, bar: 22 })).toBe("LONG");
  });

  it("does not let candles after the signal timestamp change the breakout result", () => {
    const { candles, params, definition, zone } = supportZoneCase();
    const closeBeyond = [...candles];
    closeBeyond[22] = {
      ...closeBeyond[22]!,
      open: zone.low + 0.2,
      high: zone.low + 0.4,
      low: zone.low - 0.5,
      close: zone.low - 0.000001,
    };
    const withFutureExtremes = [
      ...closeBeyond,
      { ...closeBeyond[26]!, high: 1_000, low: 1, close: 500 },
      { ...closeBeyond[27]!, high: 900, low: 2, close: 450 },
    ];
    expect(detectSupportResistance(withFutureExtremes, 22, "support_zone", params).hit).toBe(true);
    expect(evaluateConditionNode(definition.entryConditions.long.children[0]!, {
      candles: withFutureExtremes,
      bar: 22,
    })).toBe(true);
    expect(evaluateBuilderSignal(definition, { candles: withFutureExtremes, bar: 22 })).toBe("LONG");
  });
});
