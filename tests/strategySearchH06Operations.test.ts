import { describe, expect, it } from "vitest";
import { readResearchOperations, RESEARCH_OPERATION_LIMIT } from "../src/lib/rextora/strategySearch/researchOperations";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSearchJob, getSearchJob, updateSearchCheckpoint } from "../src/lib/rextora/strategySearch/jobStore";
import { recordResearchOperation } from "../src/lib/rextora/strategySearch/researchOperationStore";

describe("H06 operation telemetry", () => {
  const at = "2026-12-19T01:00:00.000Z";
  it("orders and deduplicates stable sequences, rejects unknown operations and redacts fields", () => {
    expect(readResearchOperations([
      { sequence: 2, at, operation: "backtesting", ordinal: 1, params: { secret: "no" } },
      { sequence: 1, at, operation: "loading_history" },
      { sequence: 2, at, operation: "backtesting", ordinal: 1 },
      { sequence: 3, at, operation: "invented" },
    ])).toEqual([
      { sequence: 1, at, operation: "loading_history" },
      { sequence: 2, at, operation: "backtesting", ordinal: 1 },
    ]);
  });
  it("retains bounded events and never substitutes unknown candle counts", () => {
    const result = readResearchOperations(Array.from({ length: 200 }, (_, i) => ({
      sequence: i+1, at, operation: "history_loaded", candleCount: -1,
    })));
    expect(result).toHaveLength(RESEARCH_OPERATION_LIMIT);
    expect(result.at(-1)?.sequence).toBe(200);
    expect(result[0]).not.toHaveProperty("candleCount");
  });
  it("preserves operations through a normal checkpoint rewrite and rejects a lost owner", () => {
    const store = { rootDir: mkdtempSync(join(tmpdir(), "rextora-h06-operation-test-")) };
    const job = createSearchJob({
      searchVersion:"1",strategyTemplateId:"test",symbols:["BTCUSDT"],timeframe:"15m",dataVersion:"binance-v1",
      seed:42,generatorType:"random",maxIterations:1,
      parameterRanges:[{key:"ema_fast",min:10,max:40,step:1,valueType:"integer"}],
      evaluationWindows:[{id:"w1",label:"recent",fromOpenTime:1700000000000,toOpenTime:1700100000000}],
      passCriteria:{minTradeCount:1,requireAllWindowsPass:true},
      costStress:{enabled:false,multipliers:[1]},jitter:{enabled:false,samples:0,relativeAmplitude:0},
    },store);
    recordResearchOperation(job.id,{operation:"loading_history"},store);
    updateSearchCheckpoint(job.id,job.checkpoint,store);
    recordResearchOperation(job.id,{operation:"history_loaded",candleCount:42},store);
    recordResearchOperation(job.id,{operation:"checking_costs"},{...store,executionOwnerId:"lost-owner"});
    expect(getSearchJob(job.id,store)?.checkpoint.researchOperations?.map(e=>[e.sequence,e.operation])).toEqual([
      [1,"loading_history"],[2,"history_loaded"],
    ]);
  });
});
