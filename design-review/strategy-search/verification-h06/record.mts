import { chromium } from "playwright";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../../../components/rextora/strategySearch/formDefaults";
import { E2E_CEO_USERNAME, E2E_CEO_PASSWORD } from "../../../tests/e2e/e2eAuth";

// Dedicated evidence server, not the owner preview.
const origin = "http://127.0.0.1:3104";
const out = path.resolve("design-review/strategy-search/verification-h06");
const browser = await chromium.launch();
const context = await browser.newContext({ viewport:{ width:1440,height:900 },
  recordVideo:{dir:out,size:{width:1440,height:900}} });
const page = await context.newPage();
const trace: unknown[] = [];
const resources: unknown[] = [];
const observed = new Set<string>();
const started = Date.now();
let id = "", api = "", paused = false, resumed = false, first = false, mobile = false, connectionChecked = false;
let terminal: Record<string,unknown> | undefined;
try {
  const login = await context.request.post(origin+"/api/rextora/auth/login",{data:{username:E2E_CEO_USERNAME,password:E2E_CEO_PASSWORD},headers:{Origin:origin}});
  if (!login.ok()) throw new Error("isolated authentication failed");
  await page.goto(origin+"/strategy-search");
  const end = Date.now()-14*86400000;
  const form = Object.assign(createDefaultOperatorFormState(),{
    periodPreset:"custom",availableFromDate:new Date(end-7*86400000).toISOString().slice(0,10),
    availableToDate:new Date(end).toISOString().slice(0,10),searchName:"H06 격리 실제 연구",
    depthProfile:"fast",candidateBudgetOverride:"4096",maxExperimentsOverride:"4096",maxRuntimeMinutesOverride:"1.25",
    stressEnabled:false,jitterEnabled:false,
  });
  const created=await context.request.post(origin+"/api/rextora/strategy-search",{data:operatorFormToCreateBody(form),headers:{"Idempotency-Key":"h06-"+Date.now()}});
  if(!created.ok())throw new Error("create "+created.status());
  id=(await created.json()).data.id;api=origin+"/api/rextora/strategy-search/"+encodeURIComponent(id);
  await page.goto(origin+"/strategy-search?jobId="+encodeURIComponent(id));
  await page.getByTestId("ss-v5-terminal").waitFor();
  await page.screenshot({path:path.join(out,"h06-before-launch.png")});
  const launchAt=Date.now();
  const launchResponse = page.waitForResponse(r => r.url()===api+"/start" && r.request().method()==="POST");
  await page.getByRole("button",{name:"즉시 시작",exact:true}).click();
  if(!(await launchResponse).ok())throw new Error("start failed");
  const capture = async (name:string) => page.screenshot({path:path.join(out,name+".png")});
  for(let i=0;i<260;i++){
    const r=await context.request.get(api);
    if(!r.ok()) { await page.waitForTimeout(500);continue; }
    const job=(await r.json()).data;
    const evidencePid=process.env.H06_EVIDENCE_PID;
    if(evidencePid && /^\d+$/.test(evidencePid) && i%5===0){
      const sample=execFileSync("ps",["-p",evidencePid,"-o","%cpu=,rss="],{encoding:"utf8"}).trim().split(/\s+/).map(Number);
      resources.push({at:new Date().toISOString(),cpuPct:sample[0],rssKiB:sample[1]});
    }
    const visible=await page.locator("[data-event-id]").evaluateAll(nodes=>nodes.map(n=>({
      id:n.getAttribute("data-event-id"),at:n.getAttribute("data-event-at"),type:n.getAttribute("data-event-type"),text:n.textContent,
    })));
    const receipt=await page.locator("[data-received-at]").getAttribute("data-received-at").catch(()=>null);
    for(const row of visible) if(row.id&&!observed.has(row.id)){
      observed.add(row.id);trace.push({kind:"visible",...row,receipt,observedAt:new Date().toISOString()});
    }
    for(const event of job.researchOperations??[]) {
      const key="server-"+event.sequence;
      if(!observed.has(key)){observed.add(key);trace.push({kind:"backend",...event,observedAt:new Date().toISOString()});}
    }
    for(const event of job.recentActivityEvents??[]){
      const key=JSON.stringify([event.type,event.at,event.evaluatedCount,event.qualifiedCount,event.familyLabel]);
      if(!observed.has(key)){observed.add(key);trace.push({kind:"backendActivity",event,observedAt:new Date().toISOString()});}
    }
    const count=job.completedIterations??0;
    if(!first&&count>0){
      first=true;trace.push({kind:"firstEvaluation",count,elapsedMs:Date.now()-launchAt});
      await page.waitForFunction(() => Number(document.querySelector(".kpi-val")?.textContent?.replaceAll(",",""))>0, undefined,{timeout:10000}).catch(()=>{});
      await capture("h06-first-evaluation");
    }
    if(count===0&&job.executionActive && i<8){
      trace.push({kind:"preFirstUI",count,operation:await page.locator(".h06-current").getAttribute("data-operation"),
        title:await page.locator(".h06-current h3").textContent(),motion:await page.locator(".h06-current").getAttribute("data-active")});
      await capture("h06-preparation-"+i);
    }
    if(first&&!paused&&count>=5 && job.status==="running"){
      const pauseButton=page.getByRole("button",{name:"일시정지",exact:true});
      if(await pauseButton.isEnabled().catch(()=>false)){
        const response=page.waitForResponse(r=>r.url()===api+"/pause"&&r.request().method()==="POST");
        await pauseButton.click();paused=(await response).ok();
      }
    }
    if(paused&&!resumed&&job.status==="paused"){
      await page.reload();await page.getByTestId("ss-v5-terminal").waitFor();await capture("h06-paused");
      const before=count;await page.waitForTimeout(1200);
      const check=(await (await context.request.get(api)).json()).data;
      trace.push({kind:"pause",before,after:check.completedIterations,status:check.status,
        motion:await page.locator(".h06-current").getAttribute("data-active")});
      const response=page.waitForResponse(r=>r.url()===api+"/resume"&&r.request().method()==="POST");
      await page.getByRole("button",{name:"재개",exact:true}).click();
      resumed=(await response).ok();
      trace.push({kind:"resume",accepted:resumed});
    }
    if(resumed&&!connectionChecked&&job.status==="running"){
      connectionChecked=true;
      const routePattern=api;
      await page.route(routePattern, route => route.request().method()==="GET" ? route.abort() : route.continue());
      await page.waitForTimeout(3500);
      const lost=await page.locator(".h06-current h3").textContent();
      const motion=await page.locator(".h06-current").getAttribute("data-active");
      await capture("h06-connection-interrupted");
      await page.unroute(routePattern);
      await page.waitForTimeout(3500);
      trace.push({kind:"connection",lost,motion,recovered:await page.locator(".h06-current").getAttribute("data-active"),
        staleErrorVisible:await page.getByText("Failed to fetch",{exact:true}).isVisible()});
      await capture("h06-active");
      await page.emulateMedia({reducedMotion:"reduce"});
      trace.push({kind:"reducedMotion",animation:await page.locator(".h06-flow i").first().evaluate(el=>getComputedStyle(el).animationName)});
      await page.emulateMedia({reducedMotion:"no-preference"});
    }
    if(resumed&&!mobile&&job.status==="running"){
      mobile=true;
      const phone=await browser.newContext({storageState:await context.storageState(),viewport:{width:390,height:844},
        recordVideo:{dir:out,size:{width:390,height:844}}});
      const screen=await phone.newPage();
      try{
        await screen.goto(origin+"/strategy-search?jobId="+encodeURIComponent(id));
        await screen.getByTestId("ss-v5-terminal").waitFor();
        await screen.locator(".h06-observatory").scrollIntoViewIfNeeded();
        await screen.screenshot({path:path.join(out,"h06-mobile-active.png")});
        await screen.waitForTimeout(5000);
      }finally{
        const video=screen.video();await phone.close();
        if(video)await fs.rename(await video.path(),path.join(out,"mobile-h06.webm"));
      }
    }
    if(["completed","failed","cancelled","interrupted"].includes(job.status)){
      await page.reload();await page.getByTestId("ss-v5-terminal").waitFor();await page.waitForTimeout(900);
      await capture("h06-"+job.status);
      const metrics=[];
      for(const [width,height] of [[1920,1080],[1440,900],[1366,768],[768,1024],[390,844],[360,800]]){
        await page.setViewportSize({width,height});await page.waitForTimeout(350);
        metrics.push(await page.evaluate(()=>({width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,
          operationFont:getComputedStyle(document.querySelector(".h06-current h3")!).fontSize,
          metricFont:getComputedStyle(document.querySelector(".kpi-val")!).fontSize})));
        await capture("h06-completed-"+width+"x"+height);
      }
      terminal={status:job.status,count,elapsedMs:Date.now()-launchAt,qualified:job.qualifiedCount,metrics,paused,resumed,
        operationCount:job.researchOperations?.length,operationBytes:Buffer.byteLength(JSON.stringify(job.researchOperations??[]))};
      break;
    }
    await page.waitForTimeout(600);
  }
  console.log(JSON.stringify({terminal,visibleEvents:trace.filter((e:any)=>e.kind==="visible").length}));
} finally {
  if(api){
    const r=await context.request.get(api).catch(()=>null);
    if(r?.ok()&&["running","paused","pause_requested","queued"].includes((await r.json()).data.status)) await context.request.post(api+"/cancel").catch(()=>{});
  }
  await fs.writeFile(path.join(out,"EVENT_TRACE.json"),JSON.stringify({durationMs:Date.now()-started,terminal,resources,trace},null,2));
  const video=page.video();await context.close();
  if(video)await fs.rename(await video.path(),path.join(out,"research-h06.webm"));
  await browser.close();
}
