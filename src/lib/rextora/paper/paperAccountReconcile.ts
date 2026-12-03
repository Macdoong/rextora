/**
 * Rebuild in-memory Paper balances from the active persisted Paper session.
 * This is process-local recovery only: it never writes session or risk data.
 */

import { getAccountState, replacePaperAccountBalances } from "../accountStateStore";
import { getStrategyById } from "../strategy/strategyStore";
import {
  getExecutablePaperSession,
  paperSessionCapitalUsdt,
} from "./paperSessionStore";

export type PaperAccountReconcileResult = {
  applied: boolean;
  reason:
    | "live_mode"
    | "no_executable_session"
    | "session_unavailable"
    | "strategy_unresolved"
    | "session_equity_invalid"
    | "session_equity";
  balanceUsdt: number | null;
  availableBalanceUsdt: number | null;
};

/** Restore runtime-only Paper account balances without resetting persisted risk. */
export function reconcilePaperAccountState(): PaperAccountReconcileResult {
  if (getAccountState().mode === "LIVE") {
    return {
      applied: false,
      reason: "live_mode",
      balanceUsdt: null,
      availableBalanceUsdt: null,
    };
  }

  let session;
  try {
    session = getExecutablePaperSession();
  } catch {
    return {
      applied: false,
      reason: "session_unavailable",
      balanceUsdt: null,
      availableBalanceUsdt: null,
    };
  }
  if (!session || session.mode !== "paper") {
    return {
      applied: false,
      reason: "no_executable_session",
      balanceUsdt: null,
      availableBalanceUsdt: null,
    };
  }

  try {
    const strategy = getStrategyById(session.strategyId);
    if (!strategy || strategy.id !== session.strategyId) {
      return {
        applied: false,
        reason: "strategy_unresolved",
        balanceUsdt: null,
        availableBalanceUsdt: null,
      };
    }
  } catch {
    return {
      applied: false,
      reason: "strategy_unresolved",
      balanceUsdt: null,
      availableBalanceUsdt: null,
    };
  }

  const balanceUsdt = paperSessionCapitalUsdt(session);
  if (!Number.isFinite(balanceUsdt) || balanceUsdt < 0) {
    return {
      applied: false,
      reason: "session_equity_invalid",
      balanceUsdt: null,
      availableBalanceUsdt: null,
    };
  }
  replacePaperAccountBalances({
    balanceUsdt,
    availableBalanceUsdt: balanceUsdt,
  });
  return {
    applied: true,
    reason: "session_equity",
    balanceUsdt,
    availableBalanceUsdt: balanceUsdt,
  };
}
