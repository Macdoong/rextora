import fs from "node:fs";
import path from "node:path";
import { chromium, expect, test, type Page } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";
import { accountNet } from "../../src/lib/rextora/scalpArena/journal";
import type { ClosedTrade } from "../../src/lib/rextora/scalpArena/types";

const picked = process.env.REXTORA_STEP27_EVIDENCE;
const phase = process.env.REXTORA_STEP27_PHASE ?? "after";
const dirs = picked ? path.join(picked, phase) : undefined;
const sizes = [[360,568],[390,616],[390,844],[412,651],[480,758],[600,720],[720,900],[768,1024],[740,400],[1024,768],[1366,768],[1920,1080]];

async function setup(page: Page) {
  if (dirs) fs.mkdirSync(dirs, { recursive: true });
  await loginAsE2eCeo(page);
  const id = `s27-${crypto.randomUUID().slice(0, 12)}`;
  await page.goto(`/scalp-arena?isolation=${id}&lab=1`);
  await page.getByRole("button", { name: "가상 세션 시작" }).click();
  await expect(page.locator(".arena-plot canvas").first()).toBeVisible();
  const read = async () => (await (await page.request.get(`/api/rextora/scalp-arena?mode=virtual&isolation=${id}`)).json()).data.view;
  const post = async (input: Record<string, unknown>) => (await (await page.request.post("/api/rextora/scalp-arena", { data: { mode: "virtual", isolation: id, actionId: `qa-${crypto.randomUUID()}`, ...input } })).json()).data;
  return { read, post };
}

async function screenshot(page: Page, name: string) {
  if (dirs) await page.screenshot({ path: path.join(dirs, `${name}.png`) });
}

async function metrics(page: Page) {
  return page.evaluate(() => {
    const box = (s: string) => { const n = document.querySelector(s); return n ? n.getBoundingClientRect().toJSON() : null; };
    const plot = box(".arena-plot"), dock = box(".arena-v2-mobile-actionbar"), nav = box(".arena-v2-mobile-nav");
    const fixed = (s:string) => { const n=document.querySelector(s); return n && getComputedStyle(n).position==="fixed"; };
    const limit = Math.min(innerHeight, dock?.height && fixed(".arena-v2-mobile-actionbar") ? dock.top : Infinity, nav?.height && fixed(".arena-v2-mobile-nav") ? nav.top : Infinity);
    return { width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth,
      header: box(".arena-v2-header")?.height, account: box(".arena-v2-account")?.height,
      plot: plot?.height, visiblePlot: plot ? Math.max(0, Math.min(plot.bottom, limit) - Math.max(0, plot.top)) : 0,
      dock, nav, actionHeights: [...document.querySelectorAll("[data-action], .v2-sticky-action")].map((n) => n.getBoundingClientRect().height).filter(Boolean),
      journal: box(".arena-journal"), table: box(".arena-journal table"), journalWrap: box(".arena-table-wrap"),
      filters: Array.from(document.querySelectorAll(".arena-filters select"), (n) => n.getBoundingClientRect().width),
      typography: [".v2-current-price strong", ".v2-account-primary>span", ".v2-account-primary>strong"].map((s) => { const node = document.querySelector(s); const style = node ? getComputedStyle(node) : null; return style ? { font: style.fontSize, color: style.color, numeric: style.fontVariantNumeric } : null; }),
    };
  });
}

