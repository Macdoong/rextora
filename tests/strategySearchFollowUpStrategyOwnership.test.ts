import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as followUpPost } from "../app/api/rextora/strategy-search/follow-up/route";
import { POST as createSearchPost } from "../app/api/rextora/strategy-search/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { createStrategy, getStrategyById, saveStrategy } from "../src/lib/rextora/strategy/strategyStore";
import { getSearchPlan } from "../src/lib/rextora/strategySearch/searchPlan";
import { defaultDefinition } from "../src/lib/rextora/strategy/definition/validator";
import { loadStrategyResearchBasis } from "../src/lib/rextora/strategySearch/strategyResearchBasis";
import { handleSearchCreate } from "../src/lib/rextora/agent/v2/tools/execHandlers";
import { createToolContext } from "../src/lib/rextora/agent/v2/tools/toolContext";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

const strategyBasisRecoveryMode = process.env.REXTORA_STRATEGY_BASIS_RECOVERY_MODE;

it.skipIf(strategyBasisRecoveryMode !== "reader")("fresh process reads the persisted strategy source basis", () => {
  const rootDir = process.env.REXTORA_STRATEGY_BASIS_RECOVERY_ROOT;
  const jobId = process.env.REXTORA_STRATEGY_BASIS_RECOVERY_JOB_ID;
  const resultPath = process.env.REXTORA_STRATEGY_BASIS_RECOVERY_RESULT;
  if (!rootDir || !jobId || !resultPath) {
    throw new Error("Strategy basis recovery reader identity is incomplete.");
  }
  const plan = getSearchPlan(jobId, { rootDir });
  expect(plan?.strategyResearchBasis).toMatchObject({
    source: "strategy",
    strategyId: process.env.REXTORA_STRATEGY_BASIS_RECOVERY_STRATEGY_ID,
    strategyHash: process.env.REXTORA_STRATEGY_BASIS_RECOVERY_STRATEGY_HASH,
    sourceOwnerUserId: process.env.REXTORA_STRATEGY_BASIS_RECOVERY_OWNER_ID,
    strategyType: "condition_builder",
    timeframe: "1h",
    symbols: ["ETHUSDT", "SOLUSDT"],
  });
  fs.writeFileSync(resultPath, JSON.stringify(plan?.strategyResearchBasis));
});

