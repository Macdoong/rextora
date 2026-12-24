/** Process-local read-only observers. Missing state is UNKNOWN, never idle. */
export const RUNTIME_OBSERVATION_OWNERS = [
  "runtime-state",
  "bot-runtime",
  "scheduler",
  "live-manager",
  "strategy-search",
  "backtest-runner",
  "arena-supervisor",
] as const;

export type RuntimeObservationOwner = (typeof RUNTIME_OBSERVATION_OWNERS)[number];
export type RuntimeObservationScalar = string | number | boolean | null;
export type RuntimeObservationValues = Readonly<Record<string, RuntimeObservationScalar>>;
export type RuntimeObservationReader = () => RuntimeObservationValues;

type Registration = { owner: RuntimeObservationOwner; read: RuntimeObservationReader };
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
): void {
  readerRegistry().set(Symbol(owner), { owner, read });
}

export interface RuntimeObservationRecord {
  owner: RuntimeObservationOwner;
  status: "observed" | "unavailable" | "inconsistent";
  values: RuntimeObservationValues | null;
}

export function readRuntimeObservations(): {
  records: RuntimeObservationRecord[];
  missingOwners: RuntimeObservationOwner[];
  duplicateOwners: RuntimeObservationOwner[];
  inconsistentOwners: RuntimeObservationOwner[];
  registrationCount: number;
} {
  const grouped = new Map<RuntimeObservationOwner, RuntimeObservationRecord[]>();
  for (const registration of peekReaderRegistry()?.values() ?? []) {
    let record: RuntimeObservationRecord;
    try {
      const allowed = new Set(SAFE_KEYS[registration.owner]);
      const normalize = (candidate: RuntimeObservationValues): Record<string, RuntimeObservationScalar> => {
        const values: Record<string, RuntimeObservationScalar> = {};
        for (const key of SAFE_KEYS[registration.owner]) {
          const value = candidate[key];
          if (allowed.has(key) && (value === null || typeof value === "boolean" || typeof value === "string" || (typeof value === "number" && Number.isFinite(value)))) {
            values[key] = value as RuntimeObservationScalar;
          }
        }
        return values;
      };
      const first = normalize(registration.read());
      const second = normalize(registration.read());
      if (JSON.stringify(first) !== JSON.stringify(second)) {
        record = { owner: registration.owner, status: "inconsistent", values: null };
      } else {
        record = { owner: registration.owner, status: "observed", values: second };
      }
    } catch {
      record = { owner: registration.owner, status: "unavailable", values: null };
    }
    grouped.set(registration.owner, [...(grouped.get(registration.owner) ?? []), record]);
  }

  const records = RUNTIME_OBSERVATION_OWNERS.flatMap((owner) => grouped.get(owner) ?? []);
  const present = new Set(records.map((record) => record.owner));
  return {
    records,
    missingOwners: RUNTIME_OBSERVATION_OWNERS.filter((owner) => !present.has(owner)),
    duplicateOwners: RUNTIME_OBSERVATION_OWNERS.filter((owner) => (grouped.get(owner)?.length ?? 0) > 1),
    inconsistentOwners: records.filter((record) => record.status === "inconsistent").map((record) => record.owner),
    registrationCount: records.length,
  };
}
