import { chromium } from "playwright";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../../../components/rextora/strategySearch/formDefaults";
import { E2E_CEO_USERNAME, E2E_CEO_PASSWORD } from "../../../tests/e2e/e2eAuth";

// This script can only target the explicitly isolated H04 evidence server.
const origin = "http://127.0.0.1:3104";
const base = origin + "/api/rextora/strategy-search";
const browser = await chromium.launch();
const context = await browser.newContext();
try {
  const login = await context.request.post(origin + "/api/rextora/auth/login", {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD }, headers: { Origin: origin },
  });
  if (!login.ok()) throw new Error("Isolated login failed");
  const list = await context.request.get(base);
  const jobs = (await list.json()).data as Array<{ id: string; status: string }>;
  const page = await context.newPage();
  for (const route of ["/dashboard", "/ai-desk"]) {
    const response = await page.goto(origin + route);
    if (!response?.ok() || new URL(page.url()).pathname === "/login") throw new Error("Navigation failed: " + route);
    await page.locator("main").first().waitFor();
    console.log(JSON.stringify({ authenticatedNavigation: route, status: response.status() }));
  }
  let candidateJob = "";
  for (const job of jobs.filter((j) => j.status === "completed").slice(0, 10)) {
    const res = await context.request.get(base + "/" + encodeURIComponent(job.id) + "/trials");
    const rows = res.ok() ? (await res.json()).data?.trials : [];
    if (Array.isArray(rows) && rows.some((row: { passed: boolean }) => row.passed)) { candidateJob = job.id; break; }
  }
  if (candidateJob) {
    await page.goto(origin + "/strategy-search?jobId=" + encodeURIComponent(candidateJob));
    await page.getByTestId("ss-v5-terminal").waitFor();
    const all = page.getByRole("button", { name: "전체 (계열별 분리)" });
    await all.waitFor();
    await page.getByRole("button", { name: "SAFE만" }).click();
    await page.getByRole("button", { name: "PATTERN만" }).click();
    await all.click();
    await page.locator("select").filter({ has: page.locator('option[value="mdd"]') }).selectOption("mdd");
    await page.getByRole("button", { name: "근거", exact: true }).first().click();
    await page.getByRole("dialog").getByRole("heading", { name: /후보 근거 상세/ }).waitFor();
    console.log(JSON.stringify({ candidateFilterSortDetail: "opened", source: "isolated completed job" }));
  } else console.log(JSON.stringify({ candidateFilterSortDetail: "no passed candidate in isolated jobs" }));
  const form = createDefaultOperatorFormState();
  const end = Date.now() - 14 * 86400000;
  Object.assign(form, { periodPreset: "custom", availableFromDate: new Date(end - 7 * 86400000).toISOString().slice(0, 10),
    availableToDate: new Date(end).toISOString().slice(0, 10), searchName: "H04 격리 복구 검증", depthProfile: "fast",
    candidateBudgetOverride: "1024", maxExperimentsOverride: "1024", maxRuntimeMinutesOverride: "1.25", stressEnabled: false, jitterEnabled: false });
  const create = await context.request.post(base, { data: operatorFormToCreateBody(form), headers: { "Idempotency-Key": "h04-lifecycle-" + Date.now() } });
  if (!create.ok()) throw new Error("Isolated create failed: " + create.status());
  const id = (await create.json()).data.id as string;
  const url = base + "/" + encodeURIComponent(id);
  const action = async (name: string) => { const r = await context.request.post(url + "/" + name); if (!r.ok()) throw new Error(name + " failed: " + r.status()); };
  const status = async () => { const r = await context.request.get(url); return (await r.json()).data as { status: string; completedIterations: number }; };
  try {
    await action("start"); await action("pause");
    let paused = await status();
    for (let i = 0; i < 30 && paused.status !== "paused"; i++) { await new Promise(r => setTimeout(r, 500)); paused = await status(); }
    await page.goto(origin + "/strategy-search?jobId=" + encodeURIComponent(id));
    await page.getByTestId("ss-v5-terminal").waitFor();
    if (paused.status !== "paused") throw new Error("Did not reach paused: " + paused.status);
    const before = paused.completedIterations;
    await new Promise(r => setTimeout(r, 1500));
    const stable = await status();
    if (stable.status !== "paused" || stable.completedIterations !== before) throw new Error("Paused count changed");
    await action("resume");
    let resumed = await status();
    for (let i = 0; i < 30 && resumed.status === "paused"; i++) { await new Promise(r => setTimeout(r, 500)); resumed = await status(); }
    await page.reload(); await page.getByTestId("ss-v5-terminal").waitFor();
    console.log(JSON.stringify({ pause: "stable", resume: resumed.status, refreshedSameJob: true }));
  } finally {
    const current = await status();
    if (["running", "paused", "pause_requested"].includes(current.status)) await action("cancel");
  }
} finally { await context.close(); await browser.close(); }
