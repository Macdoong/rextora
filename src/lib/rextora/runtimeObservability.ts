/** Process-local read-only observers. Missing state is UNKNOWN, never idle. */
export const RUNTIME_HEARTBEAT_INTERVAL_MS = 30_000;

/** lastHeartbeat is also updated by state changes; it is not a worker heartbeat. */
export function classifyRuntimeStateFreshness(input: {
  running: boolean | null; lastStateUpdateAt: string | null; observedAtMs: number;
}) {
  const timestamp = input.lastStateUpdateAt ? Date.parse(input.lastStateUpdateAt) : NaN;
  const ageMs = Number.isFinite(timestamp) && timestamp <= input.observedAtMs ? input.observedAtMs - timestamp : null;
  const status = input.running === null || ageMs === null ? "UNKNOWN" as const
    : !input.running ? "NOT_EXPECTED_WHEN_STOPPED" as const
      : ageMs > 2 * RUNTIME_HEARTBEAT_INTERVAL_MS ? "STALE_STATE_UPDATE" as const : "RECENT_STATE_UPDATE" as const;
  return { status, ageMs, lastStateUpdateAt: input.lastStateUpdateAt, heartbeatIntervalMs: RUNTIME_HEARTBEAT_INTERVAL_MS,
    scope: "PROCESS_LOCAL_STATE_UPDATE_NOT_WORKER_HEALTH" as const };
}

export const RUNTIME_OBSERVATION_OWNERS = [
  "runtime-state",
  "bot-runtime",
  "scheduler",
  "live-manager",
  "strategy-search",
  "backtest-runner",
  "backtest-worker",
  "arena-supervisor",
] as const;

export type RuntimeObservationOwner = (typeof RUNTIME_OBSERVATION_OWNERS)[number];
export type RuntimeObservationScalar = string | number | boolean | null;
export type RuntimeObservationValues = Readonly<Record<string, RuntimeObservationScalar>>;
export type RuntimeObservationReader = () => RuntimeObservationValues;

export type BacktestExecutionMode = "INLINE" | "EXTERNAL_WORKER";
export type BacktestInitializationStatus =
  | "NOT_STARTED"
  | "STARTED"
  | "COMPLETED"
  | "SKIPPED"
  | "STOPPED"
  | "FAILED"
  | "UNKNOWN";
export type BacktestExecutionReadiness = "READY" | "NOT_READY" | "FAILED" | "UNKNOWN";

export interface BacktestRuntimeObservabilitySummary {
  backtestExecutionMode: BacktestExecutionMode;
  backtestOwnerRegistered: boolean;
  backtestInitializationStatus: BacktestInitializationStatus;
  backtestInitialized: boolean;
  backtestPollingRequired: boolean;
  backtestPollingActive: boolean;
  inlineExecutionAvailable: boolean;
  externalWorkerRequired: boolean;
  backtestExecutionReadiness: BacktestExecutionReadiness;
  initializationFailureReason: string | null;
}

const VALID_STORED_BACKTEST_INIT_STATUSES = new Set<Exclude<BacktestInitializationStatus, "UNKNOWN">>([
  "NOT_STARTED",
  "STARTED",
  "COMPLETED",
  "SKIPPED",
  "STOPPED",
  "FAILED",
]);

export interface RuntimeObservationRegistrationOptions {
  /** Verified identity of the underlying runtime singleton/instance. */
  instanceKey?: string | symbol;
  /** Optional distinct observer identifier attached to the same instanceKey. */
  observerId?: string;
}

type Registration = {
  owner: RuntimeObservationOwner;
  read: RuntimeObservationReader;
  instanceKey?: string | symbol;
  observerId?: string;
};
type RegistryGlobal = typeof globalThis & {
  __rextoraRuntimeObservationReaders?: Map<symbol, Registration>;
};

const SAFE_KEYS: Record<RuntimeObservationOwner, readonly string[]> = {
  "runtime-state": ["initialized", "running", "scanInProgress", "emergencyStopped", "lastHeartbeatAt"],
  "bot-runtime": ["scanLocked", "liveEntryInProgress"],
  scheduler: ["scheduledTaskCount"],
  "live-manager": ["executionLocked", "liveStatus", "serverProtectionActive"],
  "strategy-search": ["activeExecutionCount"],
  "backtest-runner": ["activeControllerCount"],
  "backtest-worker": [
    "moduleLoaded",
    "workerInitialized",
    "initializationStatus",
    "pollingTimerActive",
    "tickInProgress",
    "inlineRecoveryCompleted",
    "initializationFailureReason",
  ],
  "arena-supervisor": ["supervisorInitialized", "maintenanceBusy", "timerActive", "syntheticChannelCount"],
};

