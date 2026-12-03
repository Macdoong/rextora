import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as mutateStrategy } from "../app/api/rextora/strategies/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { getRuntimeState, setRuntimeState } from "../src/lib/rextora/runtimeState";
import {
  createStrategy,
  getLiveActiveStrategy,
  getStrategyById,
  registerLiveCandidate,
  setLiveActiveStrategy,
} from "../src/lib/rextora/strategy/strategyStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

describe("Live active target mutation safety", () => {
  let cleanup: (() => void) | undefined;
  let previousRuntime: ReturnType<typeof getRuntimeState>;

  beforeEach(() => {
    cleanup?.();
    cleanup = installIsolatedStrategyStore().cleanup;
    previousRuntime = { ...getRuntimeState() };
    setRuntimeState({ running: false, mode: "PAPER" });
  });

  afterEach(() => {
    setRuntimeState(previousRuntime);
    cleanup?.();
    cleanup = undefined;
  });

  it("does not replace the active target while Live is running", () => {
    const active = createStrategy({ name: "already active" });
    const replacement = createStrategy({ name: "requested replacement" });
    setLiveActiveStrategy(active.id);

    setRuntimeState({ running: true, mode: "LIVE" });

    expect(() => setLiveActiveStrategy(replacement.id)).toThrow(/실전 실행 중/);
    expect(getLiveActiveStrategy()?.id).toBe(active.id);
    expect(getStrategyById(active.id)).toMatchObject({ liveActive: true });
    expect(getStrategyById(replacement.id)).toMatchObject({
      liveActive: false,
      liveEligible: false,
    });
  });

  it("allows an idempotent selection of the already active target while Live is running", () => {
    const active = createStrategy({ name: "already active idempotent" });
    setLiveActiveStrategy(active.id);
    setRuntimeState({ running: true, mode: "LIVE" });

    expect(setLiveActiveStrategy(active.id).id).toBe(active.id);
    expect(getLiveActiveStrategy()?.id).toBe(active.id);
  });

  it("still permits candidate-only registration without replacing the running target", () => {
    const active = createStrategy({ name: "candidate registration active" });
    const candidate = createStrategy({ name: "candidate registration only" });
    setLiveActiveStrategy(active.id);
    setRuntimeState({ running: true, mode: "LIVE" });

    expect(registerLiveCandidate(candidate.id)).toMatchObject({
      id: candidate.id,
      liveEligible: true,
      liveActive: false,
    });
    expect(getLiveActiveStrategy()?.id).toBe(active.id);
  });

  it("rejects the existing apply_live API mutation without changing its permission contract", async () => {
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const user = await createUser({
      username: `live_target_operator_${suffix}`,
      displayName: "Live target safety operator",
      role: "operator",
      password: `isolated-live-target-${suffix}`,
    });
    const session = createSession(user.userId);
    const active = createStrategy({ name: "API currently active", ownerUserId: user.userId });
    const replacement = createStrategy({ name: "API replacement", ownerUserId: user.userId });
    setLiveActiveStrategy(active.id);
    setRuntimeState({ running: true, mode: "LIVE" });

    const response = await mutateStrategy(new Request("http://localhost/api/rextora/strategies", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Cookie: `${AUTH_SESSION_COOKIE}=${session.token}`,
        Origin: "http://localhost",
      },
      body: JSON.stringify({ action: "apply_live", id: replacement.id }),
    }));
    const body = await response.json() as { ok?: boolean; error?: string };

    expect(response.status).toBe(400);
    expect(body).toMatchObject({ ok: false });
    expect(body.error).toMatch(/실전 실행 중/);
    expect(getLiveActiveStrategy()?.id).toBe(active.id);
    expect(getStrategyById(replacement.id)).toMatchObject({ liveActive: false });
  });
});
