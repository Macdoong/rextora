import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { createUser, getUserByUsername } from "../../src/lib/rextora/auth/userStore";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const LEGACY_ID_1 = "paper_d7b237b2-1c12-40c7-aa2a-d1a44fbea748";
const OP_USERNAME = "step02d_operator";
const OP_PASSWORD = "step02d-op-pass-9f3a";

test.describe("STEP_02_D Paper ownership quarantine and data-state presentation", () => {
  test("quarantines ownerless legacy Paper record for both CEO and non-admin and distinguishes failure vs empty", async ({
    page,
    browser,
  }) => {
    const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
    expect(dataRoot).toBeTruthy();

    if (!getUserByUsername(OP_USERNAME)) {
      createUser({
        username: OP_USERNAME,
        displayName: "Step02D Operator",
        role: "operator",
        password: OP_PASSWORD,
      });
    }

    const paperDir = path.join(dataRoot!, "paper-sessions");
    fs.mkdirSync(paperDir, { recursive: true });
    const now = "2026-09-09T01:11:13.353Z";
    const legacyRecord = {
      schemaVersion: 2,
      sessionId: LEGACY_ID_1,
      id: LEGACY_ID_1,
      strategyId: "custom_legacy_e2e",
      strategyHash: "hash_legacy_e2e",
      paramsHash: "params_legacy_e2e",
      sourceParamsHash: null,
      sourceResearchJobId: null,
      sourceTrialIteration: null,
      backtestRunId: null,
      backtestResultId: null,
      linkedJobId: null,
      strategyName: "Legacy Quarantined E2E Session",
      displayAliasSnapshot: null,
      displayNameSnapshot: null,
      status: "stopped",
      mode: "paper",
      exchangeCalled: false,
      symbol: "BTCUSDT",
      timeframe: "15m",
      createdAt: "2026-09-08T06:55:54.918Z",
      startedAt: "2026-09-08T06:56:00.904Z",
      pausedAt: null,
      resumedAt: null,
      stoppedAt: now,
      updatedAt: now,
      heartbeatAt: now,
      stopReason: "legacy_stop",
      lastError: null,
      version: 1,
      virtualBalance: 10000,
      realizedPnl: 0,
      unrealizedPnl: 0,
      tradeCount: 0,
      signalCount: 0,
      drawdown: 0,
    };
    const legacyFile = path.join(paperDir, `${LEGACY_ID_1}.json`);
    const legacyContent = JSON.stringify(legacyRecord, null, 2);
    fs.writeFileSync(legacyFile, legacyContent);
    const indexFile = path.join(paperDir, "index.json");
    const indexData = fs.existsSync(indexFile)
      ? (JSON.parse(fs.readFileSync(indexFile, "utf8")) as {
          version: 1;
          updatedAt: string;
          sessions: Array<Record<string, unknown>>;
        })
      : { version: 1 as const, updatedAt: now, sessions: [] };
    if (!indexData.sessions.some((s) => s.id === LEGACY_ID_1)) {
      indexData.sessions.push({
        id: LEGACY_ID_1,
        strategyId: "custom_legacy_e2e",
        status: "stopped",
        updatedAt: now,
      });
    }
    fs.writeFileSync(indexFile, JSON.stringify(indexData, null, 2));

    const origin = "http://127.0.0.1:3100";

    // CEO login and verify ownershipSummary notice while excluding quarantined session
    const ceoLogin = await page.request.post(`${origin}/api/rextora/auth/login`, {
      data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
      headers: { Origin: origin },
    });
    expect(ceoLogin.ok()).toBe(true);

    const ceoListRes = await page.request.get(`${origin}/api/rextora/paper/session`);
    expect(ceoListRes.status()).toBe(200);
    const ceoListJson = (await ceoListRes.json()) as {
      data?: {
        sessions?: Array<{ id: string }>;
        ownershipSummary?: { status?: string; unverifiedRecordCount?: number };
      };
    };
    expect(ceoListJson.data?.sessions?.some((s) => s.id === LEGACY_ID_1)).toBe(false);
    expect(ceoListJson.data?.ownershipSummary?.status).toBe("ownership_unverified");
    expect((ceoListJson.data?.ownershipSummary?.unverifiedRecordCount ?? 0) >= 1).toBe(true);

    await page.goto("/paper-trading");
    await expect(page.getByTestId("paper-ownership-unverified-notice")).toBeVisible();
    await expect(page.locator("body")).not.toContainText("Legacy Quarantined E2E Session");

    // Non-admin operator gets 404 on direct legacy lookup and no existence leak
    const opContext = await browser.newContext();
    try {
      const opLogin = await opContext.request.post(`${origin}/api/rextora/auth/login`, {
        data: { username: OP_USERNAME, password: OP_PASSWORD },
        headers: { Origin: origin },
      });
      expect(opLogin.ok()).toBe(true);
      const opDetail = await opContext.request.get(
        `${origin}/api/rextora/paper/session/${LEGACY_ID_1}`,
      );
      expect(opDetail.status()).toBe(404);
      const opList = await opContext.request.get(`${origin}/api/rextora/paper/session`);
      const opListJson = (await opList.json()) as {
        data?: {
          sessions?: Array<{ id: string }>;
          ownershipSummary?: { status?: string; unverifiedRecordCount?: number };
        };
      };
      expect(opListJson.data?.sessions?.some((s) => s.id === LEGACY_ID_1)).toBe(false);
      expect(opListJson.data?.ownershipSummary).toMatchObject({
        status: "verified",
        unverifiedRecordCount: 0,
      });
    } finally {
      await opContext.close();
    }

    // Persisted legacy file unchanged byte-for-byte
    expect(fs.readFileSync(legacyFile, "utf8")).toBe(legacyContent);

    // Failed API response displays unavailable state (not empty state)
    await page.route("**/api/rextora/paper/session", async (route) => {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, error: "paper unavailable" }),
      });
    });
    await page.goto("/paper-trading");
    await expect(page.getByTestId("paper-sessions-unavailable")).toBeVisible();

    // Valid empty API response hides unavailable banner
    await page.unroute("**/api/rextora/paper/session");
    await page.route("**/api/rextora/paper/session", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            sessions: [],
            active: null,
            ownershipSummary: {
              status: "verified",
              unverifiedRecordCount: 0,
              messageKo: null,
            },
          },
        }),
      });
    });
    await page.goto("/paper-trading");
    await expect(page.getByTestId("paper-sessions-unavailable")).toHaveCount(0);
    await expect(page.getByTestId("paper-ownership-unverified-notice")).toHaveCount(0);
  });

  test("enforces unauthenticated 401 and renders Strategy Search and Research Results without 5xx or page errors", async ({
    page,
    browser,
  }) => {
    const origin = "http://127.0.0.1:3100";
    const anon = await browser.newContext();
    try {
      for (const apiPath of [
        "/api/rextora/paper/session",
        "/api/rextora/strategy-search",
        "/api/rextora/backtest/run",
      ]) {
        const res = await anon.request.get(`${origin}${apiPath}`);
        expect(res.status(), `expected 401 for unauth ${apiPath}`).toBe(401);
      }
    } finally {
      await anon.close();
    }

    const server5xx: string[] = [];
    const pageErrors: string[] = [];
    page.on("response", (res) => {
      if (
        res.url().includes("/api/rextora/") &&
        !res.url().includes("/api/rextora/market/catalog") &&
        res.status() >= 500
      ) {
        server5xx.push(`${res.status()} ${res.url()}`);
      }
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
      data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
      headers: { Origin: origin },
    });
    expect(login.ok()).toBe(true);

    for (const routePath of ["/strategy-search", "/results"]) {
      const response = await page.goto(`${origin}${routePath}`);
      expect(response?.status(), `unexpected status for ${routePath}`).toBeLessThan(400);
      await expect(page.locator("body")).not.toBeEmpty();
    }
    expect(server5xx).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("renders Backtest workbench and serves strategies and run list without 5xx or page errors", async ({
    page,
  }) => {
    const origin = "http://127.0.0.1:3100";
    const server5xx: string[] = [];
    const pageErrors: string[] = [];
    page.on("response", (res) => {
      if (
        res.url().includes("/api/rextora/") &&
        !res.url().includes("/api/rextora/market/catalog") &&
        res.status() >= 500
      ) {
        server5xx.push(`${res.status()} ${res.url()}`);
      }
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
      data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
      headers: { Origin: origin },
    });
    expect(login.ok()).toBe(true);

    const [strategiesRes, runsRes] = await Promise.all([
      page.request.get(`${origin}/api/rextora/strategies`),
      page.request.get(`${origin}/api/rextora/backtest/run`),
    ]);
    expect(strategiesRes.status()).toBeLessThan(500);
    expect(runsRes.status()).toBeLessThan(500);

    const pageRes = await page.goto(`${origin}/backtest`);
    expect(pageRes?.status()).toBeLessThan(400);
    await expect(page.locator("body")).not.toBeEmpty();
    expect(server5xx).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("distinguishes unknown counts from valid zero counts on Dashboard execution monitor", async ({
    page,
  }) => {
    const origin = "http://127.0.0.1:3100";
    const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
      data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
      headers: { Origin: origin },
    });
    expect(login.ok()).toBe(true);

    await page.route("**/api/rextora/first-run", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            mode: "SETUP_COMPLETE",
            evidenceReadStatus: "available",
            setupDismissed: true,
            setupCompleted: true,
          },
        }),
      });
    });

    await page.route("**/api/rextora/trading/dashboard", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            status: {
              positions: [],
              operations: {},
              lastUpdatedAt: new Date().toISOString(),
            },
          },
        }),
      });
    });
    await page.goto(`${origin}/dashboard`);
    await page.getByRole("tab", { name: "포지션 · 실행" }).click();
    const monitor = page.getByTestId("operator-execution-monitor");
    await expect(monitor).toBeVisible();
    await expect(monitor).toContainText("미확인");

    await page.unroute("**/api/rextora/trading/dashboard");
    await page.route("**/api/rextora/trading/dashboard", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          data: {
            status: {
              positions: [],
              operations: {
                watchedSymbolCount: 0,
                eligibleCandidateCount: 0,
                openPositionCount: 0,
              },
              lastUpdatedAt: new Date().toISOString(),
            },
          },
        }),
      });
    });
    await page.goto(`${origin}/dashboard`);
    await page.getByRole("tab", { name: "포지션 · 실행" }).click();
    await expect(monitor).toBeVisible();
    await expect(monitor).not.toContainText("미확인");
    await expect(monitor).toContainText("0");
  });
});
