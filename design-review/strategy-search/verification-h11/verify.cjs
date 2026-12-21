const { chromium }=require("playwright");
const fs=require("fs/promises");
const path=require("path");
const out=path.resolve("design-review/strategy-search/verification-h11");
(async()=>{
 const browser=await chromium.launch(), errors=[], results=[];
 const base="http://127.0.0.1:4181/REXTORA_H11_RESEARCH.html";
 for(const [w,h] of [[1920,1080],[1440,900],[1366,768],[768,1024],[390,844],[360,800]]){
  const page=await browser.newPage({viewport:{width:w,height:h}});
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto(base);await page.selectOption("#scene","53");await page.waitForTimeout(700);
  await page.screenshot({path:path.join(out,`h11-final-${w}x${h}.png`)});
  results.push(await page.evaluate(()=>({width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,title:document.querySelector("#title").textContent,logo:document.querySelector("aside img")?.naturalWidth})));
  await page.close();
 }
 async function record(name,action,viewport={width:1440,height:900}){
  const context=await browser.newContext({viewport,recordVideo:{dir:out,size:viewport}});
  const page=await context.newPage();const video=page.video();page.on("pageerror",e=>errors.push(e.message));
  await page.goto(base);await action(page);
  await context.close();await fs.rename(await video.path(),path.join(out,name+".webm"));
 }
 await record("zero-evaluation",async p=>{await p.waitForTimeout(40500);results.push({zeroAt39:await p.evaluate(()=>({time:document.querySelector("#seek").value,count:document.querySelector("#evaluated").textContent}))})});
 await record("continuous",async p=>{await p.selectOption("#speed","4");await p.waitForTimeout(22500)});
 await record("preliminary",async p=>{await p.selectOption("#scene","53");await p.waitForTimeout(3500)});
 await record("final-validation",async p=>{await p.selectOption("#scene","70");await p.waitForTimeout(3500)});
 await record("mobile",async p=>{await p.selectOption("#scene","53");await p.waitForTimeout(3000)},{width:390,height:844});
 const page=await browser.newPage();await page.goto(base);await page.selectOption("#scene","70");
 results.push({finalTitle:await page.locator("#title").textContent(),final:await page.locator("#final").textContent()});
 await page.selectOption("#scene","82");results.push({noRecommendation:await page.locator("#title").textContent()});
 await page.selectOption("#scene","86");await page.waitForTimeout(100);results.push({failure:await page.locator("#title").textContent()});
 await page.getByRole("button",{name:"Ⅱ 일시정지"}).click();results.push({paused:await page.locator("#status").textContent()});
 await page.getByRole("button",{name:"다시 보기"}).click();results.push({replay:await page.locator("#evaluated").textContent()});
 await page.emulateMedia({reducedMotion:"reduce"});results.push({reducedMotion:await page.locator(".flow i").first().evaluate(el=>getComputedStyle(el).animationName)});
 await page.close();await browser.close();await fs.writeFile(path.join(out,"verification.json"),JSON.stringify({results,errors},null,2));console.log(JSON.stringify({results,errors}));
})().catch(e=>{console.error(e);process.exitCode=1});
