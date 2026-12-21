import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { test, expect } from "vitest";
import { loadHistoricalCandles } from "../src/lib/rextora/data/historicalCandleLoader";
import { hashCandleInput } from "../src/lib/rextora/strategySearch/jobDataEvidence";
import { computeParamsHash } from "../src/lib/rextora/strategy/strategyHash";
import { computeResearchEvaluationHash, type ResearchEvaluationIdentity } from "../src/lib/rextora/strategySearch/researchEvaluationIdentity";
import { runSafeV44Backtest } from "../src/lib/rextora/backtest/backtestEngine";
import type { SafeV44Params } from "../src/lib/rextora/strategy/strategyTypes";
import { claimDetailedRun, classifyDetailedMetrics, detailedDrawdown, realizedPnlSeries, writeDetailedArtifact, type DetailedArtifact } from "../src/lib/rextora/strategySearch/isolatedDetailedArtifact";

// Explicit opt-in, single candidate, no research runner or exchange account access.
test.skipIf(process.env.REXTORA_PHASE05C_RUN !== "1")("one isolated verified reevaluation of candidate 1017", async () => {
  const jobId="search_87893b96-5896-e343-3ecc-f3a3b2f467d4";
  const base=path.resolve("data/rextora/strategy-search");
  const originalPath=path.join(base,"trials",jobId,"00001017.json");
  const originalBytes=fs.readFileSync(originalPath);
  const trial=JSON.parse(originalBytes.toString());
  const job=JSON.parse(fs.readFileSync(path.join(base,"jobs",jobId+".json"),"utf8"));
  const evidence=JSON.parse(fs.readFileSync(path.join(base,"jobs",jobId+".data-evidence","267eeeba-4208-42dc-9c34-86c616e77519.json"),"utf8"));
  const identity=trial.researchEvaluationIdentity as ResearchEvaluationIdentity;
  const w=evidence.windows[0], original=trial.windowResults[0];
  expect([trial.jobId,trial.iteration,trial.paramsHash,trial.engineCostModel]).toEqual([jobId,1017,"7896b18bbd65","safe_execution_price_v1"]);
  expect(computeParamsHash(trial.params)).toBe(trial.paramsHash);
  expect(computeResearchEvaluationHash(identity)).toBe(trial.researchEvaluationHash);
  expect([identity.dataVersion,job.config.dataVersion,evidence.dataVersion,identity.engineCostModel]).toEqual(["binance-v1","binance-v1","binance-v1","safe_execution_price_v1"]);
  expect([evidence.jobId,evidence.source,evidence.status,w.coverageVerified,w.symbol,w.timeframe,w.candleCount,w.candleSha256]).toEqual([jobId,"binance_historical","captured",true,"BTCUSDT","15m",5816,"0a30932201a4bf700af98dac421f83d3144bfcea6d2e8b742dd09ce4dc5b262b"]);
  expect([original.requestedFrom,original.requestedTo]).toEqual([Date.parse(w.requestedFromUtc),Date.parse(w.requestedToUtc)]);
  expect([w.requestedFromUtc,w.requestedToUtc]).toEqual(["2026-10-21T00:00:00.000Z","2026-12-20T13:59:59.999Z"]);
  const metrics={totalReturn:original.totalReturn,mdd:original.mdd,trades:original.trades,profitFactor:original.profitFactor};
  expect(metrics).toEqual({totalReturn:.634538,mdd:-.124737,trades:63,profitFactor:1.6277});
  const cost=identity.cost;
  expect([identity.evaluationBalance,cost.fee.configuredRate,cost.slippage.configuredRate,cost.funding.configuredRate,cost.funding.configuredEnabled,cost.spread.configuredRate,cost.spread.configuredEnabled,cost.costGuard.configuredK]).toEqual([10000,.0004,.0002,.0001,false,.0001,true,trial.params.cost_guard_k]);
  const root=path.resolve("design-review/results/phase05c/isolated");
  fs.mkdirSync(root,{recursive:true});
  expect(fs.existsSync(path.join(root,`${jobId}-1017.v1.json.run-claimed`))).toBe(false);
  const started=performance.now();
  // Fixed public Mainnet host; no signed requests or credentials. Canonical
  // loader handles conversion, deduplication, spacing, and range validation.
  let requests=0;
  const loaded=await loadHistoricalCandles({symbol:w.symbol,timeframe:w.timeframe,fromOpenTime:original.requestedFrom,toOpenTime:original.requestedTo,
    fetchPage:async(symbol,interval,limit,from,to)=>{
      if (++requests>4) throw new Error("RETRIEVAL_BUDGET_EXHAUSTED");
      const query=new URLSearchParams({symbol,interval,limit:String(limit),startTime:String(from),endTime:String(to)});
      const rows=JSON.parse(execFileSync("curl",["--fail","--max-time","20","--silent","--show-error","https://fapi.binance.com/fapi/v1/klines?"+query],{encoding:"utf8",maxBuffer:4*1024*1024}));
      return {ok:true,configured:false,serviceState:"read-only",source:"Binance public market data",message:"public historical candles",data:rows};
    }});
  const digest=hashCandleInput(loaded.candles);
  console.info("INPUT_VERIFICATION",JSON.stringify({count:loaded.candles.length,digest,expected:w.candleSha256,requests,elapsedMs:Math.round(performance.now()-started)}));
  expect([loaded.candles.length,digest,loaded.actualFirstCandleTime,loaded.actualLastCandleTime]).toEqual([w.candleCount,w.candleSha256,w.actualFirstCandleUtc,w.actualLastCandleUtc]);
  const stamp=new Date().toISOString();
  claimDetailedRun(root,jobId,1017);
  const runStart=performance.now();
  const result=runSafeV44Backtest({symbol:w.symbol,timeframe:w.timeframe,candles:loaded.candles,params:trial.params as SafeV44Params,paramsHash:trial.paramsHash,strategyId:trial.candidateId,strategyName:trial.candidateId,sourceStatus:"user_created",balance:identity.evaluationBalance,feeRate:cost.fee.configuredRate,slippageRate:cost.slippage.configuredRate,fundingRate:cost.funding.configuredRate,applyFunding:cost.funding.configuredEnabled,applySpread:cost.spread.configuredEnabled,spreadRate:cost.spread.configuredRate,dataSource:"binance",requestedFrom:w.requestedFromUtc,requestedTo:w.requestedToUtc});
  const actual={totalReturn:result.report.totalReturn,mdd:result.report.mdd,trades:result.report.tradeCount,profitFactor:result.report.profitFactor};
  const artifact:DetailedArtifact={version:1,kind:"isolated-reevaluation",jobId,candidateId:trial.candidateId,iteration:1017,paramsHash:trial.paramsHash,params:trial.params,evaluationIdentity:identity as unknown as Record<string,unknown>,evaluationHash:trial.researchEvaluationHash,symbol:w.symbol,timeframe:w.timeframe,dataVersion:evidence.dataVersion,dataHash:digest,candleCount:w.candleCount,from:w.requestedFromUtc,to:w.requestedToUtc,historicalEngineCommit:null,currentCheckoutCommit:execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim(),currentEngineSourceHash:crypto.createHash("sha256").update(fs.readFileSync("src/lib/rextora/backtest/backtestEngine.ts")).digest("hex"),engineCostModel:trial.engineCostModel,cost:cost as unknown as Record<string,unknown>,original:metrics,reevaluated:actual,reproducibility:classifyDetailedMetrics(metrics,actual),equity:result.equityCurve,drawdown:detailedDrawdown(result.equityCurve),trades:result.trades,cumulativeRealizedPnl:realizedPnlSeries(result.trades),startedAt:stamp,finishedAt:new Date().toISOString()};
  const file=writeDetailedArtifact(root,artifact);
  expect(fs.readFileSync(originalPath)).toEqual(originalBytes);
  console.info("REEVALUATION",JSON.stringify({runs:1,ms:Math.round(performance.now()-runStart),actual,original:metrics,classification:artifact.reproducibility,file,bytes:fs.statSync(file).size,equity:artifact.equity.length,trades:artifact.trades.length,pnl:artifact.cumulativeRealizedPnl?.length??null}));
},120000);
