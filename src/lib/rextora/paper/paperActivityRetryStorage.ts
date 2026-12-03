export type PaperActivityRetry = {
  endpoint: string;
  body: Record<string, unknown>;
};

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const STORAGE_PREFIX = "rextora.paper.activity-retry.v1:";

function storageKey(agentSessionId: string): string | null {
  const sessionId = agentSessionId.trim();
  if (!sessionId || sessionId.length > 256) return null;
  try {
    return `${STORAGE_PREFIX}${encodeURIComponent(sessionId)}`;
  } catch {
    return null;
  }
}

function isPaperActivityRetry(value: unknown, agentSessionId: string): value is PaperActivityRetry {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<PaperActivityRetry>;
  if (typeof candidate.endpoint !== "string" || !candidate.body || typeof candidate.body !== "object") {
    return false;
  }
  const body = candidate.body as Record<string, unknown>;
  const endpointIsKnown = candidate.endpoint === "/api/rextora/paper/session" ||
    /^\/api\/rextora\/paper\/session\/[A-Za-z0-9_-]+$/.test(candidate.endpoint);
  const hasPaperIdentity = typeof body.strategyId === "string" && body.strategyId.length > 0 &&
    typeof body.idempotencyKey === "string" && body.idempotencyKey.length > 0 &&
    body.idempotencyKey.length <= 256 && body.agentSessionId === agentSessionId;
  const actionIsKnown = body.action === "approve" || body.action === "pause" ||
    body.action === "resume" || body.action === "stop";
  const isNewSessionStart = candidate.endpoint === "/api/rextora/paper/session" && body.approve === true;
  return endpointIsKnown && hasPaperIdentity && (actionIsKnown || isNewSessionStart);
}

export function persistPaperActivityRetry(
  storage: StorageLike,
  agentSessionId: string | null | undefined,
  retry: PaperActivityRetry,
): boolean {
  if (!agentSessionId || !isPaperActivityRetry(retry, agentSessionId)) return false;
  const key = storageKey(agentSessionId);
  if (!key) return false;
  try {
    storage.setItem(key, JSON.stringify({ version: 1, retry }));
    return true;
  } catch {
    return false;
  }
}

export function readPaperActivityRetry(
  storage: StorageLike,
  agentSessionId: string | null | undefined,
): PaperActivityRetry | null {
  if (!agentSessionId) return null;
  const key = storageKey(agentSessionId);
  if (!key) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || (parsed as { version?: unknown }).version !== 1) {
      return null;
    }
    const retry = (parsed as { retry?: unknown }).retry;
    return isPaperActivityRetry(retry, agentSessionId) ? retry : null;
  } catch {
    return null;
  }
}

export function clearPaperActivityRetry(
  storage: StorageLike,
  agentSessionId: string | null | undefined,
): void {
  if (!agentSessionId) return;
  const key = storageKey(agentSessionId);
  if (!key) return;
  try {
    storage.removeItem(key);
  } catch {
    // Browser storage is optional; the in-memory request state remains valid.
  }
}
