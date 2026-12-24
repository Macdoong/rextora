import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { AUTH_SESSION_COOKIE } from "../../src/lib/rextora/auth/authTypes";
import { createSession } from "../../src/lib/rextora/auth/sessionStore";

const fixtureStrategy = {
  id: "phase07i-fixture-strategy",
  name: "격리 fixture 전략",
  type: "사용자",
  paramsHash: "fixture-hash",
  symbols: ["BTCUSDT"],
  timeframe: "15m",
  sourceStatus: "user_created",
  description: "fixture only",
  params: {},
  createdAt: "2026-12-22T00:00:00.000Z",
};
const fixtureLongStrategy = {
  ...fixtureStrategy,
  id: "phase07i-fixture-long-strategy",
  name: "격리 fixture 긴 이름 전략 — BTCUSDT 15분봉 추세·변동성 필터 세부 구성 확인용",
};

const fixtureJob = (id: string, searchName: string, isArchived = false) => ({
  id,
  searchName,
  status: "completed",
  completionReason: null,
  qualifiedCount: null,
  uniqueEvaluatedCount: null,
  registeredCount: null,
  elapsedMs: null,
  symbols: ["BTCUSDT"],
  timeframe: "15m",
  createdAt: "2026-12-22T00:00:00.000Z",
  updatedAt: "2026-12-22T00:00:00.000Z",
  isArchived,
});

function snapshot(directory: string): Array<{ path: string; hash: string; mtimeMs: number }> {
  const items: Array<{ path: string; hash: string; mtimeMs: number }> = [];
  const visit = (current: string) => {
    if (!fs.existsSync(current)) return;
    for (const item of fs.readdirSync(current, { withFileTypes: true })) {
      const fullPath = path.join(current, item.name);
      if (item.isDirectory()) visit(fullPath);
      else if (item.isFile()) {
        items.push({
          path: path.relative(directory, fullPath),
          hash: createHash("sha256").update(fs.readFileSync(fullPath)).digest("hex"),
          mtimeMs: fs.statSync(fullPath).mtimeMs,
        });
      }
    }
  };
  visit(directory);
  return items.sort((a, b) => a.path.localeCompare(b.path));
}

