import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { loginAsE2eCeo } from "./e2eAuth";

const output = path.resolve(process.env.REXTORA_VISUAL_EVIDENCE_ROOT ?? "test-results/v5-integration-02");

const principalRoutes = [
  ["landing", "/"],
  ["dashboard", "/dashboard"],
  ["onboarding", "/dashboard?firstRun=1"],
  ["ai-desk", "/ai-desk"],
  ["strategy-search", "/strategy-search"],
  ["results", "/results"],
  ["library", "/results?tab=library"],
  ["backtest", "/backtest"],
  ["strategy-builder", "/strategies?expert=1"],
  ["strategy-library", "/strategies"],
  ["strategy-detail-empty", "/strategies/v2-e2e-no-such-strategy"],
  ["strategy-discovery", "/strategies/discovery"],
  ["strategy-ranking", "/strategies/ranking"],
  ["search-advanced", "/strategy-search/advanced"],
  ["search-compare", "/strategy-search/compare"],
  ["search-report", "/strategy-search/report"],
  ["paper", "/paper-trading"],
  ["arena", "/scalp-arena"],
  ["live", "/live-trading"],
  ["settings", "/settings"],
  ["risk", "/risk"],
  ["admin", "/admin"],
  ["login", "/login"],
  ["alerts", "/alerts"],
  ["alert-history", "/alerts/history"],
  ["alert-rules", "/alerts/rules"],
  ["ai-reports", "/ai-reports"],
  ["learning-log", "/learning-log"],
  ["cost-analysis", "/cost-analysis"],
  ["system-status", "/system-status"],
  ["api-status", "/system/api-status"],
  ["market-watch", "/market-watch"],
  ["trades", "/trades"],
  ["strategy-performance", "/strategy-performance"],
  ["ai-candidates", "/ai-candidates"],
  ["backtests-legacy", "/backtests"],
  ["trading-legacy", "/trading"],
  ["trading-bot-legacy", "/trading/bot"],
  ["trading-orders-legacy", "/trading/orders"],
] as const;

const responsiveRoutes = new Set([
  "landing",
  "dashboard",
  "onboarding",
  "ai-desk",
  "strategy-search",
  "results",
  "backtest",
  "strategy-builder",
  "paper",
  "arena",
  "live",
  "settings",
]);

const canonicalRouteRedirects: Record<string, string> = {
  "/alerts/history": "/alerts",
  "/alerts/rules": "/alerts",
  "/ai-reports": "/results",
  "/backtests": "/dashboard",
  "/market-watch": "/strategy-search",

  "/strategies": "/strategy-search",
  "/strategies/discovery": "/strategy-search",
  "/strategies/ranking": "/ai-candidates",
  "/strategy-performance": "/results",
  "/strategy-search/advanced": "/strategy-search",
  "/system-status": "/settings",
  "/system/api-status": "/settings",
  "/trades": "/paper-trading",
  "/trading": "/paper-trading",
  "/trading/bot": "/paper-trading",
  "/trading/orders": "/paper-trading",
};

test("public lab, authenticated market selection and guidance", async ({page}) => {
  await page.goto("/");
  await expect(page.locator(".wave canvas")).toBeVisible();
  for (const label of ["설계","검증","리허설","아이디어"]) {
    const tab = page.locator("#tour").getByRole("button",{name:label, exact:true});
    await tab.click();
    await expect(tab).toHaveAttribute("aria-pressed","true");
  }
  await page.getByRole("link",{name:/워크스페이스 열기/}).click();
  await expect(page).toHaveURL(/\/login/);
  await loginAsE2eCeo(page);
  await page.goto("/dashboard?firstRun=1");
  const guide = page.getByTestId("first-run-onboarding");
  await expect(guide).toContainText("AI와 첫 연구");
  await guide.getByLabel("다음 안내").click();
  await expect(guide).toContainText("어느 정도");
  await page.goto("/dashboard");
  await page.locator(".studio-quote").filter({hasText:"ETH"}).click();
  await expect(page.getByLabel("종목",{exact:true}).first()).toHaveValue("ETH");
  await page.getByLabel("봉 간격",{exact:true}).first().selectOption("1h");
  await page.locator(".studio-actions").getByText("거래량",{exact:true}).click();
  await expect(page.locator(".studio-actions").getByText("거래량",{exact:true})).toHaveAttribute("aria-pressed","false");
});

