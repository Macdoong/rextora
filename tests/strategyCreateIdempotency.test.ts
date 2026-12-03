import fs from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as readStrategies, POST as mutateStrategy } from "../app/api/rextora/strategies/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { computeStrategyRevision, createStrategy, getStrategiesRoot, getStrategyById, listStrategies, saveStrategy } from "../src/lib/rextora/strategy/strategyStore";
import * as strategyStore from "../src/lib/rextora/strategy/strategyStore";
import { buildComboAwareStrategyName } from "../src/lib/rextora/strategySearch/readableStrategyName";
import { buildStrategyExecutionProvenance } from "../src/lib/rextora/strategy/strategyExecutionProvenance";
import type { CanonicalStrategyDefinition, LeafCondition } from "../src/lib/rextora/strategy/definition/types";
import { computeStrategyHash } from "../src/lib/rextora/strategy/strategyHash";
import { defaultDefinition } from "../src/lib/rextora/strategy/definition/validator";

type Actor = { userId: string; headers: HeadersInit };

function request(actor: Actor, body: Record<string, unknown>, key: string): Request {
  return new Request("http://localhost/api/rextora/strategies", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "idempotency-key": key,
      ...(actor.headers as Record<string, string>),
    },
    body: JSON.stringify(body),
  });
}

