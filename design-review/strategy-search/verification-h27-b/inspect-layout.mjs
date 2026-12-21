import { chromium } from 'playwright';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const out=path.resolve('design-review/strategy-search/verification-h27-b');
const verification=JSON.parse(await readFile(path.join(out,'verification.json'),'utf8'));
const credentials=JSON.parse(await readFile(verification.previewCredentialFile,'utf8'));
const origin='http://127.0.0.1:3111', browser=await chromium.launch();
const context=await browser.newContext(), page=await context.newPage();
const results=[];let errors=0;
page.on('pageerror',()=>errors++);
try {
  const login=await context.request.post(origin+'/api/rextora/auth/login',{data:{username:credentials.username,password:credentials.password},headers:{Origin:origin}});
  if(!login.ok())throw Error('preview login failed');
  await page.goto(credentials.url);
  await page.locator('.h26-scene[data-stage="5"]:not([data-qualified="unknown"])').waitFor();
  for(const [width,height] of [[1920,1080],[1440,900],[1366,768],[768,1024],[390,844],[360,800]]) {
    await page.setViewportSize({width,height});await page.waitForTimeout(200);
    const geometry=await page.evaluate(()=>{
      const selectors={studio:'.h06-observatory',canvas:'.h26-scene canvas',feed:'.h06-timeline',table:'.h26-results-scroll',plot:'.terminal-scatter-chart',metrics:'.exec-kpi-strip'};
      const box=e=>{if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
      return {viewport:{width:innerWidth,height:innerHeight,dpr:devicePixelRatio,visualWidth:visualViewport?.width,visualHeight:visualViewport?.height},
        documentWidth:document.documentElement.scrollWidth,stage:document.querySelector('.h26-scene')?.getAttribute('data-stage'),
        qualified:document.querySelector('.h26-scene')?.getAttribute('data-qualified'),
        boxes:Object.fromEntries(Object.entries(selectors).map(([k,s])=>[k,box(document.querySelector(s))]))};
    });
    await page.locator('.ss-terminal-nav > summary').click();
    const navVisible=await page.getByTestId('ss-recent-job-select').isVisible();
    await page.locator('.ss-terminal-nav > summary').click();
    results.push({width,height,navVisible,...geometry});
  }
  await page.setViewportSize({width:1440,height:900});
  const id=new URL(credentials.url).searchParams.get('jobId');
  const trialsResponse=await context.request.get(origin+'/api/rextora/strategy-search/'+encodeURIComponent(id)+'/trials?limit=200&offset=0',{maxRetries:3,timeout:15000});
  if(!trialsResponse.ok())throw Error('preview trials unavailable');
  const trials=(await trialsResponse.json()).data.trials??[];
  const points=trials.filter(t=>Number.isFinite(t.totalReturn)&&Number.isFinite(t.mdd)&&
    !/pattern|event_sequence|order_block|fvg|trendline|support_resistance|supply_demand/i.test(t.rankingCompatibilityGroup??t.strategyFamilyLabelKo??''));
  const canvas=page.getByTestId('ss-v5-scatter-canvas');await canvas.scrollIntoViewIfNeeded();
  const box=await canvas.boundingBox();let graphSelection=false;
  if(box&&points.length) {
    const risk=Math.max(.01,...points.map(t=>Math.abs(t.mdd)))*1.1;
    const low=Math.min(0,...points.map(t=>t.totalReturn)),high=Math.max(0,...points.map(t=>t.totalReturn));
    const pad=Math.max(.0025,(high-low)*.12),min=low-pad,max=high+pad;
    const p=points.find(t=>t.passed)??points[0];
    await page.mouse.click(box.x+48+(box.width-70)*Math.abs(p.mdd)/risk,
      box.y+box.height-48-(box.height-110)*(p.totalReturn-min)/(max-min));
    graphSelection=await page.locator('.h26-results-scroll tr[data-selected="true"]').count()>0;
  }
  await page.emulateMedia({reducedMotion:'reduce'});
  const reduced=await page.evaluate(()=>matchMedia('(prefers-reduced-motion: reduce)').matches);
  await writeFile(path.join(out,'layout-inspection.json'),JSON.stringify({results,graphSelection,reducedMotion:reduced,pageErrors:errors},null,2));
  console.log(JSON.stringify({viewports:results.length,navVisible:results.every(x=>x.navVisible),horizontalOverflow:results.filter(x=>x.documentWidth>x.width).length,graphSelection,pageErrors:errors,reducedMotion:reduced}));
} catch {
  console.error('격리 화면 검증 실패 (요청 상세·인증 정보 생략)');process.exitCode=1;
} finally {await browser.close();}
