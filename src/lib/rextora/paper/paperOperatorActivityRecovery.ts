import fs from "node:fs";
import { agentEventsRoot, readAgentEventLog } from "../agent/v2/events/eventStore";
import { recordOperatorPaperLifecycleEvent } from "../agent/v2/lifecycle/lifecycleService";
import { loadSessionRecord, resolveOwnedAgentSessionId } from "../agent/v2/session/sessionPersistence";
import {
  paperAgentSessionLinkRejected,
  readPaperAgentSessionLink,
  rememberPaperAgentSessionLink,
} from "./paperAgentSessionLink";
import type { PaperSession } from "./paperSessionStore";
import type { PaperSessionServiceOptions } from "./paperSessionService";
import { readPaperLifecycleActivityOutcome } from "./paperSessionService";
import {
  completePaperOperatorActivityOutbox,
  discardRejectedPaperOperatorActivity,
  listPendingPaperOperatorActivity,
  persistPendingPaperOperatorActivity,
  savePaperOperatorActivityOutcome,
  type PaperOperatorActivity,
  type PaperOperatorActivityOutboxRecord,
  type PaperOperatorActivityOutcome,
} from "./paperOperatorActivityOutbox";

function ownerSessionPrefix(ownerUserId: string): string {
  const scoped = resolveOwnedAgentSessionId("agent_ownerprefixprobe_12345678", ownerUserId);
  return scoped.slice(0, scoped.length - 24);
}

/**
 * A conversation relationship is proven only when exactly one of this owner's
 * readable event logs already names the Paper session. Truncated or unreadable
 * logs can hide another copy, so they block attribution instead of selecting one.
 */
export function findProvenPaperConversation(input: {
  ownerUserId: string;
  paperSessionId: string;
}): string | null {
  const ownerUserId = input.ownerUserId.trim();
  const paperSessionId = input.paperSessionId.trim();
  if (!ownerUserId || !/^paper_[a-zA-Z0-9_-]+$/.test(paperSessionId)) return null;
  const prefix = ownerSessionPrefix(ownerUserId).toLowerCase();
  let names: string[];
  try {
    names = fs.readdirSync(agentEventsRoot());
  } catch {
    return null;
  }
  const matches = new Set<string>();
  for (const name of names) {
    const match = /^(agent_[a-f0-9]{24}_[a-f0-9]{24})\.jsonl$/i.exec(name);
    if (!match) continue;
    const sessionId = match[1]!;
    if (!sessionId.toLowerCase().startsWith(prefix)) continue;
    let log: ReturnType<typeof readAgentEventLog>;
    try {
      log = readAgentEventLog(sessionId);
    } catch {
      return null;
    }
    if (log.integrity.unreadableRecords > 0 || log.integrity.truncated) return null;
    const named = log.events.some((event) =>
      event.sessionId === sessionId &&
      event.entityId === paperSessionId &&
      event.type.startsWith("paper."));
    if (!named) continue;
    try {
      if (!loadSessionRecord(sessionId)) return null;
    } catch {
      return null;
    }
    matches.add(sessionId);
    if (matches.size > 1) return null;
  }
  return matches.size === 1 ? [...matches][0]! : null;
}

function resolvePaperConversation(input: {
  ownerUserId: string;
  paperSessionId: string;
  strategyId: string;
  requestedAgentSessionId?: string | null;
}): string | null {
  const linked = readPaperAgentSessionLink({
    ownerUserId: input.ownerUserId,
    paperSessionId: input.paperSessionId,
  });
  if (paperAgentSessionLinkRejected({
    ownerUserId: input.ownerUserId,
    paperSessionId: input.paperSessionId,
  })) {
    return null;
  }
  if (linked) {
    if (input.strategyId && linked.strategyId !== input.strategyId) return null;
    return linked.agentSessionId;
  }
  const proven = findProvenPaperConversation({
    ownerUserId: input.ownerUserId,
    paperSessionId: input.paperSessionId,
  });
  if (proven) return proven;
  const requested = input.requestedAgentSessionId?.trim() ?? "";
  if (!requested) return null;
  try {
    const scoped = resolveOwnedAgentSessionId(requested, input.ownerUserId);
    return loadSessionRecord(scoped) ? scoped : null;
  } catch {
    return null;
  }
}

export function discardDefinitelyRejectedPaperActivity(
  record: PaperOperatorActivityOutboxRecord | null,
  errorCode: string,
): void {
  if (!record) return;
  try {
    discardRejectedPaperOperatorActivity(record, errorCode);
  } catch {
    // Do not replace the canonical Paper error with an auxiliary outbox error.
  }
}

