const { chromium } = require("playwright");
const fs = require("node:fs");
const meta = require("../strategy-search/verification-h27-b/verification.json");
const credential = JSON.parse(fs.readFileSync(meta.previewCredentialFile, "utf8"));
const origin = "http://127.0.0.1:3113";
(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const checks = [];
  try {
    const auth = await context.request.post(origin + "/api/rextora/auth/login", {
      data: { username: credential.username, password: credential.password }, headers: { Origin: origin }
    });
    if (!auth.ok()) throw new Error("Preview login failed");
    const page = await context.newPage();
    const check = async (name, fn) => {
      try { await fn(); checks.push({ name, result: "PASS" }); }
      catch { checks.push({ name, result: "UNVERIFIED" }); }
    };
    const go = async tab => {
      await page.goto(origin + "/results?tab=" + tab);
      await page.getByTestId("results-section-nav").waitFor();
    };
    await go("summary");
    await check("summary refresh control visible", () => page.getByTestId("results-refresh-summary").waitFor());
    await check("candidate comparison navigation", async () => {
      await page.getByTestId("results-open-comparison").click({ timeout: 5000 });
      await page.getByTestId("explorer-toolbar").waitFor({ timeout: 5000 });
    });
    await go("explorer");
    await check("all candidates and filters", async () => {
      await page.getByTestId("explorer-show-all").click({ timeout: 5000 });
      await page.getByTestId("explorer-sort").selectOption("return", { timeout: 5000 });
      await page.getByTestId("explorer-search").fill("EMA", { timeout: 5000 });
      await page.getByTestId("explorer-reset-filters").click({ timeout: 5000 });
    });
    await check("candidate detail menu", async () => {
      await page.locator('[data-testid^="row-menu-"]').first().click({ timeout: 5000 });
      await page.getByRole("menuitem", { name: "상세 보기" }).click({ timeout: 5000 });
    });
    await go("library");
    await check("library search and category", async () => {
      await page.getByTestId("library-search").fill("EMA", { timeout: 5000 });
      await page.getByTestId("library-filter-all").click({ timeout: 5000 });
    });
    await go("history");
    await check("history search and archive view", async () => {
      await page.getByTestId("history-search").fill("BTC", { timeout: 5000 });
      await page.getByTestId("history-view-archived").click({ timeout: 5000 });
      await page.getByTestId("history-view-default").click({ timeout: 5000 });
    });
    fs.writeFileSync("design-review/results/evidence/existing-interaction-checks.json", JSON.stringify(checks, null, 2));
    console.log(checks);
  } finally { await context.close(); await browser.close(); }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
