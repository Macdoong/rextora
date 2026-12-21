"use client";

import { useEffect, useRef, useState } from "react";

/** Presentation only. Snap across missing/incompatible data and on reduced motion. */
export function useResultsMotion(values: number[] | null, scope: string, duration = 300) {
  const [display, setDisplay] = useState(values);
  const current = useRef(values);
  const previousScope = useRef(scope);
  const signature = JSON.stringify(values);
  useEffect(() => {
    const from = current.current;
    const sameScope = previousScope.current === scope;
    previousScope.current = scope;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (!values || !from || !sameScope || reduced || from.length !== values.length ||
        !values.every(Number.isFinite) || !from.every(Number.isFinite)) {
      current.current = values;
      setDisplay(values);
      return;
    }
    if (from.every((value, index) => value === values[index])) return;
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const ease = 1 - (1-t)**3;
      const next = t === 1 ? values : values.map((v,i) => from[i]! + (v-from[i]!) * ease);
      current.current = next;
      setDisplay(next);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
    // The serialized values avoid restarting on unrelated renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, scope, duration]);
  return display;
}
