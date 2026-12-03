import { describe, expect, it } from "vitest";
import {
  clearPaperActivityRetry,
  persistPaperActivityRetry,
  readPaperActivityRetry,
  type PaperActivityRetry,
} from "@/src/lib/rextora/paper/paperActivityRetryStorage";

class MemoryStorage {
  private values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

const sessionId = "agent_paper_retry_session";
const pauseRetry: PaperActivityRetry = {
  endpoint: "/api/rextora/paper/session/paper_session_123",
  body: {
    action: "pause",
    strategyId: "strategy_123",
    idempotencyKey: "paper-ui-retry-stable-key",
    agentSessionId: sessionId,
  },
};

describe("Paper activity retry browser outbox", () => {
  it("restores an owner-session-scoped exact request across page reload", () => {
    const storage = new MemoryStorage();

    expect(persistPaperActivityRetry(storage, sessionId, pauseRetry)).toBe(true);
    // A new consumer instance represents a page reload; storage remains durable.
    expect(readPaperActivityRetry(storage, sessionId)).toEqual(pauseRetry);
    expect(readPaperActivityRetry(storage, "another_agent_session")).toBeNull();
  });

  it("rejects requests that could target an unapproved endpoint or another session", () => {
    const storage = new MemoryStorage();

    expect(persistPaperActivityRetry(storage, sessionId, {
      ...pauseRetry,
      endpoint: "https://example.invalid/collect",
    })).toBe(false);
    expect(persistPaperActivityRetry(storage, sessionId, {
      ...pauseRetry,
      body: { ...pauseRetry.body, agentSessionId: "other_session" },
    })).toBe(false);
    expect(readPaperActivityRetry(storage, sessionId)).toBeNull();
  });

  it("requires the stable Paper idempotency key and removes only the current session retry", () => {
    const storage = new MemoryStorage();
    const otherRetry = {
      ...pauseRetry,
      body: { ...pauseRetry.body, agentSessionId: "other_agent_session" },
    };

    expect(persistPaperActivityRetry(storage, sessionId, {
      ...pauseRetry,
      body: { ...pauseRetry.body, idempotencyKey: "" },
    })).toBe(false);
    expect(persistPaperActivityRetry(storage, sessionId, pauseRetry)).toBe(true);
    expect(persistPaperActivityRetry(storage, "other_agent_session", otherRetry)).toBe(true);

    clearPaperActivityRetry(storage, sessionId);

    expect(readPaperActivityRetry(storage, sessionId)).toBeNull();
    expect(readPaperActivityRetry(storage, "other_agent_session")).toEqual(otherRetry);
  });

  it("fails closed on malformed persisted JSON", () => {
    const storage = new MemoryStorage();
    storage.setItem("rextora.paper.activity-retry.v1:agent_paper_retry_session", "{");

    expect(readPaperActivityRetry(storage, sessionId)).toBeNull();
  });

  it("fails closed on malformed Agent session identifiers", () => {
    const storage = new MemoryStorage();
    const malformedSessionId = "agent_\ud800";

    expect(persistPaperActivityRetry(storage, malformedSessionId, {
      endpoint: pauseRetry.endpoint,
      body: { ...pauseRetry.body, agentSessionId: malformedSessionId },
    })).toBe(false);
    expect(readPaperActivityRetry(storage, malformedSessionId)).toBeNull();
  });
});
