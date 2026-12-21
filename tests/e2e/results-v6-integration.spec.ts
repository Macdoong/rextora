import path from "node:path";
import { writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";
import { getUserByUsername } from "../../src/lib/rextora/auth/userStore";
import { buildSearchPlanDraft } from "../../src/lib/rextora/agent/searchPlanDraft";
import { createStrategySearchJobApi } from "../../src/lib/rextora/strategySearch/jobApiService";
import { getSearchPlan, saveSearchPlan } from "../../src/lib/rextora/strategySearch/searchPlan";
import { getSearchTrial, markSearchJobCompleted, markSearchJobRunning, saveSearchTrial } from "../../src/lib/rextora/strategySearch/jobStore";
import type { StrategySearchTrial } from "../../src/lib/rextora/strategySearch/types";

test.use({ video: "on" });
test("isolated Results V6 workspace", async ({ page }, info) => {
  const root = process.env.REXTORA_E2E_DATA_ROOT;
  if (!root || path.resolve(root) === path.resolve("data/rextora")) throw new Error("Isolated E2E root required");
  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(origin + "/api/rextora/auth/login", {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD }, headers: { Origin: origin },
  });
  expect(login.ok()).toBeTruthy();
  const owner = getUserByUsername(E2E_CEO_USERNAME)!;
  const draft = buildSearchPlanDraft({ requestedSymbol: "BTCUSDT", requestedTimeframe: "15m", researchObjectiveKo: "격리 UI 검증" });
  const body = draft.createBody as Record<string, any>;
  body.symbols = ["BTCUSDT"];
  body.evaluationWindows = [{ id: "v6-window", label: "검증", fromOpenTime: 1704067200000, toOpenTime: 1735689600000, requiredForPass: true }];
  body.dataRef = { source: "binance_historical", availableFrom: 1704067200000, availableTo: 1735689600000 };
  body.operatorPlan.searchName = "격리 V6 검증 · 합성 데이터";
  const opts = { rootDir: path.join(root, "strategy-search") };
  const job = createStrategySearchJobApi(body, { ...opts, ownerUserId: owner.userId, researchObjectiveKo: "격리 UI 검증" });
  const plan = getSearchPlan(job.id, opts)!;
  const hashes = Array.from({length:12}, (_,i) => "v6-" + String.fromCharCode(97+i));
  const referenceCurves: { y: number[]; dd: number[]; ret: number; mdd: number; trades: number; pf: string }[] = [];
  saveSearchPlan(job.id, { ...plan, globalSeenHashes: hashes, qualifiedHashes: hashes, uniqueEvaluatedCount: hashes.length, candidateBudgetUsed: hashes.length }, opts);
  hashes.forEach((hash, i) => {
    // Isolated synthetic equity only: mixed movements, never production market data.
    const target = .12 - i * .016;
    const equityCurve = Array.from({length:81}, (_, n) =>
      100 * (1 + target * n / 80 + .018 * Math.sin(n * Math.PI / 8) + .006 * Math.sin(n * Math.PI / 4)));
    let peak = equityCurve[0]!, mdd = 0;
    for (const value of equityCurve) { peak = Math.max(peak, value); mdd = Math.max(mdd, (peak-value)/peak); }
    const dd = equityCurve.map((value, index) => (value / Math.max(...equityCurve.slice(0, index + 1)) - 1) * 100);
    referenceCurves.push({ y: Array.from({length:161}, (_, n) => {
      const a = Math.floor(n / 2), b = Math.min(80, a + 1);
      return (n % 2 ? (equityCurve[a]! + equityCurve[b]!) / 2 : equityCurve[a]!) - 100;
    }), dd: Array.from({length:161}, (_, n) => n % 2 ? (dd[Math.floor(n/2)]! + dd[Math.ceil(n/2)]!) / 2 : dd[n/2]!),
      ret: target * 100, mdd: -mdd * 100, trades: 24+i*7, pf: (1.3-i*.025).toFixed(2) });
    const trial: StrategySearchTrial = {
      jobId: job.id, iteration: i+1, candidateId: hash, paramsHash: hash,
      params: { ema_fast: 12+i, ema_mid: 48, ema_slow: 96, rsi_period: 14, sl_atr_mult: 1.5 + i * .25, tp_atr_mult: 2.5, vol_ratio_min: 1.1, pullback_max_dist: 0.02 },
      generatorType: "random", parentCandidateIds: [], score: .8-i*.1, passed: true, failureReasons: [],
      windowResults: [{ symbol: "BTCUSDT", windowId: "v6-window", totalReturn: target, mdd, trades: 24+i*7, profitFactor: 1.3-i*.025,
        equityCurve } as StrategySearchTrial["windowResults"][number]],
      costStressResults: [], jitterResults: [], durationMs: 100, createdAt: new Date().toISOString(),
    };
    saveSearchTrial(trial, opts);
  });
  markSearchJobRunning(job.id, opts); markSearchJobCompleted(job.id, opts);
  const errors: string[] = [];
  page.setDefaultTimeout(10000);
  page.on("pageerror", e => errors.push(e.message));
  const original = getSearchTrial(job.id, 1, opts)!.windowResults[0]!;
  await page.route("**/api/rextora/strategies", route => route.request().method() !== "GET" ? route.abort() : route.fulfill({json:{
    ok:true, data: ["추세 돌파","변동성 추종","평균 회귀"].map((name,i)=>({
      id:"v6-library-"+i, name, symbols:["BTCUSDT"], timeframe:"15m", params:{ema_fast:12+i,ema_slow:96},
      paramsHash:i === 2 ? "unlinked" : hashes[i] ?? "unlinked",description:"sourceResearchJobId="+job.id+(i===0?" · sourceTrialIteration=1 · candidateId="+hashes[0]+" · candidateParamsHash="+hashes[0]:""),
      lastBacktest:i===0?{totalReturn:original.totalReturn,mdd:original.mdd,trades:original.trades,passed:true}:{totalReturn:.12-i*.07,mdd:.08,trades:24,profitFactor:1.3,passed:false}
    }))
  }}));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/results?jobId=" + encodeURIComponent(job.id));
  await expect(page.getByTestId("current-research-outcome")).toBeVisible();
  test.setTimeout(180000);
  const reference = await page.context().newPage();
  await reference.setViewportSize({width:1440,height:900});
  await reference.goto("file://" + path.resolve("design-review/results/REXTORA_RESULTS_V6.html"));
  // Adapt only the reference's in-memory demo values, never its approved markup or source file.
  await reference.evaluate(`(() => {
    const curves = ${JSON.stringify(referenceCurves)};
    jobs[0].rows.forEach((row, i) => Object.assign(row, curves[i], {pass:true,cost:false,stable:false,final:false,status:'비용 미통과'}));
    selected.clear(); go(0);
  })()`);
  const names=["summary","compare","library","history","storage","detail"];
  async function capture(name:string) {
    if(name==="detail") await reference.locator("#charts button").first().click();
    else await reference.locator("#tabs button").nth(names.indexOf(name)).click();
    await reference.waitForTimeout(350);
    for (const [width,height] of [[1920,1080],[1280,800],[1024,768],[768,1024],[390,844],[1440,900]]) {
      await Promise.all([page,reference].map(p=>p.setViewportSize({width,height})));
      await page.waitForTimeout(350);
      if(name==="library"){
        const profile=await page.locator(".rx-library-inspector").boundingBox();
        const controls=await page.locator(".rx-library-table").boundingBox();
        expect(controls?.x).toBe(profile?.x);
        expect(controls?.width).toBe(profile?.width);
      }
      if(name==="summary" || name==="compare") {
        const plot=page.locator(".rx-performance:visible .rx-plot").first();
        const bounds=await plot.boundingBox();
        expect.soft(bounds?.width).toBeGreaterThan(width*.29);
        expect.soft(bounds?.height).toBeCloseTo(name==="compare"?260:315,-1);
      }
      const suffix=name+(width===1440?"":"-"+width)+".png";
      await Promise.all([page,reference].map(async(p,i)=>{
        await p.screenshot({path:info.outputPath((i?"ref-":"")+suffix)});
        const stats=await p.evaluate(()=>Array.from(document.querySelectorAll("h1, .rx-profile dd, .stats strong, .rx-performance, .surface, canvas, .rx-performance svg, .rx-scatter, .rx-master, [role=dialog], dialog")).filter(e=>e.clientWidth).map(e=>{
          const s=getComputedStyle(e);
          return [e.tagName,e.className,e.clientWidth,e.clientHeight,s.font,s.padding,s.backgroundColor,s.fontSize,s.fontWeight,s.lineHeight,s.letterSpacing];
        }));
        const viewport = await p.evaluate(() => ({ width: innerWidth, height: innerHeight, scale: devicePixelRatio }));
        await writeFile(info.outputPath((i?"ref-":"")+suffix+".json"),JSON.stringify({
          viewport, state:name, source:i ? "approved V6 reference; in-memory fixture curves for job 0, other demo states" : "isolated synthetic authenticated fixture", elements:stats
        }));
      }));
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), name + width).toBeLessThanOrEqual(width);
    }
  }
  for (const [name, id] of [["summary","results-section-outcome"],["compare","results-raw-candidates"],["library","results-section-library"],["history","results-section-history"],["storage","results-storage-summary"]]) {
    const tab = page.getByTestId("nav-" + id);
    await expect(tab).toBeVisible();
    await tab.click();
    await page.waitForTimeout(700);
    if(name==="compare") {
      await expect(page.getByTestId("scatter-scope")).toContainText("전체 분포가 아닙니다");
      await page.getByTestId("explorer-decision-mode").click();
      await page.getByTestId("explorer-show-all").click();
      await page.getByTestId("explorer-search").fill("없는후보XYZ");
      await expect(page.locator("[data-testid^=research-row-]")).toHaveCount(0);
      await page.getByTestId("explorer-search").clear();
      await page.getByTestId("explorer-sort").selectOption({index:1});
      await page.getByTestId("explorer-page-size").selectOption({index:1});
      await page.getByTestId("explorer-reset-filters").click();
      await page.getByTestId("explorer-page-size").selectOption("10");
      await page.getByTestId("explorer-page-next").click();
      await expect(page.getByTestId("explorer-page-current")).toContainText("2");
      await page.getByTestId("explorer-page-prev").click();
      await page.getByTestId("explorer-page-last").click();
      await page.getByTestId("explorer-page-first").click();
      await page.getByTestId("explorer-extra-filters").locator("summary").click();
      const filter = page.getByTestId("explorer-extra-filters").getByRole("button").first();
      await filter.click();
      await expect(filter).toHaveAttribute("aria-pressed", "true");
      await page.getByTestId("explorer-reset-filters").click();
      await page.getByTestId("explorer-extra-filters").locator("summary").click();
      const actions = page.getByTestId("candidate-action-area").first();
      await actions.locator("summary").click();
      await actions.locator("[data-testid^=row-menu-]").click();
      await expect(page.getByRole("menuitem", { name: "상세 보기" })).toBeVisible();
      await page.getByRole("menuitem", { name: "상세 보기" }).click();
      await expect(page.locator("[data-testid^=row-detail-]:visible").first()).toBeVisible();
      await actions.locator("summary").click();
      await page.locator(".rx-pair svg").first().hover();
      await expect(page.locator(".rx-chart-readout")).toBeVisible();
      await page.mouse.move(5,5);
      const checks=page.locator(".rx-entry input[type=checkbox]:not(:disabled)");
      if(await checks.count()){
        await checks.first().check();
        await expect(page.locator(".rx-chart-legend button[aria-pressed=true]")).toHaveCount(2);
        await page.getByRole("button",{name:"선택 해제"}).click();
      }
      const point=page.locator(".v3-res-plot-hit").first();
      await point.focus();
      await point.press("Enter");
      await expect(page.locator(".v3-res-compare-row.is-selected")).toHaveCount(1);
    }
    if(name==="library") {
      await expect(page.locator(".rx-master button")).toHaveCount(3);
      await page.getByTestId("library-filter-review").click();
      await page.getByTestId("library-filter-all").click();
      await page.getByTestId("library-search").fill("돌파");
      await expect(page.locator(".rx-master button")).toHaveCount(1);
      await page.getByTestId("library-search").clear();
      await page.locator(".rx-master button").nth(2).click();
      await expect(page.locator(".rx-library-inspector .rx-plot")).toHaveCount(0);
      await page.locator(".rx-master button").first().click();
      await expect(page.locator(".rx-library-inspector .rx-plot")).toBeVisible();
      await expect(page.getByTestId("library-profit-factor-source")).toContainText("원본 탐색 기록");
      await expect(page.locator(".rx-library-inspector .rx-profile")).toContainText("1.30");
      await page.locator(".rx-master button").nth(1).click();
      await expect(page.locator(".rx-library-inspector")).toContainText("변동성 추종");
      await page.screenshot({path:info.outputPath("library-fallback.png")});
      await page.locator(".rx-master button").first().click();
      await page.locator(".rx-library-tools select").selectOption("return");
      await page.getByTestId("library-toggle").click();
      await page.getByTestId("library-toggle").click();
      await expect(page.locator(".rx-library-inspector .rx-plot")).toBeVisible();
      // The library rows are synthetic; supply matching isolated lookup responses.
      let lookupAttempts = 0;
      await page.route("**/api/rextora/backtest/run?*", route => {
        lookupAttempts++;
        return route.fulfill(lookupAttempts === 1
          ? { status: 503, json: { ok: false } }
          : { status: 200, json: { ok: true, data: [] } });
      });
      await page.getByTestId("result-card-v6-library-0").getByRole("button", { name: "더보기" }).click();
      await page.getByTestId("library-related-runs-v6-library-0").click();
      const runsPanel = page.getByTestId("library-runs-panel-v6-library-0");
      await expect(runsPanel.getByRole("alert")).toBeVisible();
      await runsPanel.getByRole("button", { name: "다시 시도" }).click();
      await expect(runsPanel.getByText("저장된 실행이 없습니다.")).toBeVisible();
      expect(lookupAttempts).toBe(2);
      await page.getByTestId("result-card-v6-library-0").getByRole("button", { name: "더보기" }).click();
      await page.getByTestId("library-rename-v6-library-0").click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.getByRole("dialog").getByRole("button", { name: "취소" }).click();
    }
    if(name==="history") {
      await page.getByTestId("history-view-archived").click();
      await page.getByTestId("history-view-default").click();
      await page.getByTestId("history-toggle").click();
      await page.getByTestId("history-toggle").click();
      await page.getByTestId("history-search").fill("없는연구XYZ");
      await expect(page.locator("[data-testid^=history-row-]")).toHaveCount(0);
      await page.getByTestId("history-search").clear();
      await page.getByTestId("history-sort").selectOption({index:1});
      const summary=page.locator("[data-testid^=history-row-] summary").first();
      await summary.click();
      await expect(page.locator("[data-testid^=history-detail-]").first()).toBeVisible();
      await summary.click();
    }
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.mouse.move(2,2);
    await capture(name);
  }
  await page.getByTestId("nav-results-raw-candidates").click();
  const all = page.getByRole("button", { name: "전체 후보 보기" });
  if (await all.isVisible()) await all.click();
  await reference.locator("#tabs button").nth(1).click();
  const detail = page.getByRole("button", { name: "전략 상세", exact: true }).first();
  await detail.click();
  await page.waitForTimeout(500);
  await capture("detail");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const emptyBody = structuredClone(body);
  emptyBody.operatorPlan.searchName = "격리 빈 결과 검증";
  const emptyJob = createStrategySearchJobApi(emptyBody, { ...opts, ownerUserId: owner.userId, researchObjectiveKo: "격리 빈 결과" });
  markSearchJobRunning(emptyJob.id, opts);
  markSearchJobCompleted(emptyJob.id, opts);
  await page.goto("/results?jobId=" + encodeURIComponent(emptyJob.id));
  await expect(page.getByTestId("current-research-outcome")).toBeVisible();
  await reference.keyboard.press("Escape");
  await reference.locator("#tabs button").nth(0).click();
  await reference.locator("#scene").selectOption({label:"빈 결과"});
  for (const [width,height] of [[1440,900],[390,844]]) {
    await Promise.all([page,reference].map(p=>p.setViewportSize({width,height})));
    await page.evaluate(()=>window.scrollTo(0,0));
    await Promise.all([page,reference].map((p,i)=>p.screenshot({path:info.outputPath((i ? "ref-" : "")+"empty-"+width+".png")})));
  }
  expect(errors).toEqual([]);
  const summaryBody = structuredClone(body);
  summaryBody.operatorPlan.searchName = "격리 요약 지표 검증";
  const summaryJob = createStrategySearchJobApi(summaryBody, { ...opts, ownerUserId: owner.userId, researchObjectiveKo: "요약 지표 검증" });
  const summaryPlan = getSearchPlan(summaryJob.id, opts)!;
  saveSearchPlan(summaryJob.id, {...summaryPlan, globalSeenHashes:["summary-only"],qualifiedHashes:["summary-only"],uniqueEvaluatedCount:1,candidateBudgetUsed:1},opts);
  saveSearchTrial({jobId:summaryJob.id,iteration:1,candidateId:"summary-only",paramsHash:"summary-only",params:{ema_fast:12},generatorType:"random",parentCandidateIds:[],score:1,passed:true,failureReasons:[],windowResults:[{symbol:"BTCUSDT",windowId:"v6-window",totalReturn:.634538,mdd:-.124737,trades:63,profitFactor:1.6277}],costStressResults:[],jitterResults:[],durationMs:10,createdAt:new Date().toISOString()},opts);
  markSearchJobRunning(summaryJob.id,opts);markSearchJobCompleted(summaryJob.id,opts);
  await page.goto("/results?jobId="+encodeURIComponent(summaryJob.id));
  await page.getByTestId("nav-results-raw-candidates").click();
  const showAll=page.getByRole("button",{name:"전체 후보 보기"});
  if(await showAll.isVisible()) await showAll.click();
  const missing=page.locator(".rx-performance[data-series-state=summary]");
  await expect(missing).toBeVisible();
  await expect(missing.locator("svg")).toHaveCount(0);
  for(const [width,height] of [[1440,900],[390,844]]) {
    await page.setViewportSize({width,height});
    const box=await missing.locator(".rx-unavailable-plot").boundingBox();
    expect(box?.height).toBeLessThan(170);
    await page.screenshot({path:info.outputPath("summary-only-"+width+".png")});
  }
  expect(errors).toEqual([]);
});
