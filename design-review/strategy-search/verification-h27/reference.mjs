import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";

const out=path.resolve("design-review/strategy-search/verification-h27/reference");
await mkdir(out,{recursive:true});
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.goto(pathToFileURL("/Users/macdoong/Downloads/REXTORA_H26_RESEARCH.html").href);
  await page.locator("#pause").click();
  for(const t of [0,43,65,72,79]) {
    await page.locator(`[data-seek="${t}"]`).click();
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({path:path.join(out,`h26-${t}.png`)});
  }
} finally { await browser.close(); }
