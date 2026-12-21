import { chromium } from 'playwright';
import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';

const out=path.resolve('design-review/strategy-search/verification-h27-c');
const prior=JSON.parse(await readFile('design-review/strategy-search/verification-h27-b/verification.json','utf8'));
const credentials=JSON.parse(await readFile(prior.previewCredentialFile,'utf8'));
const origin='http://127.0.0.1:3113',browser=await chromium.launch(),ctx=await browser.newContext({viewport:{width:1440,height:900}}),page=await ctx.newPage();
const checks=[];
try {
  // Keep the earlier, unformatted snapshot as the before evidence.
  await rename(path.join(out,'after-candidate-detail.png'),path.join(out,'before-candidate-detail.png')).catch(()=>{});
  const login=await ctx.request.post(origin+'/api/rextora/auth/login',{data:{username:credentials.username,password:credentials.password},headers:{Origin:origin}});
  if(!login.ok())throw Error('login');
  const url=new URL(credentials.url);await page.goto(origin+url.pathname+url.search);
  await page.locator('.h26-results-scroll tbody tr').first().waitFor({timeout:45000});
  await page.locator('.h26-candidate-link').first().click();await page.getByText('후보 근거 상세',{exact:false}).first().waitFor();
  await page.screenshot({path:path.join(out,'after-candidate-detail.png')});checks.push('candidate');await page.keyboard.press('Escape');
  await page.getByRole('button',{name:/탐색 이력/}).click();await page.getByRole('heading',{name:'탐색 이력',exact:true}).waitFor();
  await page.screenshot({path:path.join(out,'after-history.png')});checks.push('history');await page.getByTestId('ss-v5-history-drawer').getByRole('button',{name:'닫기',exact:true}).click();
  await page.getByText('연구 도구',{exact:true}).click();await page.getByRole('button',{name:'비교',exact:true}).click();
  await page.getByRole('heading',{name:'탐색 결과 비교'}).waitFor();await page.screenshot({path:path.join(out,'after-compare.png')});checks.push('compare');await page.keyboard.press('Escape');
  await page.setViewportSize({width:360,height:800});await page.getByText('연구 도구',{exact:true}).click();await page.getByRole('button',{name:'프리셋',exact:true}).click();
  await page.getByRole('heading',{name:'탐색 설정 프리셋 관리'}).waitFor();await page.screenshot({path:path.join(out,'after-mobile-preset.png')});checks.push('mobile-preset');await page.keyboard.press('Escape');
} catch(e){checks.push('error:'+(e instanceof Error?e.name:'unknown'));process.exitCode=1;}
finally {await ctx.request.post(origin+'/api/rextora/auth/logout',{headers:{Origin:origin}}).catch(()=>{});await ctx.close();await browser.close();await writeFile(path.join(out,'overlay-checks.json'),JSON.stringify(checks,null,2));console.log(JSON.stringify(checks));}
