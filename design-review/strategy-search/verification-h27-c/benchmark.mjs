import { chromium } from 'playwright';
import { createJiti } from 'jiti';
import { readFile, writeFile } from 'node:fs/promises';

const prior=JSON.parse(await readFile('design-review/strategy-search/verification-h27-b/verification.json','utf8'));
const credentials=JSON.parse(await readFile(prior.previewCredentialFile,'utf8'));
const j=createJiti(import.meta.url,{alias:{'@':process.cwd()}});
const {createDefaultOperatorFormState,operatorFormToCreateBody}=await j.import('../../../components/rextora/strategySearch/formDefaults.ts');
const browser=await chromium.launch(), results=[];
const repeat=process.argv.includes('--repeat');
try {
  for (let run=0;run<(repeat?1:2);run++) for (const port of (run===0?[3111,3113]:[3113,3111])) {
    const origin=`http://127.0.0.1:${port}`, ctx=await browser.newContext();let api;
    try {
      const login=await ctx.request.post(origin+'/api/rextora/auth/login',{data:{username:credentials.username,password:credentials.password},headers:{Origin:origin}});
      if(!login.ok())throw Error('login');
      const form=Object.assign(createDefaultOperatorFormState(),{periodPreset:'custom',availableFromDate:'2026-11-28',availableToDate:'2026-12-04',searchName:'H27-C isolated benchmark',depthProfile:'fast',candidateBudgetOverride:'24',maxExperimentsOverride:'24',maxRuntimeMinutesOverride:'1.25',stressEnabled:false,jitterEnabled:false});
      const created=await ctx.request.post(origin+'/api/rextora/strategy-search',{data:operatorFormToCreateBody(form),headers:{'Idempotency-Key':`h27c-bench-${port}-${run}-${Date.now()}`}});
      if(!created.ok())throw Error('create');
      api=origin+'/api/rextora/strategy-search/'+encodeURIComponent((await created.json()).data.id);
      const begin=Date.now(), start=await ctx.request.post(api+'/start');if(!start.ok())throw Error('start');
      let job;
      for(let n=0;n<180;n++) {
        const response=await ctx.request.get(api,{timeout:15000,maxRetries:2});if(!response.ok())throw Error('read');
        job=(await response.json()).data;
        if(['completed','failed','cancelled','interrupted'].includes(job.status))break;
        await new Promise(resolve=>setTimeout(resolve,500));
      }
      results.push({port,run:run+1,status:job?.status,count:job?.completedIterations,wallMs:Date.now()-begin});
    } catch(e) { results.push({port,run:run+1,status:'unavailable',error:e instanceof Error?e.name:'unknown'}); }
    finally {
      if(api){const r=await ctx.request.get(api).catch(()=>null);if(r?.ok()&&['running','paused','queued','pause_requested'].includes((await r.json()).data.status))await ctx.request.post(api+'/cancel').catch(()=>{});}
      await ctx.request.post(origin+'/api/rextora/auth/logout',{headers:{Origin:origin}}).catch(()=>{});await ctx.close();
    }
  }
} finally {
  await browser.close();await writeFile(`design-review/strategy-search/verification-h27-c/benchmark${repeat?'-repeat':''}.json`,JSON.stringify(results,null,2));
  console.log(JSON.stringify(results));
}