function readerRegistry(): Map<symbol, Registration> {
  const target = globalThis as RegistryGlobal;
  if (!target.__rextoraRuntimeObservationReaders) {
    target.__rextoraRuntimeObservationReaders = new Map();
  }
  return target.__rextoraRuntimeObservationReaders;
}

function peekReaderRegistry(): Map<symbol, Registration> | null {
  return (globalThis as RegistryGlobal).__rextoraRuntimeObservationReaders ?? null;
}

/** Register a synchronous, side-effect-free peek into existing owner state. */
export function registerRuntimeObservationReader(
  owner: RuntimeObservationOwner,
  read: RuntimeObservationReader,
  options?: RuntimeObservationRegistrationOptions,
): () => void {
  const registry = readerRegistry();
  const instanceKey = options?.instanceKey;
  const observerId = options?.observerId;
  if (instanceKey !== undefined) {
    for (const [existingKey, existing] of registry.entries()) {
      if (
        existing.owner === owner &&
        existing.instanceKey === instanceKey &&
        existing.observerId === observerId
      ) {
        registry.set(existingKey, { owner, read, instanceKey, observerId });
        return () => {
          if (registry.get(existingKey)?.read === read) {
            registry.delete(existingKey);
          }
        };
      }
    }
  }
  const key = Symbol(owner);
  registry.set(key, { owner, read, instanceKey, observerId });
  return () => {
    if (registry.get(key)?.read === read) {
      registry.delete(key);
    }
  };
}

export interface RuntimeObservationRecord {
  owner: RuntimeObservationOwner;
  status: "observed" | "unavailable" | "inconsistent";
  values: RuntimeObservationValues | null;
}

function sampleRegistration(registration: Registration): RuntimeObservationRecord {
  try {
    const allowed = new Set(SAFE_KEYS[registration.owner]);
    const normalize = (candidate: RuntimeObservationValues): Record<string, RuntimeObservationScalar> => {
      const values: Record<string, RuntimeObservationScalar> = {};
      for (const key of SAFE_KEYS[registration.owner]) {
        const value = candidate[key];
        if (
          allowed.has(key) &&
          (value === null ||
            typeof value === "boolean" ||
            typeof value === "string" ||
            (typeof value === "number" && Number.isFinite(value)))
        ) {
          values[key] = value as RuntimeObservationScalar;
        }
      }
      return values;
    };
    const first = normalize(registration.read());
    const second = normalize(registration.read());
    if (JSON.stringify(first) !== JSON.stringify(second)) {
      return { owner: registration.owner, status: "inconsistent", values: null };
    }
    return { owner: registration.owner, status: "observed", values: second };
  } catch {
    return { owner: registration.owner, status: "unavailable", values: null };
  }
}

