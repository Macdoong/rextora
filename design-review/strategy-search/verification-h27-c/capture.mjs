import { chromium } from 'playwright';
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { createJiti } from 'jiti';

const out=path.resolve('design-review/strategy-search/verification-h27-c');
const phase=process.argv[2]==='after'?'after':'before';
const origin=`http://127.0.0.1:${phase==='after'?3113:3111}`;
const prior=JSON.parse(await readFile('design-review/strategy-search/verification-h27-b/verification.json','utf8'));
const credentials=JSON.parse(await readFile(prior.previewCredentialFile,'utf8'));
const browser=await chromium.launch(), context=await browser.newContext({viewport:{width:1440,height:900},
  ...(phase==='after'?{recordVideo:{dir:out,size:{width:1440,height:900}}}:{})});
const page=await context.newPage(), video=page.video();let loggedIn=false;
const report={phase,origin,viewports:[],screenshots:[],geometry:{},checks:{}};
const shot=async(name,locator)=>{const file=path.join(out,`${phase}-${name}.png`);if(locator)await locator.screenshot({path:file,timeout:15000});else await page.screenshot({path:file});report.screenshots.push(path.basename(file));};
const metrics=()=>page.evaluate(()=>{
  const box=e=>{if(!e)return null;const r=e.getBoundingClientRect(),s=getComputedStyle(e);return {x:r.x,y:r.y,width:r.width,height:r.height,padding:[s.paddingTop,s.paddingRight,s.paddingBottom,s.paddingLeft],fontSize:s.fontSize,fontWeight:s.fontWeight,lineHeight:s.lineHeight,color:s.color,background:s.backgroundColor,border:s.borderColor};};
  const q=s=>box(document.querySelector(s));
  return {viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio,visualHeight:visualViewport?.height},documentWidth:document.documentElement.scrollWidth,
    kpi:q('.exec-kpi-strip'),cells:[...document.querySelectorAll('.exec-kpi-strip .kpi-cell')].map(box),labels:[...document.querySelectorAll('.exec-kpi-strip .kpi-lbl')].map(box),
    scene:q('.h26-scene canvas'),feed:q('.h06-timeline'),event:q('.h06-event'),table:q('.h26-results-scroll'),plot:q('.terminal-scatter-chart'),
    resultHeading:q('.h26-results-preview .viz-head'),plotHeading:q('.exec-hero-grid .viz-col .viz-head'),
    empty:q('.h27-results-empty'), eventTime:q('.h06-event time'), eventTitle:q('.h06-event strong'), eventDescription:q('.h06-event p')};
});
try {
  await mkdir(out,{recursive:true});
  const login=await context.request.post(origin+'/api/rextora/auth/login',{data:{username:credentials.username,password:credentials.password},headers:{Origin:origin},maxRetries:2});
  if(!login.ok())throw Error('login');loggedIn=true;
  const jobUrl=new URL(credentials.url);await page.goto(origin+jobUrl.pathname+jobUrl.search);
  await page.locator('.h26-scene[data-stage="5"]').waitFor();
  report.geometry=await metrics();await shot('terminal');
  await shot('kpi',page.locator('.exec-kpi-strip'));
  await page.locator('.exec-hero-grid').evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));await shot('results');
  for(const [width,height] of [[1920,1080],[1440,900],[1366,768],[768,1024],[390,844],[360,800]]){
    await page.setViewportSize({width,height});await page.waitForTimeout(180);report.viewports.push(await metrics());
    await page.evaluate(()=>window.scrollTo(0,0));await shot(`${width}x${height}`);
  }
  await page.setViewportSize({width:1440,height:900});
  await page.getByTestId('ss-open-new-search').click();await page.waitForTimeout(250);await shot('guided');
  await page.getByRole('tab',{name:'전문가 탐색'}).click();await page.waitForTimeout(250);await shot('expert');
  await page.getByText('연구 도구',{exact:true}).click();await page.getByRole('button',{name:'프리셋',exact:true}).click();
  await page.waitForTimeout(200);await shot('preset-overlay');await page.keyboard.press('Escape');
  const j=createJiti(import.meta.url,{alias:{'@':process.cwd()}});
  const {createDefaultOperatorFormState,operatorFormToCreateBody}=await j.import('../../../components/rextora/strategySearch/formDefaults.ts');
  const form=Object.assign(createDefaultOperatorFormState(),{periodPreset:'custom',availableFromDate:'2026-11-28',availableToDate:'2026-12-04',searchName:'H27-C isolated visual check',depthProfile:'fast',candidateBudgetOverride:'24',maxExperimentsOverride:'24',maxRuntimeMinutesOverride:'1.25',stressEnabled:false,jitterEnabled:false});
  const created=await context.request.post(origin+'/api/rextora/strategy-search',{data:operatorFormToCreateBody(form),headers:{'Idempotency-Key':`h27c-${phase}-${Date.now()}`},maxRetries:2});
  if(!created.ok())throw Error('create');const id=(await created.json()).data.id;
  await page.goto(origin+'/strategy-search?jobId='+encodeURIComponent(id));await page.locator('.h26-scene').waitFor();
  await page.locator('.exec-hero-grid').evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));await shot('empty');
  await page.getByRole('button',{name:'즉시 시작',exact:true}).click();await page.locator('.h26-scene[data-active="true"]').waitFor();
  await page.locator('.h26-scene').scrollIntoViewIfNeeded();await shot('running');
  const pause=page.getByRole('button',{name:'일시정지',exact:true});await pause.waitFor();
  if(await pause.isEnabled()){await pause.click();await page.getByRole('button',{name:'재개',exact:true}).waitFor();await shot('paused');await page.getByRole('button',{name:'재개',exact:true}).click();report.checks.pauseResume=true;}
  await page.locator('.h26-scene[data-stage="5"]').waitFor({timeout:120000});report.checks.completed=true;
  await page.locator('.h26-scene').scrollIntoViewIfNeeded();await shot('completed');
  report.checks.authenticated=true;
} catch(e){report.error=e instanceof Error?e.name:'unknown';process.exitCode=1;}
finally {
  if(loggedIn)await context.request.post(origin+'/api/rextora/auth/logout',{headers:{Origin:origin}}).catch(()=>{});
  await context.close();if(video)await rename(await video.path(),path.join(out,'after-runtime.webm'));
  await browser.close();await writeFile(path.join(out,`${phase}-metrics.json`),JSON.stringify(report,null,2));
  console.log(JSON.stringify({phase,checks:report.checks,screenshots:report.screenshots.length,error:report.error}));
}
