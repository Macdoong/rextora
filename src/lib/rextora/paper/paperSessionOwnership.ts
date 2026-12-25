/**
 * Fail-closed Paper session ownership resolver.
 *
 * Legacy Paper records stored under flat `data/rextora/paper-sessions/` without
 * an explicit `ownerUserId` cannot be attributed to any account from record
 * existence, strategy linkage, or a guessed default. They remain quarantined
 * (`ownership_unverified`) for every role — including CEO/admin — until
 * ownership is authoritatively established.
 *
 * Read-only index owner bindings (`index.json` `ownerUserId`) are accepted
 * only when explicitly persisted as a non-empty string. Never mutates disk.
 */

import {
  normalizeOwnerUserId,
  type ResourceActor,
} from "../auth/searchResourceAccess";
import type { PaperSession } from "./paperSessionStore";

export type PaperSessionOwnershipStatus = "verified" | "ownership_unverified";

export type PaperSessionOwnershipResolution =
  | {
      status: "verified";
      ownerUserId: string;
      source: "session_owner_field" | "index_owner_binding";
    }
  | {
      status: "ownership_unverified";
      ownerUserId: null;
      reason: "missing_owner_and_flat_storage" | "conflicting_owner_binding";
    };

export type PaperSessionAccessClass =
  | "owner"
  | "ownership_unverified"
  | "denied";

export const PAPER_OWNERSHIP_UNVERIFIED_MESSAGE_KO =
  "소유자가 확인되지 않은 기존 모의매매 기록은 보호를 위해 비공개 격리 상태입니다.";

export function resolvePaperSessionOwnership(
  session: Pick<PaperSession, "id" | "ownerUserId">,
  context?: { indexOwnerUserId?: string | null },
): PaperSessionOwnershipResolution {
  const sessionOwner = normalizeOwnerUserId(session.ownerUserId);
  const indexOwner = normalizeOwnerUserId(context?.indexOwnerUserId);

  if (sessionOwner && indexOwner && sessionOwner !== indexOwner) {
    return {
      status: "ownership_unverified",
      ownerUserId: null,
      reason: "conflicting_owner_binding",
    };
  }

  if (sessionOwner) {
    return {
      status: "verified",
      ownerUserId: sessionOwner,
      source: "session_owner_field",
    };
  }

  if (indexOwner) {
    return {
      status: "verified",
      ownerUserId: indexOwner,
      source: "index_owner_binding",
    };
  }

  return {
    status: "ownership_unverified",
    ownerUserId: null,
    reason: "missing_owner_and_flat_storage",
  };
}

export function classifyPaperSessionAccess(
  actor: ResourceActor,
  session: Pick<PaperSession, "id" | "ownerUserId">,
  context?: { indexOwnerUserId?: string | null },
): PaperSessionAccessClass {
  const resolution = resolvePaperSessionOwnership(session, context);
  if (resolution.status === "ownership_unverified") {
    return "ownership_unverified";
  }
  return resolution.ownerUserId === actor.userId ? "owner" : "denied";
}

export function canActorAccessPaperSession(
  actor: ResourceActor,
  session: Pick<PaperSession, "id" | "ownerUserId">,
  context?: { indexOwnerUserId?: string | null },
): boolean {
  return classifyPaperSessionAccess(actor, session, context) === "owner";
}

export function attachResolvedPaperSessionOwner<T extends PaperSession>(
  session: T,
  resolution: PaperSessionOwnershipResolution,
): T {
  if (
    resolution.status === "verified" &&
    !normalizeOwnerUserId(session.ownerUserId)
  ) {
    return { ...session, ownerUserId: resolution.ownerUserId };
  }
  return session;
}
