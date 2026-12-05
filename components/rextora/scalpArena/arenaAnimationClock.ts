type ArenaAnimation = {
  startedAt: number;
  durationMs: number;
  onProgress: (progress: number) => void;
};

const animations = new Map<number, ArenaAnimation>();
let nextAnimationId = 0;
let frameId: number | null = null;
let visibilityListenerBound = false;

function finishAll(): void {
  if (frameId != null) cancelAnimationFrame(frameId);
  frameId = null;
  for (const animation of animations.values()) {
    try { animation.onProgress(1); } catch { /* One visual effect cannot block the rest. */ }
  }
  animations.clear();
  unbindVisibilityListener();
}

function unbindVisibilityListener(): void {
  if (!visibilityListenerBound || typeof document === "undefined") return;
  document.removeEventListener("visibilitychange", onVisibilityChange);
  visibilityListenerBound = false;
}

function onVisibilityChange(): void {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") finishAll();
}

function tick(now: number): void {
  frameId = null;
  for (const [id, animation] of animations) {
    const progress = Math.min(1, Math.max(0, (now - animation.startedAt) / animation.durationMs));
    try { animation.onProgress(progress); } catch { animations.delete(id); }
    if (progress >= 1) animations.delete(id);
  }
  if (animations.size > 0) scheduleFrame();
  else unbindVisibilityListener();
}

function scheduleFrame(): void {
  if (frameId != null || animations.size === 0 || typeof requestAnimationFrame !== "function") return;
  frameId = requestAnimationFrame(tick);
}

/**
 * Runs bounded visual transitions on one shared RAF clock. The clock sleeps
 * when idle and settles all visual values when the tab is hidden.
 */
export function animateArenaProgress(durationMs: number, onProgress: (progress: number) => void): () => void {
  if (!Number.isFinite(durationMs) || durationMs <= 0 || typeof requestAnimationFrame !== "function"
    || (typeof document !== "undefined" && document.visibilityState === "hidden")) {
    onProgress(1);
    return () => undefined;
  }

  const id = ++nextAnimationId;
  animations.set(id, { startedAt: performance.now(), durationMs, onProgress });
  if (typeof document !== "undefined" && !visibilityListenerBound) {
    document.addEventListener("visibilitychange", onVisibilityChange);
    visibilityListenerBound = true;
  }
  onProgress(0);
  scheduleFrame();

  return () => {
    animations.delete(id);
    if (animations.size === 0) {
      if (frameId != null) cancelAnimationFrame(frameId);
      frameId = null;
      unbindVisibilityListener();
    }
  };
}
