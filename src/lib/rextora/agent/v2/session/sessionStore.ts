/**
 * Agent V2 session store — server read/write API.
 * No execution; persistence only.
 */

import type { PersistedConversationTurn, SessionPatchRequest, SessionSnapshotResponse } from "./sessionTypes";
import type { AgentPlanDraft } from "../../planDrafts";
import { emptyEntityMemory } from "../../conversationContext";
import {
  appendSessionEvent,
  createSessionOnDisk,
  deleteSessionRecord,
  loadSessionRecord,
  sanitizeSessionId,
  saveSessionRecord,
  sessionExists,
  withAgentSessionWriteLock,
} from "./sessionPersistence";
import { mergeSessionPatch } from "./workspaceMerge";

export function getAgentSession(sessionId: string) {
  const id = sanitizeSessionId(sessionId);
  return loadSessionRecord(id);
}

/** Persist a server-created approval plan before returning it to the client. */
export function persistAgentSessionPendingPlan(
  sessionId: string,
  plan: AgentPlanDraft | null,
) {
  const id = sanitizeSessionId(sessionId);
  return withAgentSessionWriteLock(id, () => {
    const server = loadSessionRecord(id) ?? createSessionOnDisk(id);
    const now = new Date().toISOString();
    const entityMemory = server.entityMemory || plan
      ? {
          ...(server.entityMemory ?? emptyEntityMemory()),
          pendingPlan: plan,
          pendingProposedAction: plan?.proposedAction ?? null,
        }
      : null;
    return saveSessionRecord({
      ...server,
      updatedAt: now,
      pendingPlan: plan,
      pendingApproval: plan?.proposedAction ?? null,
      entityMemory,
    });
  });
}

export function patchAgentSession(
  patch: SessionPatchRequest,
): SessionSnapshotResponse {
  const id = sanitizeSessionId(patch.sessionId);
  return withAgentSessionWriteLock(id, () => {
    const now = new Date().toISOString();

    let server = loadSessionRecord(id);
    const isNew = !server;
    if (!server) {
      server = createSessionOnDisk(id);
    }

    const clientTs = Date.parse(patch.updatedAt);
    const serverTs = Date.parse(server.updatedAt);
    const clientHasTurns = (patch.conversationTurns?.length ?? 0) > 0;
    const serverEmpty =
      server.conversationTurns.length === 0 &&
      !server.entityMemory &&
      !server.pendingPlan;

    const bootstrap =
      isNew ||
      (serverEmpty && clientHasTurns) ||
      (Number.isFinite(clientTs) && clientTs > serverTs);

    if (!bootstrap) {
      appendSessionEvent(id, {
        type: "conflict_server_wins",
        at: now,
        clientUpdatedAt: patch.updatedAt,
        serverUpdatedAt: server.updatedAt,
        applied: false,
      });
      return { ok: true, session: server, applied: false, source: "server" };
    }

    const { record } = mergeSessionPatch(server, patch, now, bootstrap);
    saveSessionRecord(record);

    appendSessionEvent(id, {
      type: "patched",
      at: now,
      clientUpdatedAt: patch.updatedAt,
      serverUpdatedAt: server.updatedAt,
      applied: true,
    });

    return { ok: true, session: record, applied: true, source: "merged" };
  });
}

/** Persist one owner-authorized, evidence-backed Search report as a conversation turn. */
export function appendAgentResearchReportTurn(
  sessionId: string,
  jobId: string,
  turn: PersistedConversationTurn,
): { appended: boolean; session: NonNullable<ReturnType<typeof loadSessionRecord>> } {
  const id = sanitizeSessionId(sessionId);
  const normalizedJobId = jobId.trim();
  if (
    !normalizedJobId ||
    turn.response?.scope?.jobId !== normalizedJobId ||
    !turn.response.researchReport
  ) {
    throw new Error("AGENT_RESEARCH_REPORT_TURN_INVALID");
  }

  return withAgentSessionWriteLock(id, () => {
    const server = loadSessionRecord(id);
    if (!server) throw new Error("AGENT_SESSION_NOT_FOUND");
    const alreadyPersisted = server.conversationTurns.some((existing) => {
      return existing.id === turn.id &&
        existing.response?.scope?.jobId === normalizedJobId &&
        Boolean(existing.response.researchReport);
    });
    if (alreadyPersisted) return { appended: false, session: server };

    const collision = server.conversationTurns.find((existing) => existing.id === turn.id);
    if (collision) throw new Error("AGENT_RESEARCH_REPORT_TURN_ID_COLLISION");

    const now = new Date().toISOString();
    const session = saveSessionRecord({
      ...server,
      updatedAt: now,
      conversationTurns: [...server.conversationTurns, turn],
    });
    return { appended: true, session };
  });
}

export function resetAgentSession(sessionId: string) {
  const id = sanitizeSessionId(sessionId);
  return withAgentSessionWriteLock(id, () => {
    if (sessionExists(id)) {
      deleteSessionRecord(id);
    }
    const record = createSessionOnDisk(id);
    appendSessionEvent(id, { type: "reset", at: record.updatedAt });
    return record;
  });
}

export function ensureAgentSession(sessionId: string) {
  const id = sanitizeSessionId(sessionId);
  const existing = loadSessionRecord(id);
  if (existing) return existing;
  return withAgentSessionWriteLock(id, () => loadSessionRecord(id) ?? createSessionOnDisk(id));
}
