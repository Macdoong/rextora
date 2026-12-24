import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as strategiesGET } from "../app/api/rextora/strategies/route";
import { GET as searchGET } from "../app/api/rextora/strategy-search/route";
import { GET as storageGET } from "../app/api/rextora/strategy-search/storage-summary/route";
import { AUTH_SESSION_COOKIE, AUTH_SESSION_TTL_MS, AUTH_USERS_FILE } from "../src/lib/rextora/auth/authTypes";
import { createSession, resolveSessionTokenReadOnly } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { setStrategySearchApiStoreOptionsForTests } from "../src/lib/rextora/strategySearch/jobApiService";

let root = "";
let originalEnv: Record<string, string | undefined> = {};

function snapshotTree(directory: string): Array<{ path: string; sha256: string; mtimeMs: number }> {
  if (!fs.existsSync(directory)) return [];
  const entries: Array<{ path: string; sha256: string; mtimeMs: number }> = [];
  const visit = (current: string) => {
    for (const item of fs.readdirSync(current, { withFileTypes: true })) {
      const filePath = path.join(current, item.name);
      const relativePath = path.relative(directory, filePath);
      if (item.isDirectory()) visit(filePath);
      else if (item.isFile()) {
        const stat = fs.statSync(filePath);
        entries.push({
          path: relativePath,
          sha256: createHash("sha256").update(fs.readFileSync(filePath)).digest("hex"),
          mtimeMs: stat.mtimeMs,
        });
      }
    }
  };
  visit(directory);
  return entries.sort((a, b) => a.path.localeCompare(b.path));
}

function request(pathname: string, cookie?: string): Request {
  return new Request(`http://localhost${pathname}`, {
    headers: cookie ? { Cookie: cookie } : {},
  });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-phase07i-safe-read-"));
  for (const key of [
    "REXTORA_DATA_DIR",
    "REXTORA_STRATEGIES_DIR",
    "REXTORA_STRATEGY_SEARCH_DIR",
    "REXTORA_TEST_USE_EXPLICIT_STORE_ROOT",
  ]) originalEnv[key] = process.env[key];
  process.env.REXTORA_DATA_DIR = root;
  process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
  process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(root, "strategy-search");
  process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
  invalidateJsonStoreCache();
  setStrategySearchApiStoreOptionsForTests({ rootDir: process.env.REXTORA_STRATEGY_SEARCH_DIR });
});

afterEach(() => {
  setStrategySearchApiStoreOptionsForTests(null);
  invalidateJsonStoreCache();
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  originalEnv = {};
  fs.rmSync(root, { recursive: true, force: true });
});

