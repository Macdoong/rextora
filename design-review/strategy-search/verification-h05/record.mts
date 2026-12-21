import { chromium, type BrowserContext } from "playwright";
import fs from "node:fs/promises";
import path from "node:path";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../../../components/rextora/strategySearch/formDefaults";
import { E2E_CEO_USERNAME, E2E_CEO_PASSWORD } from "../../../tests/e2e/e2eAuth";

// Only the isolated H05 evidence server may receive these requests.
const origin = "http://127.0.0.1:3104";
const out = path.resolve("design-review/strategy-search/verification-h05");
const browser = await chromium.launch();
const auth = await browser.newContext();
try {
  const login = await auth.request.post(origin + "/api/rextora/auth/login", {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD }, headers: { Origin: origin },
  });
  if (!login.ok()) throw new Error("Isolated login failed");
  const state = await auth.storageState();
  async function recording(name: string, width: number, height: number, run: (ctx: BrowserContext) => Promise<void>) {
    const context = await browser.newContext({ storageState: state, viewport: { width, height },
      recordVideo: { dir: out, size: { width, height } } });
    const page = await context.newPage();
    const video = page.video();
    try { await run(context); } finally {
      await context.close();
      if (video) await fs.rename(await video.path(), path.join(out, name + ".webm"));
    }
  }
  async function guided(ctx: BrowserContext) {
    const page = ctx.pages()[0]!;
    await page.goto(origin + "/strategy-search");
    for (const step of ["market", "approach", "strategy", "validation", "review"]) {
      await page.locator('[data-step="' + step + '"]').click();
      await page.waitForTimeout(step === "approach" ? 4200 : 750);
    }
  }
  await recording("guided-h05", 1440, 900, guided);
  let jobId = "";
  await recording("research-h05", 1440, 900, async (ctx) => {
    const page = ctx.pages()[0]!;
    await page.goto(origin + "/strategy-search");
    const form = createDefaultOperatorFormState();
    const end = Date.now() - 14 * 86400000;
    Object.assign(form, { periodPreset: "custom", availableFromDate: new Date(end - 7 * 86400000).toISOString().slice(0, 10),
      availableToDate: new Date(end).toISOString().slice(0, 10), searchName: "H05 격리 연구 영상", depthProfile: "fast",
      candidateBudgetOverride: "4096", maxExperimentsOverride: "4096", maxRuntimeMinutesOverride: "1.25",
      stressEnabled: false, jitterEnabled: false });
    const created = await ctx.request.post(origin + "/api/rextora/strategy-search", {
      data: operatorFormToCreateBody(form), headers: { "Idempotency-Key": "h05-video-" + Date.now() },
    });
    if (!created.ok()) throw new Error("Isolated create failed: " + created.status());
    jobId = (await created.json()).data.id;
    const api = origin + "/api/rextora/strategy-search/" + encodeURIComponent(jobId);
    if (!(await ctx.request.post(api + "/start")).ok()) throw new Error("Isolated start failed");
    try {
      await page.goto(origin + "/strategy-search?jobId=" + encodeURIComponent(jobId));
      await page.getByTestId("ss-v5-terminal").waitFor();
      await page.screenshot({ path: path.join(out, "h05-preparation-1440x900.png") });
      let firstCaptured = false;
      for (let i = 0; i < 150; i++) {
        const response = await ctx.request.get(api);
        const job = response.ok() ? (await response.json()).data : null;
        if (!firstCaptured && job?.completedIterations > 0 && job.status === "running") {
          // The terminal polls independently: wait for its displayed count, not just the API.
          const visibleEvaluation = await page.waitForFunction(() => {
            const cell = [...document.querySelectorAll(".kpi-cell")].find(el => el.textContent?.includes("평가 완료"));
            return Number(cell?.querySelector(".kpi-val")?.textContent?.replaceAll(",", "")) > 0;
          }, undefined, { timeout: 8000 }).then(() => true).catch(() => false);
          if (!visibleEvaluation) continue;
          firstCaptured = true;
          await page.screenshot({ path: path.join(out, "h05-active-1440x900.png") });
          await page.setViewportSize({ width: 390, height: 844 });
          await page.screenshot({ path: path.join(out, "h05-active-390x844.png") });
          await page.setViewportSize({ width: 1440, height: 900 });
        }
        if (job && ["completed", "failed", "cancelled", "interrupted"].includes(job.status)) {
          console.log(JSON.stringify({ recording: "research", status: job.status, iterations: job.completedIterations }));
          await page.waitForTimeout(1800);
          await page.screenshot({ path: path.join(out, "h05-" + job.status + "-1440x900.png") });
          return;
        }
        await page.waitForTimeout(1000);
      }
      console.log(JSON.stringify({ recording: "research", status: "bounded timeout" }));
    } finally {
      const response = await ctx.request.get(api);
      const job = response.ok() ? (await response.json()).data : null;
      if (job && ["running", "paused", "pause_requested", "preparing", "queued"].includes(job.status)) {
        await ctx.request.post(api + "/cancel");
      }
    }
  });
  await recording("mobile-h05", 390, 844, async (ctx) => {
    await guided(ctx);
    if (jobId) {
      const page = ctx.pages()[0]!;
      await page.goto(origin + "/strategy-search?jobId=" + encodeURIComponent(jobId));
      await page.waitForTimeout(1500);
    }
  });
} finally {
  await auth.close();
  await browser.close();
}
