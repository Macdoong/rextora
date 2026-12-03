import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as followUpPost } from "../app/api/rextora/strategy-search/follow-up/route";
import { POST as createSearchPost } from "../app/api/rextora/strategy-search/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { createStrategy, getStrategyById } from "../src/lib/rextora/strategy/strategyStore";
import {
  activatePaperSession,
  applySafePaperSessionCloseAccounting,
  failPaperSession,
  preparePaperSession,
  recordPaperSessionSignalEvaluation,
} from "../src/lib/rextora/paper/paperSessionStore";
import { savePaperPositions } from "../src/lib/rextora/storage/tradeStore";
import { getSearchPlan } from "../src/lib/rextora/strategySearch/searchPlan";
import { handleSearchCreate, normalizeSearchCreateBody } from "../src/lib/rextora/agent/v2/tools/execHandlers";
import { createToolContext } from "../src/lib/rextora/agent/v2/tools/toolContext";

type Actor = { userId: string; cookie: string };

function request(actor: Actor, body: Record<string, unknown>): Request {
  return new Request("http://localhost/api/rextora/strategy-search/follow-up", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Cookie: actor.cookie,
    },
    body: JSON.stringify(body),
  });
}

describe("Paper follow-up uses owner-authorized persisted session evidence", () => {
  let dataRoot: string;
  let paperRoot: string;
  let previousDataRoot: string | undefined;
  let previousStrategiesRoot: string | undefined;
  let previousPaperRoot: string | undefined;
  let owner: Actor;
  let other: Actor;
  let sessionId: string;
  let strategyId: string;

  it("preserves the opaque Paper source reference when expanding AI shorthand", () => {
    const researchBasis = {
      source: "paper",
      paperSessionId: "paper-session-reference",
      suggestedResearchBasisId: "paper_supplement",
    };
    const normalized = normalizeSearchCreateBody({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchBasis,
    });
    expect(normalized.researchBasis).toEqual(researchBasis);
    expect(normalized.symbols).toEqual(["BTCUSDT"]);
    expect(normalized.timeframe).toBe("15m");
  });

  beforeEach(async () => {
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-follow-up-paper-"));
    paperRoot = path.join(dataRoot, "paper-sessions");
    previousDataRoot = process.env.REXTORA_DATA_DIR;
    previousStrategiesRoot = process.env.REXTORA_STRATEGIES_DIR;
    previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
    process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
    invalidateJsonStoreCache();

    const makeActor = async (username: string): Promise<Actor> => {
      const user = await createUser({
        username,
        displayName: username,
        role: "operator",
        password: `${username}-test-password-9f3a`,
      });
      const session = createSession(user.userId);
      return {
        userId: user.userId,
        cookie: `${AUTH_SESSION_COOKIE}=${session.token}`,
      };
    };
    owner = await makeActor("followup_paper_owner");
    other = await makeActor("followup_paper_other");

    const strategy = createStrategy({
      name: "Persisted Paper follow-up fixture",
      ownerUserId: owner.userId,
      strategyType: "safe_params",
    });
    strategyId = strategy.id;
    const prepared = preparePaperSession(
      {
        strategyId,
        ownerUserId: owner.userId,
        virtualBalance: 1_000,
        symbol: "ETHUSDT",
        timeframe: "1h",
      },
      { rootDir: paperRoot },
    );
    activatePaperSession(prepared.id, { rootDir: paperRoot });
    applySafePaperSessionCloseAccounting({
      paperSessionId: prepared.id,
      paperStrategyId: strategyId,
      closeId: "persisted-follow-up-close",
      realizedNetUsdt: -25,
      options: { rootDir: paperRoot },
    });
    savePaperPositions([
      {
        id: "owned-open-position",
        symbol: "ETHUSDT",
        side: "Long",
        entryPrice: 2_000,
        currentPrice: 2_010,
        quantity: 1,
        leverage: 1,
        unrealizedPnl: 12.5,
        margin: 2_000,
        stopLoss: 1_900,
        takeProfit: 2_200,
        mode: "PAPER",
        serviceState: "paper",
        paperSessionId: prepared.id,
        paperStrategyId: strategyId,
      },
      {
        id: "foreign-open-position",
        symbol: "BTCUSDT",
        side: "Long",
        entryPrice: 60_000,
        currentPrice: 61_000,
        quantity: 1,
        leverage: 1,
        unrealizedPnl: 99_999,
        margin: 60_000,
        stopLoss: 59_000,
        takeProfit: 62_000,
        mode: "PAPER",
        serviceState: "paper",
        paperSessionId: "another-paper-session",
        paperStrategyId: "another-strategy",
      },
    ]);
    sessionId = prepared.id;
  });

  afterEach(() => {
    invalidateJsonStoreCache();
    if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataRoot;
    if (previousStrategiesRoot === undefined) delete process.env.REXTORA_STRATEGIES_DIR;
    else process.env.REXTORA_STRATEGIES_DIR = previousStrategiesRoot;
    if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
    else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  it("rejects client metrics when no Paper session identity is supplied", async () => {
    const response = await followUpPost(
      request(owner, {
        source: "paper",
        strategyId,
        paperRealizedPnl: 999_999,
        paperTradeCount: 999,
      }),
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { ok?: boolean; error?: string };
    expect(body.ok).toBe(false);
    expect(body.error).toContain("paperSessionId");
  });

  it("uses persisted values and ignores forged request metrics", async () => {
    const evaluatedSession = recordPaperSessionSignalEvaluation({
      paperSessionId: sessionId,
      strategyId,
      strategyHash: getStrategyById(strategyId)!.strategyHash,
      symbol: "ETHUSDT",
      timeframe: "1h",
      candleOpenTime: Date.UTC(2026, 0, 10),
      passed: true,
      marketDataSource: "binance",
      options: { rootDir: paperRoot },
    });
    expect(evaluatedSession?.signalCount).toBe(1);
    expect(evaluatedSession?.evaluationCount).toBe(1);
    const response = await followUpPost(
      request(owner, {
        source: "paper",
        strategyId,
        paperSessionId: sessionId,
        paperRealizedPnl: 999_999,
        paperUnrealizedPnl: 888_888,
        paperTradeCount: 999,
        paperSignalCount: 999,
        paperEvaluationCount: 999,
        symbol: "BTCUSDT",
        timeframe: "15m",
      }),
    );
    expect(response.status, await response.clone().text()).toBe(200);
    const body = (await response.json()) as {
      data?: {
        suggestedCreateJobBody?: {
          symbols?: string[];
          timeframe?: string;
          researchBasis?: Record<string, unknown> & { paperSessionId?: string | null };
        };
        paperFeedback?: {
          strategyId: string;
          paperMetrics: {
            realizedPnl: number | null;
            unrealizedPnl: number | null;
            tradeCount: number | null;
            signalCount: number | null;
            evaluationCount: number | null;
            evaluationCoverageAvailable: boolean;
          };
          deviations?: Array<{ key?: string; available?: boolean; measured?: number | null; expected?: number | null }>;
          comparison?: { paperSessionId: string | null; actualTrades: number | null };
        } | null;
      };
    };
    expect(body.data?.paperFeedback).toMatchObject({
      strategyId,
      paperMetrics: {
        realizedPnl: -25,
        unrealizedPnl: null,
        tradeCount: 1,
        signalCount: 1,
        evaluationCount: 1,
        evaluationCoverageAvailable: true,
      },
      comparison: { paperSessionId: sessionId, actualTrades: 1 },
    });
    expect(body.data?.suggestedCreateJobBody).toMatchObject({
      symbols: ["ETHUSDT"],
      timeframe: "1h",
    });
    expect(body.data?.suggestedCreateJobBody?.researchBasis?.paperSessionId).toBe(sessionId);
    const suggestion = body.data?.suggestedCreateJobBody;
    expect(suggestion).toBeTruthy();
    const createResponse = await createSearchPost(new Request(
      "http://localhost/api/rextora/strategy-search",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Cookie: owner.cookie,
          "Idempotency-Key": `paper-follow-up-${sessionId}`,
        },
        body: JSON.stringify({
          ...suggestion,
          researchBasis: {
            ...suggestion?.researchBasis,
            // Creation must ignore client-supplied financial values and snapshot the owned session.
            paperMetrics: { realizedPnl: 999_999, unrealizedPnl: 999_999, tradeCount: 999 },
          },
        }),
      },
    ));
    expect(createResponse.status, await createResponse.clone().text()).toBe(201);
    const createBody = (await createResponse.json()) as { data?: { id?: string } };
    expect(createBody.data?.id).toBeTruthy();
    expect(getSearchPlan(createBody.data!.id!)?.paperResearchBasis).toMatchObject({
      source: "paper",
      paperSessionId: sessionId,
      strategyId,
      operationalState: {
        status: "active",
        heartbeatAt: expect.any(String),
        failureRecorded: false,
        stopReasonCategory: null,
      },
      paperMetrics: {
        realizedPnl: -25,
        unrealizedPnl: null,
        tradeCount: 1,
        evaluationCoverage: {
          available: true,
          startedAt: expect.any(String),
          signalCount: 1,
          evaluationCount: 1,
        },
        realizedMaxDrawdownPct: 2.5,
      },
      backtestBaseline: { status: "not_linked" },
    });
    const agentCreated = await handleSearchCreate({
      createBody: {
        ...suggestion,
        researchBasis: {
          ...suggestion?.researchBasis,
          paperMetrics: { realizedPnl: 999_999, unrealizedPnl: 999_999, tradeCount: 999 },
        },
      },
    }, createToolContext({
      userId: owner.userId,
      userRole: "operator",
      sessionId: "paper-follow-up-agent-session",
      approvalId: "paper-follow-up-approved-create",
      approved: true,
    }));
    expect(agentCreated.jobId).toBeTruthy();
    expect(getSearchPlan(agentCreated.jobId)?.paperResearchBasis).toMatchObject({
      paperSessionId: sessionId,
      paperMetrics: { realizedPnl: -25, unrealizedPnl: null, tradeCount: 1 },
    });
    const { operatorPlan: _operatorPlan, ...unplannedSuggestion } = suggestion!;
    const unplannedCreate = await createSearchPost(new Request(
      "http://localhost/api/rextora/strategy-search",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Cookie: owner.cookie,
          "Idempotency-Key": `paper-follow-up-${sessionId}`,
        },
        body: JSON.stringify(unplannedSuggestion),
      },
    ));
    expect(unplannedCreate.status).toBe(400);
    expect(body.data?.paperFeedback?.deviations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        key: "drawdown_difference",
        available: false,
        measured: 0.025,
        expected: null,
      }),
    ]));
  });

  it("hides another user's Paper session", async () => {
    const response = await followUpPost(
      request(other, {
        source: "paper",
        strategyId,
        paperSessionId: sessionId,
        paperRealizedPnl: 999_999,
      }),
    );
    expect(response.status).toBe(404);
  });

  it("persists legacy Paper sessions without claiming evaluation coverage", async () => {
    const response = await followUpPost(
      request(owner, { source: "paper", paperSessionId: sessionId }),
    );
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as {
      data?: { suggestedCreateJobBody?: Record<string, unknown> };
    };
    const suggestion = body.data?.suggestedCreateJobBody;
    expect(suggestion).toBeTruthy();
    const createResponse = await createSearchPost(new Request(
      "http://localhost/api/rextora/strategy-search",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Cookie: owner.cookie,
          "Idempotency-Key": `paper-follow-up-${sessionId}`,
        },
        body: JSON.stringify(suggestion),
      },
    ));
    expect(createResponse.status, await createResponse.clone().text()).toBe(201);
    const created = await createResponse.json() as { data?: { id?: string } };
    expect(getSearchPlan(created.data!.id!)?.paperResearchBasis?.paperMetrics)
      .toMatchObject({
        evaluationCoverage: {
          available: false,
          startedAt: null,
          signalCount: null,
          evaluationCount: null,
        },
      });
  });

  it("persists safe failure context without exposing raw Paper errors", async () => {
    failPaperSession(sessionId, "private-provider-token", { rootDir: paperRoot });
    const response = await followUpPost(
      request(owner, { source: "paper", paperSessionId: sessionId }),
    );
    expect(response.status, await response.clone().text()).toBe(200);
    const body = await response.json() as {
      data?: { suggestedCreateJobBody?: Record<string, unknown> };
    };
    const createResponse = await createSearchPost(new Request(
      "http://localhost/api/rextora/strategy-search",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Cookie: owner.cookie,
          "Idempotency-Key": `paper-failure-follow-up-${sessionId}`,
        },
        body: JSON.stringify(body.data?.suggestedCreateJobBody),
      },
    ));
    expect(createResponse.status, await createResponse.clone().text()).toBe(201);
    const created = await createResponse.json() as { data?: { id?: string } };
    const snapshot = getSearchPlan(created.data!.id!)?.paperResearchBasis;
    expect(snapshot?.operationalState).toEqual({
      status: "failed",
      heartbeatAt: expect.any(String),
      failureRecorded: true,
      stopReasonCategory: "failed",
    });
    expect(JSON.stringify(snapshot)).not.toContain("private-provider-token");
  });

  it("refuses to derive follow-up evidence after the strategy definition hash changes", async () => {
    const strategyPath = path.join(dataRoot, "strategies", `${strategyId}.json`);
    const record = JSON.parse(fs.readFileSync(strategyPath, "utf8")) as {
      params?: Record<string, unknown>;
    };
    const numericParam = Object.entries(record.params ?? {}).find(
      ([, value]) => typeof value === "number" && Number.isFinite(value),
    );
    expect(numericParam).toBeTruthy();
    record.params = {
      ...record.params,
      [numericParam![0]]: (numericParam![1] as number) + 0.01,
    };
    fs.writeFileSync(strategyPath, JSON.stringify(record));

    const response = await followUpPost(
      request(owner, { source: "paper", paperSessionId: sessionId }),
    );
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error?: string };
    expect(body.error).toContain("전략 정의가 변경되었습니다");
  });
});
