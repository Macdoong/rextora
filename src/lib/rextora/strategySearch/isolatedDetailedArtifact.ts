import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import { isDeepStrictEqual } from "node:util";
import type { BacktestTrade } from "../backtest/backtestEngine";
import { aggregateBacktestMetrics } from "../backtest/backtestReport";
import { computeParamsHash } from "../strategy/strategyHash";
import { computeResearchEvaluationHash, type ResearchEvaluationIdentity } from "./researchEvaluationIdentity";
import { isPathInsideProductionRextoraStore } from "../storage/testStoreGuard";

export type DetailedMetrics = { totalReturn: number; mdd: number; trades: number; profitFactor: number };
export type DetailedArtifact = {
  version: 1;
  kind: "isolated-reevaluation";
  jobId: string;
  candidateId: string;
  iteration: number;
  paramsHash: string;
  params: Record<string, unknown>;
  evaluationIdentity: Record<string, unknown>;
  evaluationHash: string;
  symbol: string;
  timeframe: string;
  dataVersion: string;
  dataHash: string;
  candleCount: number;
  from: string;
  to: string;
  historicalEngineCommit: null;
  currentCheckoutCommit: string;
  currentEngineSourceHash: string;
  engineCostModel: string;
  cost: Record<string, unknown>;
  original: DetailedMetrics;
  reevaluated: DetailedMetrics;
  reproducibility: "summary-exact-match-engine-unknown" | "summary-mismatch-engine-unknown";
  equity: number[];
  drawdown: number[];
  trades: BacktestTrade[];
  cumulativeRealizedPnl: { time: number; value: number }[] | null;
  startedAt: string;
  finishedAt: string;
};

/** The isolated UI receives only fields it actually displays, never raw config or arbitrary extras. */
export type DetailedArtifactView = Pick<DetailedArtifact,
  "version" | "kind" | "jobId" | "candidateId" | "iteration" | "paramsHash" | "evaluationHash" |
  "symbol" | "timeframe" | "dataVersion" | "dataHash" | "candleCount" | "from" | "to" |
  "historicalEngineCommit" | "currentEngineSourceHash" | "engineCostModel" | "original" |
  "reevaluated" | "reproducibility" | "equity" | "drawdown" | "cumulativeRealizedPnl" | "finishedAt"
> & { trades: Array<Pick<BacktestTrade, "side" | "entryTime" | "exitTime" | "entryPrice" | "exitPrice" | "netPnlUsdt">> };

export function projectDetailedArtifact(a: DetailedArtifact): DetailedArtifactView {
  const metric = (m: DetailedMetrics): DetailedMetrics => ({totalReturn:m.totalReturn,mdd:m.mdd,trades:m.trades,profitFactor:m.profitFactor});
  return {
    version:a.version,kind:a.kind,jobId:a.jobId,candidateId:a.candidateId,iteration:a.iteration,
    paramsHash:a.paramsHash,evaluationHash:a.evaluationHash,symbol:a.symbol,timeframe:a.timeframe,
    dataVersion:a.dataVersion,dataHash:a.dataHash,candleCount:a.candleCount,from:a.from,to:a.to,
    historicalEngineCommit:a.historicalEngineCommit,currentEngineSourceHash:a.currentEngineSourceHash,
    engineCostModel:a.engineCostModel,original:metric(a.original),reevaluated:metric(a.reevaluated),
    reproducibility:a.reproducibility,equity:a.equity,drawdown:a.drawdown,
    cumulativeRealizedPnl:a.cumulativeRealizedPnl?.map(({time,value})=>({time,value}))??null,
    finishedAt:a.finishedAt,trades:a.trades.map(t=>({side:t.side,entryTime:t.entryTime,exitTime:t.exitTime,
      entryPrice:t.entryPrice,exitPrice:t.exitPrice,netPnlUsdt:t.netPnlUsdt})),
  };
}

