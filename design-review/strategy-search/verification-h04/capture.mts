import { chromium } from "playwright";
import path from "node:path";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../../../components/rextora/strategySearch/formDefaults";
import { E2E_CEO_USERNAME, E2E_CEO_PASSWORD } from "../../../tests/e2e/e2eAuth";

// Only the separately started, isolated evidence server may receive test jobs.
const origin = "http://127.0.0.1:3104";
const phase = process.env.H04_CAPTURE_PHASE;
if (phase !== "before" && phase !== "after") throw new Error("Expected before or after");
const out = path.resolve("design-review/strategy-search/verification-h04");
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 },
  ...(phase === "after" ? { recordVideo: { dir: out, size: { width: 960, height: 600 } } } : {}) });
try {
  const login = await context.request.post(origin + "/api/rextora/auth/login", {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD }, headers: { Origin: origin },
  });
  if (!login.ok()) throw new Error("Isolated login failed");
  const page = await context.newPage();
  await page.goto(origin + "/strategy-search");
  await page.locator('[data-step="market"]').waitFor();
  await page.waitForTimeout(700);
  const sizes = await page.evaluate(`({
    studio: document.querySelector(".ss-studio-bar")?.getBoundingClientRect().height ?? 0,
    header: document.querySelector(".ss-header")?.getBoundingClientRect().height ?? 0,
    context: document.querySelector(".ss-ai-context")?.getBoundingClientRect().height ?? 0,
    viewport: innerHeight
  })`);
  console.log(JSON.stringify({ phase, sizes }));
  const steps = ["market", "approach", "strategy", "validation", "review"];
  for (const [i, step] of steps.entries()) {
    await page.locator('[data-step="' + step + '"]').click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(step === "approach" ? 4100 : 600);
    await page.screenshot({ path: path.join(out, phase + "-stage-" + (i + 1) + "-1440x900.png") });
  }
  for (const width of [390, 360, 768, 1366, 1920]) {
    const height = ({390:844, 360:800, 768:1024, 1366:768, 1920:1080} as Record<number,number>)[width]!;
    await page.setViewportSize({ width, height });
    await page.locator('[data-step="market"]').click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(out, phase + "-market-" + width + "x" + height + ".png") });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const form = createDefaultOperatorFormState();
  const to = new Date(Date.now() - 14 * 86400000);
  form.periodPreset = "custom";
  form.availableFromDate = new Date(to.getTime() - 7 * 86400000).toISOString().slice(0, 10);
  form.availableToDate = to.toISOString().slice(0, 10);
  form.searchName = "H04 격리 시각 검증 · " + phase;
  form.depthProfile = "fast"; form.qualificationProfile = "balanced";
  form.candidateBudgetOverride = "1024"; form.maxExperimentsOverride = "1024";
  form.maxRuntimeMinutesOverride = "1.25"; form.stressEnabled = false; form.jitterEnabled = false;
  const created = await context.request.post(origin + "/api/rextora/strategy-search", {
    data: operatorFormToCreateBody(form), headers: { "Idempotency-Key": "h04-evidence-" + phase + "-" + Date.now() },
  });
  if (!created.ok()) throw new Error("Isolated job creation failed: " + created.status());
  const id = (await created.json()).data.id as string;
  const api = origin + "/api/rextora/strategy-search/" + encodeURIComponent(id);
  const started = await context.request.post(api + "/start");
  if (!started.ok()) throw new Error("Isolated job start failed: " + started.status());
  await page.goto(origin + "/strategy-search?jobId=" + encodeURIComponent(id));
  await page.getByTestId("ss-v5-terminal").waitFor({ timeout: 20000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(out, phase + "-research-initial-1440x900.png") });
  let first = false, later = false, done = false;
  for (let n = 0; n < 150; n++) {
    const response = await context.request.get(api);
    const job = response.ok() ? (await response.json()).data : null;
    const trials = await context.request.get(api + "/trials");
    const count = trials.ok() ? (await trials.json()).data?.total : null;
    if (typeof count === "number" && count > 0 && !first) {
      first = true;
      await page.waitForTimeout(1500);
      await page.screenshot({ path: path.join(out, phase + "-research-first-1440x900.png") });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: path.join(out, phase + "-research-mobile-390x844.png") });
      await page.setViewportSize({ width: 1440, height: 900 });
    }
    if (typeof count === "number" && count > 50 && !later) {
      later = true; await page.screenshot({ path: path.join(out, phase + "-research-later-1440x900.png") });
    }
    if (job && ["completed", "failed", "cancelled", "paused", "interrupted"].includes(job.status)) {
      done = true; await page.reload(); await page.getByTestId("ss-v5-terminal").waitFor();
      await page.screenshot({ path: path.join(out, phase + "-research-" + job.status + "-1440x900.png") });
      console.log(JSON.stringify({ phase, status: job.status, count, first, later }));
      break;
    }
    await page.waitForTimeout(1000);
  }
  if (!done) console.log(JSON.stringify({ phase, status: "still running", first, later }));
} finally {
  await context.close();
  await browser.close();
}
