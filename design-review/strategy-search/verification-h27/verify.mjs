import { chromium } from "playwright";
import { createJiti } from "jiti";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile, rename } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";

// Explicitly isolated preview only. Never write to the owner's data directory.
const root = "/private/tmp/rextora-h27-preview.PYRpAh";
const origin = "http://127.0.0.1:3108";
process.env.REXTORA_DATA_DIR = root;
process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(root, "strategy-search");
process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { createUser } = await jiti.import("../../../src/lib/rextora/auth/userStore.ts");
const { createDefaultOperatorFormState, operatorFormToCreateBody } = await jiti.import("../../../components/rextora/strategySearch/formDefaults.ts");
const password = randomBytes(32).toString("base64url");
const username = "h27-isolated-review-" + randomBytes(4).toString("hex");
await createUser({ username, password, displayName: "H27 격리 검증", role: "ceo" });
const out = path.resolve("design-review/strategy-search/verification-h27", "mobile-final");
await mkdir(out, { recursive: true });
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: {width:1440,height:900}, recordVideo:{dir:out,size:{width:1440,height:900}} });
const page = await context.newPage();
const report = { source: "isolated real backend job", login:false, jobStatus:null, events:[], samples:[], screenshots:[], pause:false, resume:false, refresh:false };
let api = "";
try {
  const login = await context.request.post(origin+"/api/rextora/auth/login", {data:{username,password},headers:{Origin:origin}});
  if (!login.ok()) throw new Error(`login ${login.status()}`);
  report.login = true;
  const form = Object.assign(createDefaultOperatorFormState(), {
    periodPreset:"custom",availableFromDate:"2026-11-28",availableToDate:"2026-12-04",
    searchName:"H27 isolated verification",depthProfile:"fast",candidateBudgetOverride:"24",
    maxExperimentsOverride:"24",maxRuntimeMinutesOverride:"1.25",stressEnabled:false,jitterEnabled:false,
  });
  const created = await context.request.post(origin+"/api/rextora/strategy-search", {data:operatorFormToCreateBody(form),headers:{"Idempotency-Key":"h27-"+Date.now()}});
  if (!created.ok()) throw new Error(`create ${created.status()}`);
  const id = (await created.json()).data.id;
  api = origin+"/api/rextora/strategy-search/"+encodeURIComponent(id);
  await page.goto(origin+"/strategy-search?jobId="+encodeURIComponent(id));
  await page.getByTestId("ss-v5-terminal").waitFor({timeout:20000});
  const capture = async name => { const file=name+".png"; await page.screenshot({path:path.join(out,file)}); report.screenshots.push(file); };
  await capture("before-start");
  const begin=Date.now();
  const startResponse=page.waitForResponse(r=>r.url()===api+"/start"&&r.request().method()==="POST");
  await page.getByRole("button",{name:"즉시 시작",exact:true}).click();
  const start=await startResponse;
  if (!start.ok()) throw new Error(`start ${start.status()}`);
  let paused=false, resumed=false, captured=false;
  for (let i=0;i<160;i++) {
    const response=await context.request.get(api);
    if (!response.ok()) throw new Error(`detail ${response.status()}`);
    const job=(await response.json()).data;
    report.jobStatus=job.status;
    report.samples.push({ms:Date.now()-begin,count:job.completedIterations??null,status:job.status});
    for(const e of job.researchOperations??[]) if(!report.events.some(v=>v.sequence===e.sequence)) report.events.push({...e,observedLagMs:Date.now()-Date.parse(e.at)});
    if(job.executionActive&&!captured) {
      captured=true;
      await page.locator('.h06-current[data-active="true"]').waitFor({timeout:3500}).catch(()=>{});
      await page.locator(".h26-scene").scrollIntoViewIfNeeded();
      await capture("active-studio");
    }
    if(job.executionActive && !paused && (job.completedIterations??0)>=2) {
      const response=page.waitForResponse(r=>r.url()===api+"/pause"&&r.request().method()==="POST");
      await page.getByRole("button",{name:"일시정지",exact:true}).click();
      report.pause=(await response).ok(); paused=true;
    }
    if(paused&&!resumed&&job.status==="paused") {
      await page.reload(); await page.getByTestId("ss-v5-terminal").waitFor(); report.refresh=true;
      await capture("paused");
      const response=page.waitForResponse(r=>r.url()===api+"/resume"&&r.request().method()==="POST");
      await page.getByRole("button",{name:"재개",exact:true}).click();
      report.resume=(await response).ok(); resumed=true;
    }
    if(["completed","failed","cancelled","interrupted"].includes(job.status)) {
      await page.reload(); await page.getByTestId("ss-v5-terminal").waitFor();
      await page.waitForTimeout(700);
      await page.locator(".h26-scene").scrollIntoViewIfNeeded();
      await capture("completed-studio");
      await page.locator(".h26-results-preview").scrollIntoViewIfNeeded();
      await capture("results-distribution");
      const sort=page.getByLabel("발견 전략 정렬");
      await sort.selectOption("mdd");
      const candidate=page.locator(".h26-candidate-link").first();
      if(await candidate.count()) {
        await candidate.click(); await page.waitForTimeout(200); await capture("candidate-detail");
        await page.keyboard.press("Escape"); await page.reload();
      }
      await page.evaluate(()=>window.scrollTo(0,0));
      for(const [width,height] of [[1920,1080],[1440,900],[1366,768],[768,1024],[390,844],[360,800]]) {
        await page.setViewportSize({width,height}); await page.waitForTimeout(120);
        await capture(`final-${width}x${height}`);
      }
      // Capture the research instrument itself on narrow screens, not just the
      // application header visible at the initial scroll position.
      for(const [width,height] of [[768,1024],[390,844],[360,800]]) {
        await page.setViewportSize({width,height});
        await page.locator(".h26-scene").scrollIntoViewIfNeeded();
        await page.waitForTimeout(120);
        await capture(`scene-${width}x${height}`);
      }
      // Browser-only replay of observed operation events. No backend state is
      // changed; short-lived stages may be missed by the normal polling interval.
      await page.setViewportSize({width:1440,height:900});
      for (const [operation,stage] of [["backtesting",3],["checking_financial_conditions",4]]) {
        const event=report.events.find(e=>e.operation===operation);
        if(!event) continue;
        await page.route(url=>url.href===api, async route=>{
          const response=await route.fetch(); const body=await response.json();
          body.data={...body.data,status:"running",executionActive:true,researchOperations:[event]};
          await route.fulfill({response,json:body});
        });
        await page.reload();
        await page.locator(`.h26-scene[data-stage="${stage}"]`).waitFor({timeout:10000});
        await page.evaluate(()=>{const tag=document.createElement("div");tag.textContent="격리 UI 재생 · 실제 관측 이벤트 / 상태 재생";
          Object.assign(tag.style,{position:"fixed",bottom:"8px",right:"8px",background:"#18332d",color:"white",padding:"8px",zIndex:"9999"});document.body.append(tag);});
        await page.locator(".h26-scene").scrollIntoViewIfNeeded();
        await capture(`fixture-stage-${stage}`);
        await page.unroute(url=>url.href===api).catch(()=>{});
        await page.unrouteAll({behavior:"wait"});
      }
      break;
    }
    await page.waitForTimeout(500);
  }
  report.wallMs=Date.now()-begin;
  if(process.env.H27_SERVER_PID) {
    try { report.serverResource=execFileSync("ps",["-p",process.env.H27_SERVER_PID,"-o","%cpu=,rss="],{encoding:"utf8"}).trim(); } catch { /* unavailable */ }
  }
} catch(e) { report.error=String(e); }
finally {
  if(api) { const r=await context.request.get(api).catch(()=>null); if(r?.ok()&&["running","paused","queued","pause_requested"].includes((await r.json()).data.status)) await context.request.post(api+"/cancel").catch(()=>null); }
  const video=page.video(); await context.close();
  if(video) await rename(await video.path(),path.join(out,"research-h27.webm"));
  await browser.close();
  await writeFile(path.join(out,"verification.json"),JSON.stringify(report,null,2));
  console.log(JSON.stringify({login:report.login,status:report.jobStatus,events:report.events.length,screenshots:report.screenshots.length,error:report.error}));
}