export function readRuntimeObservations(): {
  records: RuntimeObservationRecord[];
  missingOwners: RuntimeObservationOwner[];
  duplicateOwners: RuntimeObservationOwner[];
  inconsistentOwners: RuntimeObservationOwner[];
  registrationCount: number;
} {
  const byOwnerAndInstance = new Map<
    RuntimeObservationOwner,
    Map<string | symbol, Registration[]>
  >();
  for (const registration of peekReaderRegistry()?.values() ?? []) {
    let instanceGroups = byOwnerAndInstance.get(registration.owner);
    if (!instanceGroups) {
      instanceGroups = new Map();
      byOwnerAndInstance.set(registration.owner, instanceGroups);
    }
    const groupKey =
      registration.instanceKey !== undefined
        ? registration.instanceKey
        : Symbol("anonymous");
    const bucket = instanceGroups.get(groupKey);
    if (bucket) bucket.push(registration);
    else instanceGroups.set(groupKey, [registration]);
  }

  const grouped = new Map<RuntimeObservationOwner, RuntimeObservationRecord[]>();
  for (const owner of RUNTIME_OBSERVATION_OWNERS) {
    const instanceGroups = byOwnerAndInstance.get(owner);
    if (!instanceGroups) continue;
    const ownerRecords: RuntimeObservationRecord[] = [];
    for (const registrations of instanceGroups.values()) {
      const sampled = registrations.map(sampleRegistration);
      if (sampled.length === 1) {
        ownerRecords.push(sampled[0]);
        continue;
      }
      if (sampled.some((record) => record.status === "inconsistent")) {
        ownerRecords.push({ owner, status: "inconsistent", values: null });
        continue;
      }
      if (sampled.some((record) => record.status === "unavailable")) {
        ownerRecords.push({ owner, status: "unavailable", values: null });
        continue;
      }
      const baseline = JSON.stringify(sampled[0].values);
      if (sampled.some((record) => JSON.stringify(record.values) !== baseline)) {
        ownerRecords.push({ owner, status: "inconsistent", values: null });
      } else {
        ownerRecords.push(sampled[0]);
      }
    }
    grouped.set(owner, ownerRecords);
  }

  const records = RUNTIME_OBSERVATION_OWNERS.flatMap((owner) => grouped.get(owner) ?? []);
  const present = new Set(records.map((record) => record.owner));
  return {
    records,
    missingOwners: RUNTIME_OBSERVATION_OWNERS.filter((owner) => !present.has(owner)),
    duplicateOwners: RUNTIME_OBSERVATION_OWNERS.filter((owner) => (grouped.get(owner)?.length ?? 0) > 1),
    inconsistentOwners: RUNTIME_OBSERVATION_OWNERS.filter((owner) =>
      (grouped.get(owner) ?? []).some((record) => record.status === "inconsistent"),
    ),
    registrationCount: records.length,
  };
}

