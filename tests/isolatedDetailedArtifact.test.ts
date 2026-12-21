import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { claimDetailedRun, classifyDetailedMetrics, detailedDrawdown, readDetailedArtifact, realizedPnlSeries, writeDetailedArtifact } from "../src/lib/rextora/strategySearch/isolatedDetailedArtifact";
import { isolatedDetailedAccessEnabled } from "../src/lib/rextora/strategySearch/isolatedDetailedAccess";
const root=path.resolve("design-review/results/phase05c/isolated");
const jobId="search_87893b96-5896-e343-3ecc-f3a3b2f467d4";
describe("isolated detail artifact",()=>{
  it("checks persisted identity, source, extrema and original metrics without rerunning",()=>{
    const a=readDetailedArtifact(root,jobId,1017)!;
    expect(a.original).toEqual({totalReturn:.634538,mdd:-.124737,trades:63,profitFactor:1.6277});
    expect(a.reevaluated).toEqual(a.original);
    expect(a.historicalEngineCommit).toBeNull();
    expect(a.reproducibility).toBe("summary-exact-match-engine-unknown");
    expect(a.trades).toHaveLength(63);
    expect(a.equity).toHaveLength(64);
    expect(a.drawdown).toEqual(detailedDrawdown(a.equity));
    expect(Number(Math.min(...a.drawdown).toFixed(6))).toBe(a.reevaluated.mdd);
    expect(a.cumulativeRealizedPnl).toEqual(realizedPnlSeries(a.trades));
    expect(classifyDetailedMetrics(a.original,{...a.reevaluated,trades:62})).toBe("summary-mismatch-engine-unknown");
  });
  it("fails closed for missing identity, fields, duplicate writes, corrupted records and wrong keys",()=>{
    const a=readDetailedArtifact(root,jobId,1017)!;
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),"phase05c-artifact-"));
    expect(readDetailedArtifact(dir,jobId,1017)).toBeNull();
    expect(()=>writeDetailedArtifact(dir,{...a,paramsHash:"000000000000"})).toThrow();
    expect(()=>writeDetailedArtifact(dir,{...a,equity:[]})).toThrow();
    expect(()=>writeDetailedArtifact(dir,{...a,version:2 as 1})).toThrow();
    claimDetailedRun(dir,jobId,1017);
    expect(()=>claimDetailedRun(dir,jobId,1017)).toThrow();
    const file=writeDetailedArtifact(dir,a);
    expect(()=>writeDetailedArtifact(dir,a)).toThrow();
    expect(readDetailedArtifact(dir,jobId,1017)).toEqual(a);
    expect(readDetailedArtifact(dir,jobId,1018)).toBeNull();
    expect(readDetailedArtifact(dir,"../bad",1017)).toBeNull();
    fs.writeFileSync(file,"{invalid");
    expect(readDetailedArtifact(dir,jobId,1017)).toBeNull();
    expect(()=>writeDetailedArtifact(path.resolve("data/rextora"),a)).toThrow();
  });
  it("does not construct PnL when any authoritative trade ledger input is missing",()=>{
    const a=readDetailedArtifact(root,jobId,1017)!;
    expect(realizedPnlSeries([{...a.trades[0]!,netPnlUsdt:undefined}])).toBeNull();
    expect(()=>detailedDrawdown([0,1])).toThrow();
    expect(isolatedDetailedAccessEnabled()).toBe(false);
  });
});
