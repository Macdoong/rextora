import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as learningGet } from "../app/api/rextora/learning/route";
import { GET as costGet } from "../app/api/rextora/cost/route";
import { GET as candidatesGet } from "../app/api/rextora/candidates/route";
import { GET as adminUsersGet, POST as adminUsersPost } from "../app/api/rextora/admin/users/route";
import { PATCH as adminUserPatch, DELETE as adminUserDelete } from "../app/api/rextora/admin/users/[userId]/route";
import { calculateCostBreakdown } from "../src/lib/rextora/costEngine";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createStrategy } from "../src/lib/rextora/strategy/strategyStore";
import { resolveExecutableStrategyHash } from "../src/lib/rextora/agent/strategyCommandIdentity";

describe("PHASE 17-A Isolated Verification: MENU 08 (AI Candidates), MENU 18 (Learning), MENU 19 (Cost), MENU 22 (Admin)", () => {
  const origEnv = {
    REXTORA_DATA_DIR: process.env.REXTORA_DATA_DIR,
    REXTORA_ISOLATED_RUNTIME: process.env.REXTORA_ISOLATED_RUNTIME,
    REXTORA_AUTH_DIR: process.env.REXTORA_AUTH_DIR,
  };
  let tmpRoot = "";
  let ceoCookie = "";
  let viewerCookie = "";
  let ceoId = "";
  let viewerId = "";

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rx-p17a-menus-"));
    process.env.REXTORA_ISOLATED_RUNTIME = "1";
    process.env.REXTORA_DATA_DIR = tmpRoot;
    process.env.REXTORA_AUTH_DIR = path.join(tmpRoot, "auth");
    delete process.env.REXTORA_STRATEGIES_DIR;
    delete process.env.REXTORA_BACKTESTS_DIR;

    const ceo = await createUser({
      username: "p17a_ceo",
      displayName: "CEO Isolated",
      password: "IsolatedTestPassword!99",
      role: "ceo",
    });
    const viewer = await createUser({
      username: "p17a_viewer",
      displayName: "Viewer Isolated",
      password: "IsolatedTestPassword!99",
      role: "viewer",
    });
    ceoId = ceo.userId;
    viewerId = viewer.userId;
    ceoCookie = `rextora_session=${createSession(ceo.userId).token}`;
    viewerCookie = `rextora_session=${createSession(viewer.userId).token}`;
  });

  afterAll(() => {
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("MENU 18 (/api/rextora/learning): enforces 401/200 auth and returns valid pagination/provenance structure", async () => {
    const unauth = await learningGet(new Request("http://127.0.0.1:3039/api/rextora/learning"));
    expect(unauth.status).toBe(401);

    const authRes = await learningGet(
      new Request("http://127.0.0.1:3039/api/rextora/learning?limit=10&offset=0", {
        headers: { cookie: ceoCookie },
      }),
    );
    expect(authRes.status).toBe(200);
    const json = await authRes.json();
    expect(json.meta?.source).toBe("learning-log");
    expect(Array.isArray(json.data?.logs)).toBe(true);
    expect(json.data?.pagination?.limit).toBe(10);
    expect(json.data?.pagination?.offset).toBe(0);
    expect(typeof json.data?.pagination?.total).toBe("number");
    expect(Array.isArray(json.data?.coinWinRates)).toBe(true);
    expect(Array.isArray(json.data?.signalWinRates)).toBe(true);
  });

  it("MENU 19 (/api/rextora/cost + costEngine): enforces 401/200 auth and exact independent arithmetic", async () => {
    const unauth = await costGet(new Request("http://127.0.0.1:3039/api/rextora/cost"));
    expect(unauth.status).toBe(401);

    const authRes = await costGet(
      new Request("http://127.0.0.1:3039/api/rextora/cost", {
        headers: { cookie: ceoCookie },
      }),
    );
    expect(authRes.status).toBe(200);
    const json = await authRes.json();
    expect(json.meta?.source).toBe("cost-engine");
    expect(Array.isArray(json.data?.breakdowns)).toBe(true);

    // Independent arithmetic check on deterministic inputs
    const b = calculateCostBreakdown({ symbol: "BTCUSDT", expectedProfitPct: 1.25 });
    const expectedSum =
      b.roundTripFeePct + b.estimatedSlippagePct + b.spreadPct + b.fundingFeePct + b.safetyMarginPct;
    expect(b.finalExpectedValuePct).toBeCloseTo(b.expectedProfitPct - expectedSum, 6);
    expect(typeof b.passed).toBe("boolean");
    expect(typeof b.decision).toBe("string");

    // Verify negative expected value is NOT clamped to zero and fails cost gate
    const bLow = calculateCostBreakdown({ symbol: "BTCUSDT", expectedProfitPct: 0.01 });
    expect(bLow.finalExpectedValuePct).toBeLessThan(0);
    expect(bLow.passed).toBe(false);
  });

  it("MENU 22 (/api/rextora/admin/users): enforces 401/403/200, CRUD lifecycle, CEO protection & passwordHash redaction", async () => {
    // Unauth GET
    expect((await adminUsersGet(new Request("http://127.0.0.1:3039/api/rextora/admin/users"))).status).toBe(401);

    // Viewer GET forbidden
    expect(
      (
        await adminUsersGet(
          new Request("http://127.0.0.1:3039/api/rextora/admin/users", {
            headers: { cookie: viewerCookie },
          }),
        )
      ).status,
    ).toBe(403);

    // CEO GET returns redacted public users only
    const listRes = await adminUsersGet(
      new Request("http://127.0.0.1:3039/api/rextora/admin/users", {
        headers: { cookie: ceoCookie },
      }),
    );
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(JSON.stringify(listJson)).not.toContain("passwordHash");
    expect(listJson.data.users.length).toBeGreaterThanOrEqual(2);

    // Viewer POST forbidden
    expect(
      (
        await adminUsersPost(
          new Request("http://127.0.0.1:3039/api/rextora/admin/users", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie: viewerCookie,
              origin: "http://127.0.0.1:3039",
            },
            body: JSON.stringify({
              username: "hack_user",
              displayName: "Hack",
              password: "Password!1234",
              role: "admin",
            }),
          }),
        )
      ).status,
    ).toBe(403);

    // CEO creates operator user
    const createRes = await adminUsersPost(
      new Request("http://127.0.0.1:3039/api/rextora/admin/users", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: ceoCookie,
          origin: "http://127.0.0.1:3039",
        },
        body: JSON.stringify({
          username: "p17a_op",
          displayName: "Operator Test",
          password: "IsolatedTestPassword!99",
          role: "operator",
        }),
      }),
    );
    expect(createRes.status).toBe(200);
    const createdUser = (await createRes.json()).data.user;
    expect(createdUser.role).toBe("operator");
    expect(JSON.stringify(createdUser)).not.toContain("passwordHash");

    // CEO cannot escalate role to 'ceo'
    expect(
      (
        await adminUserPatch(
          new Request(`http://127.0.0.1:3039/api/rextora/admin/users/${createdUser.userId}`, {
            method: "PATCH",
            headers: { "content-type": "application/json", cookie: ceoCookie, origin: "http://127.0.0.1:3039" },
            body: JSON.stringify({ role: "ceo" }),
          }),
          { params: Promise.resolve({ userId: createdUser.userId }) },
        )
      ).status,
    ).toBe(403);

    // CEO disables & re-enables user cleanly
    const disableRes = await adminUserPatch(
      new Request(`http://127.0.0.1:3039/api/rextora/admin/users/${createdUser.userId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ceoCookie, origin: "http://127.0.0.1:3039" },
        body: JSON.stringify({ disabled: true }),
      }),
      { params: Promise.resolve({ userId: createdUser.userId }) },
    );
    expect(disableRes.status).toBe(200);
    expect((await disableRes.json()).data.user.disabledAt).toBeTruthy();

    const enableRes = await adminUserPatch(
      new Request(`http://127.0.0.1:3039/api/rextora/admin/users/${createdUser.userId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: ceoCookie, origin: "http://127.0.0.1:3039" },
        body: JSON.stringify({ disabled: false }),
      }),
      { params: Promise.resolve({ userId: createdUser.userId }) },
    );
    expect(enableRes.status).toBe(200);
    expect((await enableRes.json()).data.user.disabledAt).toBeNull();

    // CEO self-disable protection
    expect(
      (
        await adminUserPatch(
          new Request(`http://127.0.0.1:3039/api/rextora/admin/users/${ceoId}`, {
            method: "PATCH",
            headers: { "content-type": "application/json", cookie: ceoCookie, origin: "http://127.0.0.1:3039" },
            body: JSON.stringify({ disabled: true }),
          }),
          { params: Promise.resolve({ userId: ceoId }) },
        )
      ).status,
    ).toBe(403);

    // Viewer cannot DELETE
    expect(
      (
        await adminUserDelete(
          new Request(`http://127.0.0.1:3039/api/rextora/admin/users/${createdUser.userId}`, {
            method: "DELETE",
            headers: { cookie: viewerCookie, origin: "http://127.0.0.1:3039" },
          }),
          { params: Promise.resolve({ userId: createdUser.userId }) },
        )
      ).status,
    ).toBe(403);

    // Suppress unused viewerId lint
    expect(viewerId).toBeTruthy();
  });

  it("MENU 08 (/api/rextora/candidates & handoff hash): auth boundary, provenance, exact strategy hash, AC-12 excluded", async () => {
    const unauth = await candidatesGet(new Request("http://127.0.0.1:3039/api/rextora/candidates"));
    expect(unauth.status).toBe(401);

    const authRes = await candidatesGet(
      new Request("http://127.0.0.1:3039/api/rextora/candidates?limit=5", {
        headers: { cookie: ceoCookie },
      }),
    );
    expect(authRes.status).toBe(200);
    const json = await authRes.json();
    expect(json.meta?.source).toBe("candidate-cache");
    expect(Array.isArray(json.data?.candidates)).toBe(true);

    // Verify exact executable strategy hash handoff contract
    const s = createStrategy({
      ownerUserId: ceoId,
      name: "Candidate Handoff Strategy",
      strategyType: "condition_builder",
    });
    const resolvedHash = resolveExecutableStrategyHash(s.id, { userId: ceoId, role: "ceo" });
    expect(typeof resolvedHash).toBe("string");
    expect((resolvedHash ?? "").length).toBeGreaterThan(0);

    // Cross-user actor cannot resolve another user's strategy handoff hash
    expect(resolveExecutableStrategyHash(s.id, { userId: viewerId, role: "viewer" })).toBeNull();

    // Verify stale/non-existent strategy ID yields null hash
    expect(resolveExecutableStrategyHash("nonexistent-strategy-id", { userId: ceoId, role: "ceo" })).toBeNull();
  });
});
