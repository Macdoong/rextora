import { chromium, type BrowserContext } from "playwright";
import fs from "node:fs/promises";
import path from "node:path";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../../../components/rextora/strategySearch/formDefaults";
import { E2E_CEO_USERNAME, E2E_CEO_PASSWORD } from "../../../tests/e2e/e2eAuth";

// Only the isolated 3104 evidence server is used; never the owner's running preview.
const origin = "http://127.0.0.1:3104";
const out = path.resolve("design-review/strategy-search/verification-h04");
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
  await recording("guided-h04", 1440, 900, async (ctx) => {
    const page = ctx.pages()[0]!;
    await page.goto(origin + "/strategy-search");
    for (const step of ["market", "approach", "strategy", "validation", "review"]) {
      await page.locator('[data-step="' + step + '"]').click();
      await page.waitForTimeout(step === "approach" ? 4200 : 750);
    }
  });
  let jobId = "";
  await recording("research-h04", 1440, 900, async (ctx) => {
    const page = ctx.pages()[0]!;
    await page.goto(origin + "/strategy-search");
    const form = createDefaultOperatorFormState();
    const end = Date.now() - 14 * 86400000;
    Object.assign(form, { periodPreset: "custom", availableFromDate: new Date(end - 7 * 86400000).toISOString().slice(0, 10),
      availableToDate: new Date(end).toISOString().slice(0, 10), searchName: "H04 격리 연구 영상", depthProfile: "fast",
      candidateBudgetOverride: "1024", maxExperimentsOverride: "1024", maxRuntimeMinutesOverride: "1.25",
      stressEnabled: false, jitterEnabled: false });
    const created = await ctx.request.post(origin + "/api/rextora/strategy-search", {
      data: operatorFormToCreateBody(form), headers: { "Idempotency-Key": "h04-video-" + Date.now() },
    });
    if (!created.ok()) throw new Error("Isolated job creation failed: " + created.status());
    jobId = (await created.json()).data.id;
    const api = origin + "/api/rextora/strategy-search/" + encodeURIComponent(jobId);
    if (!(await ctx.request.post(api + "/start")).ok()) throw new Error("Isolated job start failed");
    await page.goto(origin + "/strategy-search?jobId=" + encodeURIComponent(jobId));
    await page.getByTestId("ss-v5-terminal").waitFor();
    for (let i = 0; i < 150; i++) {
      const response = await ctx.request.get(api);
      const job = response.ok() ? (await response.json()).data : null;
      if (job && ["completed", "failed", "cancelled", "interrupted"].includes(job.status)) {
        await page.waitForTimeout(1500); return;
      }
      await page.waitForTimeout(1000);
    }
  });
  await recording("mobile-h04", 390, 844, async (ctx) => {
    const page = ctx.pages()[0]!;
    await page.goto(origin + "/strategy-search");
    for (const step of ["market", "approach", "strategy", "validation", "review"]) {
      await page.locator('[data-step="' + step + '"]').click();
      await page.waitForTimeout(step === "approach" ? 4200 : 650);
    }
    if (jobId) { await page.goto(origin + "/strategy-search?jobId=" + encodeURIComponent(jobId)); await page.waitForTimeout(1500); }
  });
} finally { await auth.close(); await browser.close(); }
