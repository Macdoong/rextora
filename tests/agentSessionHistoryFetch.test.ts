import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchAgentSession,
  fetchAgentSessions,
  reconcilePendingApprovalAfterSync,
} from "../components/rextora/agent/agentSessionSync";
import type { ProposedAction } from "../src/lib/rextora/agent/proposedAction";

afterEach(() => vi.unstubAllGlobals());

describe("Agent conversation history fetch", () => {
  it("classifies an inconsistent saved-session list as recovery-required", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(
      { ok: false, error: "SESSION_RECOVERY_REQUIRED" },
      { status: 409 },
    )));

    await expect(fetchAgentSessions()).resolves.toEqual({ ok: false, recoveryRequired: true });
  });

  it("returns a successful empty history only for a valid empty response", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true, sessions: [] })));

    await expect(fetchAgentSessions()).resolves.toEqual({
      ok: true,
      sessions: [],
      pagination: { hasMore: false, nextCursor: null },
    });
  });

  it("preserves owner-scoped conversation summaries from the list response", async () => {
    const sessions = [{
      sessionId: "agent_owner_scoped",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
      turnCount: 2,
      title: "BTC 조사",
    }];
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true, sessions })));

    await expect(fetchAgentSessions()).resolves.toEqual({
      ok: true,
      sessions,
      pagination: { hasMore: false, nextCursor: null },
    });
  });

  it.each([
    ["HTTP failure", async () => new Response(null, { status: 500 })],
    ["invalid response body", async () => Response.json({ ok: false, sessions: [] })],
    ["network failure", async () => { throw new Error("network unavailable"); }],
  ])("distinguishes %s from a valid empty history", async (_label, response) => {
    vi.stubGlobal("fetch", vi.fn(response));

    await expect(fetchAgentSessions()).resolves.toEqual({ ok: false });
  });
});

describe("Agent session recovery fetch", () => {
  it("classifies an inconsistent persisted snapshot as recovery-required", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(
      { ok: false, error: "SESSION_RECOVERY_REQUIRED" },
      { status: 409 },
    )));

    await expect(fetchAgentSession("agent_inconsistent_snapshot")).resolves.toEqual({
      ok: false,
      status: 409,
      recoveryRequired: true,
    });
  });

  it("returns a failure result for network, HTTP, and malformed-response errors", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("network unavailable"); }));
    await expect(fetchAgentSession("agent_retry")).resolves.toEqual({ ok: false, status: 0 });

    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
    await expect(fetchAgentSession("agent_retry")).resolves.toEqual({ ok: false, status: 503 });

    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: false }, { status: 200 })));
    await expect(fetchAgentSession("agent_retry")).resolves.toEqual({ ok: false, status: 500 });
  });
});

describe("Agent pending approval sync reconciliation", () => {
  const authoritativeAction = {
    actionId: "pa_authoritative",
    label: "실제 탐색 계획",
    toolPlan: [{ tool: "search.create", args: {} }],
  } as unknown as ProposedAction;

  it("adopts the server's authoritative approval when local state did not change during sync", () => {
    const submitted = null;

    expect(reconcilePendingApprovalAfterSync({
      submitted,
      current: submitted,
      authoritative: authoritativeAction,
    })).toBe(authoritativeAction);
  });

  it("keeps a newer local approval when it changed while the request was in flight", () => {
    const submitted = null;
    const newerLocalAction = {
      actionId: "pa_new_local",
      label: "새 계획",
      toolPlan: [{ tool: "search.create", args: {} }],
    } as unknown as ProposedAction;

    expect(reconcilePendingApprovalAfterSync({
      submitted,
      current: newerLocalAction,
      authoritative: authoritativeAction,
    })).toBe(newerLocalAction);
  });

  it("does not create a state update when the authoritative approval is unchanged", () => {
    const submitted = authoritativeAction;
    const equivalentServerAction = { ...authoritativeAction };

    expect(reconcilePendingApprovalAfterSync({
      submitted,
      current: submitted,
      authoritative: equivalentServerAction,
    })).toBe(submitted);
  });
});
