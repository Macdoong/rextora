type KeyStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const fallbackKeys = new Map<string, string>();
const STORAGE_PREFIX = "rextora-paper-prepare:";

function getSessionStorage(): KeyStorage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** Retains one prepare key across uncertain responses; callers clear only after confirmed success. */
export function paperPrepareIdempotencyKey(
  identity: string,
  storage: KeyStorage | null = getSessionStorage(),
): string {
  const normalizedIdentity = identity.trim();
  if (!normalizedIdentity) throw new Error("Paper preparation identity is required");
  const storageKey = `${STORAGE_PREFIX}${encodeURIComponent(normalizedIdentity)}`;

  try {
    const stored = storage?.getItem(storageKey);
    if (stored) return stored;
  } catch {
    // Session storage is optional; the in-memory fallback still protects retries in this page.
  }
  const existing = fallbackKeys.get(storageKey);
  if (existing) return existing;

  const generated = `paper-ui-${globalThis.crypto.randomUUID()}`;
  fallbackKeys.set(storageKey, generated);
  try {
    storage?.setItem(storageKey, generated);
  } catch {
    // Keep the same key in memory when browser storage is unavailable.
  }
  return generated;
}

export function clearPaperPrepareIdempotencyKey(
  identity: string,
  storage: KeyStorage | null = getSessionStorage(),
): void {
  const normalizedIdentity = identity.trim();
  if (!normalizedIdentity) return;
  const storageKey = `${STORAGE_PREFIX}${encodeURIComponent(normalizedIdentity)}`;
  fallbackKeys.delete(storageKey);
  try {
    storage?.removeItem(storageKey);
  } catch {
    // Best-effort removal; the completed server receipt remains authoritative.
  }
}
