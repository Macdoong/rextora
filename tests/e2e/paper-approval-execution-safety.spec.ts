import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { createUser } from "../../src/lib/rextora/auth/userStore";
import { buildPatternSearchDefinition } from "../../src/lib/rextora/strategySearch/patternEventSequence";
import { ORDER_BLOCK_BASE_PARAMS } from "../../src/lib/rextora/strategySearch/patternSearchSpaces";
import { createStrategy } from "../../src/lib/rextora/strategy/strategyStore";
import { E2E_CEO_PASSWORD, E2E_CEO_USERNAME } from "./e2eAuth";

async function findFreePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate E2E port");
  const { port } = address;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

type PaperSessionBody = {
  id?: string;
  strategyId?: string;
  strategyHash?: string;
  ownerUserId?: string;
  status?: string;
  exchangeCalled?: boolean;
  version?: number;
};

test("event-sequence Paper approval stays bound to its plan and never calls the exchange order adapter", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-r19-paper-safety-"));
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  const strategyRoot = path.join(dataRoot, "strategies");
  const paperRoot = path.join(dataRoot, "paper-sessions");
  const eventsRoot = path.join(dataRoot, "agent-events");
  const ledgerFile = path.join(dataRoot, "exchange-order-attempts.jsonl");
  const port = await findFreePort();
  const origin = `http://127.0.0.1:${port}`;
  const envKeys = ["REXTORA_DATA_DIR", "REXTORA_STRATEGIES_DIR", "REXTORA_PAPER_SESSIONS_DIR"] as const;
  const priorEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let server: ChildProcess | null = null;

  const stopServer = async () => {
    const current = server;
    if (!current || current.exitCode !== null || current.signalCode !== null) return;
    current.kill("SIGKILL");
    await new Promise<void>((resolve) => {
      if (current.exitCode !== null || current.signalCode !== null) return resolve();
      current.once("exit", () => resolve());
    });
    server = null;
  };

  const startServer = async () => {
    const nextBin = path.join(process.cwd(), "node_modules/next/dist/bin/next");
    server = spawn(process.execPath, [nextBin, "start", "-p", String(port)], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "production",
        REXTORA_DATA_DIR: dataRoot,
        REXTORA_STRATEGIES_DIR: strategyRoot,
        REXTORA_PAPER_SESSIONS_DIR: paperRoot,
        REXTORA_ORPHAN_AUTO_RESUME_LIMIT: "0",
        REXTORA_DEFAULT_MODE: "PAPER",
        REXTORA_LIVE_APPROVED: "0",
        AGENT_V2_REASONING_ENABLED: "1",
        BINANCE_TESTNET: "1",
        BINANCE_API_KEY: "",
        BINANCE_API_SECRET: "",
        OPENAI_API_KEY: "",
        GEMINI_API_KEY: "",
        GOOGLE_API_KEY: "",
        TG_TOKEN: "",
        TG_CHAT_ID: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await expect.poll(async () => {
      if (!server || server.exitCode !== null || server.signalCode !== null) return false;
      try {
        return (await fetch(`${origin}/healthz`)).ok;
      } catch {
        return false;
      }
    }, { timeout: 45_000, intervals: [200, 500, 1_000] }).toBe(true);
  };

  const login = async (request: APIRequestContext, username: string, password: string) => {
    const response = await request.post(`${origin}/api/rextora/auth/login`, {
      data: { username, password },
      headers: { Origin: origin },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };

  const readEvents = async (request: APIRequestContext, agentSessionId: string) => {
    const response = await request.get(
      `${origin}/api/rextora/agent/session/events?sessionId=${encodeURIComponent(agentSessionId)}&limit=40`,
    );
    expect(response.ok(), await response.text()).toBe(true);
    const body = await response.json() as {
      data?: { events?: Array<{ type?: string }>; integrity?: { status?: string } };
    };
    return {
      types: body.data?.events?.map((event) => event.type).filter((type): type is string => Boolean(type)) ?? [],
      integrity: body.data?.integrity?.status,
    };
  };

  const openPersistedStatus = async (target: Page) => {
    await target.goto(`${origin}/dashboard`);
    await target.getByRole("button", { name: "AI 트레이딩 직원", exact: true }).click();
    const drawer = target.getByTestId("global-agent-drawer");
    await drawer.getByTestId("agent-details-toggle").click();
    const feed = drawer.getByTestId("agent-lifecycle-event-feed");
    await expect(feed).toBeVisible();
    return feed;
  };

  try {
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_STRATEGIES_DIR = strategyRoot;
    process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
    await fs.promises.mkdir(strategyRoot, { recursive: true });
    const owner = await createUser({
      username: E2E_CEO_USERNAME,
      displayName: "R19 Paper 승인 사용자",
      role: "ceo",
      password: E2E_CEO_PASSWORD,
    });
    const other = await createUser({
      username: "r19-paper-other",
      displayName: "다른 Paper 사용자",
      role: "operator",
      password: "r19-paper-other-pass",
    });
    const strategyName = "[격리 R19] 오더블럭 승인 전략";
    const definition = buildPatternSearchDefinition({
      candidateId: "r19_event_sequence_paper",
      strategyName,
      timeframe: "15m",
      symbols: ["BTCUSDT"],
      params: { ...ORDER_BLOCK_BASE_PARAMS },
      family: "order_block",
    });
    expect(definition?.eventSequence).toBeTruthy();
    const strategy = createStrategy({
      name: strategyName,
      ownerUserId: owner.userId,
      strategyType: "condition_builder",
      definition: definition!,
    });
    const strategyFile = path.join(strategyRoot, `${strategy.id}.json`);
    const approvedStrategyBytes = fs.readFileSync(strategyFile);

    await startServer();
    await login(page.request, E2E_CEO_USERNAME, E2E_CEO_PASSWORD);
    const agentSessionId = `agent_r19paper_${Math.random().toString(36).slice(2, 12)}`;
    const sessionPatch = await page.request.patch(`${origin}/api/rextora/agent/session`, {
      data: {
        sessionId: agentSessionId,
        updatedAt: new Date(Date.now() + 60_000).toISOString(),
        entityMemory: {
          ...emptyEntityMemory(),
          strategyId: strategy.id,
          strategyLabel: strategy.name,
          symbol: "BTCUSDT",
          timeframe: "15m",
        },
      },
    });
    expect(sessionPatch.ok(), await sessionPatch.text()).toBe(true);
    await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
      key: "rextora.agent.v2.sessionId",
      value: agentSessionId,
    });

    await page.goto(`${origin}/dashboard`);
    await page.getByRole("button", { name: "AI 트레이딩 직원", exact: true }).click();
    const drawer = page.getByTestId("global-agent-drawer");
    const prepareQuery = "현재 선택한 전략으로 모의매매 계획 준비해";
    await drawer.getByTestId("agent-input-textarea").fill(prepareQuery);
    const proposalPromise = page.waitForResponse((response) =>
      response.url().includes("/api/rextora/agent") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === prepareQuery,
    );
    await drawer.getByTestId("agent-input-send").click();
    const proposal = await proposalPromise;
    expect(proposal.ok(), await proposal.text()).toBe(true);
    const proposalBody = await proposal.json() as {
      conversationRoute?: { mode?: string; requestedWriteTools?: string[]; requiresApproval?: boolean };
    };
    expect(proposalBody.conversationRoute).toMatchObject({
      mode: "PLAN_AND_APPROVE",
      requestedWriteTools: ["paper.prepare"],
      requiresApproval: true,
    });
    const approval = drawer.getByTestId("agent-approval-center");
    await expect(approval).toBeVisible();
    const prepareExecutionPromise = page.waitForResponse((response) =>
      response.url().includes("/api/rextora/agent") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === "진행해",
    );
    await approval.getByTestId("agent-approval-approve").click();
    const prepareExecution = await prepareExecutionPromise;
    const prepareExecutionText = await prepareExecution.text();
    expect(prepareExecution.ok(), prepareExecutionText).toBe(true);
    const paperSessionId = (JSON.parse(prepareExecutionText) as {
      entityMemory?: { paperSessionId?: string | null };
    }).entityMemory?.paperSessionId ?? null;
    expect(paperSessionId).toBeTruthy();
    const sessionFile = path.join(paperRoot, `${paperSessionId}.json`);
    const pendingBytes = fs.readFileSync(sessionFile);
    const pending = JSON.parse(pendingBytes.toString()) as PaperSessionBody;
    expect(pending).toMatchObject({
      id: paperSessionId,
      strategyId: strategy.id,
      ownerUserId: owner.userId,
      status: "pending_approval",
      exchangeCalled: false,
    });
    const approvedStrategyHash = pending.strategyHash;
    expect(approvedStrategyHash).toBeTruthy();

    const unapproved = await page.request.post(`${origin}/api/rextora/paper/session/${paperSessionId}`, {
      data: { action: "start", strategyId: strategy.id, agentSessionId },
      headers: { Origin: origin },
    });
    expect(unapproved.status()).toBe(400);
    expect(fs.readFileSync(sessionFile)).toEqual(pendingBytes);

    const otherContext = await browser.newContext();
    const otherPage = await otherContext.newPage();
    await login(otherPage.request, other.username, "r19-paper-other-pass");
    const foreignRead = await otherPage.request.get(`${origin}/api/rextora/paper/session/${paperSessionId}`);
    expect(foreignRead.status()).toBe(404);
    expect(await foreignRead.text()).not.toContain(paperSessionId!);
    const foreignApprove = await otherPage.request.post(`${origin}/api/rextora/paper/session/${paperSessionId}`, {
      data: { action: "approve", strategyId: strategy.id, idempotencyKey: "r19-foreign-approve" },
      headers: { Origin: origin },
    });
    expect(foreignApprove.ok()).toBe(false);
    expect(fs.readFileSync(sessionFile)).toEqual(pendingBytes);
    const foreignEvents = await otherPage.request.get(
      `${origin}/api/rextora/agent/session/events?sessionId=${encodeURIComponent(agentSessionId)}&limit=20`,
    );
    const foreignEventText = await foreignEvents.text();
    expect(foreignEventText).not.toContain(paperSessionId!);
    await otherContext.close();

    const preservedEvents = path.join(dataRoot, "agent-events-preserved");
    fs.renameSync(eventsRoot, preservedEvents);
    fs.writeFileSync(eventsRoot, "not-a-directory");
    const changed = JSON.parse(approvedStrategyBytes.toString()) as { strategyHash: string };
    changed.strategyHash = `${changed.strategyHash.slice(0, -1)}${changed.strategyHash.endsWith("a") ? "b" : "a"}`;
    fs.writeFileSync(strategyFile, JSON.stringify(changed));
    const stale = await page.request.post(`${origin}/api/rextora/paper/session/${paperSessionId}`, {
      data: {
        action: "approve",
        strategyId: strategy.id,
        idempotencyKey: "r19-stale-approval",
        agentSessionId,
      },
      headers: { Origin: origin },
    });
    expect(stale.status()).toBe(400);
    expect(await stale.text()).toContain("승인 후 변경");
    expect(fs.readFileSync(sessionFile)).toEqual(pendingBytes);
    expect(fs.statSync(eventsRoot).isFile()).toBe(true);
    fs.writeFileSync(strategyFile, approvedStrategyBytes);
    fs.rmSync(eventsRoot, { force: true });
    fs.renameSync(preservedEvents, eventsRoot);

    await page.goto(`${origin}/paper-trading?sessionId=${encodeURIComponent(paperSessionId!)}`);
    await expect(page.getByTestId("paper-approval-pending-copy")).toBeVisible();
    const startPromise = page.waitForResponse((response) =>
      response.url().includes(`/api/rextora/paper/session/${paperSessionId}`) &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.action === "approve",
    );
    await page.getByTestId("paper-start").click();
    const startedResponse = await startPromise;
    const startedText = await startedResponse.text();
    expect(startedResponse.ok(), startedText).toBe(true);
    const startedBody = JSON.parse(startedText) as { data?: { session?: PaperSessionBody } };
    const idempotencyKey = startedResponse.request().postDataJSON()?.idempotencyKey as string;
    expect(idempotencyKey).toMatch(/^paper-ui-/);
    expect(startedBody.data?.session).toMatchObject({
      id: paperSessionId,
      strategyId: strategy.id,
      strategyHash: approvedStrategyHash,
      status: "active",
      exchangeCalled: false,
    });

    const replay = await page.request.post(`${origin}/api/rextora/paper/session/${paperSessionId}`, {
      data: { action: "approve", strategyId: strategy.id, idempotencyKey, agentSessionId },
      headers: { Origin: origin },
    });
    expect(replay.ok(), await replay.text()).toBe(true);
    const replayBody = await replay.json() as { data?: { session?: PaperSessionBody } };
    expect(replayBody.data?.session?.id).toBe(paperSessionId);
    expect(replayBody.data?.session?.status).toBe("active");
    expect(replayBody.data?.session?.exchangeCalled).toBe(false);
    // The async executor can persist its initial runtime scan tick immediately
    // after activation, advancing version without creating a second session.
    expect(replayBody.data?.session?.version ?? 0).toBeGreaterThanOrEqual(
      startedBody.data?.session?.version ?? 0,
    );
    const duplicate = await page.request.post(`${origin}/api/rextora/paper/session/${paperSessionId}`, {
      data: { action: "approve", strategyId: strategy.id, idempotencyKey: "r19-second-approval", agentSessionId },
      headers: { Origin: origin },
    });
    expect(duplicate.status()).toBe(409);
    const listed = await page.request.get(`${origin}/api/rextora/paper/session`);
    expect(listed.ok(), await listed.text()).toBe(true);
    const listedBody = await listed.json() as { data?: { sessions?: PaperSessionBody[] } };
    const sessions = listedBody.data?.sessions ?? [];
    expect(sessions.filter((session) => session.status === "active").map((session) => session.id)).toEqual([
      paperSessionId,
    ]);
    expect(fs.readdirSync(paperRoot).filter((name) => /^paper_.*\.json$/.test(name))).toEqual([
      `${paperSessionId}.json`,
    ]);

    const persisted = await readEvents(page.request, agentSessionId);
    expect(persisted.integrity).toBe("complete");
    const paperTypes = persisted.types.filter((type) => type.startsWith("paper."));
    const preparedIndexes = paperTypes.flatMap((type, index) => type === "paper.prepared" ? [index] : []);
    const activatedIndex = paperTypes.indexOf("paper.activated");
    expect(preparedIndexes.length).toBeGreaterThan(0);
    expect(Math.max(...preparedIndexes)).toBeLessThan(activatedIndex);
    expect(paperTypes.filter((type) => type === "paper.activated")).toHaveLength(1);

    await page.reload();
    await expect(page.getByTestId("paper-session-state-chip")).toHaveText("모의매매 실행 중");
    const feed = await openPersistedStatus(page);
    await expect(feed.getByText("모의매매 준비 · 승인 대기").first()).toBeVisible();
    await expect(feed.getByText("모의매매 시작")).toHaveCount(1);

    await stopServer();
    await startServer();
    await login(page.request, E2E_CEO_USERNAME, E2E_CEO_PASSWORD);
    const recoveredResponse = await page.request.get(`${origin}/api/rextora/paper/session/${paperSessionId}`);
    expect(recoveredResponse.ok(), await recoveredResponse.text()).toBe(true);
    const recovered = (await recoveredResponse.json() as { data?: { session?: PaperSessionBody } }).data?.session;
    expect(recovered).toMatchObject({
      id: paperSessionId,
      strategyId: strategy.id,
      strategyHash: approvedStrategyHash,
      ownerUserId: owner.userId,
      status: "active",
      exchangeCalled: false,
    });
    const recoveredEvents = await readEvents(page.request, agentSessionId);
    const recoveredPaper = recoveredEvents.types.filter((type) => type.startsWith("paper."));
    const recoveredPrepared = recoveredPaper.flatMap((type, index) => type === "paper.prepared" ? [index] : []);
    expect(recoveredPaper.filter((type) => type === "paper.activated")).toHaveLength(1);
    expect(Math.max(...recoveredPrepared)).toBeLessThan(recoveredPaper.indexOf("paper.activated"));
    await page.goto(`${origin}/paper-trading?sessionId=${encodeURIComponent(paperSessionId!)}`);
    await expect(page.getByTestId("paper-session-state-chip")).toHaveText("모의매매 실행 중");
    const recoveredFeed = await openPersistedStatus(page);
    await expect(recoveredFeed.getByText("모의매매 시작")).toHaveCount(1);

    const deniedContext = await browser.newContext();
    const deniedPage = await deniedContext.newPage();
    await login(deniedPage.request, other.username, "r19-paper-other-pass");
    const denied = await deniedPage.request.get(`${origin}/api/rextora/paper/session/${paperSessionId}`);
    expect(denied.status()).toBe(404);
    const deniedStop = await deniedPage.request.post(`${origin}/api/rextora/paper/session/${paperSessionId}`, {
      data: { action: "stop", idempotencyKey: "r19-foreign-stop" },
      headers: { Origin: origin },
    });
    expect(deniedStop.ok()).toBe(false);
    await deniedContext.close();
    const stillActive = JSON.parse(fs.readFileSync(sessionFile, "utf8")) as PaperSessionBody;
    expect(stillActive.status).toBe("active");

    const stopPromise = page.waitForResponse((response) =>
      response.url().includes(`/api/rextora/paper/session/${paperSessionId}`) &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.action === "stop",
    );
    await page.goto(`${origin}/paper-trading?sessionId=${encodeURIComponent(paperSessionId!)}`);
    await page.getByTestId("paper-session-stop").click();
    const stoppedResponse = await stopPromise;
    expect(stoppedResponse.ok(), await stoppedResponse.text()).toBe(true);
    await expect(page.getByTestId("paper-session-state-chip")).not.toHaveText("모의매매 실행 중");
    const stopped = JSON.parse(fs.readFileSync(sessionFile, "utf8")) as PaperSessionBody;
    expect(stopped).toMatchObject({
      id: paperSessionId,
      status: "stopped",
      strategyHash: approvedStrategyHash,
      exchangeCalled: false,
    });
    const finalEvents = await readEvents(page.request, agentSessionId);
    expect(finalEvents.types.indexOf("paper.activated")).toBeLessThan(finalEvents.types.indexOf("paper.stopped"));
    expect(finalEvents.types.filter((type) => type === "paper.stopped")).toHaveLength(1);
    const finalFeed = await openPersistedStatus(page);
    await expect(finalFeed.getByText("모의매매 중지")).toHaveCount(1);

    expect(fs.existsSync(ledgerFile) ? fs.readFileSync(ledgerFile, "utf8").trim() : "").toBe("");
    const ordersPath = path.join(dataRoot, "orders.json");
    if (fs.existsSync(ordersPath)) {
      const orders = JSON.parse(fs.readFileSync(ordersPath, "utf8")) as Array<{ mode?: string }>;
      expect(orders.every((order) => order.mode !== "LIVE")).toBe(true);
    }
    expect(other.userId).not.toBe(owner.userId);
  } finally {
    await stopServer();
    for (const key of envKeys) {
      const value = priorEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});
