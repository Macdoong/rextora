const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export type LocalShadowResearchEnvironment = {
  NODE_ENV?: string;
  REXTORA_LOCAL_SHADOW_RESEARCH_ENABLED?: string;
};

function normalizedHost(value: string, protocol: string): { host: string; hostname: string } | null {
  try {
    const parsed = new URL(value.includes("://") ? value : `${protocol}//${value}`);
    const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return { host: parsed.host.toLowerCase(), hostname };
  } catch {
    return null;
  }
}

/** Fail closed unless research is explicitly enabled on a direct loopback dev request. */
export function isLocalShadowResearchRequest(
  request: Pick<Request, "url" | "headers">,
  environment: LocalShadowResearchEnvironment = process.env,
): boolean {
  if (environment.NODE_ENV !== "development" || environment.REXTORA_LOCAL_SHADOW_RESEARCH_ENABLED !== "true") return false;

  let requestUrl: URL;
  try { requestUrl = new URL(request.url); }
  catch { return false; }

  const requestAddress = normalizedHost(requestUrl.host, requestUrl.protocol);
  if (!requestAddress || !LOOPBACK_HOSTS.has(requestAddress.hostname)) return false;

  const hostHeader = request.headers.get("host");
  if (!hostHeader) return false;
  const headerAddress = normalizedHost(hostHeader, requestUrl.protocol);
  if (!headerAddress || headerAddress.host !== requestAddress.host) return false;

  // A forwarded request is not a direct local request, even if its Host is rewritten to localhost.
  if (["forwarded", "x-forwarded-host", "x-forwarded-for", "x-real-ip"].some((name) => request.headers.has(name))) return false;

  const origin = request.headers.get("origin");
  if (origin) {
    const originAddress = normalizedHost(origin, requestUrl.protocol);
    if (!originAddress || !LOOPBACK_HOSTS.has(originAddress.hostname) || originAddress.host !== requestAddress.host) return false;
  }

  return true;
}
