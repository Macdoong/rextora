"use client";

import { useEffect, useState } from "react";
import { useCompletedMotion } from "./useCompletedMotion";

/** Staggered one-shot per mounted result surface; instant for reduced motion. */
export function usePresentationEnter(
  delayMs: number,
  dataStable: boolean,
): boolean {
  const motion = useCompletedMotion();
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    if (!dataStable || !motion || entered) return;
    const t = window.setTimeout(() => setEntered(true), delayMs);
    return () => window.clearTimeout(t);
  }, [delayMs, motion, dataStable, entered]);

  return dataStable && (entered || !motion);
}