test("V5 Arena isolated mixed market and existing HUD", async ({page,baseURL})=>{
  expect(baseURL).toBe("http://127.0.0.1:3100");
  fs.mkdirSync(output, { recursive:true });
  await loginAsE2eCeo(page);
  await page.setViewportSize({width:390,height:844});
  await page.goto(`/scalp-arena?market=virtual&isolation=v5-${Date.now()}&lab=1`);
  await page.getByLabel("매매 방식",{exact:true}).selectOption("free_manual");
  await page.getByLabel("시장 시나리오",{exact:true}).selectOption("mixed");
  await page.getByRole("button",{name:"격리 내부 시험만 허용"}).click();
  await expect(page.getByTestId("arena-v2-ready")).toBeVisible();
  await page.locator(".v2-watch-item").filter({hasText:/^SOL/}).click();
  await page.getByTestId("arena-chart-interval").selectOption("60000");
  await page.addStyleTag({path:"components/rextora/scalpArenaV2/arena-terminal.css"});
  for(const [width,height] of [[390,844],[768,1024],[1440,900],[1920,1080]]){
    await page.setViewportSize({width,height});
    await expect(page.locator(".v2-watch-item.is-selected")).toContainText("SOL");
    await expect(page.getByTestId("arena-v2-hud")).toBeVisible();
    await expect(page.getByTestId("arena-v2-chart-panel")).toBeInViewport();
    await page.waitForTimeout(400);
    const geometry = await page.evaluate(()=>Object.fromEntries([".arena-v2-header",".arena-v2-account",".arena-v2-watchlist",".arena-v2-workspace",".v2-chart-panel",".v2-instrument-panel",".v2-instrument-wrap",".v2-mobile-position-summary",".v2-actions-wrap","[data-action=close]",".arena-v2-mobile-nav"].map(selector=>{
      const el=document.querySelector(selector);
      return [selector,el?.getBoundingClientRect().toJSON()];
    })));
    fs.writeFileSync(path.join(output,`arena-layout-${width}.json`),JSON.stringify(geometry));
    await page.screenshot({path:path.join(output,`arena-mixed-${width}x${height}.png`)});
    expect.soft(geometry["[data-action=close]"].bottom).toBeLessThanOrEqual(height);
    if(geometry[".arena-v2-mobile-nav"]?.height) expect.soft(geometry["[data-action=close]"].bottom).toBeLessThanOrEqual(geometry[".arena-v2-mobile-nav"].top);
    await expect.poll(()=>page.evaluate(()=>{
      const wordmark=document.querySelector(".arena-v2-brand-copy strong");
      const actions=document.querySelector(".arena-v2-header-actions");
      if(!wordmark || !actions) return false;
      const range=document.createRange();
      range.selectNodeContents(wordmark);
      return range.getBoundingClientRect().right <= actions.getBoundingClientRect().left;
    })).toBe(true);
  }
});

test("terminal typography and restored workspace links", async ({page})=>{
  await loginAsE2eCeo(page);
  await page.goto("/settings");
  await page.locator('main a[href="/dashboard?firstRun=1"]').first().click();
  await expect(page.getByTestId("first-run-onboarding")).toBeVisible();
  await page.goto("/backtest");
  for (const [width,height] of [[390,844],[768,1024],[1440,900],[1920,1080]]) {
    await page.setViewportSize({width,height});
    await expect(page.locator(".v3-bt-pagehead h1")).toHaveCSS("font-size","32px");
    await page.evaluate(()=>document.fonts.ready);
    await page.screenshot({path:path.join(output,`final-backtest-${width}x${height}.png`)});
  }
});

