import { chromium } from "playwright";
import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../../../components/rextora/strategySearch/formDefaults";
import { E2E_CEO_USERNAME,E2E_CEO_PASSWORD } from "../../../tests/e2e/e2eAuth";

// Equal bounded, actual historical input on the isolated evidence server.
const phase=process.env.H06_BENCH_PHASE;
if(phase!=="h05"&&phase!=="h06")throw new Error("invalid phase");
const origin="http://127.0.0.1:3104";
const browser=await chromium.launch();
const ctx=await browser.newContext();
let api="";
try{
  const login=await ctx.request.post(origin+"/api/rextora/auth/login",{data:{username:E2E_CEO_USERNAME,password:E2E_CEO_PASSWORD},headers:{Origin:origin}});
  if(!login.ok())throw new Error("isolated login failed");
  const form=Object.assign(createDefaultOperatorFormState(),{
    periodPreset:"custom",availableFromDate:"2026-11-28",availableToDate:"2026-12-04",
    searchName:"H06 equal workload "+phase,depthProfile:"fast",candidateBudgetOverride:"24",
    maxExperimentsOverride:"24",maxRuntimeMinutesOverride:"1.25",stressEnabled:false,jitterEnabled:false,
  });
  const response=await ctx.request.post(origin+"/api/rextora/strategy-search",{data:operatorFormToCreateBody(form),headers:{"Idempotency-Key":"h06-benchmark-"+phase+"-"+Date.now()}});
  if(!response.ok())throw new Error("create failed "+response.status());
  const id=(await response.json()).data.id;
  api=origin+"/api/rextora/strategy-search/"+encodeURIComponent(id);
  const begin=Date.now(),samples=[];
  if(!(await ctx.request.post(api+"/start")).ok())throw new Error("start failed");
  let firstAt:number|null=null;
  for(let i=0;i<120;i++){
    const r=await ctx.request.get(api);
    if(!r.ok())throw new Error("detail failed");
    const job=(await r.json()).data;
    const count=job.completedIterations??0;
    if(count>0 && firstAt===null)firstAt=Date.now();
    const pid=process.env.H06_EVIDENCE_PID;
    if(pid&&/^\d+$/.test(pid)){
      const v=execFileSync("ps",["-p",pid,"-o","%cpu=,rss="],{encoding:"utf8"}).trim().split(/\s+/).map(Number);
      samples.push({at:Date.now()-begin,cpuPct:v[0],rssKiB:v[1]});
    }
    if(["completed","failed","cancelled","interrupted"].includes(job.status)){
      const result={phase,status:job.status,completed:count,wallMs:Date.now()-begin,firstObservedMs:firstAt===null?null:firstAt-begin,
        observedPostFirstMs:firstAt===null?null:Date.now()-firstAt,operationBytes:Buffer.byteLength(JSON.stringify(job.researchOperations??[])),
        samples,seed:form.seed,from:form.availableFromDate,to:form.availableToDate};
      await fs.writeFile("design-review/strategy-search/verification-h06/benchmark-"+phase+".json",JSON.stringify(result,null,2));
      console.log(JSON.stringify(result));break;
    }
    await new Promise(r=>setTimeout(r,500));
  }
}finally{
  if(api){
    const r=await ctx.request.get(api).catch(()=>null);
    if(r?.ok()&&["running","paused","queued","pause_requested"].includes((await r.json()).data.status))
      await ctx.request.post(api+"/cancel").catch(()=>{});
  }
  await ctx.close();await browser.close();
}
