import { test, expect } from "@playwright/test";
import { loginAsE2eCeo } from "./e2eAuth";

test("mobile builder steps, result deep link, backtest filters and Arena settings",async ({page})=>{
  await loginAsE2eCeo(page);
  await page.setViewportSize({width:390,height:844});
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.goto("/strategies?expert=1");
  for (const i of [1,4,7,0]) {
    const chip=page.getByTestId("strategy-step-chip-"+i);
    await chip.click();
    await expect(chip).toHaveAttribute("aria-current","step");
    await expect(chip).toBeInViewport();
  }
  await page.goto("/results");
  const library=page.getByTestId("nav-results-section-library");
  await library.click();
  await expect(page).toHaveURL(/tab=library/);
  await page.reload();
  await expect(library).toHaveAttribute("aria-current","location");
  await page.goto("/backtest");
  const filter=page.getByLabel("백테스트 전략 검색");
  await filter.fill("ETH");
  await expect(filter).toHaveValue("ETH");
  await page.goto("/scalp-arena");
  const settings=page.getByLabel("매매 설정 바로 열기");
  await expect(page.getByTestId("arena-v2-start")).toBeVisible();
  for(const [width,height] of [[1920,1080],[1440,900],[768,1024],[390,844]]) {
    await page.setViewportSize({width,height});
    await page.screenshot({path:"test-results/v2-final-polish/arena-fixed-"+width+".png", animations:"disabled"});
  }
  const brand=await page.locator(".arena-v2-brand-copy").boundingBox();
  const mode=await page.locator(".v2-mode-chip").boundingBox();
  expect(brand!.y+brand!.height).toBeLessThanOrEqual(mode!.y);
  await settings.click();
  await expect(page.getByTestId("arena-v2-settings")).toBeVisible();
  await page.screenshot({path:"test-results/v2-final-polish/arena-settings.png"});
  await page.getByRole("tab",{name:"화면 · 효과"}).click();
  await page.getByText("← 세션 준비로 돌아가기").click();
  await expect(page.getByTestId("arena-v2-start")).toBeVisible();
});

test("repeat desktop navigation with persistent shell", async ({page})=>{
  await page.setViewportSize({width:1440,height:900});
  await loginAsE2eCeo(page);
  await page.goto("/dashboard");
  const shell=page.locator(".dashboard-shell");
  await expect(shell).toBeVisible();
  await shell.evaluate(el=>el.setAttribute("data-cycle","start"));
  await page.waitForTimeout(800);
  let docs=0;
  const requests:string[]=[];
  page.on("request",r=>{
    if(r.resourceType()==="document") docs++;
    if(new URL(r.url()).pathname.startsWith("/api/")) requests.push(new URL(r.url()).pathname);
  });
  for(const route of ["results","strategy-search","dashboard","results","strategy-search","dashboard"]){
    requests.length=0;
    const link=page.locator('.rextora-desktop-sidebar a[href="/'+route+'"]').first();
    await page.evaluate(()=>{
      document.body.dataset.splash="0";
      const observer=new MutationObserver(()=>{
        if(document.querySelector(".rextora-launch-screen img")) document.body.dataset.splash="1";
      });
      observer.observe(document.body,{subtree:true,childList:true});
      setTimeout(()=>observer.disconnect(),1000);
    });
    const start=Date.now();
    await link.click({timeout:4000});
    await page.waitForURL("**/"+route);
    await expect(page.locator(".rextora-main-content h1").first()).toBeVisible();
    const elapsed=Date.now()-start;
    await page.waitForTimeout(600);
    console.log(route,elapsed,docs,await page.locator("body").getAttribute("data-splash"),requests.slice());
    await expect(shell).toHaveAttribute("data-cycle","start");
  }
  expect(docs).toBe(0);
  await page.getByLabel("종목",{exact:true}).first().selectOption("ETH");
  await page.getByLabel("봉 간격",{exact:true}).first().selectOption("1h");
  await page.keyboard.press("Control+k");
  const search=page.getByLabel("이동할 메뉴");
  await search.fill("nomatch-999");
  await expect(page.getByText(/일치하는 메뉴가/)).toBeVisible();
  await search.fill("results");
  await search.press("Enter");
  await page.waitForURL("**/results");
  await page.locator('.rextora-desktop-sidebar a[href="/dashboard"]').first().click();
  await expect(page.getByLabel("종목",{exact:true}).first()).toHaveValue("ETH");
  await expect(page.getByLabel("봉 간격",{exact:true}).first()).toHaveValue("1h");
});

test("help, guide dialog, mobile history and disconnected Live", async ({page})=>{
  await loginAsE2eCeo(page);
  await page.goto("/settings");
  await page.locator('.v3-st-workspace a[href="/dashboard?firstRun=1"]').click();
  const guide=page.getByRole("dialog",{name:"Rextora 시작하기"});
  await expect(guide).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(guide).toBeHidden();
  await page.setViewportSize({width:390,height:844});
  await page.goto("/ai-desk");
  const history=page.getByTestId("agent-conversation-history").first();
  await expect(history).toHaveAttribute("aria-expanded","false");
  await history.click();
  await expect(history).toHaveAttribute("aria-expanded","true");
  await page.route("**/api/rextora/bot/status",route=>route.fulfill({status:503,body:"{}"}));
  await page.goto("/live-trading");
  await expect(page.locator(".workspace-warning")).toBeVisible();
  await page.unroute("**/api/rextora/bot/status");
  await page.getByRole("button",{name:"다시 조회",exact:true}).click();
  await expect(page.locator(".workspace-warning")).toBeHidden();
});
