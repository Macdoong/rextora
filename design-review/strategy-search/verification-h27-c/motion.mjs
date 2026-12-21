import { chromium } from 'playwright';
import { createJiti } from 'jiti';
import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';

const out=path.resolve('design-review/strategy-search/verification-h27-c');
const prior=JSON.parse(await readFile('design-review/strategy-search/verification-h27-b/verification.json','utf8'));
const credentials=JSON.parse(await readFile(prior.previewCredentialFile,'utf8'));
const origin='http://127.0.0.1:3113',browser=await chromium.launch();
const ctx=await browser.newContext({viewport:{width:1440,height:900},recordVideo:{dir:out,size:{width:1440,height:900}}});
const page=await ctx.newPage(),video=page.video();let api;const report={};
try {
  const login=await ctx.request.post(origin+'/api/rextora/auth/login',{data:{username:credentials.username,password:credentials.password},headers:{Origin:origin}});
  if(!login.ok())throw Error('login');
  const j=createJiti(import.meta.url,{alias:{'@':process.cwd()}});
  const {createDefaultOperatorFormState,operatorFormToCreateBody}=await j.import('../../../components/rextora/strategySearch/formDefaults.ts');
  const form=Object.assign(createDefaultOperatorFormState(),{periodPreset:'custom',availableFromDate:'2026-11-28',availableToDate:'2026-12-04',searchName:'H27-C motion verification',depthProfile:'fast',candidateBudgetOverride:'24',maxExperimentsOverride:'24',maxRuntimeMinutesOverride:'1.25',stressEnabled:false,jitterEnabled:false});
  const created=await ctx.request.post(origin+'/api/rextora/strategy-search',{data:operatorFormToCreateBody(form),headers:{'Idempotency-Key':'h27c-motion-'+Date.now()}});
  if(!created.ok())throw Error('create');const id=(await created.json()).data.id;api=origin+'/api/rextora/strategy-search/'+encodeURIComponent(id);
  await page.goto(origin+'/strategy-search?jobId='+encodeURIComponent(id));
  await page.locator('.h26-scene').waitFor();
  await page.evaluate(()=>{window.__h27Stages=[];const scene=document.querySelector('.h26-scene');
    const sample=()=>{const value=scene?.getAttribute('data-stage');if(window.__h27Stages.at(-1)?.stage!==value)window.__h27Stages.push({stage:value,at:Date.now()});};
    sample();if(scene)new MutationObserver(sample).observe(scene,{attributes:true,attributeFilter:['data-stage']});});
  await page.getByRole('button',{name:'즉시 시작',exact:true}).click();
  await page.locator('.h26-scene').evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));
  await page.locator('.h26-scene[data-stage="5"]').waitFor({timeout:120000});
  report.stages=await page.evaluate(()=>window.__h27Stages);report.completed=true;await page.waitForTimeout(1000);
} catch(e){report.error=e instanceof Error?e.name:'unknown';process.exitCode=1;}
finally {
  if(api){const r=await ctx.request.get(api).catch(()=>null);if(r?.ok()&&['running','paused','queued','pause_requested'].includes((await r.json()).data.status))await ctx.request.post(api+'/cancel').catch(()=>{});}
  await ctx.request.post(origin+'/api/rextora/auth/logout',{headers:{Origin:origin}}).catch(()=>{});
  await ctx.close();if(video)await rename(await video.path(),path.join(out,'final-motion.webm'));await browser.close();
  await writeFile(path.join(out,'motion-metrics.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({completed:report.completed,stages:report.stages?.map(x=>x.stage),error:report.error}));
}
