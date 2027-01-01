import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { requireAdminReadOnly } from "@/src/lib/rextora/auth/requireUser";
import {
  classifyRuntimeStateFreshness,
  deriveBacktestRuntimeObservability,
  readRuntimeObservations,
} from "@/src/lib/rextora/runtimeObservability";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NULLABLE_NON_UNKNOWN_KEYS = new Set(["initializationFailureReason"]);

function activityDetected(records: ReturnType<typeof readRuntimeObservations>["records"]): boolean {
  const activeBooleanKeys = ["running", "scanInProgress", "scanLocked", "liveEntryInProgress", "executionLocked", "maintenanceBusy", "tickInProgress"];
  return records.some((record) => {
    if (record.status !== "observed" || !record.values) return false;
    return activeBooleanKeys.some((key) => record.values?.[key] === true) ||
      record.values.liveStatus === "LIVE_EXECUTING" ||
      ["activeExecutionCount", "activeControllerCount"].some((key) => {
        const value = record.values?.[key];
        return typeof value === "number" && value > 0;
      });
  });
}

const UNOBSERVED_RUNTIME_DOMAINS = [
  "arena-live-persisted-session",
  "external-worker-processes",
  "startup-recovery-timers",
  "exchange-exposure",
] as const;

function generalRuntimeStateUnknown(records: ReturnType<typeof readRuntimeObservations>["records"]): boolean {
  const stateRecords = records.filter((record) => record.owner === "runtime-state");
  return stateRecords.length === 0 || stateRecords.some((record) =>
    record.status !== "observed" || record.values?.initialized !== true || record.values.running === null,
  );
}

function hasUnknownValues(records: ReturnType<typeof readRuntimeObservations>["records"]): boolean {
  return records.some((record) =>
    record.status !== "observed" || Object.entries(record.values ?? {}).some(
      ([key, value]) => value === null && !NULLABLE_NON_UNKNOWN_KEYS.has(key),
    ),
  );
}

function readBuildIdentity(): string | null {
  const configured = process.env.REXTORA_BUILD_ID;
  if (configured && /^[A-Za-z0-9_-]{1,64}$/.test(configured)) return configured;
  let fd: number | null = null;
  try {
    fd = fs.openSync(path.join(process.cwd(), ".next", "BUILD_ID"), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const before = fs.fstatSync(fd);
    if (!before.isFile() || before.size < 1 || before.size > 128) return null;
    const value = fs.readFileSync(fd, "utf8").trim();
    const after = fs.fstatSync(fd);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino) return null;
    return /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

export function GET(request: Request): NextResponse {
  const auth = requireAdminReadOnly(request);
  if (!auth.ok) return auth.response;

  const observedAt = new Date().toISOString();
  const snapshot = readRuntimeObservations();
  const backtestRuntime = deriveBacktestRuntimeObservability(snapshot);
  const active = activityDetected(snapshot.records);
  const assessment = active
    ? "RUNTIME_ACTIVE"
    : snapshot.inconsistentOwners.length > 0
      ? "INCONSISTENT_SNAPSHOT"
      : generalRuntimeStateUnknown(snapshot.records)
        ? "RUNTIME_STATE_UNKNOWN"
        : snapshot.missingOwners.length > 0 || snapshot.duplicateOwners.length > 0 || hasUnknownValues(snapshot.records) || UNOBSERVED_RUNTIME_DOMAINS.length > 0
          ? "RUNTIME_COVERAGE_INCOMPLETE"
          : "RUNTIME_QUIESCENCE_OBSERVED";
  const processStartedAt = new Date(performance.timeOrigin).toISOString();
  const runtimeStateRecord = snapshot.records.find((record) => record.owner === "runtime-state" && record.status === "observed");
  const lastHeartbeatAt = runtimeStateRecord?.values?.lastHeartbeatAt;
  const heartbeatTimestamp = typeof lastHeartbeatAt === "string" ? Date.parse(lastHeartbeatAt) : Number.NaN;
  const runtimeHeartbeatAgeMs = Number.isFinite(heartbeatTimestamp) ? Math.max(0, Date.now() - heartbeatTimestamp) : null;

  return NextResponse.json({
    ok: true,
    data: {
      schemaVersion: 1,
      observedAt,
      process: { pid: process.pid, startedAt: processStartedAt, uptimeSeconds: Math.floor(process.uptime()) },
      runtimeInstanceId: `node-${process.pid}-${Math.floor(performance.timeOrigin)}`,
      buildId: readBuildIdentity(),
      assessment,
      restartAuthorization: "NOT_PROVIDED",
      snapshotConsistency: "BEST_EFFORT_NON_ATOMIC",
      stateFreshness: { observedAt, runtimeHeartbeatAgeMs,
        runtimeState: classifyRuntimeStateFreshness({
          running: typeof runtimeStateRecord?.values?.running === "boolean" ? runtimeStateRecord.values.running : null,
          lastStateUpdateAt: typeof lastHeartbeatAt === "string" ? lastHeartbeatAt : null,
          observedAtMs: Date.parse(observedAt),
        }),
        ownerUpdateTimes: "lastHeartbeat is updated on state changes and scheduled heartbeats while running; it does not establish worker health. Other owners are point-in-time observations." },
      backtestRuntime,
      arenaLivePersistedSessionState: "UNKNOWN_NOT_READ",
      scope: "Synchronous, process-local observations only; not an atomic cross-process snapshot.",
      coverage: {
        registrationCount: snapshot.registrationCount,
        missingOwners: snapshot.missingOwners,
        duplicateOwners: snapshot.duplicateOwners,
        inconsistentOwners: snapshot.inconsistentOwners,
        unobservedRuntimeDomains: UNOBSERVED_RUNTIME_DOMAINS,
        completeForKnownInProcessOwners: snapshot.missingOwners.length === 0 && snapshot.duplicateOwners.length === 0 && snapshot.inconsistentOwners.length === 0 && !hasUnknownValues(snapshot.records),
      },
      owners: snapshot.records,
      limitations: [
        "This endpoint does not inspect persisted session/job state or another process.",
        "Missing owner registrations mean UNKNOWN, not idle.",
        "A quiet snapshot is subject to races and does not prove a safe restart condition.",
        "Exchange positions, orders, and external workers are not inspected.",
        "Arena Live persisted session state is UNKNOWN because the existing getter performs recovery and writes.",
      ],
    },
  }, { headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