export function preparePaperOperatorActivityOutbox(input: {
  ownerUserId: string;
  agentSessionId?: string | null;
  operation: PaperOperatorActivity;
  idempotencyKey?: string | null;
  strategyId?: string | null;
  paperSessionId?: string | null;
}): PaperOperatorActivityOutboxRecord | null {
  const idempotencyKey = input.idempotencyKey?.trim();
  let strategyId = input.strategyId?.trim() ?? "";
  const paperSessionId = input.paperSessionId?.trim() ?? "";
  let agentSessionId = paperSessionId
    ? resolvePaperConversation({
        ownerUserId: input.ownerUserId,
        paperSessionId,
        strategyId,
        requestedAgentSessionId: input.agentSessionId,
      }) ?? ""
    : "";
  if (!agentSessionId) agentSessionId = input.agentSessionId?.trim() ?? "";
  if (paperSessionId && !strategyId) {
    strategyId = readPaperAgentSessionLink({
      ownerUserId: input.ownerUserId,
      paperSessionId,
    })?.strategyId ?? "";
  }
  if (!agentSessionId || !idempotencyKey || !strategyId) return null;
  try {
    const ownerScopedId = resolveOwnedAgentSessionId(agentSessionId, input.ownerUserId);
    if (!loadSessionRecord(ownerScopedId)) return null;
    return persistPendingPaperOperatorActivity({
      ownerUserId: input.ownerUserId,
      agentSessionId: ownerScopedId,
      operation: input.operation,
      idempotencyKey,
      strategyId,
      paperSessionId: input.paperSessionId,
    });
  } catch {
    // Activity evidence is supplementary; Paper authorization and the
    // canonical state transition retain their existing behavior.
    return null;
  }
}

export function recordPaperOperatorActivityResult(input: {
  ownerUserId: string;
  agentSessionId?: string | null;
  operation: PaperOperatorActivity;
  idempotencyKey?: string | null;
  paperSession: { id: string; status: PaperOperatorActivityOutcome["status"]; version: number; strategyId?: string };
  strategyId?: string | null;
  outboxRecord?: PaperOperatorActivityOutboxRecord | null;
}): "recorded" | "already_recorded" | "not_linked" | "failed" {
  const outcome: PaperOperatorActivityOutcome = {
    sessionId: input.paperSession.id,
    status: input.paperSession.status,
    version: input.paperSession.version,
  };
  const strategyId = input.strategyId?.trim() || input.paperSession.strategyId?.trim() || "";
  const authoritativeSessionId = strategyId
    ? resolvePaperConversation({
        ownerUserId: input.ownerUserId,
        paperSessionId: input.paperSession.id,
        strategyId,
        requestedAgentSessionId: input.outboxRecord?.agentSessionId ?? input.agentSessionId,
      })
    : null;
  const idempotencyKey = input.idempotencyKey?.trim() ?? "";
  let record = input.outboxRecord ?? null;
  const mismatched = Boolean(record && authoritativeSessionId && record.agentSessionId !== authoritativeSessionId);
  if (authoritativeSessionId && strategyId && idempotencyKey && (mismatched || !record)) {
    try {
      const queued = persistPendingPaperOperatorActivity({
        ownerUserId: input.ownerUserId,
        agentSessionId: authoritativeSessionId,
        operation: input.operation,
        idempotencyKey,
        strategyId,
        paperSessionId: input.paperSession.id,
      });
      record = savePaperOperatorActivityOutcome({ record: queued, outcome });
    } catch {
      if (mismatched) record = null;
    }
  } else if (record && !mismatched) {
    try {
      record = savePaperOperatorActivityOutcome({ record, outcome });
    } catch {
      // The event write below may still succeed; the pending outbox remains.
    }
  }
  const result = recordOperatorPaperLifecycleEvent({
    agentSessionId: authoritativeSessionId,
    ownerUserId: input.ownerUserId,
    paperSession: input.paperSession,
    operation: input.operation,
    idempotencyKey: input.idempotencyKey,
  });
  if ((result === "recorded" || result === "already_recorded") && strategyId && authoritativeSessionId) {
    rememberPaperAgentSessionLink({
      ownerUserId: input.ownerUserId,
      paperSessionId: input.paperSession.id,
      strategyId,
      agentSessionId: authoritativeSessionId,
    });
  }
  if (record && authoritativeSessionId && record.agentSessionId === authoritativeSessionId &&
      (result === "recorded" || result === "already_recorded" || result === "not_linked")) {
    try {
      completePaperOperatorActivityOutbox({
        record,
        state: result === "not_linked" ? "not_linked" : "recorded",
        outcome: result === "not_linked" ? null : outcome,
      });
    } catch {
      // A later authenticated event read repeats the same idempotent append.
    }
  }
  if (mismatched && input.outboxRecord && (result === "recorded" || result === "already_recorded")) {
    try {
      completePaperOperatorActivityOutbox({
        record: input.outboxRecord,
        state: "not_linked",
        outcome: null,
      });
    } catch {
      // Reconciliation refuses a pending item whose conversation is not the
      // established Paper association, so this copy cannot be delivered twice.
    }
  }
  return result;
}

