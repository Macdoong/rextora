import { chromium } from "playwright";
import fs from "node:fs/promises";
import path from "node:path";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../../../components/rextora/strategySearch/formDefaults";
import { E2E_CEO_USERNAME, E2E_CEO_PASSWORD } from "../../../tests/e2e/e2eAuth";

// The temporary evidence server must use an isolated data root, never owner data.
const origin = "http://127.0.0.1:3104";
const phase = process.env.H05_CAPTURE_PHASE;
if (phase !== "h04" && phase !== "h05") throw new Error("Expected h04 or h05");
const out = path.resolve("design-review/strategy-search/verification-h05");
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const metrics: unknown[] = [];
try {
  const login = await context.request.post(origin + "/api/rextora/auth/login", {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD }, headers: { Origin: origin },
  });
  if (!login.ok()) throw new Error("Isolated login failed");
  const page = await context.newPage();
  const shot = async (name: string) => {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(500);
    metrics.push(await page.evaluate(`(() => {
      const box = (s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? {x:r.x,y:r.y,width:r.width,height:r.height} : null };
      const canvas = document.querySelector(".config-split canvas");
      const right = box(".config-right");
      return {name:${JSON.stringify(name)}, viewport:[innerWidth,innerHeight], scrollWidth:document.documentElement.scrollWidth,
        header:box(".ss-studio-bar"), rail:box(".step-rail"), left:box(".config-left"), right,
        chart:canvas ? {width:canvas.getBoundingClientRect().width,height:canvas.getBoundingClientRect().height} : null,
        core:box(".engine-core-wrap"), hero:box(".exec-hero-grid"),
        unusedBelowRight:right ? Math.max(0,innerHeight-right.y-right.height) : null,
        headingSize: getComputedStyle(document.querySelector("h1") || document.body).fontSize};
    })()`));
    await page.screenshot({ path: path.join(out, phase + "-" + name + ".png") });
  };
  for (const [width, height] of [[1440,900],[1920,1080],[1366,768],[768,1024],[390,844],[360,800]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(origin + "/strategy-search");
    await page.locator('[data-step="market"]').waitFor();
    for (const step of ["market","approach","strategy","validation","review"]) {
      await page.locator('[data-step="' + step + '"]').click();
      if (step === "market") await page.locator("[data-sym]").first().waitFor({ timeout: 30000 }).catch(() => {});
      if (step === "approach") await page.waitForTimeout(4100);
      await shot(step + "-" + width + "x" + height);
    }
  }
  if (process.env.H05_GUIDE_ONLY === "1") {
    console.log(JSON.stringify({ phase, guidedOnly: true }));
  } else {
  await page.setViewportSize({ width: 1440, height: 900 });
  const form = createDefaultOperatorFormState();
  const end = Date.now() - 14 * 86400000;
  Object.assign(form, { periodPreset:"custom", availableFromDate:new Date(end-7*86400000).toISOString().slice(0,10),
    availableToDate:new Date(end).toISOString().slice(0,10), searchName:"H05 격리 시각 검증 " + phase,
    depthProfile:"fast", candidateBudgetOverride:"1024", maxExperimentsOverride:"1024",
    maxRuntimeMinutesOverride:"1.25", stressEnabled:false, jitterEnabled:false });
  const created = await context.request.post(origin + "/api/rextora/strategy-search", {
    data: operatorFormToCreateBody(form), headers: { "Idempotency-Key": "h05-evidence-" + Date.now() },
  });
  if (!created.ok()) throw new Error("Isolated create failed: " + created.status());
  const id = (await created.json()).data.id as string;
  const api = origin + "/api/rextora/strategy-search/" + encodeURIComponent(id);
  if (!(await context.request.post(api + "/start")).ok()) throw new Error("Isolated start failed");
  await page.goto(origin + "/strategy-search?jobId=" + encodeURIComponent(id));
  await page.getByTestId("ss-v5-terminal").waitFor();
  await shot("preparation-1440x900");
  let first = false, complete = false;
  for (let i=0; i<150; i++) {
    const response = await context.request.get(api);
    const job = response.ok() ? (await response.json()).data : null;
    const trials = await context.request.get(api + "/trials");
    const count = trials.ok() ? (await trials.json()).data?.total : null;
    if (typeof count === "number" && count > 0 && !first) {
      first = true; await page.waitForTimeout(1400); await shot("active-1440x900");
      await page.setViewportSize({width:390,height:844}); await shot("active-390x844");
      await page.setViewportSize({width:1440,height:900});
    }
    if (job && ["completed","failed","cancelled","interrupted"].includes(job.status)) {
      complete = job.status === "completed";
      await page.reload(); await page.getByTestId("ss-v5-terminal").waitFor();
      await shot(job.status + "-1440x900");
      console.log(JSON.stringify({phase,status:job.status,count,first})); break;
    }
    await page.waitForTimeout(1000);
  }
  if (!first || !complete) console.log(JSON.stringify({phase,first,complete}));
  }
} finally {
  const suffix = process.env.H05_GUIDE_ONLY === "1" ? "-guided-metrics.json" : "-metrics.json";
  await fs.writeFile(path.join(out, phase + suffix), JSON.stringify(metrics, null, 2));
  await context.close(); await browser.close();
}
