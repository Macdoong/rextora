import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { createStrategy, ensureStrategyStore } from "../../src/lib/rextora/strategy/strategyStore";
import {
  activatePaperSession,
  getActivePaperSession,
  preparePaperSession,
} from "../../src/lib/rextora/paper/paperSessionStore";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const origin = "http://127.0.0.1:3100";
let activeFixture: { id: string; strategyId: string } | null = null;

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

test.afterEach(async ({ page }) => {
  const current = activeFixture;
  activeFixture = null;
  if (!current) return;
  await page.request.post(`${origin}/api/rextora/paper/session/${encodeURIComponent(current.id)}`, {
    data: {
      action: "stop",
      strategyId: current.strategyId,
      stopReason: "isolated_operator_event_test_complete",
      idempotencyKey: `operator-event-cleanup-${current.id}`,
    },
    headers: { Origin: origin },
  });
});

test("a direct Paper UI pause appears in the owner's AI lifecycle feed", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  process.env.REXTORA_DATA_DIR = path.resolve(dataRoot);
  process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
  process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(dataRoot, "paper-sessions");
  process.env.REXTORA_AGENT_EVENTS_DIR = path.join(dataRoot, "agent-events");
  ensureStrategyStore();
  expect(getActivePaperSession({ rootDir: process.env.REXTORA_PAPER_SESSIONS_DIR })).toBeNull();

  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const ownerUserId = ((await login.json()) as { data?: { user?: { userId?: string } } }).data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const agentSessionId = `agent_paper_operator_${randomUUID().replaceAll("-", "")}`;
  const sessionPatch = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId: agentSessionId,
      updatedAt: new Date().toISOString(),
      entityMemory: emptyEntityMemory(),
      workspace: { currentPage: "/paper-trading", lastRoute: "/paper-trading" },
    },
  });
  expect(sessionPatch.ok(), await sessionPatch.text()).toBe(true);

  const strategy = createStrategy({
    name: "[E2E] direct Paper operator activity",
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
  activeFixture = { id: prepared.id, strategyId: strategy.id };
  activatePaperSession(prepared.id, { rootDir: process.env.REXTORA_PAPER_SESSIONS_DIR });

  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: "rextora.agent.v2.sessionId",
    value: agentSessionId,
  });
  await page.goto(`/paper-trading?sessionId=${encodeURIComponent(prepared.id)}`);
  await expect(page.getByTestId("paper-session-pause")).toBeVisible();
  let responseDroppedAfterCommit = false;
  await page.route("**/api/rextora/paper/session/**", async (route) => {
    const request = route.request();
    if (responseDroppedAfterCommit || request.method() !== "POST") {
      await route.continue();
      return;
    }
    let action: string | undefined;
    try {
      action = (request.postDataJSON() as { action?: string }).action;
    } catch {
      action = undefined;
    }
    if (action !== "pause") {
      await route.continue();
      return;
    }
    responseDroppedAfterCommit = true;
    const eventRoot = path.join(dataRoot, "agent-events");
    const parkedEventRoot = path.join(dataRoot, `agent-events-parked-${randomUUID()}`);
    fs.mkdirSync(eventRoot, { recursive: true });
    fs.renameSync(eventRoot, parkedEventRoot);
    fs.writeFileSync(eventRoot, "temporarily unavailable", "utf8");
    let response: Awaited<ReturnType<typeof route.fetch>>;
    try {
      response = await route.fetch();
      const body = await response.json() as {
        data?: Record<string, unknown>;
        [key: string]: unknown;
      };
      expect(body.data?.activityEventStatus).toBe("pending");
      expect(response.ok()).toBe(true);
    } finally {
      fs.unlinkSync(eventRoot);
      fs.renameSync(parkedEventRoot, eventRoot);
    }
    // The Paper transition and lifecycle event commit on the server, but the
    // activity append fails and then the browser loses the acknowledgment.
    await route.abort("failed");
  });
  await page.getByTestId("paper-session-pause").click();
  expect(responseDroppedAfterCommit).toBe(true);
  await expect(page.getByTestId("paper-session-pause")).toBeDisabled();
  await expect(page.getByTestId("paper-activity-event-pending")).toBeVisible();
  await expect(page.getByTestId("paper-session-resume")).toBeDisabled();
  await expect(page.getByTestId("paper-activity-event-retry-persistence"))
    .toContainText("확인 요청을 이 브라우저에 보관했습니다");
  await page.reload();
  await expect(page.getByTestId("paper-activity-event-pending")).toBeVisible();
  await expect(page.getByTestId("paper-activity-event-retry"))
    .toBeEnabled();
  const recoveryPort = await findAvailablePort();
  const recoveryOrigin = `http://127.0.0.1:${recoveryPort}`;
  const recoveryServer = spawn(
    process.execPath,
    [path.join(process.cwd(), "node_modules/next/dist/bin/next"), "start", "-p", String(recoveryPort)],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        REXTORA_DATA_DIR: path.resolve(dataRoot),
        REXTORA_STRATEGIES_DIR: path.join(dataRoot, "strategies"),
        REXTORA_PAPER_SESSIONS_DIR: path.join(dataRoot, "paper-sessions"),
        REXTORA_AGENT_EVENTS_DIR: path.join(dataRoot, "agent-events"),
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
    const recoveredEvents = await page.request.get(
      `${recoveryOrigin}/api/rextora/agent/session/events?sessionId=${encodeURIComponent(agentSessionId)}&limit=20`,
    );
    expect(recoveredEvents.ok(), await recoveredEvents.text()).toBe(true);
    const recoveredBody = await recoveredEvents.json() as {
      data?: { events?: Array<{ type?: string; status?: string }>; integrity?: { status?: string } };
    };
    expect(
      recoveredBody.data?.events?.filter((event) => event.type === "paper.paused"),
      JSON.stringify(recoveredBody),
    ).toHaveLength(1);
    expect(recoveredBody.data?.integrity?.status).toBe("complete");
  } finally {
    if (recoveryServer.exitCode === null) {
      const exited = once(recoveryServer, "exit");
      recoveryServer.kill("SIGTERM");
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5_000))]);
    }
  }
  await page.getByTestId("paper-activity-event-retry").click();
  await expect(page.getByTestId("paper-activity-event-pending")).toHaveCount(0);

  await page.getByTestId("global-agent-fab").click();
  await page.getByTestId("agent-details-toggle").click();
  const feed = page.getByTestId("agent-lifecycle-event-feed");
  await expect(feed).toBeVisible();
  await expect(feed.getByText("모의매매 일시 정지")).toBeVisible();

  const events = await page.request.get(
    `${origin}/api/rextora/agent/session/events?sessionId=${encodeURIComponent(agentSessionId)}&limit=20`,
  );
  expect(events.ok(), await events.text()).toBe(true);
  const body = await events.json() as { data?: { events?: Array<{ type?: string; status?: string }> } };
  expect(body.data?.events?.filter((event) => event.type === "paper.paused")).toHaveLength(1);
  expect(body.data?.events).toEqual(expect.arrayContaining([
    expect.objectContaining({ type: "paper.paused", status: "paused" }),
  ]));
});