export function reconcilePaperOperatorActivityOutbox(input: {
  ownerUserId: string;
  agentSessionId: string;
}, options?: PaperSessionServiceOptions): {
  scanned: number;
  recorded: number;
  notLinked: number;
  stillPending: number;
} {
  const records = listPendingPaperOperatorActivity(input, options);
  let recorded = 0;
  let notLinked = 0;
  let stillPending = 0;
  for (const initialRecord of records) {
    let record = initialRecord;
    const outcome = record.outcome ?? (record.operation === "prepare" ? null :
      readPaperLifecycleActivityOutcome({
        ownerUserId: input.ownerUserId,
        operation: record.operation,
        idempotencyKey: record.idempotencyKey,
        strategyId: record.strategyId,
        paperSessionId: record.paperSessionId,
      }, options));
    if (!outcome) {
      stillPending += 1;
      continue;
    }
    try {
      if (!record.outcome) {
        record = savePaperOperatorActivityOutcome({ record, outcome }, options);
      }
      const authoritativeSessionId = resolvePaperConversation({
        ownerUserId: input.ownerUserId,
        paperSessionId: record.outcome!.sessionId,
        strategyId: record.strategyId,
        requestedAgentSessionId: record.agentSessionId,
      });
      if (authoritativeSessionId && authoritativeSessionId !== record.agentSessionId) {
        const moved = savePaperOperatorActivityOutcome({
          record: persistPendingPaperOperatorActivity({
            ownerUserId: input.ownerUserId,
            agentSessionId: authoritativeSessionId,
            operation: record.operation,
            idempotencyKey: record.idempotencyKey,
            strategyId: record.strategyId,
            paperSessionId: record.outcome!.sessionId,
          }, options),
          outcome: record.outcome!,
        }, options);
        const movedStatus = recordOperatorPaperLifecycleEvent({
          agentSessionId: authoritativeSessionId,
          ownerUserId: input.ownerUserId,
          paperSession: {
            id: record.outcome!.sessionId,
            status: record.outcome!.status,
            version: record.outcome!.version,
          },
          operation: record.operation,
          idempotencyKey: record.idempotencyKey,
        });
        if (movedStatus === "recorded" || movedStatus === "already_recorded") {
          completePaperOperatorActivityOutbox({ record: moved, state: "recorded" }, options);
          completePaperOperatorActivityOutbox({ record, state: "not_linked" }, options);
          recorded += 1;
        } else {
          stillPending += 1;
        }
        continue;
      }
      const status = recordOperatorPaperLifecycleEvent({
        agentSessionId: authoritativeSessionId ?? record.agentSessionId,
        ownerUserId: input.ownerUserId,
        paperSession: {
          id: record.outcome!.sessionId,
          status: record.outcome!.status,
          version: record.outcome!.version,
        },
        operation: record.operation,
        idempotencyKey: record.idempotencyKey,
      });
      if (status === "recorded" || status === "already_recorded") {
        completePaperOperatorActivityOutbox({ record, state: "recorded" }, options);
        recorded += 1;
      } else if (status === "not_linked") {
        completePaperOperatorActivityOutbox({ record, state: "not_linked" }, options);
        notLinked += 1;
      } else {
        stillPending += 1;
      }
    } catch {
      stillPending += 1;
    }
  }
  return { scanned: records.length, recorded, notLinked, stillPending };
}

/** Attribute a daemon risk halt to the Paper session's already persisted owner conversation. */
export function recordPersistedPaperRiskHalt(
  session: Pick<PaperSession, "id" | "ownerUserId" | "strategyId" | "status" | "version">,
): "recorded" | "already_recorded" | "not_linked" | "failed" {
  if (session.status !== "risk_halted" || !session.ownerUserId?.trim()) return "not_linked";
  try {
    return recordPaperOperatorActivityResult({
      ownerUserId: session.ownerUserId,
      paperSession: {
        id: session.id,
        status: "risk_halted",
        version: session.version,
        strategyId: session.strategyId,
      },
      strategyId: session.strategyId,
      operation: "stop",
      idempotencyKey: `linked-risk-halt:${session.id}`,
    });
  } catch {
    return "failed";
  }
}
