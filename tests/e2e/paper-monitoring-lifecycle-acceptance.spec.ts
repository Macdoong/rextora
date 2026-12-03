import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { emptyEntityMemory } from "../../src/lib/rextora/agent/conversationContext";
import { createUser } from "../../src/lib/rextora/auth/userStore";
import {
  activatePaperSession,
  failPaperSession,
  haltPaperSessionForRisk,
  preparePaperSession,
  stopPaperSession,
} from "../../src/lib/rextora/paper/paperSessionStore";
import { CONTEXT_FALLBACK_PARAMS } from "../../src/lib/rextora/strategy/safeV44Params";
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
  ownerUserId?: string;
  status?: string;
  exchangeCalled?: boolean;
  tradeCount?: number;
  heartbeatAt?: string | null;
  evaluationTrackingStartedAt?: string | null;
  evaluationCount?: number | null;
  signalCount?: number | null;
  symbol?: string | null;
  timeframe?: string | null;
};

test("authorized Paper monitoring survives process restart and reassesses only persisted facts", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-lifecycle-"));
  expect(path.resolve(dataRoot)).not.toContain(path.resolve(process.cwd(), "data/rextora"));
  const strategyRoot = path.join(dataRoot, "strategies");
  const paperRoot = path.join(dataRoot, "paper-sessions");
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

  const startServer = async (extraEnv: Record<string, string> = {}) => {
    const nextBin = path.join(process.cwd(), "node_modules/next/dist/bin/next");
    server = spawn(process.execPath, [nextBin, "start", "-p", String(port)], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "production",
        REXTORA_DATA_DIR: dataRoot,
        REXTORA_STRATEGIES_DIR: strategyRoot,
        REXTORA_PAPER_SESSIONS_DIR: paperRoot,
        REXTORA_AGENT_EVENTS_DIR: path.join(dataRoot, "agent-events"),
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
        ...extraEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    await expect.poll(async () => {
      if (!server || server.exitCode !== null || server.signalCode !== null) return false;
      try {
        const response = await fetch(`${origin}/healthz`);
        return response.ok;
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
    return response.json() as Promise<{ data?: { user?: { userId?: string } } }>;
  };

  const readSession = async (request: APIRequestContext, sessionId: string) => {
    const response = await request.get(`${origin}/api/rextora/paper/session/${encodeURIComponent(sessionId)}`);
    return { status: response.status(), body: response.ok() ? await response.json() as { data?: { session?: PaperSessionBody } } : null };
  };

  try {
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_STRATEGIES_DIR = strategyRoot;
    process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
    await fs.promises.mkdir(strategyRoot, { recursive: true });
    const owner = await createUser({
      username: E2E_CEO_USERNAME,
      displayName: "격리 Paper 수명주기 사용자",
      role: "ceo",
      password: E2E_CEO_PASSWORD,
    });
    const other = await createUser({
      username: "paper-lifecycle-other",
      displayName: "다른 소유자",
      role: "operator",
      password: "paper-lifecycle-other-pass",
    });
    const strategy = createStrategy({
      name: "[격리 수명주기] PAPER 전용 전략",
      ownerUserId: owner.userId,
      strategyType: "safe_params",
      params: CONTEXT_FALLBACK_PARAMS,
    });

    await startServer();
    const ownerLogin = await login(page.request, E2E_CEO_USERNAME, E2E_CEO_PASSWORD);
    expect(ownerLogin.data?.user?.userId).toBe(owner.userId);

    const agentSessionId = `agent_lifecycle_${Math.random().toString(36).slice(2, 12)}`;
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

    const prepare = await page.request.post(`${origin}/api/rextora/paper/session`, {
      data: {
        strategyId: strategy.id,
        symbol: "BTCUSDT",
        timeframe: "15m",
        virtualBalance: 10_000,
        requireApproval: true,
        agentSessionId,
        idempotencyKey: "lifecycle-prepare",
      },
      headers: { Origin: origin },
    });
    const prepareText = await prepare.text();
    expect(prepare.ok(), prepareText).toBe(true);
    const prepared = JSON.parse(prepareText) as { data?: { session?: PaperSessionBody } };
    const sessionId = prepared.data?.session?.id;
    expect(sessionId).toBeTruthy();
    expect(prepared.data?.session).toMatchObject({
      strategyId: strategy.id,
      ownerUserId: owner.userId,
      status: "pending_approval",
      exchangeCalled: false,
      symbol: "BTCUSDT",
      timeframe: "15m",
    });

    await page.addInitScript(({ key, value }) => localStorage.setItem(key, value), {
      key: "rextora.agent.v2.sessionId",
      value: agentSessionId,
    });
    await page.goto(`${origin}/paper-trading?sessionId=${encodeURIComponent(sessionId!)}`);
    await expect(page.getByTestId("paper-approval-pending-copy")).toBeVisible();
    const startResponsePromise = page.waitForResponse((response) =>
      response.url().includes(`/api/rextora/paper/session/${sessionId}`) &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.action === "approve",
    );
    await page.getByTestId("paper-start").click();
    const startResponse = await startResponsePromise;
    const startText = await startResponse.text();
    expect(startResponse.ok(), startText).toBe(true);
    const started = JSON.parse(startText) as { data?: { session?: PaperSessionBody } };
    expect(started.data?.session).toMatchObject({
      id: sessionId,
      strategyId: strategy.id,
      status: "active",
      exchangeCalled: false,
    });

    await expect.poll(async () => {
      const current = await readSession(page.request, sessionId!);
      const session = current.body?.data?.session;
      return Boolean(session?.evaluationTrackingStartedAt) &&
        Number.isSafeInteger(session?.evaluationCount) &&
        session?.status === "active" &&
        session?.exchangeCalled === false;
    }, { timeout: 45_000, intervals: [500, 1_000, 2_000] }).toBe(true);

    const monitored = (await readSession(page.request, sessionId!)).body?.data?.session;
    expect(monitored).toMatchObject({
      id: sessionId,
      ownerUserId: owner.userId,
      strategyId: strategy.id,
      status: "active",
      exchangeCalled: false,
    });
    expect(monitored?.heartbeatAt).toEqual(expect.any(String));
    const tradeCountBeforeRestart = monitored?.tradeCount ?? 0;
    expect(Number.isSafeInteger(tradeCountBeforeRestart)).toBe(true);
    expect(tradeCountBeforeRestart).toBeGreaterThanOrEqual(0);

    await page.reload();
    await expect(page.getByTestId("paper-session-state-chip")).toHaveText("모의매매 실행 중");

    await stopServer();
    await startServer();
    await login(page.request, E2E_CEO_USERNAME, E2E_CEO_PASSWORD);
    const recovered = (await readSession(page.request, sessionId!)).body?.data?.session;
    expect(recovered).toMatchObject({
      id: sessionId,
      ownerUserId: owner.userId,
      strategyId: strategy.id,
      status: "active",
      exchangeCalled: false,
      symbol: "BTCUSDT",
      timeframe: "15m",
    });
    expect(recovered?.tradeCount ?? 0).toBeGreaterThanOrEqual(tradeCountBeforeRestart);
    expect(recovered?.evaluationTrackingStartedAt).toBe(monitored?.evaluationTrackingStartedAt);

    await page.goto(`${origin}/paper-trading?sessionId=${encodeURIComponent(sessionId!)}`);
    await expect(page.getByTestId("paper-session-state-chip")).toHaveText("모의매매 실행 중");

    const memoryPatch = await page.request.patch(`${origin}/api/rextora/agent/session`, {
      data: {
        sessionId: agentSessionId,
        updatedAt: new Date(Date.now() + 120_000).toISOString(),
        entityMemory: {
          ...emptyEntityMemory(),
          strategyId: strategy.id,
          strategyLabel: strategy.name,
          symbol: "BTCUSDT",
          timeframe: "15m",
          paperSessionId: sessionId,
        },
      },
    });
    expect(memoryPatch.ok(), await memoryPatch.text()).toBe(true);

    await page.goto(`${origin}/dashboard`);
    await page.getByTestId("global-agent-fab").click();
    const drawer = page.getByTestId("global-agent-drawer");
    const followUpQuery = "이 모의매매 세션의 실제 기록을 검토해서 후속 탐색안을 제안해줘. 탐색을 생성하거나 시작하지 마.";
    const followUpResponsePromise = page.waitForResponse((response) =>
      response.url().endsWith("/api/rextora/agent") &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.query === followUpQuery,
    );
    await drawer.getByTestId("agent-input-textarea").fill(followUpQuery);
    await drawer.getByTestId("agent-input-send").click();
    const followUpResponse = await followUpResponsePromise;
    const followUpText = await followUpResponse.text();
    expect(followUpResponse.ok(), followUpText).toBe(true);
    const followUpBody = JSON.parse(followUpText) as {
      conversationRoute?: { requestedReadTools?: string[]; requestedWriteTools?: string[] };
      facts?: Array<{ labelKo?: string; value?: string; source?: string }>;
      executionResult?: unknown;
    };
    expect(followUpBody.conversationRoute).toMatchObject({
      requestedReadTools: ["paper.follow_up_proposal"],
      requestedWriteTools: [],
    });
    expect(followUpBody.executionResult).toBeUndefined();
    const proposal = followUpBody.facts?.find((fact) => fact.labelKo === "제안된 보완 방향");
    const observedTrades = (await readSession(page.request, sessionId!)).body?.data?.session?.tradeCount ?? 0;
    if (observedTrades === 0) {
      expect(proposal?.value ?? "").not.toContain("진입 확인을 완화한 재탐색을 권장합니다.");
    }
    expect(JSON.stringify(followUpBody.facts ?? [])).not.toContain("Live");

    const persisted = await page.request.get(
      `${origin}/api/rextora/agent/session?sessionId=${encodeURIComponent(agentSessionId)}`,
    );
    expect(persisted.ok(), await persisted.text()).toBe(true);
    const persistedBody = await persisted.json() as {
      session?: { conversationTurns?: Array<{ userText?: string; query?: string }> };
    };
    const turns = persistedBody.session?.conversationTurns ?? [];
    expect(turns.some((turn) =>
      turn.userText === followUpQuery || turn.query === followUpQuery ||
      JSON.stringify(turn).includes(followUpQuery),
    )).toBe(true);

    await page.reload();
    await page.getByTestId("global-agent-fab").click();
    await expect(page.getByTestId("global-agent-drawer")).toContainText(followUpQuery);

    await page.goto(`${origin}/paper-trading?sessionId=${encodeURIComponent(sessionId!)}`);
    const stopKey = `lifecycle-stop-${sessionId}`;
    const stopResponsePromise = page.waitForResponse((response) =>
      response.url().includes(`/api/rextora/paper/session/${sessionId}`) &&
      response.request().method() === "POST" &&
      response.request().postDataJSON()?.action === "stop",
    );
    await page.getByTestId("paper-session-stop").click();
    const stopResponse = await stopResponsePromise;
    expect(stopResponse.ok(), await stopResponse.text()).toBe(true);
    const stopped = await stopResponse.json() as { data?: { session?: PaperSessionBody } };
    expect(stopped.data?.session).toMatchObject({
      id: sessionId,
      status: "stopped",
      exchangeCalled: false,
    });
    const duplicateStop = await page.request.post(
      `${origin}/api/rextora/paper/session/${encodeURIComponent(sessionId!)}`,
      {
        data: {
          action: "stop",
          strategyId: strategy.id,
          idempotencyKey: stopResponse.request().postDataJSON()?.idempotencyKey ?? stopKey,
        },
        headers: { Origin: origin },
      },
    );
    expect(duplicateStop.ok(), await duplicateStop.text()).toBe(true);
    const duplicateBody = await duplicateStop.json() as { data?: { session?: PaperSessionBody } };
    expect(duplicateBody.data?.session).toMatchObject({
      id: sessionId,
      status: "stopped",
      exchangeCalled: false,
    });

    const askFollowUp = async (paperSessionId: string, strategyId: string, label: string) => {
      const query = `${label} 모의매매 세션의 실제 기록만으로 후속 탐색안을 제안해줘. 탐색은 시작하지 마.`;
      const response = await page.request.post(`${origin}/api/rextora/agent`, {
        data: {
          query,
          sessionId: agentSessionId,
          entityMemory: {
            ...emptyEntityMemory(),
            strategyId,
            symbol: "BTCUSDT",
            timeframe: "15m",
            paperSessionId,
          },
        },
        headers: { Origin: origin },
      });
      const text = await response.text();
      expect(response.ok(), text).toBe(true);
      return JSON.parse(text) as {
        facts?: Array<{ labelKo?: string; value?: string }>;
        executionResult?: unknown;
      };
    };
    const negativeRoot = { rootDir: paperRoot };
    const failedStrategy = createStrategy({
      name: "[격리 수명주기] 실패 세션",
      ownerUserId: owner.userId,
      strategyType: "safe_params",
      params: CONTEXT_FALLBACK_PARAMS,
    });
    const failed = failPaperSession(
      activatePaperSession(
        preparePaperSession({
          strategyId: failedStrategy.id,
          ownerUserId: owner.userId,
          symbol: "BTCUSDT",
          timeframe: "15m",
          virtualBalance: 10_000,
        }, negativeRoot).id,
        negativeRoot,
      ).id,
      "isolated lifecycle failure",
      negativeRoot,
    );
    const failedProposal = await askFollowUp(failed.id, failedStrategy.id, "실패");
    expect(failedProposal.executionResult).toBeUndefined();
    const failedText = failedProposal.facts?.find((fact) => fact.labelKo === "제안된 보완 방향")?.value ?? "";
    expect(failedText).toContain("실패 세션");
    expect(failedText).not.toContain("진입 확인을 완화한 재탐색을 권장합니다.");

    const haltedStrategy = createStrategy({
      name: "[격리 수명주기] 위험 중단 세션",
      ownerUserId: owner.userId,
      strategyType: "safe_params",
      params: CONTEXT_FALLBACK_PARAMS,
    });
    const halted = haltPaperSessionForRisk(
      activatePaperSession(
        preparePaperSession({
          strategyId: haltedStrategy.id,
          ownerUserId: owner.userId,
          symbol: "BTCUSDT",
          timeframe: "15m",
          virtualBalance: 10_000,
        }, negativeRoot).id,
        negativeRoot,
      ).id,
      "isolated lifecycle risk halt",
      negativeRoot,
    );
    const haltedProposal = await askFollowUp(halted.id, haltedStrategy.id, "위험 중단");
    const haltedText = haltedProposal.facts?.find((fact) => fact.labelKo === "제안된 보완 방향")?.value ?? "";
    expect(haltedText).toContain("위험 중단");
    expect(haltedText).not.toContain("추세 필터·손절 범위를 강화한 재탐색을 권장합니다.");

    const replacedStrategy = createStrategy({
      name: "[격리 수명주기] 교체 세션",
      ownerUserId: owner.userId,
      strategyType: "safe_params",
      params: CONTEXT_FALLBACK_PARAMS,
    });
    const replaced = stopPaperSession(
      activatePaperSession(
        preparePaperSession({
          strategyId: replacedStrategy.id,
          ownerUserId: owner.userId,
          symbol: "BTCUSDT",
          timeframe: "15m",
          virtualBalance: 10_000,
        }, negativeRoot).id,
        negativeRoot,
      ).id,
      negativeRoot,
      "replaced_by_new_session",
    );
    const replacedProposal = await askFollowUp(replaced.id, replacedStrategy.id, "교체");
    const replacedText = replacedProposal.facts?.find((fact) => fact.labelKo === "제안된 보완 방향")?.value ?? "";
    expect(replacedText).toContain("교체된 세션");
    expect(replacedText).not.toContain("진입 확인을 완화한 재탐색을 권장합니다.");

    await stopServer();
    const rewriteSession = (sessionId: string, patch: Record<string, unknown>) => {
      const file = path.join(paperRoot, `${sessionId}.json`);
      const stored = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
      fs.writeFileSync(file, JSON.stringify({ ...stored, ...patch }, null, 2));
    };
    const isolatedActive = (name: string) => {
      const isolatedStrategy = createStrategy({
        name,
        ownerUserId: owner.userId,
        strategyType: "safe_params",
        params: CONTEXT_FALLBACK_PARAMS,
      });
      const isolated = activatePaperSession(
        preparePaperSession({
          strategyId: isolatedStrategy.id,
          ownerUserId: owner.userId,
          symbol: "BTCUSDT",
          timeframe: "15m",
          virtualBalance: 10_000,
        }, negativeRoot).id,
        negativeRoot,
      );
      return { strategy: isolatedStrategy, session: isolated };
    };
    const stale = isolatedActive("[격리 수명주기] 지연 heartbeat");
    const invalidHeartbeat = isolatedActive("[격리 수명주기] 잘못된 heartbeat");
    const missingPrice = isolatedActive("[격리 수명주기] 시세 없음");
    const invalidMark = isolatedActive("[격리 수명주기] 잘못된 포지션 가격");
    rewriteSession(stale.session.id, {
      status: "active",
      stopReason: null,
      stoppedAt: null,
      lastError: null,
      heartbeatAt: "2020-01-01T00:00:00.000Z",
    });
    rewriteSession(invalidHeartbeat.session.id, {
      status: "active",
      stopReason: null,
      stoppedAt: null,
      lastError: null,
      heartbeatAt: "not-a-time",
    });
    rewriteSession(missingPrice.session.id, {
      status: "active",
      stopReason: null,
      stoppedAt: null,
      lastError: null,
      heartbeatAt: new Date().toISOString(),
    });
    const unavailableMark = 77.77;
    const fixturePrice = 100;
    const fixturePath = path.join(dataRoot, "isolated-market-price-fixture.json");
    fs.writeFileSync(fixturePath, JSON.stringify({
      kind: "isolated-market-price-fixture-v1",
      symbols: [{ symbol: "BTCUSDT", price: fixturePrice }],
    }));
    fs.writeFileSync(path.join(dataRoot, "positions.json"), JSON.stringify([
      {
        id: `pos_${missingPrice.session.id}`,
        symbol: "ETHUSDT",
        side: "Long",
        entryPrice: 100,
        currentPrice: 0,
        quantity: 1,
        leverage: 1,
        unrealizedPnl: unavailableMark,
        margin: 100,
        stopLoss: 90,
        takeProfit: 110,
        mode: "PAPER",
        serviceState: "paper",
        paperSessionId: missingPrice.session.id,
        paperStrategyId: missingPrice.strategy.id,
      },
      {
        id: `pos_${invalidMark.session.id}`,
        symbol: "BTCUSDT",
        side: "Long",
        entryPrice: 0,
        currentPrice: unavailableMark,
        quantity: 1,
        leverage: 1,
        unrealizedPnl: unavailableMark,
        margin: 100,
        stopLoss: 90,
        takeProfit: 110,
        mode: "PAPER",
        serviceState: "paper",
        paperSessionId: invalidMark.session.id,
        paperStrategyId: invalidMark.strategy.id,
      },
    ]));
    await startServer();
    await login(page.request, E2E_CEO_USERNAME, E2E_CEO_PASSWORD);

    const staleProposal = await askFollowUp(stale.session.id, stale.strategy.id, "지연 모니터링");
    const staleText = staleProposal.facts?.find((fact) => fact.labelKo === "제안된 보완 방향")?.value ?? "";
    expect(staleText).toContain("모니터링이 복구되기 전에는");
    expect(staleText).not.toContain("진입 확인을 완화한 재탐색을 권장합니다.");

    const invalidHeartbeatProposal = await askFollowUp(
      invalidHeartbeat.session.id,
      invalidHeartbeat.strategy.id,
      "잘못된 모니터링",
    );
    const invalidHeartbeatText = invalidHeartbeatProposal.facts?.find((fact) => fact.labelKo === "제안된 보완 방향")?.value ?? "";
    expect(invalidHeartbeatText).toContain("모니터링이 복구되기 전에는");
    expect(invalidHeartbeatText).not.toContain("진입 확인을 완화한 재탐색을 권장합니다.");

    const missingPriceProposal = await askFollowUp(
      missingPrice.session.id,
      missingPrice.strategy.id,
      "시세 없음",
    );
    const missingPriceText = missingPriceProposal.facts?.find((fact) => fact.labelKo === "제안된 보완 방향")?.value ?? "";
    const missingPriceWeakness = missingPriceProposal.facts?.find((fact) => fact.labelKo === "모의매매에서 확인된 약점")?.value ?? "";
    expect(missingPriceText).toContain("시장 데이터 또는 포지션 표시가 확인되기 전에는");
    expect(missingPriceWeakness).toContain("실제 최신 시장 가격이 없습니다.");
    expect(missingPriceText).not.toContain(String(unavailableMark));
    expect(missingPriceWeakness).not.toContain(String(unavailableMark));
    expect(missingPriceProposal.executionResult).toBeUndefined();
    const missingPriceSource = missingPriceProposal.facts?.find((fact) => fact.labelKo === "시세 검증 출처")?.value ?? "";
    expect(missingPriceSource).toBe("");

    const invalidMarkProposal = await askFollowUp(
      invalidMark.session.id,
      invalidMark.strategy.id,
      "잘못된 포지션 가격",
    );
    const invalidMarkText = invalidMarkProposal.facts?.find((fact) => fact.labelKo === "제안된 보완 방향")?.value ?? "";
    const invalidMarkWeakness = invalidMarkProposal.facts?.find((fact) => fact.labelKo === "모의매매에서 확인된 약점")?.value ?? "";
    const invalidMarkPnl = invalidMarkProposal.facts?.find((fact) => fact.labelKo === "미실현 손익")?.value ?? "";
    const invalidMarkSource = invalidMarkProposal.facts?.find((fact) => fact.labelKo === "시세 검증 출처")?.value ?? "";
    expect(invalidMarkText).toContain("시장 데이터 또는 포지션 표시가 확인되기 전에는");
    expect(invalidMarkText).not.toContain("진입 확인을 완화한 재탐색을 권장합니다.");
    expect(invalidMarkWeakness).toContain("저장 포지션 가격 근거를 검증할 수 없습니다.");
    expect(invalidMarkPnl).toBe("저장 포지션 가격 근거 검증 불가");
    expect(invalidMarkSource).toBe(
      `격리된 시세 고정값(BTCUSDT ${fixturePrice})으로 포지션 가격을 검사했습니다. 실시간 거래소 체결가는 아닙니다.`,
    );
    expect(invalidMarkSource).not.toContain("Binance");
    expect(invalidMarkText).not.toContain(String(unavailableMark));
    expect(invalidMarkWeakness).not.toContain(String(unavailableMark));
    expect(invalidMarkPnl).not.toContain(String(unavailableMark));
    expect(invalidMarkProposal.executionResult).toBeUndefined();

    const eventsRoot = path.join(dataRoot, "agent-events");
    const preservedEvents = `${eventsRoot}.preserved`;
    if (fs.existsSync(eventsRoot)) fs.renameSync(eventsRoot, preservedEvents);
    fs.writeFileSync(eventsRoot, "not-a-directory");
    const partialStop = await page.request.post(
      `${origin}/api/rextora/paper/session/${encodeURIComponent(missingPrice.session.id)}`,
      {
        data: {
          action: "stop",
          strategyId: missingPrice.strategy.id,
          agentSessionId,
          idempotencyKey: "partial-event-stop",
        },
        headers: { Origin: origin },
      },
    );
    const partialText = await partialStop.text();
    expect(partialStop.ok(), partialText).toBe(true);
    const partialBody = JSON.parse(partialText) as {
      data?: { session?: PaperSessionBody; activityEventStatus?: string };
    };
    expect(partialBody.data?.session).toMatchObject({
      id: missingPrice.session.id,
      status: "stopped",
      exchangeCalled: false,
    });
    expect(partialBody.data?.activityEventStatus).toBe("pending");
    expect(fs.statSync(eventsRoot).isFile()).toBe(true);
    fs.rmSync(eventsRoot, { force: true });
    if (fs.existsSync(preservedEvents)) fs.renameSync(preservedEvents, eventsRoot);

    const otherContext = await browser.newContext();
    const otherPage = await otherContext.newPage();
    await login(otherPage.request, other.username, "paper-lifecycle-other-pass");
    const foreign = await readSession(otherPage.request, sessionId!);
    expect(foreign.status).toBe(404);
    await otherContext.close();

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
