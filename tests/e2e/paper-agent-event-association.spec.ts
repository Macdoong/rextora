import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { createUser } from "../../src/lib/rextora/auth/userStore";
import {
  activatePaperSession,
  getPaperSession,
  haltPaperSessionForRisk,
  preparePaperSession,
  resumePaperSession,
} from "../../src/lib/rextora/paper/paperSessionStore";
import { recordPersistedPaperRiskHalt } from "../../src/lib/rextora/paper/paperOperatorActivityRecovery";
import { createStrategy, ensureStrategyStore } from "../../src/lib/rextora/strategy/strategyStore";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const origin = "http://127.0.0.1:3100";

async function findAvailablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate a local test port");
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

test("Paper events stay on the owner conversation across daemon halt, restart, and a missing browser session", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  process.env.REXTORA_DATA_DIR = path.resolve(dataRoot);
  process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
  process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(dataRoot, "paper-sessions");
  process.env.REXTORA_AGENT_EVENTS_DIR = path.join(dataRoot, "agent-events");
  process.env.REXTORA_LIVE_APPROVED = "0";
  ensureStrategyStore();

  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const ownerUserId = ((await login.json()) as { data?: { user?: { userId?: string } } }).data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const agentSessionId = `agent_r53_paper_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const sessionPatch = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId: agentSessionId,
      updatedAt: new Date().toISOString(),
      entityMemory: emptyEntityMemory(),
      workspace: { currentPage: "/paper-trading", lastRoute: "/paper-trading" },
    },
    headers: { Origin: origin },
  });
  expect(sessionPatch.ok(), await sessionPatch.text()).toBe(true);

  const strategy = createStrategy({
    name: "[E2E] R53 Paper event association",
    ownerUserId,
    strategyType: "safe_params",
    timeframe: "15m",
  });
  const prepared = preparePaperSession({
    strategyId: strategy.id,
    ownerUserId,
    virtualBalance: 1_000,
    symbol: "BTCUSDT",
    timeframe: "15m",
  }, { rootDir: process.env.REXTORA_PAPER_SESSIONS_DIR });
  const paperOptions = { rootDir: process.env.REXTORA_PAPER_SESSIONS_DIR };
  activatePaperSession(prepared.id, paperOptions);

  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: "rextora.agent.v2.sessionId",
    value: agentSessionId,
  });
  await page.goto(`/paper-trading?sessionId=${encodeURIComponent(prepared.id)}`);
  await expect(page.getByTestId("paper-session-pause")).toBeVisible();
  await page.getByTestId("paper-session-pause").click();
  await expect(page.getByTestId("paper-session-resume")).toBeVisible();

  const resumed = resumePaperSession(prepared.id, paperOptions);
  expect(resumed.status).toBe("active");
  const halted = haltPaperSessionForRisk(prepared.id, "리스크 한도 위반", paperOptions);
  expect(halted.exchangeCalled).toBe(false);
  expect(recordPersistedPaperRiskHalt(halted)).toBe("recorded");
  expect(recordPersistedPaperRiskHalt({ ...halted, version: halted.version + 4 })).toBe("already_recorded");

  await page.reload();
  await expect(page.getByTestId("paper-risk-halt-control-reason")).toContainText("리스크 한도 위반");

  const eventRoot = path.join(dataRoot, "agent-events");
  const parkedEventRoot = path.join(dataRoot, `agent-events-parked-${randomUUID()}`);
  let stopCommitted = false;
  await page.route("**/api/rextora/paper/session/**", async (route) => {
    const request = route.request();
    if (stopCommitted || request.method() !== "POST") {
      await route.continue();
      return;
    }
    let action: string | undefined;
    try {
      action = (request.postDataJSON() as { action?: string }).action;
    } catch {
      action = undefined;
    }
    if (action !== "stop") {
      await route.continue();
      return;
    }
    stopCommitted = true;
    const originalAgentSessionId = (request.postDataJSON() as { agentSessionId?: string }).agentSessionId;
    fs.mkdirSync(eventRoot, { recursive: true });
    fs.renameSync(eventRoot, parkedEventRoot);
    fs.writeFileSync(eventRoot, "temporarily unavailable", "utf8");
    try {
      const response = await route.fetch({
        postData: JSON.stringify({
          ...(request.postDataJSON() as Record<string, unknown>),
          agentSessionId: undefined,
        }),
      });
      const body = await response.json() as { data?: { activityEventStatus?: string; session?: { exchangeCalled?: boolean } } };
      expect(response.ok()).toBe(true);
      expect(body.data?.activityEventStatus).toBe("pending");
      expect(body.data?.session?.exchangeCalled).toBe(false);
      expect(originalAgentSessionId).toBeTruthy();
    } finally {
      fs.unlinkSync(eventRoot);
      fs.renameSync(parkedEventRoot, eventRoot);
    }
    await route.abort("failed");
  });
  await page.getByTestId("paper-session-stop").click();
  expect(stopCommitted).toBe(true);
  await expect(page.getByTestId("paper-activity-event-pending")).toBeVisible();

  const recoveryPort = await findAvailablePort();
  const recoveryOrigin = `http://127.0.0.1:${recoveryPort}`;
  const recoveryServer = spawn(
    process.execPath,
    [path.join(process.cwd(), "node_modules/next/dist/bin/next"), "start", "-p", String(recoveryPort)],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        OPENAI_API_KEY: "",
        GEMINI_API_KEY: "",
        GOOGLE_API_KEY: "",
        REXTORA_LIVE_APPROVED: "0",
        REXTORA_DATA_DIR: path.resolve(dataRoot),
        REXTORA_STRATEGIES_DIR: path.join(dataRoot, "strategies"),
        REXTORA_PAPER_SESSIONS_DIR: path.join(dataRoot, "paper-sessions"),
        REXTORA_AGENT_EVENTS_DIR: eventRoot,
        REXTORA_E2E_DATA_ROOT_CLEANUP_TOKEN: "",
        NODE_OPTIONS: "",
      },
      stdio: "ignore",
    },
  );
  try {
    await expect.poll(async () => {
      if (recoveryServer.exitCode !== null) return 0;
      const response = await page.request.get(
        `${recoveryOrigin}/api/rextora/agent/session/events?sessionId=${encodeURIComponent(agentSessionId)}&limit=20`,
      ).catch(() => null);
      return response?.status() ?? 0;
    }, { timeout: 45_000, intervals: [250, 500, 1_000] }).toBe(200);
    const recovered = await page.request.get(
      `${recoveryOrigin}/api/rextora/agent/session/events?sessionId=${encodeURIComponent(agentSessionId)}&limit=20`,
    );
    expect(recovered.ok(), await recovered.text()).toBe(true);
    const recoveredBody = await recovered.json() as {
      data?: { events?: Array<{ type?: string; status?: string }>; integrity?: { status?: string } };
    };
    const types = recoveredBody.data?.events?.map((event) => event.type) ?? [];
    expect(types.filter((type) => type === "paper.paused")).toHaveLength(1);
    expect(types.filter((type) => type === "paper.risk_halted")).toHaveLength(1);
    expect(types.filter((type) => type === "paper.stopped")).toHaveLength(1);
    expect(types.indexOf("paper.paused")).toBeLessThan(types.indexOf("paper.risk_halted"));
    expect(types.indexOf("paper.risk_halted")).toBeLessThan(types.indexOf("paper.stopped"));
    expect(recoveredBody.data?.integrity?.status).toBe("complete");
  } finally {
    if (recoveryServer.exitCode === null) {
      const exited = once(recoveryServer, "exit");
      recoveryServer.kill("SIGTERM");
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5_000))]);
    }
  }

  await page.reload();
  await page.getByTestId("global-agent-fab").click();
  await page.getByTestId("agent-details-toggle").click();
  const feed = page.getByTestId("agent-lifecycle-event-feed");
  await expect(feed).toBeVisible();
  await expect(feed.getByText("모의매매 일시 정지")).toBeVisible();
  await expect(feed.getByText("모의매매 위험 한도 중지")).toBeVisible();
  await expect(feed.getByText("모의매매 중지")).toBeVisible();

  const unlinked = preparePaperSession({
    strategyId: strategy.id,
    ownerUserId,
    virtualBalance: 1_000,
    symbol: "ETHUSDT",
    timeframe: "15m",
  }, paperOptions);
  activatePaperSession(unlinked.id, paperOptions);
  const unlinkedPause = await page.request.post(`${origin}/api/rextora/paper/session/${encodeURIComponent(unlinked.id)}`, {
    data: {
      action: "pause",
      strategyId: strategy.id,
      idempotencyKey: `r53-unlinked-pause-${unlinked.id}`,
    },
    headers: { Origin: origin },
  });
  expect(unlinkedPause.ok(), await unlinkedPause.text()).toBe(true);
  const unlinkedBody = await unlinkedPause.json() as { data?: { activityEventStatus?: string } };
  expect(unlinkedBody.data?.activityEventStatus).toBe("not_linked");
  const ownerEvents = await page.request.get(
    `${origin}/api/rextora/agent/session/events?sessionId=${encodeURIComponent(agentSessionId)}&limit=20`,
  );
  expect(ownerEvents.ok()).toBe(true);
  const ownerEventBody = await ownerEvents.json() as { data?: { events?: Array<{ type?: string }> } };
  expect(ownerEventBody.data?.events?.filter((event) => event.type === "paper.paused")).toHaveLength(1);

  const otherUsername = `r53_other_${randomUUID().slice(0, 8)}`;
  const otherPassword = "r53-other-pass-9f3a";
  await createUser({
    username: otherUsername,
    displayName: "R53 다른 소유자",
    role: "operator",
    password: otherPassword,
  });
  const otherContext = await browser.newContext();
  const otherPage = await otherContext.newPage();
  const otherLogin = await otherPage.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: otherUsername, password: otherPassword },
    headers: { Origin: origin },
  });
  expect(otherLogin.ok(), await otherLogin.text()).toBe(true);
  const foreignEvents = await otherPage.request.get(
    `${origin}/api/rextora/agent/session/events?sessionId=${encodeURIComponent(agentSessionId)}&limit=20`,
  );
  expect(foreignEvents.ok(), await foreignEvents.text()).toBe(true);
  const foreignBody = await foreignEvents.json() as { data?: { events?: unknown[] } };
  expect(foreignBody.data?.events ?? []).toEqual([]);
  const foreignPaper = await otherPage.request.get(
    `${origin}/api/rextora/paper/session/${encodeURIComponent(prepared.id)}`,
    { headers: { Origin: origin } },
  );
  expect(foreignPaper.ok()).toBe(false);
  expect(await foreignPaper.text()).not.toContain(prepared.id);
  await otherContext.close();

  const stored = getPaperSession(prepared.id, paperOptions);
  expect(stored?.exchangeCalled).toBe(false);
  expect(stored?.ownerUserId).toBe(ownerUserId);
  await page.request.post(`${origin}/api/rextora/paper/session/${encodeURIComponent(unlinked.id)}`, {
    data: {
      action: "stop",
      strategyId: strategy.id,
      stopReason: "r53_unlinked_cleanup",
      idempotencyKey: `r53-unlinked-stop-${unlinked.id}`,
    },
    headers: { Origin: origin },
  });
});