test("PHASE 07-I renders safe Results views with fixture-only network and screenshots", async ({ page, context, baseURL }) => {
  const origin = baseURL ?? "http://127.0.0.1:3100";
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  const artifactDir = process.env.PHASE07I_EVIDENCE_DIR;
  if (!dataRoot || !artifactDir) throw new Error("Isolated E2E data and evidence directories are required");
  fs.mkdirSync(artifactDir, { recursive: true });

  const userStore = JSON.parse(fs.readFileSync(path.join(dataRoot, "auth-users.json"), "utf8")) as {
    users?: Array<{ username: string; userId: string }>;
  };
  const user = userStore.users?.find((row) => row.username === "temp_ceo");
  if (!user) throw new Error("Fixture CEO is unavailable");
  // Seed a disposable fixture session directly; this test never calls the login API.
  const session = createSession(user.userId);
  await context.addCookies([{
    name: AUTH_SESSION_COOKIE,
    value: session.token,
    url: origin,
    httpOnly: true,
    secure: false,
    sameSite: "Lax",
  }]);

  const requests: Array<{ method: string; path: string }> = [];
  const runtimeErrors: string[] = [];
  let storageFixtureMode: "current_complete" | "historical_complete" | "current_partial" | "historical_partial" | "unavailable" = "historical_partial";
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/rextora/")) {
      requests.push({ method: request.method(), path: `${url.pathname}${url.search}` });
    }
  });
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") runtimeErrors.push(`console: ${message.text()}`);
  });

  await page.route("**/api/rextora/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== "GET") {
      await route.fulfill({ status: 405, contentType: "application/json", body: JSON.stringify({ ok: false }) });
      return;
    }
    if (url.pathname === "/api/rextora/strategy-search/storage-summary") {
      const complete = storageFixtureMode === "current_complete" || storageFixtureMode === "historical_complete";
      const unavailable = storageFixtureMode === "unavailable";
      const historical = storageFixtureMode === "historical_complete" || storageFixtureMode === "historical_partial";
      await route.fulfill({ json: {
        ok: true,
        data: {
          totalJobs: complete ? 11 : null,
          activeJobs: complete ? 8 : null,
          archivedJobs: complete ? 3 : null,
          totalTrialFiles: complete ? 101 : null,
          top10Files: complete ? 11 : null,
          totalBytes: complete ? 4096 : null,
          inventoryComplete: complete,
          rawTrialRetentionPolicy: null,
          cache: {
            state: unavailable ? "unavailable" : historical ? "stale" : complete ? "complete" : "partial",
            reason: unavailable ? "missing" : complete ? "snapshot" : "legacy_partial",
            asOf: storageFixtureMode === "current_partial" || unavailable ? null : "2026-12-21T00:17:07.000Z",
            lookupMs: 1,
            cachedDirectories: storageFixtureMode === "historical_partial" ? 265 : storageFixtureMode === "current_partial" ? null : null,
            cachedTrialFiles: storageFixtureMode === "historical_partial" ? 2_003_034 : storageFixtureMode === "current_partial" ? 0 : null,
            cachedTrialBytes: storageFixtureMode === "historical_partial" ? 1_565_541_511 : null,
          },
        },
      } });
      return;
    }
    if (url.pathname === "/api/rextora/strategies" && url.searchParams.get("readOnlyPage") === "1") {
      await route.fulfill({ json: { ok: true, data: { items: [fixtureStrategy, fixtureLongStrategy], nextCursor: null, scanned: 2 } } });
      return;
    }
    if (url.pathname === "/api/rextora/strategy-search" && url.searchParams.get("readOnlyPage") === "1") {
      const requestedJobId = url.searchParams.get("jobId");
      if (requestedJobId) {
        await route.fulfill({ json: { ok: true, data: fixtureJob(requestedJobId, "선택된 격리 fixture") } });
        return;
      }
      const archivedOnly = url.searchParams.get("archivedOnly") === "true";
      const jobs = archivedOnly
        ? [fixtureJob("phase07i-fixture-archived", "격리 보관 fixture", true)]
        : [fixtureJob("phase07i-fixture-result", "격리 Results fixture")];
      await route.fulfill({ json: { ok: true, data: { jobs, nextCursor: null, scanned: jobs.length } } });
      return;
    }
    await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ ok: false, error: "unexpected request blocked by fixture test" }) });
  });

  const before = snapshot(dataRoot);
  const screenshot = async (filename: string) => {
    await page.evaluate(() => {
      let badge = document.getElementById("phase07i-fixture-evidence");
      if (!badge) {
        badge = document.createElement("div");
        badge.id = "phase07i-fixture-evidence";
        badge.textContent = "격리 fixture · 실제 운영 화면 아님";
        Object.assign(badge.style, {
          position: "fixed", top: "7px", left: "50%", transform: "translateX(-50%)", zIndex: "2147483647",
          padding: "5px 8px", borderRadius: "8px", color: "#ffffff",
          background: "#7c2d12", border: "1px solid #fdba74", font: "600 11px sans-serif",
          boxShadow: "0 2px 12px rgba(0,0,0,.35)",
        });
        document.body.appendChild(badge);
      }
    });
    await page.screenshot({ path: path.join(artifactDir, filename), animations: "disabled" });
  };

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/results/safe-read?tab=summary");
  await expect(page.getByTestId("read-only-verification-banner")).toBeVisible();
  await expect(page.getByTestId("results-section-nav")).toBeVisible();
  await screenshot("01-results-desktop-1440x900.png");
  expect(requests.filter((request) => request.path === "/api/rextora/strategy-search?readOnlyPage=1&limit=40")).toHaveLength(1);
  expect(requests.some((request) => request.path.includes("results-summary"))).toBe(false);
  await page.getByLabel("연구 기록").selectOption("phase07i-fixture-result");
  await expect.poll(() => requests.filter((request) => request.path.includes("jobId=phase07i-fixture-result")).length).toBe(1);
  expect(requests.some((request) => request.path.includes("results-summary"))).toBe(false);

  await page.getByTestId("nav-results-storage-summary").click();
  await expect(page.getByTestId("storage-aggregate-status")).toBeVisible();
  await expect(page.getByTestId("storage-card-totalBytes")).toContainText("1.46 GiB");
  await expect(page.getByTestId("storage-card-totalTrialFiles")).toContainText("2,003,034");
  await expect(page.getByText("과거 탐색 데이터 정리", { exact: true })).toHaveCount(0);
  await screenshot("02-storage-desktop-1440x900.png");

  const reloadStorageFixture = async (mode: typeof storageFixtureMode, state: string) => {
    storageFixtureMode = mode;
    await page.getByRole("button", { name: "저장 상태 조회" }).click();
    await expect(page.getByTestId("storage-aggregate-status")).toHaveAttribute("data-state", state);
  };
  await reloadStorageFixture("current_complete", "current_complete");
  await expect(page.getByTestId("storage-card-totalBytes")).toContainText("4.00 KiB");
  await expect(page.getByTestId("storage-aggregate-status")).toContainText("현재 검증 완료 집계");
  await reloadStorageFixture("historical_complete", "historical_complete");
  await expect(page.getByTestId("storage-aggregate-status")).toContainText("현재 값 아님");
  await reloadStorageFixture("current_partial", "current_partial");
  await expect(page.getByTestId("storage-card-totalTrialFiles")).toContainText("0");
  await expect(page.getByTestId("storage-aggregate-status")).toContainText("현재 부분 집계");
  await reloadStorageFixture("unavailable", "unavailable");
  await expect(page.getByTestId("storage-card-totalJobs")).toContainText("미확인");
  await reloadStorageFixture("historical_partial", "historical_partial");
  await expect(page.getByTestId("storage-card-totalBytes")).toContainText("1.46 GiB");

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByTestId("storage-aggregate-status")).toBeVisible();
  await screenshot("03-storage-laptop-1280x800.png");

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId("nav-results-section-library").click();
  await expect(page.getByTestId("result-card-phase07i-fixture-strategy")).toBeVisible();
  await expect(page.getByTestId("library-metadata-phase07i-fixture-strategy")).toContainText("유형 사용자 · 시장 BTCUSDT · 시간봉 15분봉 · 출처 사용자 전략");
  await expect(page.getByText(fixtureLongStrategy.name, { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: fixtureStrategy.name, exact: true })).toBeVisible();
  await expect(page.getByTestId("library-original-name")).toContainText(fixtureStrategy.name);
  await expect(page.getByTestId("raw-trial-preview")).toHaveCount(0);
  await expect(page.getByText("백테스트 화면 열기", { exact: true })).toHaveCount(0);
  await screenshot("04-vault-desktop-1440x900.png");

  await page.getByTestId("nav-results-section-history").click();
  await page.getByTestId("history-view-archived").click();
  await expect(page.getByTestId("history-row-phase07i-fixture-archived")).toBeVisible();
  await expect(page.getByTestId("history-view-archived")).toContainText("보관됨 (1)");
  await expect(page.getByTestId("history-archived-count-status")).toContainText("1건");
  await screenshot("05-archived-history-desktop-1440x900.png");

  await page.getByTestId("nav-results-storage-summary").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("storage-card-totalBytes")).toBeVisible();
  const storageOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(storageOverflow).toBe(false);
  await screenshot("06-storage-mobile-390x844.png");

  await page.getByTestId("nav-results-section-outcome").click();
  await expect(page.getByTestId("read-only-verification-banner")).toBeVisible();
  const resultsOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(resultsOverflow).toBe(false);
  await screenshot("07-results-mobile-390x844.png");

  await context.clearCookies();
  await page.goto("/results/safe-read");
  await expect(page).toHaveURL(/\/login(?:\?|$)/);

  const after = snapshot(dataRoot);
  expect(after).toEqual(before);
  expect(runtimeErrors).toEqual([]);
  expect(requests.length).toBeGreaterThan(0);
  for (const request of requests) {
    expect(request.method).toBe("GET");
    expect(request.path).not.toContain("deletion-impact");
    expect(request.path).not.toContain("/api/rextora/agent/session");
    if (request.path.startsWith("/api/rextora/strategy-search?") || request.path.startsWith("/api/rextora/strategies?")) {
      expect(new URL(`http://fixture${request.path}`).searchParams.get("readOnlyPage")).toBe("1");
    }
  }
  expect(requests.some((request) => request.method !== "GET" && request.path.includes("/api/rextora/auth/login"))).toBe(false);
  fs.writeFileSync(path.join(artifactDir, "network-requests.json"), JSON.stringify({ requests, runtimeErrors, fixture: true }, null, 2));
  fs.writeFileSync(path.join(artifactDir, "readonly-store-snapshot.json"), JSON.stringify({ before, after, unchanged: true }, null, 2));
});
