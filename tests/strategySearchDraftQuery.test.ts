import { describe, expect, it } from "vitest";
import {
  buildStrategySearchDraftHref,
  parseStrategySearchDraftQuery,
} from "../components/rextora/strategySearch/draftQuery";

describe("AI-to-Strategy-Search draft query bootstrap", () => {
  it("leaves ordinary Strategy Search URLs untouched", () => {
    expect(parseStrategySearchDraftQuery("?jobId=search_123")).toEqual({
      hasDraft: false,
      formPatch: null,
      issues: [],
    });
  });

  it("hydrates allowlisted symbol, timeframe, pattern spaces, and leverage settings", () => {
    const result = parseStrategySearchDraftQuery(
      "?draftSymbol=BTCUSDT&draftTimeframe=15m&draftSpaces=order_block%2Cfvg&draftLeverageMode=range&draftLeverageMin=1&draftLeverageMax=2",
    );

    expect(result.issues).toEqual([]);
    expect(result.formPatch).toMatchObject({
      symbol: "BTCUSDT",
      timeframe: "15m",
      selectedSpaceIds: ["order_block", "fvg"],
      autoStrategyCombo: false,
      patternConfigLevel: "basic",
      leverageMode: "range",
      leverageMin: "1",
      leverageMax: "2",
    });
  });

  it("round-trips the full multi-market scope without serializing private objective text", () => {
    const href = buildStrategySearchDraftHref({
      symbol: "ETHUSDT",
      timeframe: "15m",
      spaces: ["order_block"],
      createBody: {
        symbols: ["ETHUSDT", "BTCUSDT"],
        privateObjectiveText: "do not include the user's research prompt",
      },
    });
    const url = new URL(href, "http://localhost");
    const result = parseStrategySearchDraftQuery(url.search);

    expect(url.searchParams.get("draftSymbols")).toBe("ETHUSDT,BTCUSDT");
    expect(url.search).not.toContain("research prompt");
    expect(result.issues).toEqual([]);
    expect(result.formPatch).toMatchObject({
      symbol: "ETHUSDT",
      symbols: "ETHUSDT, BTCUSDT",
    });
  });

  it("rejects tampered multi-market draft scope instead of partially applying it", () => {
    for (const query of [
      "?draftSymbol=ETHUSDT&draftSymbols=ETHUSDT%2CSHIBUSDT",
      "?draftSymbol=BTCUSDT&draftSymbols=ETHUSDT%2CBTCUSDT",
      "?draftSymbol=ETHUSDT&draftSymbols=ETHUSDT%2CETHUSDT",
    ]) {
      expect(parseStrategySearchDraftQuery(query)).toMatchObject({
        formPatch: null,
        issues: ["시장 범위"],
      });
    }
  });

  it("round-trips the reviewed analysis window, gates, costs, budget, and leverage without objective text", () => {
    const href = buildStrategySearchDraftHref({
      symbol: "BTCUSDT",
      timeframe: "15m",
      spaces: ["order_block", "fvg"],
      createBody: {
        evaluationWindows: [{
          fromOpenTime: Date.parse("2024-01-01T00:00:00.000Z"),
          toOpenTime: Date.parse("2025-01-01T00:00:00.000Z") - 1,
        }],
        passPolicy: { thresholds: { maxMdd: -0.12, minTradeCount: 20, minTotalReturn: 0.05, minWinRate: 0.55 } },
        baseCostConfig: { feeRate: 0.0004, slippageRate: 0.0002, fundingRate: 0.0001, spreadRate: 0.0003, applyFunding: true, applySpread: false },
        operatorPlan: { leverageMode: "range", leverageMin: 1, leverageMax: 2, candidateBudget: 4, maxExperiments: 8, maxRuntimeMs: 1_200_000, depthProfile: "deep" },
        privateObjectiveText: "must not appear in URL",
      },
    });
    const url = new URL(href, "http://localhost");
    const result = parseStrategySearchDraftQuery(url.search);

    expect(url.search).not.toContain("must not appear");
    expect(result.issues).toEqual([]);
    expect(result.formPatch).toMatchObject({
      symbol: "BTCUSDT",
      timeframe: "15m",
      periodPreset: "custom",
      availableFromDate: "2024-01-01",
      availableToDate: "2024-12-31",
      maxMdd: "12",
      mddPreset: "custom",
      minTradeCount: "20",
      minTotalReturn: "5",
      minWinRate: "55",
      feeRate: "0.0004",
      slippageRate: "0.0002",
      fundingRate: "0.0001",
      spreadRate: "0.0003",
      applyFunding: true,
      applySpread: false,
      leverageMode: "range",
      leverageMin: "1",
      leverageMax: "2",
      candidateBudgetOverride: "4",
      maxExperimentsOverride: "8",
      maxRuntimeMinutesOverride: "20",
      depthProfile: "deep",
    });
  });

  it("round-trips an explicit ranking basis without placing the research objective in the URL", () => {
    const href = buildStrategySearchDraftHref({
      symbol: "BTCUSDT",
      timeframe: "15m",
      spaces: ["order_block"],
      createBody: {
        rankingObjective: "minimize_max_drawdown",
        privateObjectiveText: "private objective must not be serialized",
      },
    });
    const url = new URL(href, "http://localhost");
    const parsed = parseStrategySearchDraftQuery(url.search);

    expect(url.searchParams.get("draftRankingObjective")).toBe("minimize_max_drawdown");
    expect(url.search).not.toContain("private objective");
    expect(parsed.issues).toEqual([]);
    expect(parsed.formPatch?.rankingObjective).toBe("minimize_max_drawdown");
    expect(parseStrategySearchDraftQuery("?draftRankingObjective=unknown")).toMatchObject({
      formPatch: null,
      issues: ["순위 기준"],
    });
  });

  it("maps supported drawdown presets exactly and keeps other valid values editable", () => {
    for (const [value, preset] of [["10", "10"], ["15", "15"], ["20", "20"], ["25", "25"], ["12", "custom"]] as const) {
      const result = parseStrategySearchDraftQuery(`?draftMaxMdd=${value}`);
      expect(result.issues).toEqual([]);
      expect(result.formPatch).toMatchObject({ maxMdd: value, mddPreset: preset });
    }
  });

  it("rejects the entire draft patch when an emitted field is invalid", () => {
    const result = parseStrategySearchDraftQuery(
      "?draftSymbol=NOTREAL&draftTimeframe=15m&draftSpaces=order_block%2Cunknown&draftLeverageMode=range&draftLeverageMin=4&draftLeverageMax=2",
    );

    expect(result.hasDraft).toBe(true);
    expect(result.formPatch).toBeNull();
    expect(result.issues).toEqual(["심볼", "탐색 전략군", "레버리지 설정"]);
  });

  it("requires complete and bounded parameters for fixed and range leverage modes", () => {
    for (const query of [
      "?draftLeverageMode=fixed&draftLeverageFixed=0.5",
      "?draftLeverageMode=range&draftLeverageMin=1&draftLeverageMax=101",
      "?draftLeverageMode=automatic&draftLeverageMin=5&draftLeverageMax=2",
      "?draftLeverageMode=fixed&draftLeverageFixed=2&draftLeverageMax=3",
      "?draftLeverageMode=missing",
    ]) {
      const result = parseStrategySearchDraftQuery(query);
      expect(result.formPatch).toBeNull();
      expect(result.issues).toContain("레버리지 설정");
    }
  });
});
