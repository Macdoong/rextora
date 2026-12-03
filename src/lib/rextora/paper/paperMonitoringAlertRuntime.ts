import type { PaperSessionStoreOptions } from "./paperSessionStore";
import { getPaperSession } from "./paperSessionStore";
import { projectPaperStatus } from "../agent/v2/lifecycle/engineStatusReadModel";
import { recordPaperMonitoringTransition } from "./paperMonitoringAlertStore";

/** Evaluate the active owner's persisted Paper/Backtest state after a Paper scan. */
export function synchronizePaperMonitoringAlert(
  sessionId: string,
  options?: PaperSessionStoreOptions,
): "triggered" | "resolved" | "unchanged" {
  const session = getPaperSession(sessionId, options);
  if (!session || session.status !== "active" || !session.ownerUserId) return "unchanged";
  const snapshot = projectPaperStatus(session, { userId: session.ownerUserId });
  return recordPaperMonitoringTransition({
    session,
    snapshot,
    options,
  });
}
