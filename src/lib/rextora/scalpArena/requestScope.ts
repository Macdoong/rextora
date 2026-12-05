/**
 * Isolation keys are deliberately short and filesystem-safe because they are
 * used only to select disposable per-request Arena stores.
 */
export function arenaIsolationId(value: unknown): string {
  return typeof value === "string" ? value.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) : "";
}

export function arenaRequestOwner(userId: string, isolation: unknown): string {
  const isolated = arenaIsolationId(isolation);
  return isolated ? `${userId}__${isolated}` : userId;
}

export function canStartArenaSyntheticSession(fixturesEnabled: boolean, isolation: unknown): boolean {
  return fixturesEnabled && arenaIsolationId(isolation).length > 0;
}
