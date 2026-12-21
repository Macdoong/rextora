type CacheEntry<T> = {
  expiresAt: number;
  storedAt?: number;
  ttlMs?: number;
  value?: T;
  promise?: Promise<T>;
};

const responseCache = new Map<string, CacheEntry<unknown>>();

export type JsonCacheSnapshot<T> = {
  value: T;
  fetchedAt: number;
  ageMs: number;
  fresh: boolean;
};

function cachePath(url: string): string | null {
  try {
    return new URL(url, typeof window === "undefined" ? "http://localhost" : window.location.origin).pathname;
  } catch {
    return null;
  }
}

function allowsStaleDisplay(url: string): boolean {
  const path = cachePath(url);
  if (path === "/api/rextora/strategies" ||
      path === "/api/rextora/strategy-search" ||
      path === "/api/rextora/charts/candles") return true;
  if (path !== "/api/rextora/backtest/run") return false;
  try {
    const params = new URL(url, typeof window === "undefined" ? "http://localhost" : window.location.origin).searchParams;
    // Only historical saved run details/lists are display snapshots. The
    // data-range endpoint stays authoritative and is never stale-cached.
    return !params.has("dataRange") && (params.has("runId") || params.has("strategyId"));
  } catch {
    return false;
  }
}

/**
 * Small client-side SWR cache for read-only JSON endpoints.
 * Concurrent callers share one request; settled data remains available for the
 * short TTL so persistent shell components do not refetch on every route hop.
 */
export async function fetchJsonCached<T>(
  url: string,
  options: {
    signal?: AbortSignal;
    ttlMs?: number;
    force?: boolean;
    scope?: string;
  } = {},
): Promise<T> {
  // A URL is not an identity boundary. Every user-owned resource must specify
  // the authenticated owner; do not let one session reuse another's payload.
  const scopedUrl = options.scope ? `${options.scope}\u0000${url}` : url;
  const ttlMs = options.ttlMs ?? 5_000;
  const now = Date.now();
  const cached = responseCache.get(scopedUrl) as CacheEntry<T> | undefined;
  if (!options.scope && url.startsWith("/api/rextora/")) {
    throw new Error("사용자 범위가 지정되지 않은 캐시 요청은 허용되지 않습니다.");
  }
  if (url.startsWith("/api/rextora/") && ttlMs > 0 && !allowsStaleDisplay(url)) {
    throw new Error("권위 상태 API는 캐시할 수 없습니다.");
  }

  if (!options.force && cached?.value !== undefined && cached.expiresAt > now) {
    return cached.value;
  }
  if (!options.force && cached?.promise) return cached.promise;

  const request = fetch(url, { signal: options.signal, cache: "no-store" })
    .then(async (response) => {
      if (!response.ok) {
        throw new Error(`요청 실패 (${response.status})`);
      }
      return (await response.json()) as T;
    })
    .then((value) => {
      if (ttlMs > 0) {
        const storedAt = Date.now();
        responseCache.set(scopedUrl, {
          value,
          storedAt,
          ttlMs,
          expiresAt: storedAt + ttlMs,
        });
      }
      else if (responseCache.get(scopedUrl)?.promise === request) responseCache.delete(scopedUrl);
      return value;
    })
    .catch((error) => {
      const current = responseCache.get(scopedUrl);
      if (current?.promise === request) responseCache.delete(scopedUrl);
      throw error;
    });

  if (ttlMs > 0) {
    responseCache.set(scopedUrl, {
      value: cached?.value,
      storedAt: cached?.storedAt,
      ttlMs,
      expiresAt: cached?.expiresAt ?? 0,
      promise: request,
    });
  } else {
    // Zero-TTL reads share only an in-flight request; settled financial data
    // is immediately removed from the cache.
    responseCache.set(scopedUrl, { expiresAt: 0, promise: request });
  }
  return request;
}

/**
 * Returns a user-scoped, read-only display snapshot while its live refresh is
 * pending. Only research lists and public market candles are eligible. Callers
 * must label stale values and must never use them for authorization, risk,
 * sizing, order submission, or any other execution decision.
 */
export function readJsonCacheSnapshot<T>(
  url: string,
  scope: string,
  maxStaleMs: number,
): JsonCacheSnapshot<T> | null {
  if (!scope || !allowsStaleDisplay(url)) return null;
  const cached = responseCache.get(`${scope}\u0000${url}`) as CacheEntry<T> | undefined;
  if (cached?.value === undefined || cached.storedAt == null) return null;
  const ageMs = Math.max(0, Date.now() - cached.storedAt);
  if (ageMs > maxStaleMs) return null;
  return {
    value: cached.value,
    fetchedAt: cached.storedAt,
    ageMs,
    fresh: ageMs <= (cached.ttlMs ?? 0),
  };
}

export function invalidateJsonCache(url?: string): void {
  if (url) {
    responseCache.delete(url);
    for (const key of responseCache.keys()) if (key.endsWith(`\u0000${url}`)) responseCache.delete(key);
  }
  else responseCache.clear();
}

export function invalidateUserJsonCache(scope: string, url?: string): void {
  const prefix = `${scope}\u0000`;
  if (url) responseCache.delete(prefix + url);
  else for (const key of responseCache.keys()) if (key.startsWith(prefix)) responseCache.delete(key);
}