describe("authenticated strategy creation idempotency", () => {
  let tmp: string;
  let previousData: string | undefined;
  let previousStrategies: string | undefined;
  let previousStrategySearch: string | undefined;
  let ownerA: Actor;
  let ownerB: Actor;

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-strategy-create-idempotency-"));
    previousData = process.env.REXTORA_DATA_DIR;
    previousStrategies = process.env.REXTORA_STRATEGIES_DIR;
    previousStrategySearch = process.env.REXTORA_STRATEGY_SEARCH_DIR;
    process.env.REXTORA_DATA_DIR = tmp;
    process.env.REXTORA_STRATEGIES_DIR = path.join(tmp, "strategies");
    process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(tmp, "strategy-search");
    invalidateJsonStoreCache();

    const userA = await createUser({
      username: "create_idempotency_a",
      displayName: "Create A",
      role: "operator",
      password: "create-idempotency-a-pass-9f3a",
    });
    const userB = await createUser({
      username: "create_idempotency_b",
      displayName: "Create B",
      role: "operator",
      password: "create-idempotency-b-pass-9f3a",
    });
    ownerA = {
      userId: userA.userId,
      headers: {
        Cookie: `${AUTH_SESSION_COOKIE}=${createSession(userA.userId).token}`,
        Origin: "http://localhost",
      },
    };
    ownerB = {
      userId: userB.userId,
      headers: {
        Cookie: `${AUTH_SESSION_COOKIE}=${createSession(userB.userId).token}`,
        Origin: "http://localhost",
      },
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (previousData === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousData;
    if (previousStrategies === undefined) delete process.env.REXTORA_STRATEGIES_DIR;
    else process.env.REXTORA_STRATEGIES_DIR = previousStrategies;
    if (previousStrategySearch === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_DIR;
    else process.env.REXTORA_STRATEGY_SEARCH_DIR = previousStrategySearch;
    invalidateJsonStoreCache();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("replays a committed create after a lost response without creating a second strategy", async () => {
    const body = { action: "create", name: "Created once", strategyType: "condition_builder", timeframe: "15m" };
    const first = await mutateStrategy(request(ownerA, body, "create-request-1"));
    const firstBody = await first.json() as { data?: { id?: string; ownerUserId?: string } };
    expect(first.status).toBe(200);

    // Simulate a lost HTTP response: the server committed the creation, but the
    // client only retains the same owner-scoped key and resends the request.
    const retry = await mutateStrategy(request(ownerA, body, "create-request-1"));
    const retryBody = await retry.json() as { data?: { id?: string; ownerUserId?: string } };

    expect(retry.status, JSON.stringify(retryBody)).toBe(200);
    expect(retryBody.data?.id).toBe(firstBody.data?.id);
    expect(retryBody.data?.ownerUserId).toBe(ownerA.userId);
    expect(getStrategyById(firstBody.data!.id!)?.ownerUserId).toBe(ownerA.userId);
    expect(listStrategies().filter((strategy) => strategy.ownerUserId === ownerA.userId)).toHaveLength(1);
  });

  it("keeps foreign-owned strategies out of both list and id-based GET responses", async () => {
    const owned = createStrategy({
      name: "Private strategy read boundary",
      ownerUserId: ownerA.userId,
      strategyType: "safe_params",
    });

    const ownerList = await readStrategies(new Request(
      "http://localhost/api/rextora/strategies?includeTest=1",
      { headers: ownerA.headers },
    ));
    const ownerBody = await ownerList.json() as { data?: Array<{ id?: string; ownerUserId?: string }> };
    expect(ownerList.status).toBe(200);
    expect(ownerBody.data).toContainEqual(expect.objectContaining({
      id: owned.id,
      ownerUserId: ownerA.userId,
    }));

    const foreignList = await readStrategies(new Request(
      "http://localhost/api/rextora/strategies?includeTest=1",
      { headers: ownerB.headers },
    ));
    const foreignBody = await foreignList.json() as { data?: Array<{ id?: string }> };
    expect(foreignList.status).toBe(200);
    expect(foreignBody.data?.some((strategy) => strategy.id === owned.id)).toBe(false);

    const foreignDetail = await readStrategies(new Request(
      `http://localhost/api/rextora/strategies?id=${encodeURIComponent(owned.id)}`,
      { headers: ownerB.headers },
    ));
    expect(foreignDetail.status).toBe(404);
    expect(getStrategyById(owned.id)?.ownerUserId).toBe(ownerA.userId);
  });

  it("conceals a foreign strategy from save mutations without changing its record or index", async () => {
    const owned = createStrategy({
      name: "Foreign save protection",
      ownerUserId: ownerA.userId,
      strategyType: "safe_params",
    });
    const strategyPath = path.join(getStrategiesRoot(), `${owned.id}.json`);
    const indexPath = path.join(getStrategiesRoot(), "index.json");
    const strategyBytes = fs.readFileSync(strategyPath);
    const indexBytes = fs.readFileSync(indexPath);

    const response = await mutateStrategy(request(ownerB, {
      action: "save",
      id: owned.id,
      expectedStrategyRevision: computeStrategyRevision(owned),
      patch: { name: "Unauthorized foreign overwrite" },
    }, "foreign-owner-save-attempt"));

    expect(response.status).toBe(404);
    expect(fs.readFileSync(strategyPath)).toEqual(strategyBytes);
    expect(fs.readFileSync(indexPath)).toEqual(indexBytes);
    expect(getStrategyById(owned.id)).toEqual(owned);
    expect(listStrategies().filter((strategy) => strategy.id === owned.id)).toEqual([owned]);
  });

  it("returns an explicit server error rather than an empty strategy list when a record is unreadable", async () => {
    const strategy = createStrategy({
      name: "Corrupt strategy read failure",
      ownerUserId: ownerA.userId,
    });
    const strategyPath = path.join(getStrategiesRoot(), `${strategy.id}.json`);
    const originalBytes = fs.readFileSync(strategyPath, "utf8");
    fs.writeFileSync(strategyPath, "{corrupt-json", "utf8");

    try {
      const response = await readStrategies(new Request("http://localhost/api/rextora/strategies", {
        headers: ownerA.headers,
      }));
      const body = await response.json() as { ok?: boolean; error?: string; data?: unknown };

      expect(response.status).toBe(500);
      expect(body.ok).toBe(false);
      expect(body.error).toMatch(/전략 저장 파일을 읽을 수 없어 전체 목록을 안전하게 제공할 수 없습니다/);
      expect(body).not.toHaveProperty("data");
    } finally {
      fs.writeFileSync(strategyPath, originalBytes, "utf8");
    }
  });

  it("rejects a stale concurrent full-definition save instead of losing the other condition edit", async () => {
    const strategy = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Concurrent condition edits",
      strategyType: "condition_builder",
      timeframe: "15m",
      definition: defaultDefinition({ strategyId: "pending", strategyName: "Concurrent condition edits" }),
    });
    const unrelated = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Unrelated strategy stays untouched",
      strategyType: "safe_params",
    });
    const baseRevision = computeStrategyRevision(strategy);
    expect(baseRevision).toMatch(/^[a-f0-9]{64}$/);
    const makeLeaf = (id: string, value: number): LeafCondition => ({
      id,
      type: "rsi",
      category: "indicator",
      enabled: true,
      description: id,
      parameters: { period: 14 },
      comparison: "below",
      value,
      validationStatus: "ok",
    });
    const longEdit = structuredClone(strategy.definition!) as CanonicalStrategyDefinition;
    longEdit.entryConditions.long.children.push(makeLeaf("concurrent-long-rsi", 30));
    const shortEdit = structuredClone(strategy.definition!) as CanonicalStrategyDefinition;
    shortEdit.entryConditions.short.children.push(makeLeaf("concurrent-short-rsi", 70));

    const [longResponse, shortResponse] = await Promise.all([
      mutateStrategy(request(ownerA, {
        action: "save",
        id: strategy.id,
        expectedStrategyRevision: baseRevision,
        patch: { definition: longEdit },
      }, "save-long-edit")),
      mutateStrategy(request(ownerA, {
        action: "save",
        id: strategy.id,
        expectedStrategyRevision: baseRevision,
        patch: { definition: shortEdit },
      }, "save-short-edit")),
    ]);
    const responseStatuses = [longResponse.status, shortResponse.status].sort();
    expect(responseStatuses).toEqual([200, 409]);

    const persisted = getStrategyById(strategy.id)!;
    const longPersisted = persisted.definition!.entryConditions.long.children
      .some((node) => node.type !== "group" && node.id === "concurrent-long-rsi");
    const shortPersisted = persisted.definition!.entryConditions.short.children
      .some((node) => node.type !== "group" && node.id === "concurrent-short-rsi");
    expect(Number(longPersisted) + Number(shortPersisted)).toBe(1);
    expect(persisted).toMatchObject({ id: strategy.id, ownerUserId: ownerA.userId });
    expect(persisted.strategyHash).toBe(computeStrategyHash(persisted.definition!));
    expect(listStrategies().find((item) => item.id === strategy.id)).toEqual(persisted);
    expect(getStrategyById(unrelated.id)).toEqual(unrelated);
  });

  it("requires an expected canonical revision on authenticated save requests", async () => {
    const strategy = createStrategy({ ownerUserId: ownerA.userId, name: "Revision required", strategyType: "safe_params" });
    const response = await mutateStrategy(request(ownerA, {
      action: "save",
      id: strategy.id,
      patch: { name: "Must not be applied" },
    }, "save-without-revision"));
    const body = await response.json() as { ok?: boolean; error?: string };

    expect(response.status).toBe(400);
    expect(body.error).toContain("저장 기준 전략 버전");
    expect(getStrategyById(strategy.id)).toEqual(strategy);
  });

  it("exposes a full-record revision to Builder reads without persisting it or changing strategy identity", async () => {
    const strategy = createStrategy({ ownerUserId: ownerA.userId, name: "Revision API contract", strategyType: "safe_params" });
    const response = await readStrategies(new Request(
      `http://localhost/api/rextora/strategies?id=${encodeURIComponent(strategy.id)}`,
      { headers: ownerA.headers },
    ));
    expect(response.status).toBe(200);
    const body = await response.json() as { data?: { strategyRevision?: string; strategyHash?: string } };
    expect(body.data?.strategyRevision).toBe(computeStrategyRevision(strategy));
    expect(body.data?.strategyHash).toBe(strategy.strategyHash);
    expect(getStrategyById(strategy.id)).not.toHaveProperty("strategyRevision");
  });

  it("rejects a stale metadata save without conflating revision with behavioral strategy identity", async () => {
    const strategy = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Metadata revision",
      strategyType: "safe_params",
    });
    const originalStrategyHash = strategy.strategyHash;
    const baseRevision = computeStrategyRevision(strategy);
    const first = await mutateStrategy(request(ownerA, {
      action: "save",
      id: strategy.id,
      expectedStrategyRevision: baseRevision,
      patch: { name: "Renamed elsewhere" },
    }, "metadata-save-first"));
    expect(first.status).toBe(200);

    const stale = await mutateStrategy(request(ownerA, {
      action: "save",
      id: strategy.id,
      expectedStrategyRevision: baseRevision,
      patch: { name: "Stale rename" },
    }, "metadata-save-stale"));
    expect(stale.status).toBe(409);
    const current = getStrategyById(strategy.id)!;
    expect(current.name).toBe("Renamed elsewhere");
    expect(current.strategyHash).toBe(originalStrategyHash);
    expect(computeStrategyRevision(current)).not.toBe(baseRevision);
  });

  it("preserves a concurrent description edit during library archive", async () => {
    const strategy = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Archive concurrency",
      description: "original description",
      strategyType: "safe_params",
    });
    const realSetArchived = strategyStore.setStrategyLibraryArchived.bind(strategyStore);
    let injected = false;
    vi.spyOn(strategyStore, "setStrategyLibraryArchived").mockImplementation((id, archived) => {
      if (!injected && id === strategy.id && archived) {
        injected = true;
        strategyStore.updateStrategyDisplayMeta(id, { description: "concurrent user description" });
      }
      return realSetArchived(id, archived);
    });

    const response = await mutateStrategy(request(ownerA, {
      action: "library_archive",
      id: strategy.id,
    }, "archive-concurrent-description"));

    expect(response.status).toBe(200);
    expect(injected).toBe(true);
    expect(getStrategyById(strategy.id)?.description)
      .toBe("concurrent user description · libraryCategory=archive");
  });

  it("regenerates the automatic alias from the latest parameters under concurrent save", async () => {
    const strategy = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Automatic alias concurrency",
      strategyType: "safe_params",
      timeframe: "15m",
      symbols: ["BTCUSDT"],
    });
    const realRegenerate = strategyStore.regenerateStrategyAutoName.bind(strategyStore);
    let injected = false;
    vi.spyOn(strategyStore, "regenerateStrategyAutoName").mockImplementation((id) => {
      if (!injected && id === strategy.id) {
        injected = true;
        const current = getStrategyById(id)!;
        saveStrategy(id, {
          params: { ...current.params, confirm_bull: !current.params.confirm_bull },
        }, computeStrategyRevision(current));
      }
      return realRegenerate(id);
    });

    const response = await mutateStrategy(request(ownerA, {
      action: "regenerate_auto_name",
      id: strategy.id,
    }, "regenerate-alias-concurrent-save"));

    expect(response.status).toBe(200);
    expect(injected).toBe(true);
    const persisted = getStrategyById(strategy.id)!;
    const expected = buildComboAwareStrategyName({
      params: persisted.params as unknown as Record<string, unknown>,
      symbol: persisted.symbols?.[0] ?? "BTCUSDT",
      timeframe: persisted.timeframe,
    });
    expect(persisted.displayAlias).toBe(expected);
  });

  it("rejects a stale display rename after the strategy definition changed", async () => {
    const strategy = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Stale display rename",
      strategyType: "safe_params",
    });
    const staleRevision = computeStrategyRevision(strategy);
    const newer = getStrategyById(strategy.id)!;
    saveStrategy(strategy.id, {
      params: { ...newer.params, confirm_bull: !newer.params.confirm_bull },
    }, computeStrategyRevision(newer));

    const response = await mutateStrategy(request(ownerA, {
      action: "rename_display",
      id: strategy.id,
      expectedStrategyRevision: staleRevision,
      displayAlias: "stale alias",
      displayName: "stale display name",
    }, "stale-display-rename"));

    expect(response.status).toBe(409);
    expect(getStrategyById(strategy.id)).toMatchObject({
      displayAlias: null,
      displayName: null,
    });
    const current = getStrategyById(strategy.id)!;
    const fresh = await mutateStrategy(request(ownerA, {
      action: "rename_display",
      id: strategy.id,
      expectedStrategyRevision: computeStrategyRevision(current),
      displayAlias: "fresh alias",
      displayName: "fresh display name",
    }, "fresh-display-rename"));
    expect(fresh.status).toBe(200);
    expect(getStrategyById(strategy.id)).toMatchObject({
      displayAlias: "fresh alias",
      displayName: "fresh display name",
    });
  });

  it("preserves structured research provenance when the owner edits the strategy description", async () => {
    const strategy = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Promoted candidate display metadata",
      strategyType: "condition_builder",
    });
    const provenance = buildStrategyExecutionProvenance({
      engineCostModel: "safe_execution_price_v1",
      rankingCompatibilityGroup: "safe_execution_price_v1",
      researchEvaluationHash: "evaluation-hash-fixture",
      sourceResearchJobId: "owner-research-job-fixture",
      sourceIteration: 7,
      candidateParamsHash: "candidate-params-hash-fixture",
      reconstructed: false,
    });
    expect(provenance).toBeTruthy();
    // Seed the isolated persisted fixture as a promotion would. The public
    // strategy save patch intentionally cannot author system provenance.
    const strategyPath = path.join(getStrategiesRoot(), `${strategy.id}.json`);
    const persistedFixture = JSON.parse(fs.readFileSync(strategyPath, "utf8")) as Record<string, unknown>;
    persistedFixture.sourceParamsHash = "candidate-params-hash-fixture";
    persistedFixture.executionProvenance = provenance;
    fs.writeFileSync(strategyPath, JSON.stringify(persistedFixture), "utf8");
    const beforeRename = getStrategyById(strategy.id)!;
    const originalStrategyHash = beforeRename.strategyHash;

    const response = await mutateStrategy(request(ownerA, {
      action: "rename_display",
      id: strategy.id,
      expectedStrategyRevision: computeStrategyRevision(beforeRename),
      description: "Owner-authored display copy without source markers",
    }, "rename-promoted-candidate-description"));
    const responseBody = await response.json() as { data?: { description?: string } };
    const persisted = getStrategyById(strategy.id)!;

    expect(response.status, JSON.stringify(responseBody)).toBe(200);
    expect(persisted.description).toBe("Owner-authored display copy without source markers");
    expect(persisted.executionProvenance).toEqual(provenance);
    expect(persisted.sourceParamsHash).toBe("candidate-params-hash-fixture");
    expect(persisted.strategyHash).toBe(originalStrategyHash);
    expect(persisted.ownerUserId).toBe(ownerA.userId);
  });

  it("reports an uncertain save when the index write fails after the strategy record is durable", async () => {
    const strategy = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Index failure before",
      strategyType: "safe_params",
    });
    const indexPath = path.join(getStrategiesRoot(), "index.json");
    const originalRename = fs.renameSync.bind(fs);
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to) === indexPath) throw new Error("injected index replacement failure");
      return originalRename(from, to);
    });

    const response = await mutateStrategy(request(ownerA, {
      action: "save",
      id: strategy.id,
      expectedStrategyRevision: computeStrategyRevision(strategy),
      patch: { name: "Index failure after" },
    }, "save-index-write-failure"));

    expect(response.status).toBe(503);
    vi.restoreAllMocks();
    expect(getStrategyById(strategy.id)?.name).toBe("Index failure after");
  });

  it("acknowledges an exact canonical save replay after its file committed but index write failed", async () => {
    const strategy = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Before exact save replay",
      strategyType: "safe_params",
    });
    const expectedStrategyRevision = computeStrategyRevision(strategy);
    const body = {
      action: "save",
      id: strategy.id,
      expectedStrategyRevision,
      patch: { name: "After exact save replay" },
    };
    const indexPath = path.join(getStrategiesRoot(), "index.json");
    const originalRename = fs.renameSync.bind(fs);
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to) === indexPath) throw new Error("injected exact-replay index failure");
      return originalRename(from, to);
    });

    const firstResponse = await mutateStrategy(request(ownerA, body, "exact-save-replay-key"));
    expect(firstResponse.status).toBe(503);
    vi.restoreAllMocks();

    const persistedAfterUncertainResponse = getStrategyById(strategy.id)!;
    const revisionAfterUncertainResponse = computeStrategyRevision(persistedAfterUncertainResponse);
    const replayResponse = await mutateStrategy(request(ownerA, body, "exact-save-replay-key"));
    const replayBody = await replayResponse.json() as { data?: { name?: string; strategyRevision?: string } };

    expect(replayResponse.status).toBe(200);
    expect(replayBody.data?.name).toBe("After exact save replay");
    expect(replayBody.data?.strategyRevision).toBe(revisionAfterUncertainResponse);
    expect(computeStrategyRevision(getStrategyById(strategy.id)!)).toBe(revisionAfterUncertainResponse);
    expect(listStrategies().filter((candidate) => candidate.id === strategy.id)).toHaveLength(1);
  });

  it("recovers when the strategy commit succeeds but the completion receipt write fails", async () => {
    const body = { action: "create", name: "Receipt recovery", strategyType: "safe_params", timeframe: "15m" };
    const realRename = fs.renameSync;
    let receiptRenames = 0;
    vi.spyOn(fs, "renameSync").mockImplementation(((source, target) => {
      if (String(target).includes(".strategy-create-idempotency")) {
        receiptRenames += 1;
        if (receiptRenames === 2) throw new Error("injected completion receipt failure");
      }
      return realRename(source as never, target as never);
    }) as typeof fs.renameSync);

    const interrupted = await mutateStrategy(request(ownerA, body, "receipt-recovery-key"));
    expect(interrupted.status).toBe(503);
    expect(listStrategies().filter((strategy) => strategy.ownerUserId === ownerA.userId)).toHaveLength(1);
    const committedId = listStrategies().find((strategy) => strategy.ownerUserId === ownerA.userId)?.id;
    vi.restoreAllMocks();

    const recovered = await mutateStrategy(request(ownerA, body, "receipt-recovery-key"));
    const recoveredBody = await recovered.json() as { data?: { id?: string } };
    expect(recovered.status).toBe(200);
    expect(recoveredBody.data?.id).toBe(committedId);
    expect(listStrategies().filter((strategy) => strategy.ownerUserId === ownerA.userId)).toHaveLength(1);
  });

  it("serializes concurrent duplicate create requests to one persisted strategy", async () => {
    const body = { action: "create", name: "Concurrent create", strategyType: "safe_params", timeframe: "15m" };
    const [first, second] = await Promise.all([
      mutateStrategy(request(ownerA, body, "same-concurrent-key")),
      mutateStrategy(request(ownerA, body, "same-concurrent-key")),
    ]);
    const firstBody = await first.json() as { data?: { id?: string } };
    const secondBody = await second.json() as { data?: { id?: string } };

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(firstBody.data?.id).toBe(secondBody.data?.id);
    expect(listStrategies().filter((strategy) => strategy.ownerUserId === ownerA.userId)).toHaveLength(1);
  });

  it("fails closed on a reserved strategy-ID file collision without overwriting it", async () => {
    const key = "reserved-strategy-id-collision";
    const collisionId = `custom_idem_${crypto.createHash("sha256")
      .update(JSON.stringify([ownerA.userId, key])).digest("hex")}`;
    const unrelated = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Unrelated canonical strategy",
      strategyType: "safe_params",
    });
    const unrelatedBytes = fs.readFileSync(path.join(getStrategiesRoot(), `${unrelated.id}.json`));
    const collisionPath = path.join(getStrategiesRoot(), `${collisionId}.json`);
    fs.writeFileSync(collisionPath, unrelatedBytes);

    try {
      const beforeCollisionBytes = fs.readFileSync(collisionPath);
      const response = await mutateStrategy(request(ownerA, {
        action: "create",
        name: "Must not replace an occupied identity",
        strategyType: "safe_params",
      }, key));

      expect(response.status).toBe(409);
      expect(fs.readFileSync(collisionPath)).toEqual(beforeCollisionBytes);
      expect(fs.readFileSync(path.join(getStrategiesRoot(), `${unrelated.id}.json`))).toEqual(unrelatedBytes);
      expect(getStrategyById(unrelated.id)).toEqual(unrelated);
      expect(listStrategies().some((strategy) => strategy.id === collisionId)).toBe(false);
    } finally {
      fs.rmSync(collisionPath, { force: true });
    }
  });

  it("rejects changed payloads for a used key and allows distinct or other-owner keys", async () => {
    const first = await mutateStrategy(
      request(ownerA, { action: "create", name: "Original", strategyType: "safe_params" }, "shared-key"),
    );
    expect(first.status).toBe(200);

    const conflict = await mutateStrategy(
      request(ownerA, { action: "create", name: "Changed", strategyType: "safe_params" }, "shared-key"),
    );
    expect(conflict.status).toBe(409);
    expect(listStrategies().filter((strategy) => strategy.ownerUserId === ownerA.userId)).toHaveLength(1);

    const distinct = await mutateStrategy(
      request(ownerA, { action: "create", name: "Distinct", strategyType: "safe_params" }, "distinct-key"),
    );
    expect(distinct.status).toBe(200);

    const otherOwner = await mutateStrategy(
      request(ownerB, { action: "create", name: "Other owner", strategyType: "safe_params" }, "shared-key"),
    );
    expect(otherOwner.status).toBe(200);
    expect(listStrategies().filter((strategy) => strategy.ownerUserId === ownerA.userId)).toHaveLength(2);
    expect(listStrategies().filter((strategy) => strategy.ownerUserId === ownerB.userId)).toHaveLength(1);
  });

  it("replays a committed strategy copy after a lost response without creating a second clone", async () => {
    const source = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Copy retry source",
      strategyType: "safe_params",
    });
    const body = { action: "copy", id: source.id, name: "Copy retry clone" };

    const first = await mutateStrategy(request(ownerA, body, "copy-request-1"));
    const firstBody = await first.json() as { data?: { id?: string; ownerUserId?: string; sourceStrategyId?: string } };
    const retry = await mutateStrategy(request(ownerA, body, "copy-request-1"));
    const retryBody = await retry.json() as { data?: { id?: string; ownerUserId?: string; sourceStrategyId?: string } };

    expect(first.status).toBe(200);
    expect(retry.status, JSON.stringify(retryBody)).toBe(200);
    expect(retryBody.data?.id).toBe(firstBody.data?.id);
    expect(firstBody.data).toMatchObject({ ownerUserId: ownerA.userId, sourceStrategyId: source.id });
    expect(retryBody.data).toMatchObject({ ownerUserId: ownerA.userId, sourceStrategyId: source.id });
    expect(listStrategies().filter((strategy) => strategy.ownerUserId === ownerA.userId)).toHaveLength(2);
  });

  it("binds copy retries to the exact owner and request and requires a key", async () => {
    const source = createStrategy({ ownerUserId: ownerA.userId, name: "Copy binding source", strategyType: "safe_params" });
    const first = await mutateStrategy(request(ownerA, { action: "copy", id: source.id, name: "Bound copy" }, "copy-bound-key"));
    expect(first.status).toBe(200);

    const changed = await mutateStrategy(request(ownerA, { action: "copy", id: source.id, name: "Different copy" }, "copy-bound-key"));
    expect(changed.status).toBe(409);

    const otherOwner = await mutateStrategy(request(ownerB, { action: "copy", id: source.id, name: "Bound copy" }, "copy-bound-key"));
    expect(otherOwner.status).toBe(404);
    const withoutKey = await mutateStrategy(new Request("http://localhost/api/rextora/strategies", {
      method: "POST",
      headers: { "content-type": "application/json", ...(ownerA.headers as Record<string, string>) },
      body: JSON.stringify({ action: "copy", id: source.id, name: "Unkeyed copy" }),
    }));
    expect(withoutKey.status).toBe(400);
    expect(listStrategies().filter((strategy) => strategy.ownerUserId === ownerA.userId)).toHaveLength(2);
  });

  it("can idempotently copy an existing copy while preserving its canonical base source", async () => {
    const source = createStrategy({ ownerUserId: ownerA.userId, name: "Copy chain source", strategyType: "safe_params" });
    const firstCopy = await mutateStrategy(request(ownerA, { action: "copy", id: source.id, name: "First copy" }, "copy-chain-1"));
    const firstCopyBody = await firstCopy.json() as { data: { id: string } };
    const secondCopy = await mutateStrategy(request(ownerA, { action: "copy", id: firstCopyBody.data.id, name: "Second copy" }, "copy-chain-2"));
    const secondCopyBody = await secondCopy.json() as { data?: { id?: string; sourceStrategyId?: string; ownerUserId?: string } };
    expect(secondCopy.status).toBe(200);
    expect(secondCopyBody.data).toMatchObject({ sourceStrategyId: source.id, ownerUserId: ownerA.userId });
    expect(listStrategies().filter((strategy) => strategy.ownerUserId === ownerA.userId)).toHaveLength(3);
  });

  it("keeps a lost-acknowledgment delete retry state-safe without affecting unrelated strategies", async () => {
    const target = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Delete retry target",
      strategyType: "safe_params",
    });
    const unrelated = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Delete retry unrelated",
      strategyType: "safe_params",
    });
    const body = { action: "delete", id: target.id };

    const foreignAttempt = await mutateStrategy(request(ownerB, body, "foreign-delete-retry-key"));
    expect(foreignAttempt.status).toBe(404);
    expect(getStrategyById(target.id)?.ownerUserId).toBe(ownerA.userId);

    // The first response is deliberately not observed, modeling a successful
    // delete whose acknowledgment was lost in transit.
    const first = await mutateStrategy(request(ownerA, body, "delete-retry-key"));
    expect(first.status).toBe(200);
    const firstBody = await first.json() as { ok?: boolean };
    expect(firstBody.ok).toBe(true);

    // The exact owner/key replay returns the same durable deletion result.
    const retry = await mutateStrategy(request(ownerA, body, "delete-retry-key"));
    const retryBody = await retry.json() as { ok?: boolean; error?: string };
    expect(retry.status).toBe(200);
    expect(retryBody).toMatchObject({ ok: true });
    expect(getStrategyById(target.id)).toBeUndefined();
    expect(getStrategyById(unrelated.id)).toMatchObject({
      id: unrelated.id,
      ownerUserId: ownerA.userId,
      name: "Delete retry unrelated",
    });
    expect(listStrategies().filter((strategy) => strategy.ownerUserId === ownerA.userId).map((s) => s.id))
      .toEqual(expect.arrayContaining([unrelated.id]));
    expect(listStrategies().some((strategy) => strategy.id === target.id)).toBe(false);
  });

  it("exposes the post-delete audit failure boundary without touching unrelated strategies", async () => {
    const target = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Delete audit failure target",
      strategyType: "safe_params",
    });
    const unrelated = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Delete audit failure unrelated",
      strategyType: "safe_params",
    });
    const realAppendFile = fs.appendFileSync.bind(fs);
    vi.spyOn(fs, "appendFileSync").mockImplementation(((file, ...args) => {
      if (path.basename(String(file)) === "deletion-audit.jsonl") {
        throw new Error("injected deletion audit persistence failure");
      }
      return realAppendFile(file as never, ...args as never[]);
    }) as typeof fs.appendFileSync);

    const response = await mutateStrategy(
      request(ownerA, { action: "delete", id: target.id }, "delete-audit-failure-key"),
    );
    const body = await response.json() as { ok?: boolean; error?: string };

    expect(response.status).toBe(503);
    expect(body).toMatchObject({
      ok: false,
      error: "전략 삭제는 완료됐지만 삭제 이력 저장이 확인되지 않았습니다. 전략 목록을 새로고침해 상태를 확인하세요.",
    });
    expect(getStrategyById(target.id)).toBeUndefined();
    expect(getStrategyById(unrelated.id)?.ownerUserId).toBe(ownerA.userId);
  });

  it("repairs the delete audit on an exact owner-bound retry after the strategy is gone", async () => {
    const target = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Delete audit exact-retry target",
      strategyType: "safe_params",
    });
    const otherTarget = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Delete audit changed-target fixture",
      strategyType: "safe_params",
    });
    const key = "delete-audit-exact-retry";
    const realAppendFile = fs.appendFileSync.bind(fs);
    let failFirstAudit = true;
    vi.spyOn(fs, "appendFileSync").mockImplementation(((file, ...args) => {
      if (path.basename(String(file)) === "deletion-audit.jsonl" && failFirstAudit) {
        failFirstAudit = false;
        throw new Error("injected delete audit write failure");
      }
      return realAppendFile(file as never, ...args as never[]);
    }) as typeof fs.appendFileSync);

    const first = await mutateStrategy(request(ownerA, { action: "delete", id: target.id }, key));
    expect(first.status).toBe(503);
    expect(getStrategyById(target.id)).toBeUndefined();

    vi.restoreAllMocks();
    const replay = await mutateStrategy(request(ownerA, { action: "delete", id: target.id }, key));
    expect(replay.status).toBe(200);
    const duplicate = await mutateStrategy(request(ownerA, { action: "delete", id: target.id }, key));
    expect(duplicate.status).toBe(200);
    const foreignReplay = await mutateStrategy(request(ownerB, { action: "delete", id: target.id }, key));
    expect(foreignReplay.status).toBe(404);
    const changedOptions = await mutateStrategy(request(ownerA, {
      action: "delete", id: target.id, detachRefsFirst: true,
    }, key));
    expect(changedOptions.status).toBe(409);
    const changedTarget = await mutateStrategy(request(ownerA, { action: "delete", id: otherTarget.id }, key));
    expect(changedTarget.status).toBe(409);
    expect(getStrategyById(otherTarget.id)?.ownerUserId).toBe(ownerA.userId);
    const auditFile = path.join(tmp, "strategy-search", "deletion-audit.jsonl");
    const events = fs.readFileSync(auditFile, "utf8").trim().split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events.filter((event) => event.action === "delete_strategy" && event.strategyId === target.id))
      .toHaveLength(1);
  });

  it("returns recoverable detach audit failure then repairs the event on exact retry", async () => {
    const target = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Detach audit recovery target",
      strategyType: "safe_params",
      description: "promoted · sourceResearchJobId=search_audit_retry_fixture · sourceTrialIteration=3",
    });
    const unrelated = createStrategy({
      ownerUserId: ownerA.userId,
      name: "Detach audit recovery unrelated",
      strategyType: "safe_params",
    });
    const identityBefore = {
      id: target.id,
      ownerUserId: target.ownerUserId,
      strategyHash: target.strategyHash,
      paramsHash: target.paramsHash,
    };
    const realAppendFile = fs.appendFileSync.bind(fs);
    let failFirstAudit = true;
    vi.spyOn(fs, "appendFileSync").mockImplementation(((file, ...args) => {
      if (path.basename(String(file)) === "deletion-audit.jsonl" && failFirstAudit) {
        failFirstAudit = false;
        throw new Error("injected detach audit persistence failure");
      }
      return realAppendFile(file as never, ...args as never[]);
    }) as typeof fs.appendFileSync);

    const failedResponse = await mutateStrategy(
      request(ownerA, { action: "detach_research_provenance", id: target.id }, "detach-audit-retry"),
    );
    const failedBody = await failedResponse.json() as { ok?: boolean; error?: string };
    expect(failedResponse.status).toBe(503);
    expect(failedBody.error).toContain("같은 작업을 다시 시도해 이력을 복구하세요");
    const detached = getStrategyById(target.id)!;
    expect(detached.description).toContain("researchProvenanceDetached=true");
    expect(detached).toMatchObject(identityBefore);

    const retry = await mutateStrategy(
      request(ownerA, { action: "detach_research_provenance", id: target.id }, "detach-audit-retry"),
    );
    const retryBody = await retry.json() as { ok?: boolean; data?: { id?: string } };
    expect(retry.status, JSON.stringify(retryBody)).toBe(200);
    expect(retryBody.data?.id).toBe(target.id);
    expect(getStrategyById(unrelated.id)).toMatchObject({
      id: unrelated.id,
      ownerUserId: ownerA.userId,
    });
    const auditFile = path.join(tmp, "strategy-search", "deletion-audit.jsonl");
    const events = fs.readFileSync(auditFile, "utf8").trim().split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events.filter((event) => event.action === "detach_research_provenance" && event.strategyId === target.id))
      .toHaveLength(1);
  });

  it("recovers a committed copy when the completion receipt write fails", async () => {
    const source = createStrategy({ ownerUserId: ownerA.userId, name: "Copy receipt source", strategyType: "safe_params" });
    const body = { action: "copy", id: source.id, name: "Receipt copy" };
    const realRename = fs.renameSync;
    let receiptRenames = 0;
    vi.spyOn(fs, "renameSync").mockImplementation(((from, to) => {
      if (String(to).includes(".strategy-copy-idempotency")) {
        receiptRenames += 1;
        if (receiptRenames === 2) throw new Error("injected copy completion receipt failure");
      }
      return realRename(from as never, to as never);
    }) as typeof fs.renameSync);

    const interrupted = await mutateStrategy(request(ownerA, body, "copy-receipt-recovery"));
    expect(interrupted.status).toBe(503);
    expect(listStrategies().filter((strategy) => strategy.ownerUserId === ownerA.userId)).toHaveLength(2);
    const committedId = listStrategies().find((strategy) => strategy.name === "Receipt copy")?.id;
    vi.restoreAllMocks();

    const recovered = await mutateStrategy(request(ownerA, body, "copy-receipt-recovery"));
    const recoveredBody = await recovered.json() as { data?: { id?: string } };
    expect(recovered.status).toBe(200);
    expect(recoveredBody.data?.id).toBe(committedId);
    expect(listStrategies().filter((strategy) => strategy.ownerUserId === ownerA.userId)).toHaveLength(2);
  });
});
