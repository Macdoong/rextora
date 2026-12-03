import { syncArenaSession } from "./sync";
import { listRunningArenaSessions, readArenaSession, withArenaUserLock, writeArenaSession } from "./store";

let timer: ReturnType<typeof setInterval> | null = null;

export async function runArenaMaintenanceOnce(now = Date.now()): Promise<{ scanned: number; closed: number }> {
  const sessions = listRunningArenaSessions();
  let closed = 0;
  for (const listed of sessions) {
    await withArenaUserLock(listed.ownerUserId, async () => {
      const current = readArenaSession(listed.ownerUserId, listed.mode);
      if (!current || current.status !== "running") return;
      const before = current.closed.length;
      await syncArenaSession(current, now);
      closed += Math.max(0, current.closed.length - before);
      current.revision += 1;
      writeArenaSession(current);
    });
  }
  return { scanned: sessions.length, closed };
}

export function startArenaSupervisor(): void {
  if (timer || process.env.VITEST || process.env.REXTORA_ARENA_SUPERVISOR === "0") return;
  timer = setInterval(() => {
    void runArenaMaintenanceOnce().catch(() => undefined);
  }, 1000);
  timer.unref?.();
}
