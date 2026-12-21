import { chromium } from "playwright";
import { createJiti } from "jiti";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";

const root = "/private/tmp/rextora-h27-preview.PYRpAh";
process.env.REXTORA_DATA_DIR = root;
process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(root, "strategy-search");
const jiti = createJiti(import.meta.url, {alias:{"@":process.cwd()}});
const {createUser} = await jiti.import("../../../src/lib/rextora/auth/userStore.ts");
const {createDefaultOperatorFormState,operatorFormToCreateBody} = await jiti.import("../../../components/rextora/strategySearch/formDefaults.ts");
const username="h27-bench-"+randomBytes(4).toString("hex"), password=randomBytes(32).toString("base64url");
await createUser({username,password,displayName:"격리 성능 검증",role:"ceo"});
const browser=await chromium.launch();
const results=[];
const states=new Map();
try {
  for(let run=1;run<=3;run++) for(const [name,port] of (run%2 ? [["h05",3112],["h27",3109],["h27b",3111]] : [["h27b",3111],["h27",3109],["h05",3112]])) {
    const origin=`http://127.0.0.1:${port}`, ctx=await browser.newContext(states.has(port)?{storageState:states.get(port)}:{}), page=await ctx.newPage();
    let api="";
    try {
      if(!states.has(port)) {
        const login=await ctx.request.post(origin+"/api/rextora/auth/login",{data:{username,password},headers:{Origin:origin}});
        if(!login.ok())throw new Error(`login ${name} ${login.status()}`);
        states.set(port,await ctx.storageState());
      }
      const form=Object.assign(createDefaultOperatorFormState(),{periodPreset:"custom",availableFromDate:"2026-11-28",availableToDate:"2026-12-04",searchName:"H27 benchmark "+name,depthProfile:"fast",candidateBudgetOverride:"24",maxExperimentsOverride:"24",maxRuntimeMinutesOverride:"1.25",stressEnabled:false,jitterEnabled:false});
      const created=await ctx.request.post(origin+"/api/rextora/strategy-search",{data:operatorFormToCreateBody(form),headers:{"Idempotency-Key":username+name+run}});
      if(!created.ok())throw new Error(`create ${name} ${created.status()}`);
      const id=(await created.json()).data.id; api=origin+"/api/rextora/strategy-search/"+encodeURIComponent(id);
      await page.goto(origin+"/strategy-search?jobId="+encodeURIComponent(id));
      await page.getByRole("button",{name:"즉시 시작",exact:true}).waitFor();
      const pid=execFileSync("lsof",["-tiTCP:"+port,"-sTCP:LISTEN"],{encoding:"utf8"}).trim().split("\n")[0];
      const samples=[], seen=new Map(), begin=Date.now();
      const response=page.waitForResponse(r=>r.url()===api+"/start"&&r.request().method()==="POST");
      await page.getByRole("button",{name:"즉시 시작",exact:true}).click();
      if(!(await response).ok())throw new Error("start rejected");
      const frameSample=page.evaluate(()=>new Promise(resolve=>{
        const gaps=[],longTasks=[];let first=0,last=0,observer;
        try { observer=new PerformanceObserver(list=>longTasks.push(...list.getEntries().map(e=>e.duration)));observer.observe({type:'longtask',buffered:false}); } catch {}
        const tick=now=>{if(!first)first=now;if(last)gaps.push(now-last);last=now;
          if(now-first<2500)requestAnimationFrame(tick);else {observer?.disconnect();gaps.sort((a,b)=>a-b);resolve({frames:gaps.length,p50:gaps[Math.floor(gaps.length*.5)]??null,p95:gaps[Math.floor(gaps.length*.95)]??null,max:gaps.at(-1)??null,longTasks});}};
        requestAnimationFrame(tick);
      })).catch(()=>null);
      for(let n=0;n<180;n++) {
        const r=await ctx.request.get(api,{maxRetries:3,timeout:15000}); if(!r.ok())throw new Error(`read ${r.status()}`);
        const job=(await r.json()).data;
        const [cpu,rss]=execFileSync("ps",["-p",pid,"-o","%cpu=,rss="],{encoding:"utf8"}).trim().split(/\s+/).map(Number);
        samples.push({ms:Date.now()-begin,count:job.completedIterations??null,cpu,rssKiB:rss});
        for(const e of job.researchOperations??[]) if(!seen.has(e.sequence)) seen.set(e.sequence,Date.now()-Date.parse(e.at));
        if(["completed","failed","cancelled","interrupted"].includes(job.status)) {
          results.push({name,run,status:job.status,count:job.completedIterations,wallMs:Date.now()-begin,samples,frameSample:await frameSample,observedOperationLagMs:[...seen.values()]}); break;
        }
        await page.waitForTimeout(500);
      }
    } catch(e) {
      results.push({name,run,status:"unavailable",error:e instanceof Error ? e.name : "unknown"});
    } finally {
      if(api) {const r=await ctx.request.get(api,{maxRetries:3,timeout:15000}).catch(()=>null); if(r?.ok()&&["running","paused","queued","pause_requested"].includes((await r.json()).data.status)) await ctx.request.post(api+"/cancel").catch(()=>null);}
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  await writeFile("design-review/strategy-search/verification-h27-b/benchmark.json",JSON.stringify(results,null,2));
  console.log(JSON.stringify(results.map(({name,status,count,wallMs})=>({name,status,count,wallMs}))));
}
