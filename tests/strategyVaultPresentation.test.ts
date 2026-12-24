import { describe, expect, it } from "vitest";
import { strategyVaultPresentation } from "../components/rextora/results/strategyVaultPresentation";
import { isTestStrategyRecord } from "../src/lib/rextora/strategy/strategyTestFilter";

describe("strategy vault presentation", () => {
  it("marks explicit test-data metadata without calling it verification-only", () => {
    expect(strategyVaultPresentation({
      name: "fixture strategy",
      testData: true,
    })).toMatchObject({
      originalName: "fixture strategy",
      testDataLabel: "테스트 데이터",
    });
  });

  it("does not classify a VERIFY_ name as test or verification-only provenance", () => {
    const originalName = "VERIFY_PATTERN_CANONICAL1_1785";
    expect(strategyVaultPresentation({ name: originalName })).toEqual({
      originalName,
      testDataLabel: null,
      metadataLabel: null,
    });
  });

  it("keeps the original name and presents existing type, market, timeframe, and source metadata", () => {
    expect(strategyVaultPresentation({
      name: "user saved name",
      type: "사용자",
      symbols: ["BTCUSDT", "ETHUSDT"],
      timeframe: "15m",
      sourceStatus: "user_created",
    })).toEqual({
      originalName: "user saved name",
      testDataLabel: null,
      metadataLabel: "유형 사용자 · 시장 BTCUSDT, ETHUSDT · 시간봉 15분봉 · 출처 사용자 전략",
    });
  });

  it("preserves the original name when provenance and secondary metadata are missing", () => {
    expect(strategyVaultPresentation({ name: "ordinary user strategy" })).toEqual({
      originalName: "ordinary user strategy",
      testDataLabel: null,
      metadataLabel: null,
    });
  });

  it("accepts explicit testData metadata but does not infer it from the strategy name", () => {
    expect(strategyVaultPresentation({
      name: "ordinary user strategy",
      metadata: { testData: true },
    }).testDataLabel).toBe("테스트 데이터");
    expect(strategyVaultPresentation({
      name: "VERIFY_ONLY_EXAMPLE",
      metadata: { testData: false },
    }).testDataLabel).toBeNull();
  });

  it("keeps explicit testData excluded by the normal Vault filter without filtering VERIFY_ alone", () => {
    expect(isTestStrategyRecord({
      id: "fixture-test-data",
      name: "user-facing test fixture",
      testData: true,
    } as never)).toBe(true);
    expect(isTestStrategyRecord({
      id: "fixture-verify-prefix",
      name: "VERIFY_PATTERN_CANONICAL1_1785",
    } as never)).toBe(false);
    expect(isTestStrategyRecord({
      id: "normal-user-strategy",
      name: "Normal user strategy",
    } as never)).toBe(false);
  });
});
