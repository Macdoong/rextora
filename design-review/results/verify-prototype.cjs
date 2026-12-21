const { chromium } = require("playwright");
const fs = require("node:fs");
const base = "http://127.0.0.1:4185/REXTORA_RESULTS_V1.html";
const out = "design-review/results/evidence";
(async () => {
  const browser = await chromium.launch();
  const errors = [];
  try {
    for (const [width, height] of [[1920,1080],[1440,900],[1366,768],[768,1024],[390,844],[360,800]]) {
      const context = await browser.newContext({ viewport: { width, height } });
      const page = await context.newPage();
      page.on("pageerror", e => errors.push(e.message));
      await page.goto(base);
      await page.getByRole("heading", { name: "탐색 결과", exact: true }).waitFor();
      await page.screenshot({ path: `${out}/v1-${width}.png` });
      const dimensions = await page.evaluate(() => ({ viewport: innerWidth, document: document.documentElement.scrollWidth }));
      if (dimensions.document > width) errors.push(`horizontal overflow at ${width}`);
      console.log("viewport", width, height, dimensions);
      await context.close();
    }
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, recordVideo: { dir: out + "/video", size: { width: 1440, height: 900 } } });
    const page = await context.newPage();
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(base);
    await page.getByRole("button", { name: "낙폭", exact: true }).click();
    await page.locator("#mainChart svg").hover();
    await page.getByRole("button", { name: "탐색 비교", exact: true }).click();
    await page.getByRole("dialog").getByText("기준 탐색").waitFor();
    await page.getByRole("button", { name: "닫기", exact: true }).click();
    await page.getByRole("tab", { name: "후보 비교" }).click();
    await page.getByRole("button", { name: "전체 후보", exact: true }).click();
    await page.locator("#search").fill("EMA");
    await page.locator("tbody tr").first().getByRole("button", { name: "상세" }).click();
    await page.getByRole("dialog").getByText("강건성 검토").waitFor();
    await page.screenshot({ path: out + "/v1-detail.png" });
    await page.getByRole("button", { name: "닫기", exact: true }).click();
    await page.getByRole("tab", { name: "전략 보관함" }).click();
    await page.getByRole("button", { name: "관리 ⋯" }).first().click();
    await page.getByRole("button", { name: "이름 변경" }).click();
    await page.locator("#newName").fill("데모 전략");
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await page.getByText("데모 전략", { exact: true }).waitFor();
    await page.getByRole("tab", { name: "탐색 이력" }).click();
    await page.getByRole("button", { name: "오래된 작업" }).click();
    await page.getByRole("button", { name: "보관됨", exact: true }).click();
    await page.getByRole("tab", { name: "결과 요약" }).click();
    await page.locator("#jobSelect").selectOption("j3");
    await page.getByText("NO_RECOMMENDATION", { exact: true }).waitFor();
    await page.locator("#scenario").selectOption("오류");
    await page.getByRole("button", { name: "다시 시도" }).click();
    await page.locator("#scenario").selectOption("로딩");
    await page.getByRole("heading", { name: "결과 불러오는 중" }).waitFor();
    const video = page.video();
    await context.close();
    await video.saveAs(out + "/v1-interactions.webm");
    await page; // video has been finalized by context close
    const compare = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await compare.goto(base + "?compare=1");
    await compare.getByAltText("V1 결과 화면 캡처").waitFor();
    await compare.screenshot({ path: out + "/v1-comparison.png" });
    await compare.close();
    console.log("interaction checks passed; page errors:", errors.length);
    if (errors.length) { console.error(errors); process.exitCode = 1; }
  } finally { await browser.close(); }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