test("capture the current Arena baseline and reproduce dense chart rendering", async ({ page }) => {
  test.skip(phase !== "before", "Baseline only");
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    const original = CanvasRenderingContext2D.prototype.createLinearGradient;
    const counter = { narrow: 0 };
    Object.assign(window, { arenaDrawProbe: counter });
    CanvasRenderingContext2D.prototype.createLinearGradient = function(x0,y0,x1,y1) {
      if (y0 === 0 && y1 === 0 && x0 === 0 && x1 >= 2 && x1 <= 20) counter.narrow++;
      return original.call(this,x0,y0,x1,y1);
    };
  });
  await page.setViewportSize({ width: 1366, height: 768 });
  const { read, post } = await setup(page);
  const synthetic = (await read()).session;
  const candles = synthetic.candles.BTCUSDT as { volume:number; close:number }[];
  await post({ action: "fixture", fixture: "long" });
  await expect(page.getByTestId("arena-v2-current-price")).toHaveText("100.0100");
  const probe = () => page.evaluate(() => (window as unknown as {arenaDrawProbe:{narrow:number}}).arenaDrawProbe.narrow);
  const regular = await probe();
  await screenshot(page, "desktop-chart");
  const box = (await page.locator(".arena-plot canvas").first().boundingBox())!;
  await page.mouse.move(box.x + 250, box.y + 100);
  for (let i=0;i<12;i++) await page.mouse.wheel(0, 480);
  await page.waitForTimeout(750);
  const zoom1 = await probe();
  await page.waitForTimeout(1300);
  const zoom2 = await probe();
  await screenshot(page, "dense-chart");
  await post({ action: "enter", side: "long" }); await post({ action: "close" });
  await page.getByRole("button", { name: "거래 기록", exact:true }).click();
  await page.setViewportSize({ width:390,height:616 });
  const journal = await metrics(page);
  await screenshot(page, "folded-journal");
  await page.getByTestId("arena-v2-bottom-nav").getByRole("button",{name:"매매"}).click();
  await page.evaluate(() => window.scrollTo({top:0,behavior:"instant"}));
  const folded = await metrics(page);
  await screenshot(page, "folded-trade");
  if (dirs) fs.writeFileSync(path.join(dirs,"baseline.json"), JSON.stringify({regular, zoom1, zoom2, journal, folded, synthetic:{practice:synthetic.practice, fixture:synthetic.fixture, count:candles.length, uniqueVolumes:new Set(candles.map((c)=>c.volume)).size, volumeMin:Math.min(...candles.map((c)=>c.volume)),volumeMax:Math.max(...candles.map((c)=>c.volume))}},null,2));
});

async function top(page: Page) {
  await page.evaluate(async () => {
    window.scrollTo({ top: 0, behavior: "instant" });
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  });
}

