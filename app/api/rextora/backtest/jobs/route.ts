import { NextResponse } from "next/server";
import { requireAdminReadOnly, requireAuthenticatedUserReadOnly } from "@/src/lib/rextora/auth/requireUser";
import {
  BACKTEST_JOB_STATUSES, inspectBacktestJobs, type BacktestInspectionFilters,
} from "@/src/lib/rextora/backtest/backtestJobInspection";
import type { BacktestExecutionJobStatus } from "@/src/lib/rextora/backtest/backtestExecutionJobStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Explicit bounded inspection only; never starts, recovers or cancels work. */
export function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const scope = params.get("scope") ?? "owner";
  const auth = scope === "legacy" ? requireAdminReadOnly(request) : requireAuthenticatedUserReadOnly(request);
  if (!auth.ok) return auth.response;
  const invalid = () => NextResponse.json({ ok: false, code: "INVALID_INSPECTION_QUERY" }, { status: 400 });
  const allowed = new Set(["scope", "status", "strategyId", "requestHash", "createdFrom", "createdTo", "limit", "cursor"]);
  if ((scope !== "owner" && scope !== "legacy") || [...params.keys()].some(key => !allowed.has(key) || params.getAll(key).length !== 1)) return invalid();
  const status = params.get("status");
  const strategyId = params.get("strategyId");
  const requestHash = params.get("requestHash");
  const limitText = params.get("limit");
  const cursor = params.get("cursor");
  if (status && !BACKTEST_JOB_STATUSES.includes(status as BacktestExecutionJobStatus) ||
      strategyId && !/^[A-Za-z0-9_-]{1,120}$/.test(strategyId) ||
      requestHash && !/^[a-f0-9]{64}$/.test(requestHash) ||
      limitText !== null && (!/^[0-9]{1,3}$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 100)) return invalid();
  const filters: BacktestInspectionFilters = {};
  if (status) filters.status = status as BacktestExecutionJobStatus;
  if (strategyId) filters.strategyId = strategyId;
  if (requestHash) filters.requestHash = requestHash;
  for (const key of ["createdFrom", "createdTo"] as const) {
    const value = params.get(key);
    if (value !== null) {
      if (!/^[0-9]{1,15}$/.test(value) || !Number.isSafeInteger(Number(value))) return invalid();
      filters[key] = Number(value);
    }
  }
  if (filters.createdFrom != null && filters.createdTo != null && filters.createdFrom > filters.createdTo) return invalid();
  try {
    const data = inspectBacktestJobs({ actorId: auth.user.userId, scope, filters, limit: limitText ? Number(limitText) : 50, cursor });
    return NextResponse.json({ ok: data.completeness !== "UNAVAILABLE", data }, {
      status: data.completeness === "UNAVAILABLE" ? 503 : 200,
      headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "STALE_OR_INVALID_CURSOR") {
      return NextResponse.json({ ok: false, code: "STALE_OR_INVALID_CURSOR" }, { status: 409 });
    }
    return NextResponse.json({ ok: false, code: "INSPECTION_UNAVAILABLE" }, { status: 503 });
  }
}
