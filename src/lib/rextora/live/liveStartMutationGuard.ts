type LiveStartMutationGlobal = typeof globalThis & {
  __rextoraLiveStartMutationReservation?: string;
};

const liveStartGlobal = globalThis as LiveStartMutationGlobal;

/**
 * Reserve the active Live target while asynchronous startup checks are pending.
 * The reservation is process-local, matching runtimeState's process-local
 * authority. Call the returned release function on every exit path.
 */
export function reserveLiveStartMutation(): (() => void) | null {
  if (liveStartGlobal.__rextoraLiveStartMutationReservation) return null;

  const token = `${process.pid}:${Date.now()}:${Math.random().toString(36).slice(2)}`;
  liveStartGlobal.__rextoraLiveStartMutationReservation = token;
  let released = false;

  return () => {
    if (released) return;
    released = true;
    if (liveStartGlobal.__rextoraLiveStartMutationReservation === token) {
      delete liveStartGlobal.__rextoraLiveStartMutationReservation;
    }
  };
}

export function isLiveStartMutationReserved(): boolean {
  return Boolean(liveStartGlobal.__rextoraLiveStartMutationReservation);
}