test("touch workspaces, journal parity and persisted execution", async ({ baseURL }) => {
  test.skip(phase === "before", "Candidate only");
  test.setTimeout(90_000);
  const browser = await chromium.launch({ args: ["--force-device-scale-factor=2"] });
  try {
    const page = await browser.newPage({ baseURL, viewport:{width:390,height:616}, deviceScaleFactor:2, hasTouch:true, isMobile:true });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const { read, post } = await setup(page);
    const close = page.locator('[data-action="close"]');
    const long = page.locator('[data-action="long"]');
    const short = page.locator('[data-action="short"]');
    const id = (await read()).session.id;
    await post({ action:"fixture", fixture:"long" });
    await expect(page.getByTestId("arena-v2-current-price")).toHaveText("100.0100");
    await expect(close).toBeDisabled();
    await expect(page.getByTestId("arena-v2-actions")).toContainText("열린 포지션 없음");
    const deviceRows = [];
    for (const [width, height] of sizes.filter(([width]) => width! <= 1024)) {
      await page.setViewportSize({ width:width!, height:height! });
      await top(page);
      const result = await metrics(page);
      expect(result.scrollWidth, `${width}x${height}`).toBe(result.clientWidth);
      expect(result.actionHeights).toHaveLength(3);
      expect(Math.min(...result.actionHeights)).toBeGreaterThanOrEqual(48);
      expect(result.visiblePlot).toBeGreaterThanOrEqual(height! < 490 ? 105 : 190);
      expect(result.visiblePlot).toBeGreaterThanOrEqual((result.plot ?? Infinity) - 1);
      expect(result.dock?.bottom).toBeLessThanOrEqual(result.nav?.top + 1);
      expect(result.dock?.top).toBeGreaterThan(0);
      deviceRows.push(result);
      await screenshot(page, `trade-${width}x${height}`);
    }
    await page.setViewportSize({width:390,height:616});
    await page.getByRole("button",{name:"종목 관리",exact:true}).tap();
    await expect(page.getByRole("dialog",{name:"감시 종목 관리"})).toBeVisible();
    expect((await metrics(page)).scrollWidth).toBe(390);
    await screenshot(page,"symbols-390");
    await page.getByRole("dialog",{name:"감시 종목 관리"}).getByRole("button",{name:"닫기",exact:true}).tap();
    const canvas = await page.locator(".arena-plot canvas").first().elementHandle();
    await long.tap(); await expect(close).toBeEnabled();
    const position = (await read()).session.positions[0];
    await page.getByRole("button", { name:/ETH/ }).first().tap();
    await expect(page.getByTestId("arena-v2-actions")).toContainText("BTCUSDT 롱");
    await page.setViewportSize({width:720,height:900});
    await page.setViewportSize({width:390,height:616});
    expect(await canvas!.evaluate((n) => n.isConnected)).toBe(true);
    expect((await read()).session.positions[0].id).toBe(position.id);
    await page.reload();
    await expect(close).toBeEnabled();
    await expect(page.locator(".arena-chart-confirmed")).not.toHaveAttribute("data-event", /./);
    await close.tap(); await expect(close).toBeDisabled();
    await page.getByRole("button",{name:/BTC/}).first().tap();
    await short.tap(); await expect(close).toBeEnabled();
    await post({ action: "fixture", fixture: "stop" });
    await expect(close).toBeDisabled();
    const state = (await read()).session;
    expect(state.id).toBe(id);
    expect(state.closed.map((row: { reason: string }) => row.reason)).toEqual(["manual","take_profit"]);
    for (const trade of state.closed) expect(trade.entryFee + trade.exitFee).toBeCloseTo(.16);
    const nav = page.getByTestId("arena-v2-bottom-nav");
    await nav.getByRole("button",{name:"기록"}).tap();
    await expect(page.getByTestId("arena-journal-card")).toHaveCount(2);
    await expect(page.locator(".arena-journal table")).toBeHidden();
    const journalMetric = await metrics(page);
    expect(journalMetric.scrollWidth).toBe(journalMetric.clientWidth);
    const cards = await page.getByTestId("arena-journal-card").evaluateAll((nodes) => nodes.map((n) => ({width:n.clientWidth,scroll:n.scrollWidth,text:n.textContent})));
    expect(cards.every((card) => card.width >= card.scroll - 1)).toBe(true);
    await screenshot(page,"journal-cards-390");
    await page.getByRole("button",{name:/필터/}).tap();
    for (const label of ["시세 출처 필터", "매매 방식 필터", "시장 시나리오 필터", "표시 세션", "종목 필터", "방향 필터", "청산 이유 필터"]) await expect(page.getByLabel(label,{exact:true})).toBeVisible();
    await page.getByLabel("방향 필터").selectOption("short");
    await expect(page.getByRole("button",{name:/필터/})).toContainText("1개 적용");
    await expect(page.getByTestId("arena-journal-card")).toHaveCount(1);
    await screenshot(page,"journal-filters-390");
    await page.getByLabel("방향 필터").selectOption("all");
    await page.getByRole("button",{name:/필터/}).tap();
    await page.getByText("거래 상세",{exact:true}).first().tap();
    await expect(page.getByText(/진입 수량 환산/).first()).toBeVisible();
    await screenshot(page,"journal-detail-390");
    await page.setViewportSize({width:1366,height:768});
    const tableRows = page.locator(".arena-journal table tbody tr");
    await expect(tableRows).toHaveCount(2);
    const trades = [...state.closed as ClosedTrade[]].sort((a,b) => b.closedAt-a.closedAt);
    for (const [index,trade] of trades.entries()) {
      const pnl = new Intl.NumberFormat("ko-KR",{maximumFractionDigits:4}).format(accountNet(trade));
      for (const token of [trade.symbol,trade.entryPrice.toFixed(4),trade.exitPrice.toFixed(4),`${pnl} USDT`]) {
        expect(cards[index]?.text).toContain(token);
        await expect(tableRows.nth(index)).toContainText(token);
      }
    }
    await screenshot(page,"desktop-journal");
    await page.setViewportSize({width:390,height:616});
    await nav.getByRole("button",{name:"분석"}).tap();
    await expect(page.getByTestId("arena-v2-analytics")).toBeVisible();
    expect((await metrics(page)).scrollWidth).toBe(390);
    await screenshot(page,"analytics-390");
    await nav.getByRole("button",{name:"더보기"}).tap();
    await screenshot(page,"more-390");
    await page.getByRole("button",{name:/세션 및 결과/}).tap();
    await page.getByRole("button",{name:"세션 종료",exact:true}).tap();
    await page.getByRole("button",{name:"세션 종료 확인"}).tap();
    await expect(page.getByTestId("arena-v2-current-session")).toContainText("종료");
    await page.getByText("현재 결과 보기",{exact:true}).tap();
    expect((await metrics(page)).scrollWidth).toBe(390);
    await screenshot(page,"sessions-result-390");
    await page.getByRole("button",{name:"매매 설정 바로 열기"}).tap();
    await expect(page.getByLabel("매매 방식",{exact:true})).toBeEnabled();
    expect((await metrics(page)).scrollWidth).toBe(390);
    await screenshot(page,"settings-390");
    await page.getByLabel("매매 방식",{exact:true}).selectOption("condition_based");
    await nav.getByRole("button",{name:"더보기"}).tap();
    await page.getByRole("button",{name:/세션 및 결과/}).tap();
    await page.getByRole("button",{name:"새 모의 세션 시작",exact:true}).tap();
    await expect(page.getByTestId("arena-v2-ready")).toBeVisible();
    const restarted = (await read()).session;
    expect(restarted.id).not.toBe(id);
    expect(restarted.practice.gameplayMode).toBe("condition_based");
    expect(restarted.closed).toHaveLength(0);
    expect(errors).toEqual([]);
    if (dirs) fs.writeFileSync(path.join(dirs,"touch-layout.json"), JSON.stringify({deviceRows,journalMetric,cards, devicePixelRatio:await page.evaluate(() => devicePixelRatio), accounting:{closed:state.closed.length, fees:state.closed.map((trade:{entryFee:number;exitFee:number}) => trade.entryFee+trade.exitFee)}},null,2));
  } finally { await browser.close(); }
});

