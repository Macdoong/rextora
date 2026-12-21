import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { claimDetailedRun, projectDetailedArtifact, readDetailedArtifact, writeDetailedArtifact } from "../src/lib/rextora/strategySearch/isolatedDetailedArtifact";
import { isolatedDetailedAccessEnabled } from "../src/lib/rextora/strategySearch/isolatedDetailedAccess";
import { createOwnedE2eDataRoot, cleanupOwnedE2eDataRoot } from "./e2e/e2eDataRootLifecycle";

const job="search_87893b96-5896-e343-3ecc-f3a3b2f467d4";
const source=path.resolve("design-review/results/phase05c/isolated");
const artifact=()=>readDetailedArtifact(source,job,1017)!;
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),"phase05d-safety-"));
const run=promisify(execFile);
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();});

describe("PHASE 05-D isolated artifact safety (no engine execution)",()=>{
  it("checks actual ledger, extrema and canonical summary without changing the source",()=>{
    const a=artifact();
    const store=path.resolve("data/rextora/strategy-search");
    const original=JSON.parse(fs.readFileSync(path.join(store,"trials",job,"00001017.json"),"utf8"));
    const evidence=JSON.parse(fs.readFileSync(path.join(store,"jobs",job+".data-evidence","267eeeba-4208-42dc-9c34-86c616e77519.json"),"utf8"));
    expect(a).toBeTruthy();
    expect([a.candidateId,a.paramsHash,a.evaluationHash]).toEqual([original.candidateId,original.paramsHash,original.researchEvaluationHash]);
    const w=original.windowResults[0];
    expect(a.original).toEqual({totalReturn:w.totalReturn,mdd:w.mdd,trades:w.trades,profitFactor:w.profitFactor});
    expect([a.symbol,a.timeframe,a.dataVersion,a.dataHash,a.candleCount]).toEqual([
      evidence.windows[0].symbol,evidence.windows[0].timeframe,evidence.dataVersion,evidence.windows[0].candleSha256,evidence.windows[0].candleCount]);
    expect(a.equity).toHaveLength(64);
    expect(a.trades).toHaveLength(63);
    expect(a.equity[0]).toBe(10000);
    expect(Number(((a.equity.at(-1)!-a.equity[0]!)/a.equity[0]!).toFixed(6))).toBe(a.reevaluated.totalReturn);
    expect(Number(Math.min(...a.drawdown).toFixed(6))).toBe(a.reevaluated.mdd);
    let sum=0;
    a.trades.forEach((t,i)=>{
      sum+=t.netPnlUsdt!;
      expect(a.cumulativeRealizedPnl?.[i]).toEqual({time:t.exitTime,value:sum});
    });
    // Ledger amounts are rounded to six decimals by the existing engine.
    expect(Math.abs(a.equity.at(-1)!-a.equity[0]!-sum)).toBeLessThanOrEqual(a.trades.length*0.5e-6 + Number.EPSILON*a.equity.at(-1)!*a.trades.length);
    expect(a.historicalEngineCommit).toBeNull();
  });
  it("rejects inconsistent identity, metrics, ordering, unsupported schema and corrupt payload",()=>{
    const a=artifact(), dir=temp();
    for(const bad of [
      {...a,version:2 as 1}, {...a,symbol:"OTHER"}, {...a,from:a.to},
      {...a,reevaluated:{...a.reevaluated,totalReturn:0}},
      {...a,trades:[...a.trades].reverse()}, {...a,drawdown:a.drawdown.slice(1)},
      {...a,trades:[{...a.trades[0]!,stopLoss:NaN},...a.trades.slice(1)]},
      {...a,cumulativeRealizedPnl:[]}, {...a,evaluationIdentity:{}},
    ]) expect(()=>writeDetailedArtifact(dir,bad)).toThrow();
    const file=writeDetailedArtifact(dir,a);
    const doc=JSON.parse(fs.readFileSync(file,"utf8"));
    doc.artifact.reevaluated.mdd=0;
    doc.integrity=crypto.createHash("sha256").update(JSON.stringify(doc.artifact)).digest("hex");
    fs.writeFileSync(file,JSON.stringify(doc));
    expect(readDetailedArtifact(dir,job,1017)).toBeNull();
    expect(readDetailedArtifact(dir,"../escape",1017)).toBeNull();
    expect(readDetailedArtifact(dir,job,1018)).toBeNull();
  });
  it("never follows a symlink or treats an interrupted temporary write as a record",()=>{
    const a=artifact(), dir=temp();
    const target=path.join(dir,`${job}-1017.v1.json`);
    fs.symlinkSync(path.join(source,`${job}-1017.v1.json`),target);
    expect(readDetailedArtifact(dir,job,1017)).toBeNull();
    const other=temp();
    vi.spyOn(fs,"fsyncSync").mockImplementationOnce(()=>{throw new Error("simulated interruption");});
    expect(()=>writeDetailedArtifact(other,a)).toThrow("simulated interruption");
    expect(readDetailedArtifact(other,job,1017)).toBeNull();
    claimDetailedRun(other,job,1017);
    expect(()=>claimDetailedRun(other,job,1017)).toThrow();
  });
  it("looks up only the requested file and never exposes arbitrary artifact fields",()=>{
    const a=artifact();
    const scan=vi.spyOn(fs,"readdirSync").mockImplementation(()=>{throw new Error("directory scan forbidden");});
    expect(readDetailedArtifact(source,job,1017)?.candidateId).toBe(a.candidateId);
    expect(scan).not.toHaveBeenCalled();
    const extra={...a,privateToken:"fixture-secret",params:{...a.params,privateToken:"fixture-secret"},
      original:{...a.original,privateToken:"fixture-secret"},
      trades:a.trades.map(t=>({...t,privateToken:"fixture-secret"}))};
    const view=projectDetailedArtifact(extra);
    expect(JSON.stringify(view)).not.toContain("fixture-secret");
    expect(view).not.toHaveProperty("params");
    expect(view).not.toHaveProperty("evaluationIdentity");
    expect(view).not.toHaveProperty("cost");
  });
  it("preserves the existing artifact on duplicate writes and rejects a bad checksum",()=>{
    const a=artifact(), dir=temp();
    const file=writeDetailedArtifact(dir,a), before=fs.readFileSync(file);
    expect(()=>writeDetailedArtifact(dir,a)).toThrow();
    expect(fs.readFileSync(file)).toEqual(before);
    const doc=JSON.parse(before.toString("utf8"));
    doc.integrity="0".repeat(64);
    fs.writeFileSync(file,JSON.stringify(doc));
    expect(readDetailedArtifact(dir,job,1017)).toBeNull();
  });
  it("allows only one concurrent process to claim and publish the same record",async()=>{
    const dir=temp();
    const script=`import {createServer} from 'vite';
      globalThis.__dirname=process.cwd()+'/src/lib/rextora/storage';
      const server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false},appType:'custom'});
      try {const m=await server.ssrLoadModule('/src/lib/rextora/strategySearch/isolatedDetailedArtifact.ts');
      const [src,dst,id]=process.argv.slice(1); const a=m.readDetailedArtifact(src,id,1017);
      try {m.claimDetailedRun(dst,id,1017); m.writeDetailedArtifact(dst,a); console.log('CLAIM_WON');}
      catch(e){if(e.code==='EEXIST'||e.message==='DUPLICATE_ARTIFACT')console.log('CLAIM_LOST');else throw e;}}
      finally {await server.close();}`;
    const results=await Promise.all([1,2].map(()=>run(process.execPath,["--input-type=module","-e",script,source,dir,job],{timeout:30000})));
    expect(results.filter(r=>r.stdout.includes("CLAIM_WON"))).toHaveLength(1);
    expect(results.filter(r=>r.stdout.includes("CLAIM_LOST"))).toHaveLength(1);
    expect(readDetailedArtifact(dir,job,1017)?.original).toEqual(artifact().original);
  },35000);
  it("requires a genuine isolated test root and fails closed for normal or redirected roots",()=>{
    const owned=createOwnedE2eDataRoot();
    try {
      fs.mkdirSync(path.join(owned.root,"strategy-search"));
      vi.stubEnv("REXTORA_PHASE05C_ISOLATED","1");
      vi.stubEnv("REXTORA_E2E_DATA_ROOT",owned.root);
      vi.stubEnv("REXTORA_DATA_DIR",owned.root);
      vi.stubEnv("REXTORA_STRATEGY_SEARCH_DIR",path.join(owned.root,"strategy-search"));
      expect(isolatedDetailedAccessEnabled()).toBe(true);
      vi.stubEnv("REXTORA_PHASE05C_ISOLATED","0");
      expect(isolatedDetailedAccessEnabled()).toBe(false);
      vi.stubEnv("REXTORA_PHASE05C_ISOLATED","1");
      vi.stubEnv("REXTORA_STRATEGY_SEARCH_DIR",source);
      expect(isolatedDetailedAccessEnabled()).toBe(false);
    } finally {cleanupOwnedE2eDataRoot({root:owned.root,cleanupToken:owned.cleanupToken});}
  });
  it.skipIf(process.env.REXTORA_PHASE05D_BENCH!=="1")("measures existing artifact I/O and validation only",()=>{
    const a=artifact(), dir=temp();
    const measure=(fn:()=>unknown)=>{const t=performance.now();fn();return performance.now()-t;};
    const serialization:number[]=[],writing:number[]=[],reading:number[]=[],integrity:number[]=[];
    for(let i=0;i<20;i++){
      const sub=path.join(dir,String(i));fs.mkdirSync(sub);
      serialization.push(measure(()=>JSON.stringify(a)));
      writing.push(measure(()=>writeDetailedArtifact(sub,a)));
      reading.push(measure(()=>readDetailedArtifact(sub,job,1017)));
      integrity.push(measure(()=>crypto.createHash("sha256").update(JSON.stringify(a)).digest("hex")));
    }
    const stats=(values:number[])=>{const v=[...values].sort((x,y)=>x-y);return {p50Ms:v[9],p95Ms:v[18]};};
    const bytes=fs.statSync(path.join(source,`${job}-1017.v1.json`)).size;
    console.log("PHASE05D_BENCH",JSON.stringify({bytes,serialization:stats(serialization),atomicWrite:stats(writing),readAndValidate:stats(reading),checksum:stats(integrity),projectedBytes:[10,50,100,223,1000].map(n=>({n,bytes:n*bytes}))}));
  });
});
