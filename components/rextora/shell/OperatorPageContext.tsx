"use client";

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { PaperOperatorPageContext } from "@/src/lib/rextora/paper/paperOperatorPresentation";
import type { BacktestOperatorPageContext } from "@/src/lib/rextora/backtest/backtestOperatorPresentation";
import type { LiveGateOperatorPageContext } from "@/src/lib/rextora/live/liveGateOperatorPresentation";
import type { AgentLifecycleContext } from "@/src/lib/rextora/agent/types";

export type OperatorPageContextValue =
  | PaperOperatorPageContext
  | BacktestOperatorPageContext
  | LiveGateOperatorPageContext
  | null;

/** Merge the active operator read-model into the context sent with AI Desk messages. */
export function operatorPageContextLifecycleContext(
  value: OperatorPageContextValue,
): Partial<AgentLifecycleContext> {
  if (!value) return {};
  const context: Partial<AgentLifecycleContext> = {
    route:
      value.source === "backtest"
        ? "/backtest"
        : value.source === "paper"
          ? "/paper-trading"
          : "/live-trading",
    symbol: value.symbol,
    timeframe: value.timeframe,
  };
  if (value.source === "backtest") {
    context.strategyId = value.strategyId;
    context.runId = value.runId;
  } else if (value.source === "paper") {
    context.strategyId = value.strategyId;
    context.paperSessionId = value.paperSessionId;
    context.jobId = value.researchJobId;
  } else if (value.source === "live_gate") {
    context.strategyId = value.strategyId;
    context.runId = value.runId;
    context.paperSessionId = value.paperSessionId;
  }
  return context;
}

type OperatorPageContextState = {
  value: OperatorPageContextValue;
  setValue: (next: OperatorPageContextValue) => void;
};

const OperatorPageContext = createContext<OperatorPageContextState>({
  value: null,
  setValue: () => undefined,
});

export function OperatorPageContextProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [value, setValue] = useState<OperatorPageContextValue>(null);
  const state = useMemo(() => ({ value, setValue }), [value]);
  return (
    <OperatorPageContext.Provider value={state}>
      {children}
    </OperatorPageContext.Provider>
  );
}

export function useOperatorPageContext(): OperatorPageContextValue {
  return useContext(OperatorPageContext).value;
}

export function useSetOperatorPageContext(
  next: OperatorPageContextValue,
): void {
  const { setValue } = useContext(OperatorPageContext);
  const serialized = JSON.stringify(next);
  useEffect(() => {
    setValue(next);
    return () => setValue(null);
    // serialized is the stable dependency for the page-supplied snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serialized, setValue]);
}
