import type {
  ResearchResultsSummaryView,
  StrategySearchApiEnvelope,
  StrategySearchBestResult,
  StrategySearchCreateJobBody,
  StrategySearchJobDetail,
  StrategySearchJobSummary,
  StrategySearchTrialsPage,
} from "./types";
import { StrategySearchClientError } from "./types";
import { fetchJsonCached, invalidateUserJsonCache } from "@/src/lib/rextora/client/requestCache";

const BASE = "/api/rextora/strategy-search";
const PENDING_CREATE_KEYS_STORAGE = "rextora.strategy-search.pending-create-keys.v1";
const pendingCreateKeysInMemory = new Map<string, string>();

function createPayloadFingerprint(payload: StrategySearchCreateJobBody): string {
  const serialized = JSON.stringify(payload);
  let hash = 2166136261;
  for (let index = 0; index < serialized.length; index += 1) {
    hash = Math.imul(hash ^ serialized.charCodeAt(index), 16777619);
  }
  return (hash >>> 0).toString(36);
}

function newIdempotencyKey(): string {
  return globalThis.crypto?.randomUUID?.() ??
    `search-create-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function readPendingCreateKeys(): Record<string, string> {
  try {
    const stored = window.sessionStorage.getItem(PENDING_CREATE_KEYS_STORAGE);
    if (!stored) return {};
    const parsed: unknown = JSON.parse(stored);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

function getPendingCreateKey(fingerprint: string): string {
  const pending = readPendingCreateKeys();
  const storedKey = pending[fingerprint];
  if (storedKey) {
    pendingCreateKeysInMemory.set(fingerprint, storedKey);
    return storedKey;
  }
  const key = pendingCreateKeysInMemory.get(fingerprint) ?? newIdempotencyKey();
  pendingCreateKeysInMemory.set(fingerprint, key);
  pending[fingerprint] = key;
  try {
    window.sessionStorage.setItem(PENDING_CREATE_KEYS_STORAGE, JSON.stringify(pending));
  } catch {
    // Keep the same key for in-tab retries when session storage is unavailable.
  }
  return key;
}

function clearPendingCreateKey(fingerprint: string, key: string): void {
  if (pendingCreateKeysInMemory.get(fingerprint) === key) {
    pendingCreateKeysInMemory.delete(fingerprint);
  }
  const pending = readPendingCreateKeys();
  if (pending[fingerprint] !== key) return;
  delete pending[fingerprint];
  try {
    if (Object.keys(pending).length === 0) {
      window.sessionStorage.removeItem(PENDING_CREATE_KEYS_STORAGE);
    } else {
      window.sessionStorage.setItem(PENDING_CREATE_KEYS_STORAGE, JSON.stringify(pending));
    }
  } catch {
    // A successfully acknowledged request no longer needs a persisted retry key.
  }
}

async function parseEnvelope<T>(res: Response): Promise<T> {
  let body: StrategySearchApiEnvelope<T>;
  try {
    body = (await res.json()) as StrategySearchApiEnvelope<T>;
  } catch {
    throw new StrategySearchClientError(
      "INTERNAL_EXECUTION_FAILURE",
      "응답을 해석하지 못했습니다.",
      res.status || 500,
    );
  }
  if (!body.ok || body.data == null) {
    throw new StrategySearchClientError(
      body.code ?? "INTERNAL_EXECUTION_FAILURE",
      body.error ?? "요청에 실패했습니다.",
      res.status || 500,
      Array.isArray(body.details) ? [...body.details] : [],
    );
  }
  return body.data;
}

function parseEnvelopeBody<T>(body: StrategySearchApiEnvelope<T>, status = 200): T {
  if (!body.ok || body.data == null) {
    throw new StrategySearchClientError(
      body.code ?? "INTERNAL_EXECUTION_FAILURE",
      body.error ?? "요청에 실패했습니다.",
      status,
      Array.isArray(body.details) ? [...body.details] : [],
    );
  }
  return body.data;
}

export function strategySearchJobsListUrl(opts?: {
  limit?: number;
  offset?: number;
  before?: { createdAt: string; id: string };
}): string {
  const params = new URLSearchParams();
  if (opts?.limit != null) params.set("limit", String(opts.limit));
  if (opts?.offset != null) params.set("offset", String(opts.offset));
  if (opts?.before) {
    params.set("beforeCreatedAt", opts.before.createdAt);
    params.set("beforeJobId", opts.before.id);
  }
  const qs = params.toString();
  return qs ? `${BASE}?${qs}` : BASE;
}

export async function listStrategySearchJobs(opts?: {
  limit?: number;
  offset?: number;
  before?: { createdAt: string; id: string };
  signal?: AbortSignal;
  ownerScope?: string;
}): Promise<StrategySearchJobSummary[]> {
  const url = strategySearchJobsListUrl(opts);
  if (opts?.ownerScope) {
    const body = await fetchJsonCached<StrategySearchApiEnvelope<StrategySearchJobSummary[]>>(
      url,
      { signal: opts.signal, ttlMs: 2_000, scope: opts.ownerScope },
    );
    if (!body.ok || body.data == null) invalidateUserJsonCache(opts.ownerScope, url);
    return parseEnvelopeBody(body);
  }
  const res = await fetch(url, {
    cache: "no-store",
    signal: opts?.signal,
  });
  return parseEnvelope(res);
}

export async function deleteStrategySearchJob(
  jobId: string,
): Promise<{
  deleted: true;
  jobId: string;
  auditStatus?: "completion_pending";
  auditWarningKo?: string;
}> {
  const res = await fetch(`${BASE}/${encodeURIComponent(jobId)}`, {
    method: "DELETE",
    cache: "no-store",
  });
  return parseEnvelope(res);
}

export async function createStrategySearchJob(
  body: StrategySearchCreateJobBody,
): Promise<StrategySearchJobDetail> {
  const payload = structuredClone(body);
  const fingerprint = createPayloadFingerprint(payload);
  const idempotencyKey = getPendingCreateKey(fingerprint);
  const res = await fetch(BASE, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(payload),
    cache: "no-store",
  });
  const created = await parseEnvelope<StrategySearchJobDetail>(res);
  clearPendingCreateKey(fingerprint, idempotencyKey);
  return created;
}

export async function getStrategySearchJob(
  jobId: string,
): Promise<StrategySearchJobDetail> {
  const res = await fetch(`${BASE}/${encodeURIComponent(jobId)}`, {
    cache: "no-store",
  });
  return parseEnvelope(res);
}

const JOB_GET_RETRY_DELAYS_MS = [200, 400, 800] as const;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** GET job with bounded backoff for transient post-create 404 windows. */
export async function getStrategySearchJobWithRetry(
  jobId: string,
  opts?: { retryNotFound?: boolean },
): Promise<StrategySearchJobDetail> {
  const retryNotFound = opts?.retryNotFound !== false;
  let lastErr: unknown;
  const attempts = retryNotFound ? JOB_GET_RETRY_DELAYS_MS.length + 1 : 1;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await getStrategySearchJob(jobId);
    } catch (err) {
      lastErr = err;
      const notFound =
        err instanceof StrategySearchClientError && err.code === "JOB_NOT_FOUND";
      if (!notFound || attempt >= JOB_GET_RETRY_DELAYS_MS.length) break;
      await sleep(JOB_GET_RETRY_DELAYS_MS[attempt]!);
    }
  }
  throw lastErr;
}

export interface StrategySearchRecoveryStatus {
  scanned: number;
  resumed: string[];
  skipped: string[];
  recordRecovered: string[];
  errors: Array<{ jobId: string; message: string }>;
  audits?: Array<{
    jobId: string;
    previousState: string | null;
    recoveredState: string | null;
    reason: string;
  }>;
}

/** GET /recover — read-only recovery discovery. Does not mutate. */
export async function fetchStrategySearchRecoveryStatus(): Promise<StrategySearchRecoveryStatus> {
  const res = await fetch(`${BASE}/recover`, { cache: "no-store" });
  return parseEnvelope(res);
}

export async function startStrategySearchJob(
  jobId: string,
): Promise<StrategySearchJobDetail> {
  const res = await fetch(`${BASE}/${encodeURIComponent(jobId)}/start`, {
    method: "POST",
    cache: "no-store",
  });
  return parseEnvelope(res);
}

export async function reserveWalkForwardProtocol(
  jobId: string,
  protocol: {
    createdAt: string;
    rankingCompatibilityGroup: "safe_execution_price_v1" | "event_sequence_execution_price_v1";
    folds: Array<{
      id: string;
      training: { fromOpenTime: number; toOpenTime: number };
      test: { fromOpenTime: number; toOpenTime: number };
    }>;
    acceptance: { minimumTradesPerSymbolPerFold: number; maximumDrawdown: number };
    executionBudget: { maxExperimentsPerFold: number; maxRuntimeMsPerFold: number };
  },
): Promise<{ protocolId: string }> {
  const res = await fetch(`${BASE}/${encodeURIComponent(jobId)}/walk-forward`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(protocol),
    cache: "no-store",
  });
  return parseEnvelope(res);
}

export async function startWalkForwardResearch(
  jobId: string,
  protocolId: string,
): Promise<unknown> {
  const res = await fetch(`${BASE}/${encodeURIComponent(jobId)}/walk-forward`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ protocolId }),
    cache: "no-store",
  });
  return parseEnvelope(res);
}

export async function pauseStrategySearchJob(
  jobId: string,
): Promise<StrategySearchJobDetail> {
  const res = await fetch(`${BASE}/${encodeURIComponent(jobId)}/pause`, {
    method: "POST",
    cache: "no-store",
  });
  return parseEnvelope(res);
}

export async function resumeStrategySearchJob(
  jobId: string,
): Promise<StrategySearchJobDetail> {
  const res = await fetch(`${BASE}/${encodeURIComponent(jobId)}/resume`, {
    method: "POST",
    cache: "no-store",
  });
  return parseEnvelope(res);
}

export async function cancelStrategySearchJob(
  jobId: string,
): Promise<StrategySearchJobDetail> {
  const res = await fetch(`${BASE}/${encodeURIComponent(jobId)}/cancel`, {
    method: "POST",
    cache: "no-store",
  });
  return parseEnvelope(res);
}

export async function listStrategySearchTrials(
  jobId: string,
  query: { limit: number; offset: number; passedOnly?: boolean },
): Promise<StrategySearchTrialsPage> {
  const limit = Math.min(200, Math.max(1, Math.floor(query.limit)));
  const offset = Math.max(0, Math.floor(query.offset));
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  if (query.passedOnly) params.set("passedOnly", "true");
  const res = await fetch(
    `${BASE}/${encodeURIComponent(jobId)}/trials?${params.toString()}`,
    { cache: "no-store" },
  );
  return parseEnvelope(res);
}

export async function getStrategySearchBest(
  jobId: string,
): Promise<StrategySearchBestResult> {
  const res = await fetch(`${BASE}/${encodeURIComponent(jobId)}/best`, {
    cache: "no-store",
  });
  return parseEnvelope(res);
}

export async function promoteStrategySearchTrials(
  jobId: string,
  body: {
    iteration?: number;
    iterations?: number[];
    name?: string;
    mode?: "top" | "register_for_backtest";
    limit?: number;
  },
): Promise<{
  promoted?: Array<{
    strategyId: string;
    strategyName: string;
    paramsHash: string;
    alreadyExists: boolean;
    existingStrategyId?: string | null;
    registrationState?:
      | "not_registered"
      | "registered"
      | "duplicate"
      | "registration_failed";
    strategyFamily?: string;
    strategyTypeLabelKo?: string;
    market?: string | null;
    timeframe?: string | null;
    params?: Record<string, unknown>;
    lastBacktest?: {
      totalReturn: number;
      mdd: number;
      trades: number;
      winRate: number;
      sharpe?: number | null;
      profitFactor?: number | null;
    } | null;
  }>;
  strategyId?: string;
  strategyName?: string;
  paramsHash?: string;
  alreadyExists?: boolean;
  registrationState?: string;
  mode?: string;
  counts?: Record<string, number>;
  backtestHref?: string;
  reused?: boolean;
  messageKo?: string;
  clusterId?: string | null;
}> {
  const res = await fetch(`${BASE}/${encodeURIComponent(jobId)}/promote`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  return parseEnvelope(res);
}

export async function fetchResearchResultsSummary(
  jobId: string,
  signal?: AbortSignal,
): Promise<ResearchResultsSummaryView> {
  const res = await fetch(
    `${BASE}/${encodeURIComponent(jobId)}/results-summary`,
    { cache: "no-store", signal },
  );
  return parseEnvelope(res);
}

/** Statuses that warrant active polling. */
export function isOperationallyActiveStatus(
  status: string,
  executionActive?: boolean,
): boolean {
  if (executionActive) return true;
  return (
    status === "running" ||
    status === "pause_requested" ||
    status === "cancel_requested" ||
    status === "cancelling"
  );
}