test("permanent candle materials survive confirmed redraw paths", async ({ browser, baseURL }, info) => {
  test.skip(phase === "before", "Candidate only");
  test.setTimeout(135_000);
  const context = await browser.newContext({ baseURL, viewport:{width:1366,height:768}, recordVideo: picked ? {dir:info.outputPath("capture"),size:{width:1366,height:768}} : undefined });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let video = page.video();
  try {
    const { read, post } = await setup(page);
    const plot = page.locator(".arena-plot");
    const canvas = await plot.locator("canvas").first().elementHandle();
    const rows: {label:string; coloredPixels:number; bitmap:number[]; time:number}[] = [];
    const pixels = () => plot.locator("canvas").first().evaluate((n) => {
      const c = n as HTMLCanvasElement;
      const rgb = c.getContext("2d")!.getImageData(0,0,c.width,c.height).data;
      let coloredPixels=0;
      for (let i=0;i<rgb.length;i+=4) {
        if ((rgb[i]===73 && rgb[i+1]===200 && rgb[i+2]===167) || (rgb[i]===236 && rgb[i+1]===130 && rgb[i+2]===152)) coloredPixels++;
      }
      return { coloredPixels, bitmap:[c.width,c.height] };
    });
    const capture = async (label:string) => {
      await expect.poll(async () => (await pixels()).coloredPixels).toBeGreaterThan(0);
      rows.push({label,...await pixels(),time:Date.now()});
      if (dirs) await plot.screenshot({path:path.join(dirs,`chart-${label}.png`)});
    };
    const start = await page.getByTestId("scalp-chart-time").getAttribute("data-time-ms");
    await capture("initial");
    await page.waitForTimeout(5000); await capture("5sec");
    await page.waitForTimeout(10000); await capture("15sec");
    await expect.poll(async () => Number(await page.getByTestId("scalp-chart-time").getAttribute("data-time-ms")), {timeout:65_000}).toBeGreaterThan(Number(start));
    await capture("new-minute");
    const frameSample = await page.evaluate(() => new Promise<{median:number;p95:number;max:number;longTasks:number;dropped:number}>((resolve) => {
      const intervals:number[]=[]; let first=0,prev=0,longTasks=0;
      const monitor = new PerformanceObserver((list)=>{longTasks+=list.getEntries().length;});
      monitor.observe({entryTypes:["longtask"]});
      const frame=(time:number)=>{ first ||= time; if(prev)intervals.push(time-prev);prev=time;
        if(time-first<3000){requestAnimationFrame(frame);return;}
        monitor.disconnect(); const sorted=intervals.sort((a,b)=>a-b), median=sorted[Math.floor(sorted.length/2)]??0;
        resolve({median,p95:sorted[Math.floor(sorted.length*.95)]??0,max:sorted.at(-1)??0,longTasks,dropped:intervals.reduce((n,ms)=>n+Math.max(0,Math.round(ms/median)-1),0)});
      };requestAnimationFrame(frame);
    }));
    await post({action:"fixture",fixture:"long"});
    await expect(page.getByTestId("arena-v2-current-price")).toHaveText("100.0100");
    await capture("corrected-history");
    const box=(await plot.locator("canvas").first().boundingBox())!;
    await page.mouse.move(box.x+200,box.y+85);
    for(let i=0;i<12;i++)await page.mouse.wheel(0,480);
    await page.mouse.down(); await page.mouse.move(box.x+220,box.y+85,{steps:6}); await page.mouse.up();
    await capture("zoom-pan");
    await page.getByRole("button",{name:/ETH/}).first().click();
    await expect(page.locator(".v2-market-heading h1")).toHaveText("ETHUSDT");
    await capture("symbol");
    await page.setViewportSize({width:390,height:616}); await top(page); await capture("folded");
    await page.setViewportSize({width:720,height:900}); await top(page); await capture("unfolded");
    expect(await canvas!.evaluate(n=>n.isConnected)).toBe(true);
    const nav=page.getByTestId("arena-v2-bottom-nav");
    await nav.getByRole("button",{name:"기록"}).click(); await nav.getByRole("button",{name:"매매"}).click();
    await capture("navigation");
    await page.reload(); await capture("reload");
    const state=(await read()).session;
    expect(state.selectedSymbol).toBe("ETHUSDT");
    await page.setViewportSize({width:1366,height:768}); await top(page);
    const desktop = [await metrics(page)]; await screenshot(page,"trade-1366x768");
    await page.setViewportSize({width:1920,height:1080}); await top(page);
    desktop.push(await metrics(page)); await screenshot(page,"trade-1920x1080");
    expect(desktop.every(row=>row.scrollWidth===row.clientWidth)).toBe(true);
    expect(errors).toEqual([]);
    if (dirs) fs.writeFileSync(path.join(dirs,"render-persistence.json"),JSON.stringify({rows,frameSample,desktop},null,2));
  } finally {
    video = page.video() ?? video;
    await context.close();
    if (picked && video) {
      const recordings = path.resolve(picked,"../step27-recordings");
      fs.mkdirSync(recordings,{recursive:true});
      await video.saveAs(path.join(recordings,"continuous-arena-chart.webm"));
    }
  }
});

