import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GET as listStrategiesApi,
  POST as mutateStrategy,
} from "../app/api/rextora/strategies/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { getRuntimeState } from "../src/lib/rextora/runtimeState";
import {
  createStrategy,
  computeStrategyRevision,
  getLiveActiveStrategy,
  getStrategyById,
  listStrategies as listStoredStrategies,
  registerLiveCandidate,
  setLiveActiveStrategy,
} from "../src/lib/rextora/strategy/strategyStore";

type Actor = { userId: string; headers: Record<string, string> };

function mutationRequest(actor: Actor, id: string): Request {
  return new Request("http://localhost/api/rextora/strategies", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Cookie: actor.headers.Cookie!,
      Origin: "http://localhost",
    },
    body: JSON.stringify({ action: "mark_live_candidate", id }),
  });
}

async function responseBody(response: Response) {
  return (await response.json()) as { ok?: boolean; error?: string; data?: unknown };
}

function listRequest(actor: Actor): Request {
  return new Request("http://localhost/api/rextora/strategies", {
    headers: { Cookie: actor.headers.Cookie! },
  });
}

describe("Live candidate registration is separate from active selection", () => {
  let dataRoot: string;
  let strategiesRoot: string;
  let previousDataRoot: string | undefined;
  let previousStrategiesRoot: string | undefined;
  let owner: Actor;
  let otherOperator: Actor;
  let viewer: Actor;

  beforeEach(async () => {
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-live-candidate-"));
    strategiesRoot = path.join(dataRoot, "strategies");
    previousDataRoot = process.env.REXTORA_DATA_DIR;
    previousStrategiesRoot = process.env.REXTORA_STRATEGIES_DIR;
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_STRATEGIES_DIR = strategiesRoot;
    invalidateJsonStoreCache();

    const createActor = async (username: string, role: "operator" | "viewer"): Promise<Actor> => {
      const user = await createUser({
        username,
        displayName: username,
        role,
        password: `${username}-test-password-9f3a`,
      });
      const session = createSession(user.userId);
      return {
        userId: user.userId,
        headers: { Cookie: `${AUTH_SESSION_COOKIE}=${session.token}` },
      };
    };
    owner = await createActor("candidate_owner", "operator");
    otherOperator = await createActor("candidate_other", "operator");
    viewer = await createActor("candidate_viewer", "viewer");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    invalidateJsonStoreCache();
    if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataRoot;
    if (previousStrategiesRoot === undefined) delete process.env.REXTORA_STRATEGIES_DIR;
    else process.env.REXTORA_STRATEGIES_DIR = previousStrategiesRoot;
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  async function ownedStrategy(name: string, actor = owner) {
    // createStrategy currently derives its default ID from millisecond time.
    await new Promise((resolve) => setTimeout(resolve, 2));
    return createStrategy({
      name,
      timeframe: "15m",
      ownerUserId: actor.userId,
    });
  }

  it("marks only eligibility and preserves active target, peer state, identity and definition", async () => {
    const active = await ownedStrategy("active target");
    const alreadyEligible = await ownedStrategy("existing candidate");
    registerLiveCandidate(alreadyEligible.id);
    setLiveActiveStrategy(active.id);
    const candidate = await ownedStrategy("new candidate");
    const before = listStoredStrategies().map((strategy) => ({
      id: strategy.id,
      liveActive: strategy.liveActive,
      liveEligible: strategy.liveEligible,
    }));
    const identityBefore = getStrategyById(candidate.id)!;
    const runtimeBefore = { ...getRuntimeState() };
    const ordersPath = path.join(dataRoot, "orders.json");
    const ordersBefore = fs.existsSync(ordersPath)
      ? fs.readFileSync(ordersPath, "utf8")
      : null;
    const response = await mutateStrategy(mutationRequest(owner, candidate.id));
    const responseJson = await responseBody(response);
    const result = responseJson.data as ReturnType<typeof getStrategyById>;
    const after = listStoredStrategies();
    const candidateRecord = JSON.parse(
      fs.readFileSync(path.join(strategiesRoot, `${candidate.id}.json`), "utf8"),
    );
    const index = JSON.parse(
      fs.readFileSync(path.join(strategiesRoot, "index.json"), "utf8"),
    ) as { strategies: Array<Record<string, unknown>> };
    const candidateIndex = index.strategies.find((row) => row.id === candidate.id);
    const activeIndex = index.strategies.find((row) => row.id === active.id);
    const reloadedApiResponse = await listStrategiesApi(listRequest(owner));
    const reloadedApiBody = await responseBody(reloadedApiResponse);
    const apiStrategies = reloadedApiBody.data as Array<{
      id: string;
      liveEligible: boolean;
      liveActive: boolean;
    }>;
    const reloadedCandidate = apiStrategies.find((strategy) => strategy.id === candidate.id);
    const reloadedActive = apiStrategies.find((strategy) => strategy.id === active.id);

    expect(response.status).toBe(200);
    expect(responseJson.ok).toBe(true);
    expect(reloadedApiResponse.status).toBe(200);
    expect(getLiveActiveStrategy()?.id).toBe(active.id);
    expect(getRuntimeState()).toEqual(runtimeBefore);
    expect(
      fs.existsSync(ordersPath) ? fs.readFileSync(ordersPath, "utf8") : null,
    ).toBe(ordersBefore);
    expect(after.find((strategy) => strategy.id === active.id)?.liveActive).toBe(true);
    expect(after.find((strategy) => strategy.id === active.id)?.liveEligible).toBe(
      before.find((strategy) => strategy.id === active.id)?.liveEligible,
    );
    expect(after.find((strategy) => strategy.id === alreadyEligible.id)).toMatchObject({
      liveActive: false,
      liveEligible: true,
    });
    expect(result).toMatchObject({
      id: candidate.id,
      ownerUserId: owner.userId,
      liveActive: false,
      liveEligible: true,
      paramsHash: identityBefore.paramsHash,
      strategyHash: identityBefore.strategyHash,
    });
    expect(result.definition).toEqual(identityBefore.definition);
    expect(candidateRecord).toMatchObject({ liveEligible: true, liveActive: false });
    expect(candidateIndex).toMatchObject({ liveEligible: true, liveActive: false });
    expect(activeIndex).toMatchObject({ liveEligible: true, liveActive: true });
    expect(reloadedCandidate).toMatchObject({ liveEligible: true, liveActive: false });
    expect(reloadedActive).toMatchObject({ liveActive: true });
  });

  it("rejects save-payload attempts to mutate ownership or lifecycle authority", async () => {
    const active = await ownedStrategy("immutable active target");
    setLiveActiveStrategy(active.id);
    const before = getStrategyById(active.id)!;
    const response = await mutateStrategy(new Request("http://localhost/api/rextora/strategies", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Cookie: owner.headers.Cookie!,
        Origin: "http://localhost",
      },
      body: JSON.stringify({
        action: "save",
        id: active.id,
        expectedStrategyRevision: computeStrategyRevision(before),
        patch: {
          ownerUserId: otherOperator.userId,
          liveActive: false,
          liveEligible: false,
          paperActive: true,
        },
      }),
    }));
    const body = await responseBody(response);

    expect(response.status).toBe(400);
    expect(body.ok).toBe(false);
    const after = getStrategyById(active.id)!;
    expect(after.ownerUserId).toBe(before.ownerUserId);
    expect(after.liveActive).toBe(true);
    expect(after.liveEligible).toBe(before.liveEligible);
    expect(after.paperActive).toBe(before.paperActive);
    expect(getLiveActiveStrategy()?.id).toBe(active.id);
  });

  it("is idempotent for duplicate requests without changing the record or index", async () => {
    const candidate = await ownedStrategy("repeat candidate");
    registerLiveCandidate(candidate.id);
    const recordPath = path.join(strategiesRoot, `${candidate.id}.json`);
    const indexPath = path.join(strategiesRoot, "index.json");
    const recordBefore = fs.readFileSync(recordPath, "utf8");
    const indexBefore = fs.readFileSync(indexPath, "utf8");

    const first = registerLiveCandidate(candidate.id);
    const second = registerLiveCandidate(candidate.id);

    expect(first).toEqual(second);
    expect(fs.readFileSync(recordPath, "utf8")).toBe(recordBefore);
    expect(fs.readFileSync(indexPath, "utf8")).toBe(indexBefore);
    expect(getStrategyById(candidate.id)?.liveActive).toBe(false);
  });

  it("serializes concurrent duplicate candidate requests and keeps record, index, and active target consistent", async () => {
    const active = await ownedStrategy("active target for concurrent registration");
    const candidate = await ownedStrategy("concurrent candidate");
    setLiveActiveStrategy(active.id);

    const [firstResponse, secondResponse] = await Promise.all([
      mutateStrategy(mutationRequest(owner, candidate.id)),
      mutateStrategy(mutationRequest(owner, candidate.id)),
    ]);
    const [firstBody, secondBody] = await Promise.all([
      responseBody(firstResponse),
      responseBody(secondResponse),
    ]);
    const record = JSON.parse(
      fs.readFileSync(path.join(strategiesRoot, `${candidate.id}.json`), "utf8"),
    ) as { id: string; liveEligible: boolean; liveActive: boolean };
    const index = JSON.parse(
      fs.readFileSync(path.join(strategiesRoot, "index.json"), "utf8"),
    ) as { strategies: Array<{ id: string; liveEligible: boolean; liveActive: boolean }> };
    const indexedCandidate = index.strategies.find((row) => row.id === candidate.id);

    expect(firstResponse.status).toBe(200);
    expect(secondResponse.status).toBe(200);
    expect(firstBody.ok).toBe(true);
    expect(secondBody.ok).toBe(true);
    expect(record).toMatchObject({ id: candidate.id, liveEligible: true, liveActive: false });
    expect(indexedCandidate).toMatchObject({ liveEligible: true, liveActive: false });
    expect(getLiveActiveStrategy()?.id).toBe(active.id);
  });

  it("rejects cross-owner and unauthorized viewer requests", async () => {
    const candidate = await ownedStrategy("owned candidate");
    const crossOwner = await mutateStrategy(mutationRequest(otherOperator, candidate.id));
    const viewerRequest = await mutateStrategy(mutationRequest(viewer, candidate.id));

    expect(crossOwner.status).toBe(404);
    expect((await responseBody(viewerRequest)).ok).toBe(false);
    expect(viewerRequest.status).toBe(403);
    expect(getStrategyById(candidate.id)?.liveEligible).toBe(false);
  });

  it("keeps locked strategies protected", async () => {
    const candidate = await ownedStrategy("locked candidate");
    const candidatePath = path.join(strategiesRoot, `${candidate.id}.json`);
    fs.writeFileSync(candidatePath, JSON.stringify({ ...candidate, locked: true }, null, 2));

    const response = await mutateStrategy(mutationRequest(owner, candidate.id));
    expect(response.status).toBe(404);
    expect((await responseBody(response)).ok).toBe(false);
    expect(getStrategyById(candidate.id)?.liveEligible).toBe(false);
  });

  it("returns a failure instead of success when the candidate record cannot be persisted", async () => {
    const candidate = await ownedStrategy("write failure candidate");
    vi.spyOn(fs, "writeFileSync").mockImplementationOnce(() => {
      throw new Error("isolated persistence failure");
    });

    const response = await mutateStrategy(mutationRequest(owner, candidate.id));
    const body = await responseBody(response);

    expect(response.status).toBe(400);
    expect(body.ok).toBe(false);
    expect(body.error).toContain("isolated persistence failure");
    expect(getStrategyById(candidate.id)?.liveEligible).toBe(false);
    expect(getLiveActiveStrategy()).toBeUndefined();
  });

  it("rolls back the record when the index mirror cannot be persisted", async () => {
    const candidate = await ownedStrategy("index failure candidate");
    const originalIndex = fs.readFileSync(path.join(strategiesRoot, "index.json"), "utf8");
    const realRename = fs.renameSync;
    let failedIndexWrite = false;
    vi.spyOn(fs, "renameSync").mockImplementation(((source, target) => {
      if (!failedIndexWrite && String(target).endsWith(`${path.sep}index.json`)) {
        failedIndexWrite = true;
        throw new Error("isolated index persistence failure");
      }
      return realRename(source as never, target as never);
    }) as typeof fs.renameSync);

    const response = await mutateStrategy(mutationRequest(owner, candidate.id));
    const body = await responseBody(response);

    expect(response.status).toBe(400);
    expect(body.ok).toBe(false);
    expect(body.error).toContain("isolated index persistence failure");
    expect(getStrategyById(candidate.id)?.liveEligible).toBe(false);
    expect(fs.readFileSync(path.join(strategiesRoot, "index.json"), "utf8")).toBe(originalIndex);
  });

  it("repairs the index after recovering the candidate record from a registration interrupted by process loss", async () => {
    const active = await ownedStrategy("active target before module reload");
    const candidate = await ownedStrategy("candidate before module reload");
    setLiveActiveStrategy(active.id);

    // Simulate process loss after the authoritative strategy file was durably
    // written but before the mirrored index update began.
    const candidatePath = path.join(strategiesRoot, `${candidate.id}.json`);
    const initialCandidateRecord = JSON.parse(fs.readFileSync(candidatePath, "utf8")) as Record<string, unknown>;
    fs.writeFileSync(candidatePath, JSON.stringify({ ...initialCandidateRecord, liveEligible: true }, null, 2));

    const candidateOnDisk = JSON.parse(
      fs.readFileSync(candidatePath, "utf8"),
    ) as { liveEligible: boolean; liveActive: boolean };
    const indexBeforeReload = JSON.parse(
      fs.readFileSync(path.join(strategiesRoot, "index.json"), "utf8"),
    ) as { strategies: Array<{ id: string; liveEligible: boolean; liveActive: boolean }> };

    // A fresh module graph drops the in-process store/API caches while retaining
    // only the isolated files, just as a restarted worker would.
    vi.resetModules();
    const [{ GET: reloadedListStrategiesApi }, { AUTH_SESSION_COOKIE }] = await Promise.all([
      import("../app/api/rextora/strategies/route"),
      import("../src/lib/rextora/auth/authTypes"),
    ]);
    const reloadedResponse = await reloadedListStrategiesApi(
      new Request("http://localhost/api/rextora/strategies", {
        headers: { Cookie: `${AUTH_SESSION_COOKIE}=${owner.headers.Cookie!.split("=")[1]}` },
      }),
    );
    const reloadedBody = await responseBody(reloadedResponse);
    const reloadedStrategies = reloadedBody.data as Array<{
      id: string;
      liveEligible: boolean;
      liveActive: boolean;
    }>;
    const reloadedCandidate = reloadedStrategies.find((row) => row.id === candidate.id);
    const reloadedActive = reloadedStrategies.find((row) => row.id === active.id);
    const indexAfterReload = JSON.parse(
      fs.readFileSync(path.join(strategiesRoot, "index.json"), "utf8"),
    ) as { strategies: Array<{ id: string; liveEligible: boolean; liveActive: boolean }> };
    const candidateIndexBeforeReload = indexBeforeReload.strategies.find((row) => row.id === candidate.id);
    const candidateIndexAfterReload = indexAfterReload.strategies.find((row) => row.id === candidate.id);

    expect(candidateOnDisk).toMatchObject({ liveEligible: true, liveActive: false });
    expect(candidateIndexBeforeReload).toMatchObject({ liveEligible: false, liveActive: false });
    expect(reloadedResponse.status).toBe(200);
    expect(reloadedCandidate).toMatchObject({ liveEligible: true, liveActive: false });
    expect(reloadedActive).toMatchObject({ liveActive: true });
    expect(candidateIndexAfterReload).toMatchObject({ liveEligible: true, liveActive: false });
  });
});
