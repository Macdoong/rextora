import { chromium } from 'playwright';
import { createJiti } from 'jiti';
import { randomBytes } from 'node:crypto';
import { access, mkdir, rename, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const root='/private/tmp/rextora-h27-preview.PYRpAh', out=path.resolve('design-review/strategy-search/verification-h27-b');
const origin='http://127.0.0.1:3111';
process.env.REXTORA_DATA_DIR=root;process.env.REXTORA_STRATEGY_SEARCH_DIR=path.join(root,'strategy-search');
const jiti=createJiti(import.meta.url,{alias:{'@':process.cwd()}});
const {createUser}=await jiti.import('../../../src/lib/rextora/auth/userStore.ts');
const {createDefaultOperatorFormState,operatorFormToCreateBody}=await jiti.import('../../../components/rextora/strategySearch/formDefaults.ts');
const username='h27b-'+randomBytes(5).toString('hex'),password=randomBytes(32).toString('base64url');
await createUser({username,password,displayName:'H27-B 격리 검증',role:'ceo'});await mkdir(out,{recursive:true});
const browser=await chromium.launch(), context=await browser.newContext({viewport:{width:1440,height:900},recordVideo:{dir:out,size:{width:1440,height:900}}});
const page=await context.newPage(), video=page.video();
const safeRoute = handler => async route => {
  try { await handler(route); }
  catch { await route.abort().catch(()=>{}); } // Never log request headers or session cookies.
};
const report={source:'isolated real backend job; fixtures explicitly labeled',login:false,events:[],receipts:[],states:[],pause:false,resume:false,refresh:false,connectionInterrupted:false,reconnected:false,screenshots:[]};
let api='';const capture=async name=>{await page.screenshot({path:path.join(out,name+'.png')});report.screenshots.push(name+'.png');};
const scene=async name=>{await page.locator('.h26-scene').scrollIntoViewIfNeeded();await capture(name);};
const geometry=async (p,selectors)=>p.evaluate(selectors=>Object.fromEntries(Object.entries(selectors).map(([k,s])=>{
  const r=document.querySelector(s)?.getBoundingClientRect();return [k,r?{x:r.x,y:r.y,width:r.width,height:r.height}:null];
})),selectors);
try {
  const ref=await browser.newPage({viewport:{width:1440,height:900}});
  await ref.goto(pathToFileURL('/Users/macdoong/Downloads/REXTORA_H26_RESEARCH.html').href);await ref.locator('#pause').click();
  await ref.evaluate(()=>seek(43));
  const refGeometry=await geometry(ref,{studio:'.studio',scene:'.scene canvas',feed:'.feed',results:'.results',table:'.tablewrap',plot:'.plot',metrics:'.metrics'});
  await ref.locator('.results').evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));await ref.screenshot({path:path.join(out,'h26-results.png')});await ref.close();
  const login=await context.request.post(origin+'/api/rextora/auth/login',{data:{username,password},headers:{Origin:origin}});
  if(!login.ok())throw Error('login '+login.status());report.login=true;
  const form=Object.assign(createDefaultOperatorFormState(),{periodPreset:'custom',availableFromDate:'2026-11-28',availableToDate:'2026-12-04',searchName:'H27-B isolated verification',depthProfile:'fast',candidateBudgetOverride:'24',maxExperimentsOverride:'24',maxRuntimeMinutesOverride:'1.25',stressEnabled:false,jitterEnabled:false});
  const created=await context.request.post(origin+'/api/rextora/strategy-search',{data:operatorFormToCreateBody(form),headers:{'Idempotency-Key':username}});
  if(!created.ok())throw Error('create '+created.status());const id=(await created.json()).data.id;api=origin+'/api/rextora/strategy-search/'+encodeURIComponent(id);
  // Owner-accessible, preview-only credentials; never place them in the repository or output them.
  const credentialFile=path.join(root,`preview-login-${randomBytes(6).toString('hex')}.json`);
  await writeFile(credentialFile,JSON.stringify({username,password,url:origin+'/strategy-search?jobId='+encodeURIComponent(id)},null,2),{mode:0o600,flag:'wx'});
  report.previewCredentialFile=credentialFile;
  page.on('response',async res=>{if(res.url()!==api||!res.ok())return;try{const j=(await res.json()).data;report.receipts.push({at:Date.now(),status:j.status,lastSequence:j.researchOperations?.at(-1)?.sequence??null});}catch{}});
  await page.goto(origin+'/strategy-search?jobId='+encodeURIComponent(id));await page.getByTestId('ss-v5-terminal').waitFor();
  await page.getByRole('button',{name:'즉시 시작',exact:true}).click();
  let paused=false,resumed=false,prepared=false,explored=false,discovered=false;
  for(let i=0;i<160;i++) {
    const r=await context.request.get(api);if(!r.ok())throw Error('detail '+r.status());const j=(await r.json()).data;
    for(const e of j.researchOperations??[])if(!report.events.some(v=>v.sequence===e.sequence))report.events.push({...e,observedAt:Date.now()});
    const discovery=j.recentActivityEvents?.find(e=>e.type==='candidate_gate_passed');if(discovery)report.discoveryEvent=discovery;
    const stage=await page.locator('.h26-scene').getAttribute('data-stage');
    report.states.push({at:Date.now(),stage,status:j.status,sequence:j.researchOperations?.at(-1)?.sequence??null});
    if(stage==='0'&&!prepared){await scene('actual-prepare');prepared=true;}
    if((stage==='1'||stage==='2')&&!explored){await scene('actual-explore');explored=true;}
    if((j.gatePassedCount??0)>0&&!discovered){await scene('actual-discovery');discovered=true;}
    if(j.executionActive&&!paused&&(j.completedIterations??0)>=2){await page.getByRole('button',{name:'일시정지',exact:true}).click();paused=true;}
    if(paused&&!resumed&&j.status==='paused'){report.pause=true;await page.reload();await page.getByTestId('ss-v5-terminal').waitFor();report.refresh=true;await page.getByRole('button',{name:'재개',exact:true}).click();resumed=true;report.resume=true;}
    if(resumed&&j.executionActive&&!report.connectionInterrupted) {
      const match=url=>url.href===api, abort=route=>route.abort('failed').catch(()=>{});
      await page.route(match,abort);
      try {
        await page.locator('.h26-scene').getByText('연결 확인 실패 · 마지막 수신 상태').waitFor({timeout:8000});
        report.connectionInterrupted=true;
      } catch {} finally { await page.unroute(match,abort); }
      if(report.connectionInterrupted) {
        try { await page.locator('.h26-scene[data-active="true"]').waitFor({timeout:8000});report.reconnected=true; } catch {}
      }
    }
    if(['completed','failed','cancelled','interrupted'].includes(j.status)){report.status=j.status;break;}
    await page.waitForTimeout(400);
  }
  await page.reload();await page.getByTestId('ss-v5-terminal').waitFor();
  await page.locator('.h26-scene[data-stage="5"]:not([data-qualified="unknown"])').waitFor();
  await page.waitForTimeout(800);
  await scene('actual-no-recommendation');
  const actualGeometry=await geometry(page,{studio:'.h06-observatory',scene:'.h26-scene canvas',feed:'.h06-timeline',results:'.exec-hero-grid',table:'.h26-results-scroll',plot:'.terminal-scatter-chart',metrics:'.exec-kpi-strip'});
  await writeFile(path.join(out,'geometry.json'),JSON.stringify({viewport:{width:1440,height:900},reference:refGeometry,actual:actualGeometry,note:'App has its own authenticated shell; positions are relative to scroll viewport.'},null,2));
  await page.locator('.exec-hero-grid').evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));await page.waitForTimeout(250);await capture('actual-results');
  for(const [width,height] of [[1920,1080],[1440,900],[1366,768],[768,1024],[390,844],[360,800]]) {
    await page.setViewportSize({width,height});await page.locator('.h26-scene').scrollIntoViewIfNeeded();await page.waitForTimeout(150);
    await capture(width===390?'actual-mobile':`viewport-${width}x${height}`);
  }
  await page.setViewportSize({width:1440,height:900});
  // Replay only observed operation events in the browser. No backend mutation.
  for(const [op,name,expected] of [['loading_history','actual-prepare',0],['generating_candidate','actual-explore',1],['evaluating_candidate','actual-discovery',2],['backtesting','actual-backtest',3],['checking_financial_conditions','actual-validation',4]]) {
    // Capture equivalent H26 stages from observed events, even if the live
    // poll already captured a different, short-lived stage under this name.
    const event=report.events.find(e=>e.operation===op);if(!event)continue;
    if(name==='actual-discovery'&&!report.discoveryEvent)continue;
    // Freeze only the isolated browser's wall clock at the observed event so
    // its short-lived arrival effect can be inspected; no server event is changed.
    if(name==='actual-discovery') await page.clock.setFixedTime(new Date(report.discoveryEvent.at));
    await page.route(url=>url.href===api,safeRoute(async route=>{const res=await route.fetch({maxRetries:2}),body=await res.json();body.data={...body.data,status:'running',executionActive:true,researchOperations:[event],...(name==='actual-discovery'?{recentActivityEvents:[report.discoveryEvent]}:{})};await route.fulfill({response:res,json:body});}));
    await page.reload();await page.locator('.h26-scene[data-stage="'+expected+'"]').waitFor();
    await page.evaluate(()=>{const e=document.createElement('div');e.textContent='격리 UI 재생 · 실제 관측 이벤트';Object.assign(e.style,{position:'fixed',bottom:'8px',right:'8px',background:'#18332d',color:'white',padding:'8px',zIndex:'9999'});document.body.append(e);});
    if(name==='actual-discovery') await page.waitForTimeout(200);
    await scene(name);await page.unrouteAll({behavior:'wait'});
    if(name==='actual-discovery') await page.clock.setFixedTime(new Date());
  }
  // A browser-only qualification fixture, visibly labeled; never changes stored results.
  const summary=api+'/results-summary';
  await page.route(url=>url.href===summary,safeRoute(async route=>{const res=await route.fetch({maxRetries:2}),body=await res.json();const d=body.data;
    if(d.topProfit){
      const rows=[d.topProfit,...(d.top10??[])].filter((v,i,a)=>a.findIndex(w=>w.paramsHash===v.paramsHash)===i).slice(0,2);
      d.topRecommend={...rows[0],finalRecommendable:true,recommendable:true};
      d.top10=(d.top10??[]).map(v=>rows.some(w=>w.paramsHash===v.paramsHash)?{...v,finalRecommendable:true,recommendable:true}:v);
      d.counts={...d.counts,stageFinalRecommendable:rows.length};
    }
    await route.fulfill({response:res,json:body});}));
  await page.reload();await page.locator('.h26-scene[data-stage="5"][data-qualified="2"]').waitFor();await page.waitForTimeout(800);
  await page.evaluate(()=>{const e=document.createElement('div');e.textContent='격리 시각 fixture · 실제 추천 결과 아님';Object.assign(e.style,{position:'fixed',bottom:'8px',right:'8px',background:'#493318',color:'white',padding:'8px',zIndex:'9999'});document.body.append(e);});
  await scene('fixture-qualified');await page.unrouteAll({behavior:'wait'});
} catch(e){report.error=e instanceof Error?e.name:'verification_failed';}
finally {
  if(api){const r=await context.request.get(api).catch(()=>null);if(r?.ok()&&['running','paused','queued','pause_requested'].includes((await r.json()).data.status))await context.request.post(api+'/cancel').catch(()=>null);}
  await context.close();if(video)await rename(await video.path(),path.join(out,'h27b-runtime.webm'));await browser.close();
  await writeFile(path.join(out,'verification.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({login:report.login,status:report.status,events:report.events.length,receipts:report.receipts.length,screenshots:report.screenshots.length,error:report.error}));
}
