import { describe, expect, it } from "vitest";
import { storageTraceResourceLabel } from "../components/rextora/results/StorageEntryTrace";

describe("storage trace resource labels", () => {
  const origin = "http://localhost:3000";
  it("classifies requests without retaining query strings or identifiers", () => {
    expect(storageTraceResourceLabel(origin + "/api/rextora/strategy-search/storage-summary?secret=x", origin)).toBe("storage-summary");
    expect(storageTraceResourceLabel(origin + "/api/rextora/strategy-search/private-id?x=y", origin)).toBe("other-api");
    expect(storageTraceResourceLabel(origin + "/api/rextora/agent/session?sessionId=private", origin)).toBe("agent-session");
    expect(storageTraceResourceLabel(origin + "/_next/static/chunks/a.js", origin)).toBe("next-script");
    expect(storageTraceResourceLabel("https://example.com/api/private", origin)).toBeNull();
    expect(storageTraceResourceLabel(origin + "/unrelated", origin)).toBeNull();
  });
});