export function deriveBacktestRuntimeObservability(
  snapshot: ReturnType<typeof readRuntimeObservations>,
  env: NodeJS.ProcessEnv = process.env,
): BacktestRuntimeObservabilitySummary {
  const externalWorkerRequired = env.REXTORA_BACKTEST_EXECUTION_MODE === "external_worker";
  const workerOnlyProcess = env.REXTORA_BACKTEST_WORKER_ONLY === "1";
  const workerPollingEnabled = env.REXTORA_BACKTEST_WORKER_ENABLED === "1";
  const backtestExecutionMode: BacktestExecutionMode =
    externalWorkerRequired || workerOnlyProcess ? "EXTERNAL_WORKER" : "INLINE";
  const backtestPollingRequired =
    externalWorkerRequired || workerOnlyProcess || workerPollingEnabled;

  const workerRecords = snapshot.records.filter((record) => record.owner === "backtest-worker");
  const runnerRecords = snapshot.records.filter((record) => record.owner === "backtest-runner");
  const workerDuplicate = snapshot.duplicateOwners.includes("backtest-worker");
  const runnerDuplicate = snapshot.duplicateOwners.includes("backtest-runner");
  const workerInconsistent = snapshot.inconsistentOwners.includes("backtest-worker");
  const runnerInconsistent = snapshot.inconsistentOwners.includes("backtest-runner");
  const backtestOwnerRegistered = workerRecords.length > 0;
  const runnerObserved =
    runnerRecords.length === 1 &&
    runnerRecords[0].status === "observed" &&
    !runnerDuplicate &&
    !runnerInconsistent;
  const inlineExecutionAvailable =
    backtestExecutionMode === "INLINE" && !workerOnlyProcess && runnerObserved;

  if (workerDuplicate || runnerDuplicate) {
    return {
      backtestExecutionMode,
      backtestOwnerRegistered,
      backtestInitializationStatus: "UNKNOWN",
      backtestInitialized: false,
      backtestPollingRequired,
      backtestPollingActive: false,
      inlineExecutionAvailable: false,
      externalWorkerRequired,
      backtestExecutionReadiness: "UNKNOWN",
      initializationFailureReason: "duplicate_owner_registration",
    };
  }

  if (workerInconsistent || runnerInconsistent) {
    return {
      backtestExecutionMode,
      backtestOwnerRegistered,
      backtestInitializationStatus: "UNKNOWN",
      backtestInitialized: false,
      backtestPollingRequired,
      backtestPollingActive: false,
      inlineExecutionAvailable: false,
      externalWorkerRequired,
      backtestExecutionReadiness: "UNKNOWN",
      initializationFailureReason: "inconsistent_owner_snapshot",
    };
  }

  if (workerRecords.length === 0) {
    return {
      backtestExecutionMode,
      backtestOwnerRegistered: false,
      backtestInitializationStatus: "UNKNOWN",
      backtestInitialized: false,
      backtestPollingRequired,
      backtestPollingActive: false,
      inlineExecutionAvailable,
      externalWorkerRequired,
      backtestExecutionReadiness: "UNKNOWN",
      initializationFailureReason:
        externalWorkerRequired && !workerOnlyProcess
          ? "external_worker_process_unobserved"
          : "worker_owner_not_registered",
    };
  }

  const workerRecord = workerRecords[0];
  if (workerRecord.status !== "observed" || !workerRecord.values) {
    return {
      backtestExecutionMode,
      backtestOwnerRegistered: true,
      backtestInitializationStatus: "UNKNOWN",
      backtestInitialized: false,
      backtestPollingRequired,
      backtestPollingActive: false,
      inlineExecutionAvailable,
      externalWorkerRequired,
      backtestExecutionReadiness: "UNKNOWN",
      initializationFailureReason: "worker_observation_unavailable",
    };
  }

  const values = workerRecord.values;
  const rawStatus = values.initializationStatus;
  if (
    typeof rawStatus !== "string" ||
    !VALID_STORED_BACKTEST_INIT_STATUSES.has(
      rawStatus as Exclude<BacktestInitializationStatus, "UNKNOWN">,
    )
  ) {
    return {
      backtestExecutionMode,
      backtestOwnerRegistered: true,
      backtestInitializationStatus: "UNKNOWN",
      backtestInitialized: false,
      backtestPollingRequired,
      backtestPollingActive: false,
      inlineExecutionAvailable,
      externalWorkerRequired,
      backtestExecutionReadiness: "UNKNOWN",
      initializationFailureReason: "worker_observation_incomplete",
    };
  }

  const initializationStatus = rawStatus as Exclude<BacktestInitializationStatus, "UNKNOWN">;
  const pollingTimerActive = values.pollingTimerActive === true;
  const workerInitialized = values.workerInitialized === true;
  const inlineRecoveryCompleted = values.inlineRecoveryCompleted === true;
  const failureReason =
    typeof values.initializationFailureReason === "string" &&
    values.initializationFailureReason.length > 0
      ? values.initializationFailureReason
      : null;

  if (initializationStatus === "FAILED") {
    return {
      backtestExecutionMode,
      backtestOwnerRegistered: true,
      backtestInitializationStatus: "FAILED",
      backtestInitialized: false,
      backtestPollingRequired,
      backtestPollingActive: false,
      inlineExecutionAvailable,
      externalWorkerRequired,
      backtestExecutionReadiness: "FAILED",
      initializationFailureReason: failureReason ?? "initialization_error",
    };
  }

  if (externalWorkerRequired && !workerOnlyProcess && !pollingTimerActive) {
    return {
      backtestExecutionMode,
      backtestOwnerRegistered: true,
      backtestInitializationStatus: "UNKNOWN",
      backtestInitialized: false,
      backtestPollingRequired: true,
      backtestPollingActive: false,
      inlineExecutionAvailable: false,
      externalWorkerRequired: true,
      backtestExecutionReadiness: "UNKNOWN",
      initializationFailureReason: "external_worker_process_unobserved",
    };
  }

  if (backtestPollingRequired) {
    const initialized =
      initializationStatus === "COMPLETED" && workerInitialized && pollingTimerActive;
    return {
      backtestExecutionMode,
      backtestOwnerRegistered: true,
      backtestInitializationStatus: initializationStatus,
      backtestInitialized: initialized,
      backtestPollingRequired,
      backtestPollingActive: pollingTimerActive,
      inlineExecutionAvailable,
      externalWorkerRequired,
      backtestExecutionReadiness: initialized ? "READY" : "NOT_READY",
      initializationFailureReason: initialized ? null : failureReason,
    };
  }

  const initialized = initializationStatus === "COMPLETED" && inlineRecoveryCompleted;
  return {
    backtestExecutionMode,
    backtestOwnerRegistered: true,
    backtestInitializationStatus: initializationStatus,
    backtestInitialized: initialized,
    backtestPollingRequired: false,
    backtestPollingActive: pollingTimerActive,
    inlineExecutionAvailable,
    externalWorkerRequired: false,
    backtestExecutionReadiness: initialized && inlineExecutionAvailable ? "READY" : "NOT_READY",
    initializationFailureReason: initialized ? null : failureReason,
  };
}