describe("strategy-source follow-up API ownership contract", () => {
  let dataRoot = "";
  let previousDataRoot: string | undefined;
  let cleanupStrategies: (() => void) | undefined;
  let owner: Awaited<ReturnType<typeof createUser>>;
  let other: Awaited<ReturnType<typeof createUser>>;
  let strategyId = "";

  beforeEach(async () => {
    previousDataRoot = process.env.REXTORA_DATA_DIR;
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-follow-up-strategy-owner-"));
    process.env.REXTORA_DATA_DIR = dataRoot;
    cleanupStrategies = installIsolatedStrategyStore().cleanup;
    invalidateJsonStoreCache();

    const unique = randomUUID();
    owner = await createUser({
      username: `followup_strategy_owner_${unique}`,
      displayName: "Follow-up strategy owner",
      role: "operator",
      password: "follow-up-owner-password-8f2a",
    });
    other = await createUser({
      username: `followup_strategy_other_${unique}`,
      displayName: "Follow-up strategy other",
      role: "operator",
      password: "follow-up-other-password-8f2a",
    });
    strategyId = createStrategy({
      name: "Owner-bound follow-up strategy",
      ownerUserId: owner.userId,
      strategyType: "safe_params",
    }).id;
  });

  afterEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = undefined;
    invalidateJsonStoreCache();
    if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataRoot;
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  function request(actorUserId: string, body: Record<string, unknown>): Request {
    const session = createSession(actorUserId);
    return new Request("http://localhost/api/rextora/strategy-search/follow-up", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
        cookie: `${AUTH_SESSION_COOKIE}=${session.token}`,
      },
      body: JSON.stringify(body),
    });
  }

  it.each([
    ["missing", {}],
    ["blank", { strategyId: "  " }],
  ])("rejects a %s strategy identity instead of suggesting improve_best", async (_label, identity) => {
    const response = await followUpPost(request(owner.userId, {
      source: "strategy",
      ...identity,
    }));

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("strategyId");
    expect(fs.existsSync(path.join(dataRoot, "strategy-search"))).toBe(false);
  });

  it("conceals a foreign owner's strategy and creates no Search job", async () => {
    const response = await followUpPost(request(other.userId, {
      source: "strategy",
      strategyId,
    }));

    expect(response.status).toBe(404);
    expect(fs.existsSync(path.join(dataRoot, "strategy-search"))).toBe(false);
  });

  it("rejects Live follow-up without an owner-verifiable Live evidence source", async () => {
    const response = await followUpPost(request(owner.userId, {
      source: "live",
      strategyId,
    }));

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Live");
    expect(fs.existsSync(path.join(dataRoot, "strategy-search"))).toBe(false);
  });

  it("returns a read-only proposal bound to the authenticated owner's exact strategy", async () => {
    const response = await followUpPost(request(owner.userId, {
      source: "strategy",
      strategyId,
    }));

    expect(response.status).toBe(200);
    const body = await response.json() as {
      data?: {
        suggestedCreateJobBody?: {
          autoStart?: boolean;
          researchBasis?: { source?: string; strategyId?: string | null };
        };
      };
    };
    expect(body.data?.suggestedCreateJobBody).toMatchObject({
      autoStart: false,
      researchBasis: { source: "strategy", strategyId },
    });
    expect(fs.existsSync(path.join(dataRoot, "strategy-search"))).toBe(false);
  });

  it("inherits the saved strategy timeframe instead of silently defaulting to 15m", async () => {
    const hourly = createStrategy({
      name: "Hourly source strategy",
      ownerUserId: owner.userId,
      strategyType: "safe_params",
      timeframe: "1h",
    });

    const response = await followUpPost(request(owner.userId, {
      source: "strategy",
      strategyId: hourly.id,
    }));

    expect(response.status).toBe(200);
    const body = await response.json() as {
      data?: { suggestedCreateJobBody?: { timeframe?: string; autoStart?: boolean } };
    };
    expect(body.data?.suggestedCreateJobBody).toMatchObject({
      timeframe: "1h",
      autoStart: false,
    });
    expect(fs.existsSync(path.join(dataRoot, "strategy-search"))).toBe(false);
  });

  it("fails closed instead of substituting 15m when the saved strategy timeframe is unknown", async () => {
    const unknownTimeframe = createStrategy({
      name: "Unknown-timeframe source strategy",
      ownerUserId: owner.userId,
      strategyType: "safe_params",
      timeframe: "unknown",
    });

    const response = await followUpPost(request(owner.userId, {
      source: "strategy",
      strategyId: unknownTimeframe.id,
    }));

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Unsupported follow-up timeframe");
    expect(fs.existsSync(path.join(dataRoot, "strategy-search"))).toBe(false);
  });

  it("uses canonical definition market identity instead of legacy summary defaults", async () => {
    const canonicalSource = createStrategy({
      name: "Canonical ETH hourly source",
      ownerUserId: owner.userId,
      strategyType: "safe_params",
      definition: defaultDefinition({
        strategyId: "fixture-placeholder-id",
        strategyName: "Canonical ETH hourly source",
        strategyType: "condition_builder",
        timeframe: "1h",
        symbols: ["ETHUSDT", "SOLUSDT"],
      }),
    });

    expect(loadStrategyResearchBasis(canonicalSource.id, { userId: owner.userId }).strategyType)
      .toBe("condition_builder");

    const response = await followUpPost(request(owner.userId, {
      source: "strategy",
      strategyId: canonicalSource.id,
    }));

    expect(response.status).toBe(200);
    const body = await response.json() as {
      data?: { suggestedCreateJobBody?: { symbols?: string[]; timeframe?: string } };
    };
    expect(body.data?.suggestedCreateJobBody).toMatchObject({
      symbols: ["ETHUSDT", "SOLUSDT"],
      timeframe: "1h",
    });
  });

  it("revalidates and persists the exact strategy identity when its proposal becomes a Search job", async () => {
    const canonicalSource = createStrategy({
      name: "Persisted canonical ETH hourly source",
      ownerUserId: owner.userId,
      strategyType: "safe_params",
      definition: defaultDefinition({
        strategyId: "fixture-placeholder-id",
        strategyName: "Persisted canonical ETH hourly source",
        strategyType: "condition_builder",
        timeframe: "1h",
        symbols: ["ETHUSDT", "SOLUSDT"],
      }),
    });
    const proposalResponse = await followUpPost(request(owner.userId, {
      source: "strategy",
      strategyId: canonicalSource.id,
    }));
    expect(proposalResponse.status).toBe(200);
    const proposalBody = await proposalResponse.json() as {
      data?: { suggestedCreateJobBody?: Record<string, unknown> };
    };
    const proposedCreateBody = proposalBody.data?.suggestedCreateJobBody;
    expect(proposedCreateBody?.researchBasis).toMatchObject({
      source: "strategy",
      strategyId: canonicalSource.id,
      strategyHash: expect.any(String),
    });

    const createRequest = new Request("http://localhost/api/rextora/strategy-search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
        cookie: request(owner.userId, {}).headers.get("cookie") ?? "",
        "Idempotency-Key": `strategy-follow-up-${randomUUID()}`,
      },
      body: JSON.stringify(proposedCreateBody),
    });
    const createResponse = await createSearchPost(createRequest);
    const createText = await createResponse.text();
    expect(createResponse.status, createText).toBe(201);
    const created = JSON.parse(createText) as { data?: { id?: string } };
    expect(created.data?.id).toBeTruthy();
    const plan = getSearchPlan(created.data!.id!);
    expect(plan?.strategyResearchBasis).toMatchObject({
      source: "strategy",
      strategyId: canonicalSource.id,
      sourceOwnerUserId: owner.userId,
      strategyHash: getStrategyById(canonicalSource.id)?.strategyHash,
      strategyType: "condition_builder",
      timeframe: "1h",
      symbols: ["ETHUSDT", "SOLUSDT"],
    });

    const expectedStrategyHash = getStrategyById(canonicalSource.id)?.strategyHash;
    const resultPath = path.join(dataRoot, "fresh-process-strategy-basis.json");
    const child = spawnSync(process.execPath, [
      path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
      "run",
      "tests/strategySearchFollowUpStrategyOwnership.test.ts",
      "--maxWorkers=1",
      "--no-file-parallelism",
      "-t",
      "fresh process reads the persisted strategy source basis",
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITEST: "true",
        REXTORA_STRATEGY_BASIS_RECOVERY_MODE: "reader",
        REXTORA_STRATEGY_BASIS_RECOVERY_ROOT: path.join(dataRoot, "strategy-search"),
        REXTORA_STRATEGY_BASIS_RECOVERY_JOB_ID: created.data!.id!,
        REXTORA_STRATEGY_BASIS_RECOVERY_RESULT: resultPath,
        REXTORA_STRATEGY_BASIS_RECOVERY_STRATEGY_ID: canonicalSource.id,
        REXTORA_STRATEGY_BASIS_RECOVERY_STRATEGY_HASH: expectedStrategyHash ?? "",
        REXTORA_STRATEGY_BASIS_RECOVERY_OWNER_ID: owner.userId,
      },
    });
    expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);
    expect(JSON.parse(fs.readFileSync(resultPath, "utf8"))).toMatchObject({
      strategyId: canonicalSource.id,
      strategyHash: expectedStrategyHash,
      sourceOwnerUserId: owner.userId,
      strategyType: "condition_builder",
      timeframe: "1h",
      symbols: ["ETHUSDT", "SOLUSDT"],
    });

    const proposedBasis = proposedCreateBody!.researchBasis;
    const v2Created = await handleSearchCreate({ createBody: {
      symbol: "BTCUSDT",
      timeframe: "15m",
      patterns: ["order_block"],
      researchBasis: proposedBasis,
    } }, createToolContext({
      userId: owner.userId,
      userRole: "operator",
      sessionId: `strategy-follow-up-v2-${randomUUID()}`,
      approvalId: `strategy-follow-up-v2-approval-${randomUUID()}`,
      approved: true,
    }));
    expect(getSearchPlan(v2Created.jobId)?.strategyResearchBasis).toMatchObject({
      strategyId: canonicalSource.id,
      strategyHash: expectedStrategyHash,
      sourceOwnerUserId: owner.userId,
      strategyType: "condition_builder",
      timeframe: "1h",
      symbols: ["ETHUSDT", "SOLUSDT"],
    });

  });

  it("rejects a strategy-sourced proposal after its canonical definition changes", async () => {
    const proposalResponse = await followUpPost(request(owner.userId, {
      source: "strategy",
      strategyId,
    }));
    const proposalBody = await proposalResponse.json() as {
      data?: { suggestedCreateJobBody?: Record<string, unknown> };
    };
    const proposedCreateBody = proposalBody.data?.suggestedCreateJobBody;
    expect(proposedCreateBody?.researchBasis).toMatchObject({
      source: "strategy",
      strategyId,
      strategyHash: expect.any(String),
      paramsHash: expect.any(String),
    });

    const current = getStrategyById(strategyId)!;
    saveStrategy(strategyId, {
      params: { ...current.params, ema_fast: current.params.ema_fast + 1 },
    });
    const actorRequest = request(owner.userId, {});
    const createResponse = await createSearchPost(new Request("http://localhost/api/rextora/strategy-search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
        cookie: actorRequest.headers.get("cookie") ?? "",
        "Idempotency-Key": `stale-strategy-follow-up-${randomUUID()}`,
      },
      body: JSON.stringify(proposedCreateBody),
    }));

    expect(createResponse.status).toBe(409);
    expect(await createResponse.text()).toContain("전략 정의가 변경");
    expect(fs.existsSync(path.join(dataRoot, "strategy-search"))).toBe(false);
  });

  it("conceals a foreign strategy when a copied follow-up proposal is submitted for creation", async () => {
    const proposalResponse = await followUpPost(request(owner.userId, {
      source: "strategy",
      strategyId,
    }));
    const proposalBody = await proposalResponse.json() as {
      data?: { suggestedCreateJobBody?: Record<string, unknown> };
    };
    const actorRequest = request(other.userId, {});
    const createResponse = await createSearchPost(new Request("http://localhost/api/rextora/strategy-search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
        cookie: actorRequest.headers.get("cookie") ?? "",
        "Idempotency-Key": `foreign-strategy-follow-up-${randomUUID()}`,
      },
      body: JSON.stringify(proposalBody.data?.suggestedCreateJobBody),
    }));

    expect(createResponse.status).toBe(404);
    expect(fs.existsSync(path.join(dataRoot, "strategy-search"))).toBe(false);
  });
});