test("fixed actions and time scale stay clear of an emulated device safe area", async ({ browser, baseURL }) => {
  test.skip(phase === "before", "Candidate only");
  const context = await browser.newContext({baseURL,viewport:{width:390,height:844},hasTouch:true,isMobile:true,deviceScaleFactor:2});
  try {
    const page = await context.newPage();
    await setup(page);
    await top(page);
    const normal = await metrics(page);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setSafeAreaInsetsOverride",{insets:{top:12, bottom:24, left:4, right:4}});
    await expect.poll(async () => (await metrics(page)).nav?.height).toBeGreaterThanOrEqual(normal.nav!.height + 24);
    await top(page);
    await expect.poll(async () => { const row=await metrics(page); return row.visiblePlot-(row.plot ?? Infinity); }, {timeout:2500}).toBeGreaterThanOrEqual(-1);
    const inset = await metrics(page);
    expect(inset.scrollWidth).toBe(390);
    expect(inset.header).toBeGreaterThan(normal.header);
    expect(inset.visiblePlot).toBeGreaterThanOrEqual((inset.plot ?? Infinity)-1);
    expect(inset.dock?.bottom).toBeLessThanOrEqual(inset.nav?.top+1);
    expect(Math.min(...inset.actionHeights)).toBeGreaterThanOrEqual(48);
    await screenshot(page,"safe-area-390x844");
    if (dirs) fs.writeFileSync(path.join(dirs,"safe-area.json"), JSON.stringify({insets:{top:12,bottom:24,left:4,right:4},normal,inset},null,2));
  } finally { await context.close(); }
});

test("desktop chart first viewport uses the full panel rather than the inline controls as a cutoff", async ({ page }) => {
  test.skip(phase === "before", "Candidate only");
  await page.setViewportSize({width:1366,height:768});
  await setup(page);
  const desktop = [];
  for (const [width,height] of [[1366,768],[1920,1080]]) {
    await page.setViewportSize({width:width!,height:height!});
    await top(page);
    const row=await metrics(page);
    expect(row.visiblePlot).toBeGreaterThanOrEqual(height===768?400:490);
    expect(row.scrollWidth).toBe(row.clientWidth);
    desktop.push(row);
    await screenshot(page,`trade-${width}x${height}`);
  }
  if (dirs) fs.writeFileSync(path.join(dirs,"desktop-layout.json"),JSON.stringify(desktop,null,2));
});
