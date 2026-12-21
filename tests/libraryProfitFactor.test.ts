import { describe, it, expect } from "vitest";
import { resolveLibraryProfitFactor } from "../components/rextora/results/libraryProfitFactor";
const evidence={jobId:"job",iteration:1017,candidateId:"c",paramsHash:"h",totalReturn:.634538,mdd:-.124737,trades:63,profitFactor:1.6277};
const row={description:"sourceResearchJobId=job · sourceTrialIteration=1017 · candidateId=c · candidateParamsHash=h",paramsHash:"h",lastBacktest:{totalReturn:.634538,mdd:-.124737,trades:63}};
describe("Results vault source profit factor",()=>{
  it("uses the same persisted value as the research candidate",()=>expect(resolveLibraryProfitFactor(row,evidence)).toEqual({value:1.6277,source:"research"}));
  it("never mixes different summaries or candidate identities",()=>{
    expect(resolveLibraryProfitFactor({...row,lastBacktest:{...row.lastBacktest,trades:64}},evidence).value).toBeNull();
    expect(resolveLibraryProfitFactor(row,{...evidence,iteration:1018}).value).toBeNull();
    expect(resolveLibraryProfitFactor(row,{...evidence,paramsHash:"other"}).value).toBeNull();
  });
  it("prefers the actual saved backtest value, including zero",()=>expect(resolveLibraryProfitFactor({...row,lastBacktest:{...row.lastBacktest,profitFactor:0}},evidence)).toEqual({value:0,source:"saved"}));
});