describe("PHASE 07-I safe read routes", () => {
  it("rejects invalid, expired, and disabled sessions without recovery or writes", async () => {
    const active = await createUser({ username: "phase07i_session_active", displayName: "active fixture", role: "operator", password: "phase07i-active-password" });
    const expired = createSession(active.userId, Date.now() - AUTH_SESSION_TTL_MS - 1);
    const expiredCookie = `${AUTH_SESSION_COOKIE}=${expired.token}`;
    const invalid = await searchGET(request("/api/rextora/strategy-search?readOnlyPage=1&limit=1", `${AUTH_SESSION_COOKIE}=not-a-session-token`));
    const stale = await searchGET(request("/api/rextora/strategy-search?readOnlyPage=1&limit=1", expiredCookie));
    expect(invalid.status).toBe(401);
    expect(stale.status).toBe(401);

    const disabledUser = await createUser({ username: "phase07i_session_disabled", displayName: "disabled fixture", role: "operator", password: "phase07i-disabled-password" });
    const disabledSession = createSession(disabledUser.userId);
    const usersFile = path.join(root, AUTH_USERS_FILE);
    const usersStore = JSON.parse(fs.readFileSync(usersFile, "utf8")) as { users: Array<{ userId: string; disabledAt?: string | null }> };
    const storedUser = usersStore.users.find((user) => user.userId === disabledUser.userId);
    if (!storedUser) throw new Error("disabled fixture user missing");
    storedUser.disabledAt = new Date().toISOString();
    fs.writeFileSync(usersFile, JSON.stringify(usersStore));
    const beforeDisabledRead = snapshotTree(root);
    const disabled = await searchGET(request("/api/rextora/strategy-search?readOnlyPage=1&limit=1", `${AUTH_SESSION_COOKIE}=${disabledSession.token}`));
    expect(disabled.status).toBe(401);
    expect(snapshotTree(root)).toEqual(beforeDisabledRead);
  });

  it("resolves an existing auth session without lock, recovery, or store writes", async () => {
    const owner = await createUser({ username: "phase07i_auth_read", displayName: "read only", role: "viewer", password: "phase07i-auth-password" });
    const session = createSession(owner.userId);
    const before = snapshotTree(root);
    expect(resolveSessionTokenReadOnly(session.token)?.userId).toBe(owner.userId);
    expect(snapshotTree(root)).toEqual(before);

    const sessionsFile = path.join(root, "auth-sessions.json");
    fs.copyFileSync(sessionsFile, `${sessionsFile}.bak`);
    fs.writeFileSync(sessionsFile, "{broken fixture");
    const corruptBefore = snapshotTree(root);
    expect(resolveSessionTokenReadOnly(session.token)).toBeNull();
    expect(snapshotTree(root)).toEqual(corruptBefore);
    expect(fs.existsSync(`${sessionsFile}.bak`)).toBe(true);
  });

  it("keeps authentication and job ownership while paging only bounded index rows", async () => {
    const owner = await createUser({ username: "phase07i_owner", displayName: "owner", role: "operator", password: "phase07i-owner-password" });
    const foreign = await createUser({ username: "phase07i_foreign", displayName: "foreign", role: "operator", password: "phase07i-foreign-password" });
    const cookie = `${AUTH_SESSION_COOKIE}=${createSession(owner.userId).token}`;
    const searchRoot = path.join(root, "strategy-search");
    const jobsDir = path.join(searchRoot, "jobs");
    fs.mkdirSync(jobsDir, { recursive: true });
    const ids = [
      "search_00000000-0000-4000-8000-000000000001",
      "search_00000000-0000-4000-8000-000000000002",
      "search_00000000-0000-4000-8000-000000000003",
      "search_00000000-0000-4000-8000-000000000004",
    ];
    const jobFile = (id: string, ownerUserId: string) => ({
      id,
      ownerUserId,
      status: "completed",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      startedAt: null,
      finishedAt: "2026-01-01T00:01:00.000Z",
      config: { strategyTemplateId: "fixture", symbols: ["BTCUSDT"], timeframe: "15m" },
    });
    fs.writeFileSync(path.join(jobsDir, `${ids[0]}.json`), JSON.stringify(jobFile(ids[0]!, foreign.userId)));
    fs.writeFileSync(path.join(jobsDir, `${ids[1]}.json`), JSON.stringify(jobFile(ids[1]!, owner.userId)));
    fs.writeFileSync(path.join(jobsDir, `${ids[2]}.json`), JSON.stringify(jobFile(ids[2]!, owner.userId)));
    fs.writeFileSync(path.join(jobsDir, `${ids[2]}.archive.json`), JSON.stringify({
      jobId: ids[2], archivedAt: "2026-01-02T00:00:00.000Z", reason: "fixture", previousStatus: "completed", restoredAt: null,
    }));
    fs.writeFileSync(path.join(jobsDir, `${ids[3]}.json`), "{corrupt fixture");
    fs.writeFileSync(path.join(jobsDir, `${ids[3]}.json.bak`), JSON.stringify(jobFile(ids[3]!, owner.userId)));
    fs.writeFileSync(path.join(searchRoot, "index.json"), JSON.stringify({
      version: 1,
      updatedAt: "fixture",
      jobs: ids.map((id, index) => ({ id, ownerUserId: index === 0 ? foreign.userId : owner.userId })),
    }));
    const before = snapshotTree(searchRoot);
    const beforeRoot = snapshotTree(root);

    const noAuth = await searchGET(request("/api/rextora/strategy-search?readOnlyPage=1&limit=1"));
    expect(noAuth.status).toBe(401);
    const excessiveLimit = await searchGET(request("/api/rextora/strategy-search?readOnlyPage=1&limit=41", cookie));
    expect(excessiveLimit.status).toBe(400);
    const invalidLimit = await searchGET(request("/api/rextora/strategy-search?readOnlyPage=1&limit=101", cookie));
    expect(invalidLimit.status).toBe(400);
    const invalidCursor = await searchGET(request("/api/rextora/strategy-search?readOnlyPage=1&cursor=not-a-cursor", cookie));
    expect(invalidCursor.status).toBe(400);

    const first = await searchGET(request("/api/rextora/strategy-search?readOnlyPage=1&limit=1", cookie));
    const firstBody = await first.json() as { data: { jobs: Array<{ id: string }>; nextCursor: string | null; scanned: number } };
    expect(first.status).toBe(200);
    expect(firstBody.data).toMatchObject({ jobs: [], scanned: 1 });
    expect(firstBody.data.nextCursor).toBeTruthy();
    const second = await searchGET(request(`/api/rextora/strategy-search?readOnlyPage=1&limit=1&cursor=${encodeURIComponent(firstBody.data.nextCursor!)}`, cookie));
    const secondBody = await second.json() as { data: { jobs: Array<{ id: string }>; scanned: number } };
    expect(secondBody.data.jobs.map((job) => job.id)).toEqual([ids[1]]);
    expect(secondBody.data.scanned).toBe(1);

    const ownDetail = await searchGET(request(`/api/rextora/strategy-search?readOnlyPage=1&jobId=${ids[1]}`, cookie));
    expect(ownDetail.status).toBe(200);
    const foreignDetail = await searchGET(request(`/api/rextora/strategy-search?readOnlyPage=1&jobId=${ids[0]}`, cookie));
    expect(foreignDetail.status).toBe(404);
    const missingDetail = await searchGET(request("/api/rextora/strategy-search?readOnlyPage=1&jobId=search_00000000-0000-4000-8000-000000000099", cookie));
    expect(missingDetail.status).toBe(404);

    const archived = await searchGET(request("/api/rextora/strategy-search?readOnlyPage=1&limit=4&archivedOnly=true", cookie));
    const archivedBody = await archived.json() as { data: { jobs: Array<{ id: string; isArchived: boolean }> } };
    expect(archivedBody.data.jobs).toHaveLength(1);
    expect(archivedBody.data.jobs[0]).toMatchObject({ id: ids[2], isArchived: true });
    expect(snapshotTree(searchRoot)).toEqual(before);
    expect(snapshotTree(root)).toEqual(beforeRoot);
  });

  it("uses the no-recovery auth gate for cache-only Storage and keeps its admin policy", async () => {
    const ceo = await createUser({ username: "phase07i_storage_admin", displayName: "admin fixture", role: "ceo", password: "phase07i-storage-password" });
    const operator = await createUser({ username: "phase07i_storage_operator", displayName: "operator fixture", role: "operator", password: "phase07i-storage-operator-password" });
    const ceoCookie = `${AUTH_SESSION_COOKIE}=${createSession(ceo.userId).token}`;
    const operatorCookie = `${AUTH_SESSION_COOKIE}=${createSession(operator.userId).token}`;
    const before = snapshotTree(root);

    const noAuth = await storageGET(request("/api/rextora/strategy-search/storage-summary?readOnlyPage=1"));
    expect(noAuth.status).toBe(401);
    const denied = await storageGET(request("/api/rextora/strategy-search/storage-summary?readOnlyPage=1", operatorCookie));
    expect(denied.status).toBe(403);
    const invalid = await storageGET(request("/api/rextora/strategy-search/storage-summary?readOnlyPage=2", ceoCookie));
    expect(invalid.status).toBe(400);
    const missingCache = await storageGET(request("/api/rextora/strategy-search/storage-summary?readOnlyPage=1", ceoCookie));
    const body = await missingCache.json() as { data: { cache: { reason: string } } };
    expect(missingCache.status).toBe(200);
    expect(body.data.cache.reason).toBe("missing");
    expect(snapshotTree(root)).toEqual(before);
  });

  it("uses the existing strategy owner filter and does not initialize or reconcile the store", async () => {
    const owner = await createUser({ username: "phase07i_strategy_owner", displayName: "owner", role: "operator", password: "phase07i-strategy-password" });
    const foreign = await createUser({ username: "phase07i_strategy_foreign", displayName: "foreign", role: "operator", password: "phase07i-strategy-foreign-password" });
    const cookie = `${AUTH_SESSION_COOKIE}=${createSession(owner.userId).token}`;
    ensureStrategyStore();
    const ownedStrategy = createStrategy({ name: "Read-only fixture strategy", timeframe: "15m", ownerUserId: owner.userId });
    const foreignStrategy = createStrategy({ name: "Foreign fixture strategy", timeframe: "15m", ownerUserId: foreign.userId });
    const strategiesRoot = path.join(root, "strategies");
    const before = snapshotTree(strategiesRoot);
    const beforeRoot = snapshotTree(root);

    const noAuth = await strategiesGET(request("/api/rextora/strategies?readOnlyPage=1&limit=1"));
    expect(noAuth.status).toBe(401);
    const excessiveLimit = await strategiesGET(request("/api/rextora/strategies?readOnlyPage=1&limit=41", cookie));
    expect(excessiveLimit.status).toBe(400);
    const invalidValue = await strategiesGET(request("/api/rextora/strategies?readOnlyPage=true", cookie));
    expect(invalidValue.status).toBe(400);
    const page = await strategiesGET(request("/api/rextora/strategies?readOnlyPage=1&limit=40", cookie));
    const body = await page.json() as { data: { items: Array<{ id: string }>; scanned: number } };
    expect(page.status).toBe(200);
    expect(body.data.scanned).toBeLessThanOrEqual(40);
    expect(body.data.items.map((item) => item.id)).toContain(ownedStrategy.id);
    expect(body.data.items.map((item) => item.id)).not.toContain(foreignStrategy.id);
    expect(snapshotTree(strategiesRoot)).toEqual(before);
    expect(snapshotTree(root)).toEqual(beforeRoot);
  });
});