test("mobile AI Desk keeps the composer visible and account switch protects warmed workspaces", async ({ page, baseURL }) => {
  expect(baseURL).toBe("http://127.0.0.1:3100");
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  expect(dataRoot).toBeTruthy();
  expect(path.resolve(dataRoot!)).not.toBe(path.resolve("data/rextora"));
  await loginAsE2eCeo(page);
  await page.setViewportSize({ width:390, height:844 });
  await page.goto("/ai-desk");
  await expect(page.getByTestId("agent-input-textarea")).toBeEnabled();
  await expect(page.getByTestId("agent-input-textarea")).toBeInViewport({ ratio:1 });
  await expect(page.locator(".rextora-agent-empty-title")).toBeInViewport({ ratio:1 });
  await fs.promises.mkdir(output, { recursive:true });
  await page.screenshot({ path:path.join(output,"ai-desk-composer-390x844.png") });

  await page.setViewportSize({ width:1440, height:900 });
  await page.goto("/settings");
  const settings = await page.request.get("/api/rextora/settings/bootstrap");
  expect(settings.status()).toBe(200);
  const identity = page.getByTestId("auth-display-name").filter({visible:true}).first();
  const previousOwner = await identity.innerText();
  const username = `switch_${Date.now()}`;
  const password = `E2e-only-${crypto.randomUUID()}`;
  const created = await page.request.post("/api/rextora/admin/users", {
    data:{ username, password, displayName:"격리·두 번째 계정", role:"viewer" },
    headers:{ Origin:baseURL! },
  });
  expect(created.ok()).toBeTruthy();
  await page.getByTestId("auth-logout").filter({visible:true}).first().click();
  await expect(page).toHaveURL(/\/login/);
  await page.goBack();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByTestId("settings-page")).toHaveCount(0);
  expect((await page.request.get("/api/rextora/settings/bootstrap")).status()).toBe(401);
  expect((await page.request.post("/api/rextora/auth/login", {
    data:{ username, password }, headers:{ Origin:baseURL! },
  })).ok()).toBeTruthy();
  await page.goto("/dashboard");
  await expect(identity).toHaveText("격리·두 번째 계정");
  await expect(page.getByTestId("auth-display-name").filter({hasText:previousOwner})).toHaveCount(0);
});

