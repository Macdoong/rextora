"use client";

import { useEffect, useRef, useState } from "react";
import { animateArenaProgress } from "@/components/rextora/scalpArena/arenaAnimationClock";
import { arenaTweenNumber } from "./arenaV2Presentation";

export function ArenaAnimatedNumber({
  value,
  format,
  durationMs = 220,
}: {
  value: number | null | undefined;
  format: (value: number) => string;
  durationMs?: number;
}) {
  const validValue = value != null && Number.isFinite(value) ? value : null;
  const [display, setDisplay] = useState<number | null>(validValue);
  const current = useRef<number | null>(validValue);

  useEffect(() => {
    const target = validValue;
    const from = current.current;
    if (target == null) {
      current.current = null;
      setDisplay(null);
      return;
    }
    const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (from == null || from === target || reduced || durationMs <= 0) {
      current.current = target;
      setDisplay(target);
      return;
    }
    return animateArenaProgress(durationMs, (progress) => {
      const next = arenaTweenNumber(from, target, progress);
      current.current = progress >= 1 ? target : next;
      setDisplay(next);
    });
  }, [validValue, durationMs]);

  const exact = validValue == null ? "—" : format(validValue);
  const shown = display == null ? "—" : format(display);
  return <span className="arena-animated-number" aria-label={exact} title={exact} data-authoritative-value={validValue ?? ""} data-visual-value={display ?? ""}>{shown}</span>;
}
