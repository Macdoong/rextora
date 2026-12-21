import { useCallback, useRef, useState } from "react";
import type { SavedBacktestResult } from "@/src/lib/rextora/backtest/backtestTypes";

/** A late response must never replace the runs for a different open strategy. */
export function useRelatedBacktestRuns() {
  const [strategyId, setStrategyId] = useState<string | null>(null);
  const [runs, setRuns] = useState<SavedBacktestResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);
  const selected = useRef<string | null>(null);

  const load = useCallback(async (id: string, retry = false) => {
    const generation = ++request.current;
    if (selected.current === id && !retry) {
      selected.current = null;
      setStrategyId(null);
      setRuns([]);
      setBusy(false);
      setError(null);
      return;
    }
    selected.current = id;
    setStrategyId(id);
    setRuns([]);
    setError(null);
    setBusy(true);
    try {
      const response = await fetch(`/api/rextora/backtest/run?strategyId=${encodeURIComponent(id)}&allSymbols=1`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok || !body.ok || !Array.isArray(body.data)) throw new Error("Unavailable");
      if (request.current === generation) setRuns(body.data as SavedBacktestResult[]);
    } catch {
      if (request.current === generation) setError("관련 백테스트 실행을 불러오지 못했습니다.");
    } finally {
      if (request.current === generation) setBusy(false);
    }
  }, []);

  const removeRun = useCallback((id: string) => setRuns(prev => prev.filter(run => run.id !== id)), []);
  return { strategyId, runs, busy, error, load, removeRun };
}