test("capture authenticated principal routes against the current production application", async ({ page }) => {
  test.setTimeout(240_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toBe(path.resolve(process.cwd(), "data/rextora"));

  fs.mkdirSync(output, { recursive: true });
  await page.route("**/*binance.com/**", (route) => route.abort());
  await page.route("**/*openai.com/**", (route) => route.abort());
  await page.route("**/*generativelanguage.googleapis.com/**", (route) => route.abort());
  const records: Array<Record<string, unknown>> = [];
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  const capture = async (name: string, route: string, width: number, height: number) => {
    await page.setViewportSize({ width, height });
    const response = await page.goto(route, { waitUntil: "load" });
    expect(response?.ok(), `${route} returned ${response?.status() ?? "no response"}`).toBe(true);
    await expect(page.locator("body")).toBeVisible();
    await expect(page.getByTestId("rextora-route-loading-branding")).toBeHidden({ timeout: 15_000 });
    const requestedUrl = new URL(route, page.url());
    const hasExpertBuilderMode =
      requestedUrl.pathname === "/strategies" &&
      requestedUrl.searchParams.get("expert") === "1";
    const expectedUrl = new URL(
      `${hasExpertBuilderMode ? requestedUrl.pathname : canonicalRouteRedirects[requestedUrl.pathname] ?? requestedUrl.pathname}${requestedUrl.search}`,
      page.url(),
    );
    await expect(page).toHaveURL((actual) =>
      actual.pathname === expectedUrl.pathname && actual.search === expectedUrl.search,
    );
    if (name === "arena") {
      await expect(page.getByTestId("arena-v2-header")).toBeVisible();
    } else if (name === "login") {
      await expect(page.locator('input[type=password]')).toBeVisible();
    } else if (name !== "landing") {
      await expect(page.getByTestId("shell-context-bar")).toBeVisible();
    }
    if (name === "onboarding") {
      const onboarding = page.getByTestId("first-run-onboarding");
      await expect(onboarding).toBeVisible();
      await onboarding.scrollIntoViewIfNeeded();
    }
    await page.evaluate(async () => {await document.fonts.ready;});
    if (name === "dashboard") {
      await expect(page.locator(".studio-quote")).toHaveCount(5);
      await expect(page.locator(".studio-grid")).not.toContainText("시장 데이터를 불러오는 중", {timeout:20000});
    }
    if (name==="strategy-search") await expect(page.getByTestId("ss-list-loading")).toHaveCount(0);
    if (name==="ai-desk") await expect(page.getByTestId("dashboard-agent-workspace")).toBeVisible();
    if (name==="strategy-builder") await expect(page.getByTestId("strategy-builder")).toBeVisible();
    if (name==="results") await expect(page.getByTestId("current-research-parent-loading")).toHaveCount(0);
    await page.waitForTimeout(650);
    const layout = await page.evaluate(() => ({
      viewport: { width: window.innerWidth, height: window.innerHeight },
      scrollY: window.scrollY,
      document: {
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
      },
      heading: document.querySelector("h1")?.textContent?.trim() ?? null,
      state: document.body.innerText.split("\n").filter(v=>v.trim()).slice(-10).join(" ").slice(0,220),
      rendered: Array.from(document.querySelectorAll("main [data-testid]")).filter(n=>n.getClientRects().length).slice(0,10).map(n=>n.getAttribute("data-testid")),
      typography: Object.fromEntries(["h1",".v3-card__title",".v3-shell-nav-label","td","label","small"].map(selector=>{
        const node = Array.from(document.querySelectorAll(selector)).find(el=>el.getClientRects().length);
        return [selector,node ? getComputedStyle(node).fontSize : null];
      })),
      darkBackground: getComputedStyle(document.body).backgroundColor,
      fonts:Array.from(document.fonts).filter(f=>f.status==="loaded").map(f=>f.family),
      titleSize: document.querySelector("h1") ? getComputedStyle(document.querySelector("h1")!).fontSize : null,
    }));
    const alias = requestedUrl.pathname !== new URL(page.url()).pathname;
    const filename = `${name}-${width}x${height}.png`;
    if(!alias) await page.screenshot({
      path: path.join(output, filename),
      fullPage: false,
      animations: "disabled",
    });
    records.push({
      filename:alias?null:filename, alias, rendered:layout.rendered, state:layout.state,
      route,
      resolvedRoute: new URL(page.url()).pathname + new URL(page.url()).search + new URL(page.url()).hash,
      cssViewport: layout.viewport,
      scrollY: layout.scrollY,
      screenshotPixels: { width, height },
      deviceScaleFactor: 1,
      presentation: name,
      isolatedFixture: true,
      marketOrAccountSource: "isolated E2E data root; browser egress for Binance/AI provider hosts blocked; server-side read-only market routes may render; no order or paid AI action invoked",
      pageHeading: layout.heading,
      document: layout.document,
      fonts:layout.fonts,
      titleSize:layout.titleSize,
      typography:layout.typography,
      bodyBackground: layout.darkBackground,
      responseStatus: response?.status() ?? null,
    });
  };

  await capture("login","/login",1440,900);
  await capture("login","/login",390,844);
  await loginAsE2eCeo(page);
  for (const [name, route] of principalRoutes) {
    if(name==="login") continue;
    await capture(name, route, 1440, 900);
    if (responsiveRoutes.has(name)) {
      await capture(name, route, 390, 844);
      await capture(name, route, 768, 1024);
      await capture(name, route, 1920, 1080);
    }
  }


  fs.writeFileSync(
    path.join(output, "metadata.json"),
    JSON.stringify({
      source: "Playwright authenticated isolated CEO fixture; browser egress to Binance/AI hosts blocked; server-side read-only market routes may render; not owner-account data, exchange execution, or physical-device evidence",
      screenshots: records, pageErrors,
    }, null, 2),
    "utf8",
  );
  expect(pageErrors).toEqual([]);
});
