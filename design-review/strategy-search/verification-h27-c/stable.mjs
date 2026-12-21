import { chromium } from 'playwright';
import { createJiti } from 'jiti';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const out=path.resolve('design-review/strategy-search/verification-h27-c');
const prior=JSON.parse(await readFile('design-review/strategy-search/verification-h27-b/verification.json','utf8'));
const credentials=JSON.parse(await readFile(prior.previewCredentialFile,'utf8'));
const browser=await chromium.launch(), report={};
try {
  for(const [phase,port] of [['before',3111],['after',3113]]) {
    const origin=`http://127.0.0.1:${port}`,ctx=await browser.newContext({viewport:{width:1440,height:900}}),page=await ctx.newPage();
    let api;
    try {
      const login=await ctx.request.post(origin+'/api/rextora/auth/login',{data:{username:credentials.username,password:credentials.password},headers:{Origin:origin}});
      if(!login.ok())throw Error('login');
      const url=new URL(credentials.url);await page.goto(origin+url.pathname+url.search);
      await page.locator('.h26-results-scroll tbody tr').first().waitFor({timeout:45000});
      await page.locator('.h26-results-scroll').evaluate(e=>e.closest('.exec-hero-grid').scrollIntoView({block:'start',behavior:'instant'}));
      await page.screenshot({path:path.join(out,phase+'-results-stable.png')});
      report[phase]=await page.evaluate(()=>{
        const box=e=>{if(!e)return null;const r=e.getBoundingClientRect(),s=getComputedStyle(e);return {x:r.x,y:r.y,width:r.width,height:r.height,padding:s.padding,fontSize:s.fontSize,color:s.color,background:s.backgroundColor,lineHeight:s.lineHeight,fontWeight:s.fontWeight};};
        const q=s=>box(document.querySelector(s));
        const colors=s=>s.match(/[\d.]+/g)?.map(Number)??[];
        const lum=rgb=>rgb.slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);
        const contrast=sel=>{const e=document.querySelector(sel);if(!e)return null;const fg=colors(getComputedStyle(e).color);let p=e,bg=[255,255,255];
          while(p){const c=colors(getComputedStyle(p).backgroundColor);if(c.length>=3&&(c.length===3||c[3]===1)){bg=c;break;}p=p.parentElement;}
          const a=lum(fg),b=lum(bg);return {ratio:Number(((Math.max(a,b)+.05)/(Math.min(a,b)+.05)).toFixed(2)),foreground:fg.slice(0,3),background:bg.slice(0,3)};};
        return {cells:[...document.querySelectorAll('.exec-kpi-strip .kpi-cell')].map(box),table:q('.h26-results-scroll'),plot:q('.terminal-scatter-chart'),
          rows:document.querySelectorAll('.h26-results-scroll tbody tr').length,contrasts:Object.fromEntries(['.kpi-lbl','.h06-event time','.h06-event strong','.h06-event p'].map(s=>[s,contrast(s)]))};
      });
      if(phase==='after') {
        const canvas=page.getByTestId('ss-v5-scatter-canvas'), bounds=await canvas.boundingBox();
        if(bounds) {
          let hit=false;
          for(let y=70;y<bounds.height-50&&!hit;y+=12) for(let x=50;x<bounds.width-20&&!hit;x+=12) {
            await page.mouse.move(bounds.x+x,bounds.y+y);
            if(await page.locator('.scatter-tooltip').count()) {
              hit=true;await page.screenshot({path:path.join(out,'after-graph-tooltip.png')});await page.mouse.click(bounds.x+x,bounds.y+y);
            }
          }
          report.graphSelection={hoverFound:hit,selectedRows:await page.locator('.h26-results-scroll .is-selected-row').count()};
        }
      }
      report[phase+'Viewports']=[];
      for(const [width,height] of [[1920,1080],[1440,900],[1366,768],[768,1024],[390,844],[360,800]]) {
        await page.setViewportSize({width,height});
        await page.evaluate(()=>{let e=document.querySelector('.h26-scene');while(e){e.scrollTop=0;e=e.parentElement;}window.scrollTo(0,0);});
        await page.waitForTimeout(200);
        await page.screenshot({path:path.join(out,`${phase}-top-${width}x${height}.png`)});
        report[phase+'Viewports'].push(await page.evaluate(()=>({width:innerWidth,height:innerHeight,scrollY,documentWidth:document.documentElement.scrollWidth,
          sceneWidth:document.querySelector('.h26-scene canvas')?.getBoundingClientRect().width})));
      }
      if(phase==='after') {
        await page.setViewportSize({width:1440,height:900});
        const j=createJiti(import.meta.url,{alias:{'@':process.cwd()}});
        const {createDefaultOperatorFormState,operatorFormToCreateBody}=await j.import('../../../components/rextora/strategySearch/formDefaults.ts');
        const form=Object.assign(createDefaultOperatorFormState(),{periodPreset:'custom',availableFromDate:'2026-11-28',availableToDate:'2026-12-04',searchName:'H27-C pause verification',depthProfile:'fast',candidateBudgetOverride:'200',maxExperimentsOverride:'200',maxRuntimeMinutesOverride:'1.25',stressEnabled:false,jitterEnabled:false});
        const created=await ctx.request.post(origin+'/api/rextora/strategy-search',{data:operatorFormToCreateBody(form),headers:{'Idempotency-Key':'h27c-pause-'+Date.now()}});
        if(!created.ok())throw Error('create');const id=(await created.json()).data.id;api=origin+'/api/rextora/strategy-search/'+encodeURIComponent(id);
        await page.goto(origin+'/strategy-search?jobId='+encodeURIComponent(id));
        await page.getByRole('button',{name:'즉시 시작',exact:true}).click();
        await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='일시정지'&&!b.disabled),null,{timeout:30000});
        await page.getByRole('button',{name:'일시정지',exact:true}).click();
        await page.getByRole('button',{name:'재개',exact:true}).waitFor();await page.screenshot({path:path.join(out,'after-paused.png')});
        await page.getByRole('button',{name:'재개',exact:true}).click();
        await page.locator('.h26-scene[data-active="true"]').waitFor();report.pauseResume=true;
      }
    } finally {
      if(api){const r=await ctx.request.get(api).catch(()=>null);if(r?.ok()&&['running','paused','queued','pause_requested'].includes((await r.json()).data.status))await ctx.request.post(api+'/cancel').catch(()=>{});}
      await ctx.request.post(origin+'/api/rextora/auth/logout',{headers:{Origin:origin}}).catch(()=>{});await ctx.close();
    }
  }
} catch(e){report.error=e instanceof Error?e.name:'unknown';process.exitCode=1;}
finally {await browser.close();await writeFile(path.join(out,'stable-metrics.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({before:report.before?.rows,after:report.after?.rows,pauseResume:report.pauseResume,error:report.error}));}
