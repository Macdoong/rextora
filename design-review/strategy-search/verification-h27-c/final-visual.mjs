import { chromium } from 'playwright';
import { createJiti } from 'jiti';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const out=path.resolve('design-review/strategy-search/verification-h27-c');
const prior=JSON.parse(await readFile('design-review/strategy-search/verification-h27-b/verification.json','utf8'));
const credentials=JSON.parse(await readFile(prior.previewCredentialFile,'utf8'));
const origin='http://127.0.0.1:3113',browser=await chromium.launch(),ctx=await browser.newContext();
const viewportsOnly=process.argv.includes('--viewports-only');
const report={viewports:[]};let api;
try {
  const login=await ctx.request.post(origin+'/api/rextora/auth/login',{data:{username:credentials.username,password:credentials.password},headers:{Origin:origin}});
  if(!login.ok())throw Error('login');
  const url=new URL(credentials.url);
  for(const [width,height] of [[1920,1080],[1440,900],[1366,768],[768,1024],[390,844],[360,800]]) {
    const page=await ctx.newPage();await page.setViewportSize({width,height});
    await page.goto(origin+url.pathname+url.search);await page.locator('.h26-results-scroll tbody tr').first().waitFor({timeout:45000});
    await page.evaluate(()=>window.scrollTo({top:0,left:0,behavior:'instant'}));
    await page.screenshot({path:path.join(out,`final-${width}x${height}.png`)});
    report.viewports.push(await page.evaluate(()=>({width:innerWidth,height:innerHeight,scrollY,documentWidth:document.documentElement.scrollWidth,dpr:devicePixelRatio})));
    await page.close();
  }
  if(!viewportsOnly) {
  const j=createJiti(import.meta.url,{alias:{'@':process.cwd()}});
  const {createDefaultOperatorFormState,operatorFormToCreateBody}=await j.import('../../../components/rextora/strategySearch/formDefaults.ts');
  const form=Object.assign(createDefaultOperatorFormState(),{periodPreset:'custom',availableFromDate:'2026-11-28',availableToDate:'2026-12-04',searchName:'H27-C active empty verification',depthProfile:'fast',candidateBudgetOverride:'200',maxExperimentsOverride:'200',maxRuntimeMinutesOverride:'1.25',stressEnabled:false,jitterEnabled:false});
  const created=await ctx.request.post(origin+'/api/rextora/strategy-search',{data:operatorFormToCreateBody(form),headers:{'Idempotency-Key':'h27c-empty-'+Date.now()}});
  if(!created.ok())throw Error('create');const id=(await created.json()).data.id;api=origin+'/api/rextora/strategy-search/'+encodeURIComponent(id);
  const page=await ctx.newPage();await page.setViewportSize({width:1440,height:900});await page.goto(origin+'/strategy-search?jobId='+encodeURIComponent(id));
  await page.getByRole('button',{name:'즉시 시작',exact:true}).click();
  await page.locator('.h27-results-empty small').waitFor({timeout:30000});
  await page.locator('.h27-results-empty').evaluate(e=>e.closest('.exec-hero-grid').scrollIntoView({block:'center',behavior:'instant'}));
  await page.screenshot({path:path.join(out,'final-active-empty.png')});report.activeEmpty=true;
  await page.close();
  } else {
    const previous=JSON.parse(await readFile(path.join(out,'final-visual-metrics.json'),'utf8'));
    report.activeEmpty=previous.activeEmpty;
  }
} catch(e){report.error=e instanceof Error?e.name:'unknown';process.exitCode=1;}
finally {
  if(api){const r=await ctx.request.get(api).catch(()=>null);if(r?.ok()&&['running','paused','queued','pause_requested'].includes((await r.json()).data.status))await ctx.request.post(api+'/cancel').catch(()=>{});}
  await ctx.request.post(origin+'/api/rextora/auth/logout',{headers:{Origin:origin}}).catch(()=>{});
  await ctx.close();await browser.close();await writeFile(path.join(out,'final-visual-metrics.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}