const keys = ["totalReturn","mdd","trades","profitFactor"] as const;
export function classifyDetailedMetrics(original: DetailedMetrics, reevaluated: DetailedMetrics) {
  return keys.every(key => original[key] === reevaluated[key])
    ? "summary-exact-match-engine-unknown" as const : "summary-mismatch-engine-unknown" as const;
}
export function detailedDrawdown(equity: number[]) {
  if (!equity.length || equity[0]! <= 0 || !equity.every(Number.isFinite)) throw new Error("INVALID_EQUITY");
  let peak = equity[0]!;
  return equity.map(value => { peak=Math.max(peak,value); return (value-peak)/peak; });
}
export function realizedPnlSeries(trades: BacktestTrade[]) {
  if (!trades.every(t => typeof t.exitTime === "number" && Number.isFinite(t.exitTime) && typeof t.netPnlUsdt === "number" && Number.isFinite(t.netPnlUsdt))) return null;
  let cumulative = 0;
  return trades.map(t => ({time:t.exitTime!, value:cumulative+=t.netPnlUsdt!}));
}
const sha = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
const safeId = /^[a-zA-Z0-9_-]{1,160}$/;
const MAX_BYTES = 16 * 1024 * 1024;
function fileName(root: string, jobId: string, iteration: number) {
  if (!safeId.test(jobId) || !Number.isSafeInteger(iteration) || iteration < 0) throw new Error("INVALID_ARTIFACT_ID");
  // Only an existing real isolated directory supplied by the gated caller.
  const real = fs.realpathSync(root);
  const isolated = path.resolve("design-review/results/phase05c/isolated");
  const temp=fs.realpathSync(os.tmpdir());
  if (isPathInsideProductionRextoraStore(real) || (real!==isolated && !real.startsWith(temp+path.sep))) throw new Error("PRODUCTION_ARTIFACT_FORBIDDEN");
  return path.join(real,`${jobId}-${iteration}.v1.json`);
}
function valid(a: DetailedArtifact) {
  try {
  if (!(a?.version === 1 && a.kind === "isolated-reevaluation" &&
    safeId.test(a.jobId) && safeId.test(a.candidateId) && Number.isSafeInteger(a.iteration) &&
    /^[a-f0-9]{12}$/.test(a.paramsHash) && /^[a-f0-9]{64}$/.test(a.dataHash) &&
    typeof a.evaluationIdentity === "object" && a.evaluationIdentity !== null &&
    typeof a.cost === "object" && a.cost !== null && typeof a.params === "object" && a.params !== null &&
    computeParamsHash(a.params)===a.paramsHash &&
    computeResearchEvaluationHash(a.evaluationIdentity as unknown as ResearchEvaluationIdentity)===a.evaluationHash &&
    Number.isSafeInteger(a.candleCount) && a.candleCount > 0 && typeof a.symbol === "string" &&
    typeof a.timeframe === "string" && typeof a.dataVersion === "string" &&
    typeof a.engineCostModel === "string" && typeof a.evaluationHash === "string" &&
    typeof a.currentCheckoutCommit === "string" && /^[a-f0-9]{64}$/.test(a.currentEngineSourceHash) &&
    a.historicalEngineCommit === null && [a.from,a.to,a.startedAt,a.finishedAt].every(t=>typeof t==="string" && Number.isFinite(Date.parse(t))) &&
    keys.every(key => Number.isFinite(a.original?.[key])&&Number.isFinite(a.reevaluated?.[key])) &&
    a.reproducibility === classifyDetailedMetrics(a.original,a.reevaluated) &&
    Array.isArray(a.equity) && a.equity.length > 0 && a.equity[0]! > 0 && a.equity.every(Number.isFinite) &&
    Array.isArray(a.drawdown) && a.drawdown.length === a.equity.length && a.drawdown.every(Number.isFinite) &&
    JSON.stringify(a.drawdown)===JSON.stringify(detailedDrawdown(a.equity)) &&
    Array.isArray(a.trades) && a.trades.length === a.reevaluated.trades &&
    a.trades.every(t=>t && ["LONG","SHORT"].includes(t.side) && typeof t.signalType === "string" &&
      ["take_profit","stop_loss","trailing_stop","max_hold","end"].includes(t.exitReason) &&
      [t.entryPrice,t.exitPrice,t.stopLoss,t.takeProfit,t.entryBar,t.exitBar,t.leverage,t.pnlPct,t.feePct].every(Number.isFinite) &&
      t.entryPrice>0 && t.exitPrice>0 && t.leverage>0 && Number.isSafeInteger(t.entryBar) &&
      Number.isSafeInteger(t.exitBar) && t.exitBar<a.candleCount &&
      [t.netPnlUsdt,t.grossPnlUsdt,t.marginUsdt,t.quantity,t.feeCostUsdt,t.slippageCostUsdt,
        t.slippagePct,t.fundingPct,t.spreadPct,t.spreadCostUsdt,t.fundingCostUsdt].every(v=>v==null || Number.isFinite(v))) &&
    JSON.stringify(a.cumulativeRealizedPnl) === JSON.stringify(realizedPnlSeries(a.trades)))) return false;
  const identity = a.evaluationIdentity as unknown as ResearchEvaluationIdentity;
  if (identity.version !== "research_evaluation_identity_v1" || identity.paramsHash !== a.paramsHash ||
      identity.engineCostModel !== a.engineCostModel || identity.timeframe !== a.timeframe ||
      identity.dataVersion !== a.dataVersion || !isDeepStrictEqual(identity.symbols, [a.symbol]) ||
      !isDeepStrictEqual(identity.cost, a.cost) || identity.windows.length !== 1 ||
      identity.windows[0]?.fromOpenTime !== Date.parse(a.from) || identity.windows[0]?.toOpenTime !== Date.parse(a.to) ||
      identity.evaluationBalance !== a.equity[0] || a.equity.length !== a.trades.length + 1 ||
      Date.parse(a.startedAt) > Date.parse(a.finishedAt) || a.iteration < 0) return false;
  if (!a.trades.every((t, i) => t.symbol === a.symbol && t.entryBar >= 0 && t.exitBar >= t.entryBar &&
      (i === 0 || t.entryBar >= a.trades[i-1]!.exitBar) &&
      (t.entryTime == null || (Number.isFinite(t.entryTime) && t.entryTime >= Date.parse(a.from))) &&
      (t.exitTime == null || (Number.isFinite(t.exitTime) && t.exitTime <= Date.parse(a.to) &&
        (t.entryTime == null || t.exitTime >= t.entryTime) &&
        (i === 0 || a.trades[i-1]!.exitTime == null || t.exitTime >= a.trades[i-1]!.exitTime!))))) return false;
  // Reuse the canonical *report* aggregation only; never run the backtest engine.
  const metrics = aggregateBacktestMetrics({startingBalance:a.equity[0]!, endingBalance:a.equity.at(-1)!, equityCurve:a.equity, trades:a.trades});
  return metrics.totalReturn === a.reevaluated.totalReturn && metrics.mdd === a.reevaluated.mdd &&
    metrics.tradeCount === a.reevaluated.trades && metrics.profitFactor === a.reevaluated.profitFactor;
  } catch { return false; }
}
function syncDirectory(file: string) {
  const fd=fs.openSync(path.dirname(file),"r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
export function claimDetailedRun(root: string, jobId: string, iteration: number) {
  const file = fileName(root,jobId,iteration);
  // A crash after claiming is deliberately not retried automatically.
  if (fs.existsSync(file)) throw new Error("DUPLICATE_ARTIFACT");
  const fd=fs.openSync(file+".run-claimed","wx",0o600);
  try { fs.writeFileSync(fd,new Date().toISOString()); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  syncDirectory(file);
}
export function writeDetailedArtifact(root: string, artifact: DetailedArtifact) {
  if (!valid(artifact)) throw new Error("INVALID_ARTIFACT");
  const file=fileName(root,artifact.jobId,artifact.iteration);
  const temp=file+"."+crypto.randomUUID()+".tmp";
  const payload=JSON.stringify(artifact);
  const document=JSON.stringify({integrity:sha(payload),artifact});
  if (Buffer.byteLength(document)>MAX_BYTES) throw new Error("ARTIFACT_TOO_LARGE");
  const fd=fs.openSync(temp,"wx",0o600);
  try {
    try { fs.writeFileSync(fd,document); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.linkSync(temp,file);
    syncDirectory(file);
  } finally { try { fs.unlinkSync(temp); } catch { /* an orphan temp is never treated as a record */ } }
  return file;
}
export function readDetailedArtifact(root: string, jobId: string, iteration: number): DetailedArtifact | null {
  try {
    const file=fileName(root,jobId,iteration);
    const fd=fs.openSync(file,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    let contents: Buffer;
    try {
      const stat=fs.fstatSync(fd);
      if (!stat.isFile() || stat.size>MAX_BYTES) return null;
      contents=Buffer.alloc(stat.size+1);
      let offset=0;
      while(offset<contents.length) {
        const count=fs.readSync(fd,contents,offset,contents.length-offset,null);
        if(!count) break;
        offset+=count;
      }
      if(offset!==stat.size) return null;
      contents=contents.subarray(0,offset);
    } finally { fs.closeSync(fd); }
    const doc=JSON.parse(contents.toString("utf8"));
    const a=doc.artifact as DetailedArtifact;
    return a?.jobId===jobId && a.iteration===iteration && doc.integrity===sha(JSON.stringify(a)) && valid(a) ? a : null;
  } catch { return null; }
}
