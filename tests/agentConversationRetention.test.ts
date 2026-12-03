import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSessionOnDisk,
  listOwnedAgentSessionsPage,
  readTurnsJsonl,
  resolveOwnedAgentSessionId,
  saveSessionRecord,
  writeTurnsJsonl,
} from "../src/lib/rextora/agent/v2/session/sessionPersistence";
import { createEmptySession } from "../src/lib/rextora/agent/v2/session/sessionTypes";
import { mergeSessionPatch } from "../src/lib/rextora/agent/v2/session/workspaceMerge";

const roots: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

function fixtureTurns(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `turn-${index + 1}`,
    query: `Research question ${index + 1}`,
    response: null,
    error: null,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
  }));
}

describe("AI conversation transcript retention", () => {
  it("persists and reloads the complete transcript beyond the recent context window", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-transcript-"));
    roots.push(root);
    vi.stubEnv("REXTORA_AGENT_SESSIONS_DIR", root);
    const sessionId = "agent_transcriptretention01";
    const turns = fixtureTurns(35);

    writeTurnsJsonl(sessionId, turns);

    const restored = readTurnsJsonl(sessionId);
    expect(restored).toHaveLength(35);
    expect(restored[0]?.query).toBe("Research question 1");
    expect(restored.at(-1)?.query).toBe("Research question 35");
  });

  it("merges the client's recent snapshot without deleting older server turns", () => {
    const sessionId = "agent_transcriptmerge001";
    const server = {
      ...createEmptySession(sessionId),
      conversationTurns: fixtureTurns(30),
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const recentSnapshot = fixtureTurns(35).slice(-20).map((turn) => ({
      ...turn,
      ...(turn.id === "turn-20" ? { error: "Updated result state" } : {}),
    }));

    const result = mergeSessionPatch(server, {
      sessionId,
      updatedAt: "2026-01-01T00:01:00.000Z",
      conversationTurns: recentSnapshot,
    });

    expect(result.record.conversationTurns).toHaveLength(35);
    expect(result.record.conversationTurns.slice(0, 10)).toEqual(server.conversationTurns.slice(0, 10));
    expect(result.record.conversationTurns[19]?.error).toBe("Updated result state");
    expect(result.record.conversationTurns.at(-1)?.id).toBe("turn-35");
  });

  it("paginates the complete owner-scoped conversation list without gaps or duplicates", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-history-list-"));
    roots.push(root);
    vi.stubEnv("REXTORA_AGENT_SESSIONS_DIR", root);
    const ownerId = "history-list-owner";
    for (let index = 0; index < 35; index += 1) {
      const clientId = `agent_historylist${String(index).padStart(4, "0")}`;
      const sessionId = resolveOwnedAgentSessionId(clientId, ownerId);
      const created = createSessionOnDisk(sessionId);
      saveSessionRecord({
        ...created,
        updatedAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
        conversationTurns: fixtureTurns(1),
      });
    }

    const first = listOwnedAgentSessionsPage(ownerId, 30);
    expect(first.sessions).toHaveLength(30);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toBe(first.sessions.at(-1)?.sessionId);
    const second = listOwnedAgentSessionsPage(ownerId, 30, first.nextCursor);
    expect(second.sessions).toHaveLength(5);
    expect(second.hasMore).toBe(false);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.sessions, ...second.sessions].map((item) => item.sessionId)).size).toBe(35);
  });

  it("uses the persisted list read-model instead of rereading every transcript per cursor page", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-history-summary-"));
    roots.push(root);
    vi.stubEnv("REXTORA_AGENT_SESSIONS_DIR", root);
    const ownerId = "history-summary-owner";
    for (let index = 0; index < 65; index += 1) {
      const sessionId = resolveOwnedAgentSessionId(
        `agent_historysummary${String(index).padStart(4, "0")}`,
        ownerId,
      );
      const created = createSessionOnDisk(sessionId);
      saveSessionRecord({
        ...created,
        updatedAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
        conversationTurns: fixtureTurns(2),
      });
    }

    const readSpy = vi.spyOn(fs, "readFileSync");
    const first = listOwnedAgentSessionsPage(ownerId, 30);
    const second = listOwnedAgentSessionsPage(ownerId, 30, first.nextCursor);
    const turnsReadCount = readSpy.mock.calls.filter(([file]) =>
      String(file).endsWith(`${path.sep}turns.jsonl`),
    ).length;
    readSpy.mockRestore();

    expect(first.sessions).toHaveLength(30);
    expect(second.sessions).toHaveLength(30);
    expect(turnsReadCount).toBe(0);
  });

  it("falls back to legacy transcript-derived summaries without rewriting old metadata", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-history-legacy-summary-"));
    roots.push(root);
    vi.stubEnv("REXTORA_AGENT_SESSIONS_DIR", root);
    const ownerId = "history-legacy-summary-owner";
    const sessionId = resolveOwnedAgentSessionId("agent_legacysummary0001", ownerId);
    const created = createSessionOnDisk(sessionId);
    const turns = [{
      ...fixtureTurns(1)[0]!,
      query: "BTCUSDT research objective",
      response: { scope: { jobId: "search_legacy_summary" } } as never,
    }];
    saveSessionRecord({ ...created, conversationTurns: turns });
    const metadataPath = path.join(root, sessionId, "metadata.json");
    const metadata = JSON.parse(fs.readFileSync(metadataPath, "utf8")) as Record<string, unknown>;
    delete metadata.listSummary;
    fs.writeFileSync(metadataPath, JSON.stringify(metadata, null, 2));

    const page = listOwnedAgentSessionsPage(ownerId, 30);

    expect(page.sessions[0]).toMatchObject({
      title: "비트코인 research objective",
      turnCount: 1,
      researchJobIds: ["search_legacy_summary"],
    });
    expect(JSON.parse(fs.readFileSync(metadataPath, "utf8"))).not.toHaveProperty("listSummary");
  });

  it("fails closed when a transcript changed before its summary was committed", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-history-stale-summary-"));
    roots.push(root);
    vi.stubEnv("REXTORA_AGENT_SESSIONS_DIR", root);
    const ownerId = "history-stale-summary-owner";
    const sessionId = resolveOwnedAgentSessionId("agent_stalesummary0001", ownerId);
    const created = createSessionOnDisk(sessionId);
    saveSessionRecord({
      ...created,
      conversationTurns: [{ ...fixtureTurns(1)[0]!, query: "old summary query" }],
    });
    const metadataPath = path.join(root, sessionId, "metadata.json");
    const turnsPath = path.join(root, sessionId, "turns.jsonl");
    const metadataStat = fs.statSync(metadataPath);
    writeTurnsJsonl(sessionId, [{
      ...fixtureTurns(1)[0]!,
      query: "new transcript query",
      response: { scope: { jobId: "search_new_transcript" } } as never,
    }]);
    const oldTime = new Date(Math.min(metadataStat.mtimeMs, Date.now() - 5_000));
    fs.utimesSync(metadataPath, oldTime, oldTime);
    expect(fs.statSync(turnsPath).mtimeMs).toBeGreaterThan(fs.statSync(metadataPath).mtimeMs);

    const transcriptBytes = fs.readFileSync(turnsPath, "utf8");
    const metadataBytes = fs.readFileSync(metadataPath, "utf8");
    expect(() => listOwnedAgentSessionsPage(ownerId, 30)).toThrow(
      "AGENT_SESSION_INCONSISTENT_SNAPSHOT",
    );
    expect(fs.readFileSync(turnsPath, "utf8")).toBe(transcriptBytes);
    expect(fs.readFileSync(metadataPath, "utf8")).toBe(metadataBytes);
  });

  it("projects deduplicated saved Search links from only the owner's persisted turns", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-research-links-"));
    roots.push(root);
    vi.stubEnv("REXTORA_AGENT_SESSIONS_DIR", root);
    const ownerId = "research-link-owner";
    const foreignOwnerId = "research-link-foreign";
    const sessionId = resolveOwnedAgentSessionId("agent_researchlinks0001", ownerId);
    const foreignSessionId = resolveOwnedAgentSessionId("agent_researchlinks0002", foreignOwnerId);
    const linkedTurns = ["search_saved_1", "search_saved_1", "search_saved_2"].map((jobId, index) => ({
      ...fixtureTurns(1)[0]!,
      id: `linked-turn-${index}`,
      response: { scope: { jobId } } as never,
    }));
    const ownerSession = createSessionOnDisk(sessionId);
    saveSessionRecord({ ...ownerSession, conversationTurns: linkedTurns });
    const foreignSession = createSessionOnDisk(foreignSessionId);
    saveSessionRecord({
      ...foreignSession,
      conversationTurns: [{
        ...fixtureTurns(1)[0]!,
        response: { scope: { jobId: "search_foreign_secret" } } as never,
      }],
    });

    const ownerPage = listOwnedAgentSessionsPage(ownerId, 30);
    expect(ownerPage.sessions).toHaveLength(1);
    expect(ownerPage.sessions[0]?.researchJobIds).toEqual(["search_saved_1", "search_saved_2"]);
    expect(JSON.stringify(ownerPage.sessions)).not.toContain("search_foreign_secret");
  });
});
