export interface BacktestJobRequest {
  strategyId: string;
  strategyHash: string;
  symbols: string[];
  timeframe: string;
  fromOpenTime: number;
  toOpenTime: number;
  feeRate: number;
  slippageRate: number;
  save: true;
  asyncJob: true;
  idempotencyKey: string;
}

export interface BacktestJobStatus {
  id: string;
  status: "queued" | "running" | "cancel_requested" | "finalizing" | "interrupted" | "completed" | "failed" | "cancelled";
  attemptCount: number;
  savedRunId: string | null;
  errorCode: string | null;
}

export interface BacktestCancellationReceipt {
  id: string;
  status: "cancel_requested" | "cancelled";
  errorCode: string | null;
}

export interface BacktestJobHandle {
  version: 1;
  jobId: string | null;
  idempotencyKey: string;
  request: BacktestJobRequest;
  savedAt: number;
}

type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export function createBacktestIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  throw new Error("BACKTEST_IDEMPOTENCY_UNAVAILABLE");
}

export function isBacktestJobHandle(value: unknown): value is BacktestJobHandle {
  if (!value || typeof value !== "object") return false;
  const handle = value as Partial<BacktestJobHandle>;
  const request = handle.request as Partial<BacktestJobRequest> | undefined;
  return handle.version === 1 &&
    (handle.jobId == null || (typeof handle.jobId === "string" && /^btx_[a-z0-9]+_[a-f0-9]{12}$/.test(handle.jobId))) &&
    typeof handle.idempotencyKey === "string" && handle.idempotencyKey.length > 0 &&
    request?.idempotencyKey === handle.idempotencyKey &&
    typeof request.strategyId === "string" && typeof request.strategyHash === "string" &&
    Array.isArray(request.symbols) && typeof request.timeframe === "string" &&
    Number.isFinite(request.fromOpenTime) && Number.isFinite(request.toOpenTime) &&
    Number.isFinite(request.feeRate) && Number.isFinite(request.slippageRate) &&
    request.save === true && request.asyncJob === true && Number.isFinite(handle.savedAt);
}

async function readJsonResponse(response: Response): Promise<Record<string, unknown>> {
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok || !body || body.ok !== true || !body.data || typeof body.data !== "object") {
    const code = typeof body?.code === "string" ? body.code : `HTTP_${response.status}`;
    throw Object.assign(new Error(typeof body?.error === "string" ? body.error : "Backtest job request failed"), {
      code,
      status: response.status,
    });
  }
  return body.data as Record<string, unknown>;
}

export async function submitOrResumeBacktestJob(
  handle: BacktestJobHandle,
  fetcher: Fetcher = fetch,
): Promise<string> {
  const response = await fetcher("/api/rextora/backtest/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(handle.request),
  });
  const data = await readJsonResponse(response);
  if (response.status !== 202 || typeof data.id !== "string" ||
      !/^btx_[a-z0-9]+_[a-f0-9]{12}$/.test(data.id)) {
    throw Object.assign(new Error("Backtest job response is invalid"), { code: "BACKTEST_JOB_RESPONSE_INVALID" });
  }
  return data.id;
}

export async function getBacktestJobStatus(
  jobId: string,
  fetcher: Fetcher = fetch,
): Promise<BacktestJobStatus> {
  const response = await fetcher(`/api/rextora/backtest/run?jobId=${encodeURIComponent(jobId)}`, {
    cache: "no-store",
  });
  const data = await readJsonResponse(response);
  if (data.id !== jobId ||
      !["queued", "running", "cancel_requested", "finalizing", "interrupted", "completed", "failed", "cancelled"].includes(String(data.status)) ||
      !Number.isInteger(data.attemptCount) ||
      !(data.savedRunId == null || typeof data.savedRunId === "string") ||
      !(data.errorCode == null || typeof data.errorCode === "string")) {
    throw Object.assign(new Error("Backtest job status is invalid"), { code: "BACKTEST_JOB_STATUS_INVALID" });
  }
  return data as unknown as BacktestJobStatus;
}

export async function requestBacktestJobCancellation(
  jobId: string,
  fetcher: Fetcher = fetch,
): Promise<BacktestCancellationReceipt> {
  const response = await fetcher(`/api/rextora/backtest/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  const data = await readJsonResponse(response);
  if (data.id !== jobId || !["cancel_requested", "cancelled"].includes(String(data.status)) ||
      !(data.errorCode == null || typeof data.errorCode === "string")) {
    throw Object.assign(new Error("Backtest cancellation response is invalid"), { code: "BACKTEST_CANCELLATION_RESPONSE_INVALID" });
  }
  return data as unknown as BacktestCancellationReceipt;
}

function wait(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, delayMs);
    const abort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

export async function waitForBacktestJob(
  handle: BacktestJobHandle,
  jobId: string,
  options: {
    fetcher?: Fetcher;
    signal?: AbortSignal;
    intervalMs?: number;
    maxPolls?: number;
    onStatus?: (status: BacktestJobStatus) => void;
  } = {},
): Promise<BacktestJobStatus> {
  const fetcher = options.fetcher ?? fetch;
  const intervalMs = Math.max(250, options.intervalMs ?? 1_500);
  const maxPolls = Math.max(1, options.maxPolls ?? 600);
  let queuedPolls = 0;

  for (let poll = 0; poll < maxPolls; poll += 1) {
    if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const status = await getBacktestJobStatus(jobId, fetcher);
    options.onStatus?.(status);
    if (status.status === "completed" || status.status === "failed" || status.status === "cancelled") return status;
    if (status.status === "interrupted" && status.attemptCount >= 3) {
      return { ...status, status: "failed", errorCode: status.errorCode ?? "ATTEMPT_LIMIT" };
    }
    if (status.status === "interrupted" || (status.status === "queued" && ++queuedPolls >= 3)) {
      await submitOrResumeBacktestJob(handle, fetcher);
      queuedPolls = 0;
    }
    await wait(intervalMs, options.signal);
  }
  throw Object.assign(new Error("Backtest job is still running; reconnect to check its saved status"), {
    code: "BACKTEST_JOB_WAIT_TIMEOUT",
  });
}
