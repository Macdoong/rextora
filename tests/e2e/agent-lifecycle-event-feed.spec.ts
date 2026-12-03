import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { appendAgentEvent } from "../../src/lib/rextora/agent/v2/events/eventStore";
import { resolveOwnedAgentSessionId } from "../../src/lib/rextora/agent/v2/session/sessionPersistence";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

const spawnedServers = new Set<ChildProcess>();

async function stopSpawnedServer(server: ChildProcess): Promise<void> {
  if (server.exitCode !== null || server.signalCode !== null) return;
  server.kill("SIGTERM");
  await Promise.race([
    new Promise<void>((resolve) => server.once("exit", () => resolve())),
    new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
  ]);
  if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL");
}

test.afterEach(async () => {
  await Promise.all([...spawnedServers].map(stopSpawnedServer));
  spawnedServers.clear();
});

test("AI Desk displays owner-scoped persisted lifecycle events without internal identifiers", async ({ page }) => {
  const dataRoot = process.env.REXTORA_E2E_DATA_ROOT;
  if (!dataRoot) throw new Error("REXTORA_E2E_DATA_ROOT is required");
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  process.env.REXTORA_DATA_DIR = dataRoot;
  process.env.REXTORA_AGENT_EVENTS_DIR = path.join(dataRoot, "agent-events");

  const origin = "http://127.0.0.1:3100";
  const login = await page.request.post(`${origin}/api/rextora/auth/login`, {
    data: { username: E2E_CEO_USERNAME, password: E2E_CEO_PASSWORD },
    headers: { Origin: origin },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const ownerUserId = ((await login.json()) as { data?: { user?: { userId?: string } } }).data?.user?.userId;
  expect(ownerUserId).toBeTruthy();

  const sessionId = `agent_event_feed_${randomUUID().replaceAll("-", "")}`;
  const ownedSessionId = resolveOwnedAgentSessionId(sessionId, ownerUserId!);
  const sessionPatch = await page.request.patch(`${origin}/api/rextora/agent/session`, {
    data: {
      sessionId,
      updatedAt: new Date().toISOString(),
      entityMemory: emptyEntityMemory(),
      workspace: { currentPage: "/ai-desk", lastRoute: "/ai-desk" },
    },
  });
  expect(sessionPatch.ok(), await sessionPatch.text()).toBe(true);

  const firstEventId = `event_${randomUUID().replaceAll("-", "")}`;
  appendAgentEvent({
    eventId: firstEventId,
    type: "search.started",
    sessionId: ownedSessionId,
    entityId: "internal-job-secret-marker",
    taskId: "internal-task-secret-marker",
    at: new Date().toISOString(),
    source: "reconciliation",
    payload: { status: "running", progress: 4, privateField: "internal-payload-secret-marker" },
  });

  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: "rextora.agent.v2.sessionId",
    value: sessionId,
  });
  await page.goto("/ai-desk");
  const feed = page.getByTestId("agent-lifecycle-event-feed");
  await expect(feed).toBeVisible();
  await expect(feed.getByText("탐색 시작")).toBeVisible();
  await expect(feed).not.toContainText("internal-job-secret-marker");
  await expect(feed).not.toContainText("internal-task-secret-marker");
  await expect(feed).not.toContainText("internal-payload-secret-marker");

  appendAgentEvent({
    eventId: `event_${randomUUID().replaceAll("-", "")}`,
    type: "search.progress",
    sessionId: ownedSessionId,
    entityId: "internal-job-secret-marker",
    taskId: "internal-task-secret-marker",
    at: new Date(Date.now() + 1).toISOString(),
    source: "reconciliation",
    payload: { status: "running", progress: 7 },
  });
  await expect(feed.getByText("탐색 진행 · 7회 평가 완료")).toBeVisible();

  const apiResponse = await page.request.get(
    `${origin}/api/rextora/agent/session/events?sessionId=${encodeURIComponent(sessionId)}&afterEventId=${encodeURIComponent(firstEventId)}&limit=10`,
  );
  expect(apiResponse.ok(), await apiResponse.text()).toBe(true);
  const pageBody = await apiResponse.json() as {
    data?: { events?: Array<{ type?: string; progress?: number }> };
  };
  expect(pageBody.data?.events).toEqual([{ eventId: expect.any(String), type: "search.progress", occurredAt: expect.any(String), status: "running", progress: 7 }]);
  const apiText = JSON.stringify(pageBody);
  expect(apiText).not.toContain("internal-job-secret-marker");
  expect(apiText).not.toContain("internal-task-secret-marker");
  expect(apiText).not.toContain("internal-payload-secret-marker");

  await page.reload();
  const reloadedFeed = page.getByTestId("agent-lifecycle-event-feed");
  await expect(reloadedFeed.getByText("탐색 시작")).toBeVisible();
  await expect(reloadedFeed.getByText("탐색 진행 · 7회 평가 완료")).toBeVisible();

  const portProbe = createServer();
  await new Promise<void>((resolve, reject) => {
    portProbe.once("error", reject);
    portProbe.listen(0, "127.0.0.1", () => resolve());
  });
  const address = portProbe.address();
  if (!address || typeof address === "string") throw new Error("Could not reserve a fresh-process test port.");
  const freshPort = address.port;
  await new Promise<void>((resolve, reject) => portProbe.close((error) => error ? reject(error) : resolve()));
  const freshOrigin = `http://127.0.0.1:${freshPort}`;
  const nextBin = path.join(process.cwd(), "node_modules", "next", "dist", "bin", "next");
  const freshServerOutput: string[] = [];
  const freshServer = spawn(process.execPath, [nextBin, "start", "-p", String(freshPort)], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: "production",
      OPENAI_API_KEY: "",
      GEMINI_API_KEY: "",
      GOOGLE_API_KEY: "",
      REXTORA_DATA_DIR: dataRoot,
      REXTORA_AGENT_EVENTS_DIR: path.join(dataRoot, "agent-events"),
      REXTORA_STRATEGIES_DIR: path.join(dataRoot, "strategies"),
      REXTORA_STRATEGY_SEARCH_DIR: path.join(dataRoot, "strategy-search"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  spawnedServers.add(freshServer);
  freshServer.stdout?.on("data", (chunk: Buffer) => freshServerOutput.push(chunk.toString()));
  freshServer.stderr?.on("data", (chunk: Buffer) => freshServerOutput.push(chunk.toString()));
  let freshServerExited: string | null = null;
  freshServer.once("exit", (code, signal) => {
    freshServerExited = `code=${code ?? "null"}, signal=${signal ?? "null"}`;
  });
  await expect.poll(async () => {
    if (freshServerExited) return `exited ${freshServerExited}: ${freshServerOutput.join("").slice(-2000)}`;
    try {
      const response = await fetch(`${freshOrigin}/healthz`);
      return response.status;
    } catch {
      return 0;
    }
  }, { timeout: 30_000, intervals: [250, 500, 1000] }).toBe(200);

  await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
    key: "rextora.agent.v2.sessionId",
    value: sessionId,
  });
  await page.goto(`${freshOrigin}/ai-desk`);
  const freshFeed = page.getByTestId("agent-lifecycle-event-feed");
  await expect(freshFeed.getByText("탐색 시작")).toBeVisible();
  await expect(freshFeed.getByText("탐색 진행 · 7회 평가 완료")).toBeVisible();
  const freshEventsResponse = await page.request.get(
    `${freshOrigin}/api/rextora/agent/session/events?sessionId=${encodeURIComponent(sessionId)}&limit=10`,
  );
  expect(freshEventsResponse.ok(), await freshEventsResponse.text()).toBe(true);
  const freshEventsBody = await freshEventsResponse.json() as {
    data?: { events?: Array<{ type?: string }> };
  };
  expect(freshEventsBody.data?.events?.map((event) => event.type)).toEqual([
    "search.started",
    "search.progress",
  ]);
  await stopSpawnedServer(freshServer);
  spawnedServers.delete(freshServer);
});
