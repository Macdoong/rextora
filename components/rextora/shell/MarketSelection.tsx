"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { normalizeCanonicalSymbol } from "@/src/lib/rextora/market/instrumentMetadata";

// Presentation selection survives client route transitions; market feeds refetch independently.
const DEFAULT_SELECTION = { symbol: "BTC", interval: "15m" } as const;
const MARKET_INTERVALS = new Set(["1m", "5m", "15m", "1h"]);
const VALID_SYMBOL = /^[A-Z0-9]{2,24}$/;

function selectionStorageKey(ownerId: string) {
  return `rextora.market-selection.v1:${encodeURIComponent(ownerId)}`;
}

function sanitizeSelectionValue(raw: string): string {
  const clean = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  return VALID_SYMBOL.test(clean) ? clean : DEFAULT_SELECTION.symbol;
}

function readSelection(ownerId: string) {
  if (!ownerId || typeof window === "undefined") {
    return { ...DEFAULT_SELECTION, hasSaved: false };
  }
  try {
    const raw = window.sessionStorage.getItem(selectionStorageKey(ownerId));
    if (!raw) return { ...DEFAULT_SELECTION, hasSaved: false };
    const saved: unknown = JSON.parse(raw);
    if (!saved || typeof saved !== "object") {
      return { ...DEFAULT_SELECTION, hasSaved: false };
    }
    const value = saved as { symbol?: unknown; interval?: unknown };
    return {
      symbol:
        typeof value.symbol === "string"
          ? sanitizeSelectionValue(value.symbol)
          : DEFAULT_SELECTION.symbol,
      interval:
        typeof value.interval === "string" && MARKET_INTERVALS.has(value.interval)
          ? value.interval
          : DEFAULT_SELECTION.interval,
      hasSaved: typeof value.symbol === "string",
    };
  } catch {
    return { ...DEFAULT_SELECTION, hasSaved: false };
  }
}

function useSelection(ownerId = "") {
  const [symbol, setSymbolState] = useState<string>(DEFAULT_SELECTION.symbol);
  const [interval, setIntervalNameState] = useState<string>(DEFAULT_SELECTION.interval);
  const [restored, setRestored] = useState(false);
  const [hasSessionSelection, setHasSessionSelection] = useState(false);

  const select = (next: string) => {
    setHasSessionSelection(true);
    setSymbolState(sanitizeSelectionValue(next));
  };

  const setIntervalName = (next: string) => {
    if (MARKET_INTERVALS.has(next)) setIntervalNameState(next);
  };

  useEffect(() => {
    let active = true;
    const saved = readSelection(ownerId);
    queueMicrotask(() => {
      if (!active) return;
      setSymbolState(saved.symbol);
      setIntervalNameState(saved.interval);
      setHasSessionSelection(saved.hasSaved);
      setRestored(true);
    });
    return () => {
      active = false;
    };
  }, [ownerId]);

  useEffect(() => {
    if (!ownerId || !restored) return;
    try {
      window.sessionStorage.setItem(
        selectionStorageKey(ownerId),
        JSON.stringify({ symbol, interval }),
      );
    } catch {
      // Session storage can be disabled; in-memory navigation still works.
    }
  }, [interval, ownerId, restored, symbol]);

  const canonicalSymbol = normalizeCanonicalSymbol(symbol);
  return {
    symbol,
    canonicalSymbol,
    select,
    interval,
    setIntervalName,
    restored,
    hasSessionSelection,
  };
}

const Selection = createContext<ReturnType<typeof useSelection> | null>(null);

export function MarketSelectionProvider({
  children,
  ownerId,
}: {
  children: ReactNode;
  ownerId: string;
}) {
  const value = useSelection(ownerId);
  return <Selection.Provider value={value}>{children}</Selection.Provider>;
}

export function useMarketSelection() {
  const local = useSelection();
  return useContext(Selection) ?? local;
}
