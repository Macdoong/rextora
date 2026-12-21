const { chromium } = require("playwright");
const fs = require("node:fs");
const meta = require("../strategy-search/verification-h27-b/verification.json");
const credential = JSON.parse(fs.readFileSync(meta.previewCredentialFile, "utf8"));
const origin = "http://127.0.0.1:3113";
(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      const context = await browser.newContext({ viewport: { width, height } });
      const login = await context.request.post(origin + "/api/rextora/auth/login", {
        data: { username: credential.username, password: credential.password },
        headers: { Origin: origin }
      });
      if (!login.ok()) throw new Error("Preview authentication failed: " + login.status());
      const page = await context.newPage();
      const response = await page.goto(origin + "/results", { waitUntil: "domcontentloaded" });
      await page.getByTestId("results-section-nav").waitFor();
      await page.waitForTimeout(1200);
      await page.screenshot({ path: `design-review/results/evidence/existing-${width}.png`, fullPage: false });
      const inventory = [];
      for (const tab of ["summary", "explorer", "library", "history", "advanced"]) {
        await page.goto(origin + "/results?tab=" + tab, { waitUntil: "domcontentloaded" });
        await page.getByTestId("results-section-nav").waitFor();
        await page.waitForTimeout(800);
        if (width === 1440) await page.screenshot({ path: `design-review/results/evidence/existing-${tab}.png` });
        const controls = await page.locator(".v3-results").evaluate(root =>
          [...root.querySelectorAll("button, a[href], select, input, summary")].filter(el => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
          }).map(el => ({
            tag: el.tagName.toLowerCase(),
            label: (el.getAttribute("aria-label") || el.innerText || el.getAttribute("placeholder") || el.getAttribute("title") || "").trim().replace(/\s+/g, " ").slice(0, 100),
            testId: el.getAttribute("data-testid"),
            href: el.getAttribute("href")?.split("?")[0] || null
          }))
        );
        inventory.push({ tab, controls });
      }
      fs.writeFileSync(`design-review/results/evidence/existing-${width}.json`, JSON.stringify({ status: response.status(), viewport: { width, height }, inventory }, null, 2));
      await context.close();
    }
  } finally { await browser.close(); }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
