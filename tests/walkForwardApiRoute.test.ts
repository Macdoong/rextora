import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runnerMock = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("../src/lib/rextora/strategySearch/walkForwardRunner", async (importOriginal) => ({
  ...(await importOriginal()),
  startWalkForwardResearchInBackground: runnerMock.start,
}));
import { GET, POST, PUT } from "../app/api/rextora/strategy-search/[jobId]/walk-forward/route";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../components/rextora/strategySearch/formDefaults";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { createStrategySearchJobApi, setStrategySearchApiStoreOptionsForTests } from "../src/lib/rextora/strategySearch/jobApiService";
import { getWalkForwardProtocol } from "../src/lib/rextora/strategySearch/walkForwardProtocolStore";

const INTERVAL = 15 * 60_000;
const at = (day: number, bar = 0) => Date.UTC(2026, 0, day) + bar * INTERVAL;
const context = (jobId: string) => ({ params: Promise.resolve({ jobId }) });

function request(url: string, token: string, method = "GET", body?: unknown) {
  return new Request(url, {
    method,
    headers: {
      Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
      Origin: "http://localhost",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function protocolBody(createdAt: string) {
  return {
    createdAt,
    rankingCompatibilityGroup: "safe_execution_price_v1",
    folds: [
      {
        id: "fold-1",
        training: { fromOpenTime: at(1), toOpenTime: at(7, 95) },
        test: { fromOpenTime: at(8), toOpenTime: at(9, 95) },
      },
      {
        id: "fold-2",
        training: { fromOpenTime: at(1), toOpenTime: at(9, 95) },
        test: { fromOpenTime: at(10), toOpenTime: at(11, 95) },
      },
    ],
    acceptance: { minimumTradesPerSymbolPerFold: 10, maximumDrawdown: -0.1 },
    executionBudget: { maxExperimentsPerFold: 10, maxRuntimeMsPerFold: 300_000 },
  };
}

describe("owner-authorized walk-forward API", () => {
  let root: string;
  let previousData: string | undefined;
  let previousSearch: string | undefined;
  let previousStrategies: string | undefined;
  let ownerToken: string;
  let ownerUserId: string;
  let otherToken: string;
  let viewerToken: string;
  let jobId: string;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-walk-forward-api-"));
    previousData = process.env.REXTORA_DATA_DIR;
    previousSearch = process.env.REXTORA_STRATEGY_SEARCH_DIR;
    previousStrategies = process.env.REXTORA_STRATEGIES_DIR;
    process.env.REXTORA_DATA_DIR = root;
    process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(root, "strategy-search");
    process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
    invalidateJsonStoreCache();
    setStrategySearchApiStoreOptionsForTests({ rootDir: path.join(root, "strategy-search") });

    const createActor = async (username: string, role: "operator" | "viewer") => {
      const user = await createUser({ username, displayName: username, role, password: `${username}-test-password-9f3a` });
      return { userId: user.userId, token: createSession(user.userId).token };
    };
    const owner = await createActor("walkforward_owner", "operator");
    const other = await createActor("walkforward_other", "operator");
    const viewer = await createActor("walkforward_viewer", "viewer");
    ownerUserId = owner.userId;
    ownerToken = owner.token;
    otherToken = other.token;
    viewerToken = viewer.token;

    const body = operatorFormToCreateBody(createDefaultOperatorFormState());
    body.symbols = ["BTCUSDT"];
    body.timeframe = "15m";
    body.evaluationWindows = [{ id: "fold-1-training", label: "fold 1 training", fromOpenTime: at(1), toOpenTime: at(7, 95), requiredForPass: true }];
    body.dataRef = { source: "binance_historical", availableFrom: at(1), availableTo: at(11, 95) };
    body.heldOutValidationWindow = { fromOpenTime: at(8), toOpenTime: at(9, 95) };
    body.maxIterations = 10;
    body.passPolicy = { ...body.passPolicy, thresholds: { ...body.passPolicy.thresholds, minTradeCount: 10 } };
    body.operatorPlan = { ...body.operatorPlan!, candidateBudget: 10, maxExperiments: 10, stageBatchSize: 10, maxRuntimeMs: 300_000 };
    jobId = createStrategySearchJobApi(body, {
      rootDir: path.join(root, "strategy-search"),
      ownerUserId,
    }).id;
  });

  afterEach(() => {
    setStrategySearchApiStoreOptionsForTests(null);
    if (previousData === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousData;
    if (previousSearch === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_DIR;
    else process.env.REXTORA_STRATEGY_SEARCH_DIR = previousSearch;
    if (previousStrategies === undefined) delete process.env.REXTORA_STRATEGIES_DIR;
    else process.env.REXTORA_STRATEGIES_DIR = previousStrategies;
    invalidateJsonStoreCache();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("persists an immutable owner-scoped protocol before execution and returns it after reload", async () => {
    const createdAt = "2026-01-01T00:00:00.000Z";
    const body = protocolBody(createdAt);
    const first = await PUT(request(`http://localhost/api/rextora/strategy-search/${jobId}/walk-forward`, ownerToken, "PUT", body), context(jobId));
    const firstJson = await first.json() as { data?: { protocolId?: string } };
    expect(first.status).toBe(201);
    expect(firstJson.data?.protocolId).toMatch(/^walk_forward_[a-f0-9]{20}$/);
    const replay = await PUT(request(`http://localhost/api/rextora/strategy-search/${jobId}/walk-forward`, ownerToken, "PUT", body), context(jobId));
    expect(replay.status).toBe(200);
    expect(getWalkForwardProtocol(jobId, "not-the-owner")).toBeNull();

    const loaded = await GET(request(`http://localhost/api/rextora/strategy-search/${jobId}/walk-forward`, ownerToken), context(jobId));
    const loadedJson = await loaded.json() as { data?: { protocol?: { protocolId?: string }; state?: unknown; canResume?: boolean } };
    expect(loaded.status).toBe(200);
    expect(loadedJson.data?.protocol?.protocolId).toBe(firstJson.data?.protocolId);
    expect(loadedJson.data?.state).toBeNull();
    expect(loadedJson.data?.canResume).toBe(true);
  });

  it("hides another owner's protocol and blocks a viewer from reserving or starting research", async () => {
    const url = `http://localhost/api/rextora/strategy-search/${jobId}/walk-forward`;
    expect((await GET(request(url, otherToken), context(jobId))).status).toBe(404);
    expect((await PUT(request(url, viewerToken, "PUT", protocolBody("2026-01-01T00:00:00.000Z")), context(jobId))).status).toBe(403);
    const wrongOwnerPost = await POST(request(url, otherToken, "POST", { protocolId: "walk_forward_not-owned" }), context(jobId));
    expect(wrongOwnerPost.status).toBe(404);
  });

  it("rejects protocol changes after reservation and malformed folds without starting execution", async () => {
    const url = `http://localhost/api/rextora/strategy-search/${jobId}/walk-forward`;
    const original = protocolBody("2026-01-01T00:00:00.000Z");
    expect((await PUT(request(url, ownerToken, "PUT", original), context(jobId))).status).toBe(201);
    expect((await PUT(request(url, ownerToken, "PUT", { ...original, rankingCompatibilityGroup: "event_sequence_ledger_v0" }), context(jobId))).status).toBe(409);
    expect((await PUT(request(url, ownerToken, "PUT", { ...original, folds: [] }), context(jobId))).status).toBe(400);
    const state = await GET(request(url, ownerToken), context(jobId));
    expect((await state.json() as { data?: { state?: unknown } }).data?.state).toBeNull();
  });

  it.each(["training", "held-out"] as const)(
    "rejects a first-fold %s range that differs from the source Search reservation",
    async (rangeKind) => {
      const url = `http://localhost/api/rextora/strategy-search/${jobId}/walk-forward`;
      const body = protocolBody("2026-01-01T00:00:00.000Z");
      if (rangeKind === "training") {
        body.folds[0]!.training.fromOpenTime = at(2);
        body.folds[1]!.training.fromOpenTime = at(2);
      } else {
        body.folds[0]!.test.fromOpenTime = at(8, 1);
      }

      const response = await PUT(
        request(url, ownerToken, "PUT", body),
        context(jobId),
      );

      expect(response.status).toBe(409);
      expect(getWalkForwardProtocol(jobId, ownerUserId)).toBeNull();
    },
  );

  it("starts only the already-persisted protocol for its authenticated owner", async () => {
    runnerMock.start.mockReturnValue({ state: { status: "queued" }, alreadyRunning: false });
    const url = `http://localhost/api/rextora/strategy-search/${jobId}/walk-forward`;
    const body = protocolBody("2026-01-01T00:00:00.000Z");
    const saved = await PUT(request(url, ownerToken, "PUT", body), context(jobId));
    expect(saved.status).toBe(201);
    const savedJson = await saved.json() as { data?: { protocolId?: string } };
    const protocolId = savedJson.data?.protocolId;
    expect(protocolId).toBeTruthy();

    const started = await POST(request(url, ownerToken, "POST", { protocolId }), context(jobId));
    expect(started.status).toBe(202);
    expect(runnerMock.start).toHaveBeenCalledOnce();
    expect(runnerMock.start).toHaveBeenCalledWith(jobId, ownerUserId);

    const wrongProtocol = await POST(request(url, ownerToken, "POST", { protocolId: "walk_forward_other" }), context(jobId));
    expect(wrongProtocol.status).toBe(400);
    expect(runnerMock.start).toHaveBeenCalledOnce();
  });
});
