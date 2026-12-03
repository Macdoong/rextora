export type EffectLevel = "off" | "minimal" | "normal" | "rich";

export type ArenaCue =
  | "tap"
  | "pending"
  | "opportunity"
  | "long"
  | "short"
  | "close"
  | "takeProfit"
  | "stop"
  | "breakeven"
  | "breakevenExit"
  | "trail"
  | "trailExit"
  | "risk"
  | "end"
  | "error";

export interface ArenaEffectSettings {
  level: EffectLevel;
  sound: boolean;
  haptic: boolean;
  motion: boolean;
  numbers: boolean;
  opportunity: boolean;
  result: boolean;
  screen: boolean;
  chart: boolean;
  particles: boolean;
  volume: number;
}

export const EFFECT_STORAGE_KEY = "rextora.scalpArena.effects.v1";

export const DEFAULT_EFFECTS: ArenaEffectSettings = {
  level: "normal",
  sound: true,
  haptic: true,
  motion: true,
  numbers: true,
  opportunity: true,
  result: true,
  screen: true,
  chart: true,
  particles: true,
  volume: 0.4,
};

const LEVELS: Record<EffectLevel, Omit<ArenaEffectSettings, "level" | "volume">> = {
  off: { sound: false, haptic: false, motion: false, numbers: false, opportunity: false, result: false, screen: false, chart: false, particles: false },
  minimal: { sound: false, haptic: true, motion: false, numbers: false, opportunity: true, result: false, screen: true, chart: false, particles: false },
  normal: { sound: true, haptic: true, motion: true, numbers: true, opportunity: true, result: true, screen: true, chart: true, particles: false },
  rich: { sound: true, haptic: true, motion: true, numbers: true, opportunity: true, result: true, screen: true, chart: true, particles: true },
};

export function effectsForLevel(level: EffectLevel, volume = DEFAULT_EFFECTS.volume): ArenaEffectSettings {
  return { level, volume, ...LEVELS[level] };
}

function mergeEffects(parsed: Partial<ArenaEffectSettings>): ArenaEffectSettings {
  return {
    ...DEFAULT_EFFECTS,
    ...parsed,
    volume: Math.min(1, Math.max(0, parsed.volume ?? DEFAULT_EFFECTS.volume)),
  };
}

export function readEffectSettings(): ArenaEffectSettings {
  if (typeof window === "undefined") return DEFAULT_EFFECTS;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(EFFECT_STORAGE_KEY) ?? "") as Partial<ArenaEffectSettings>;
    const level = parsed?.level;
    if (!level || !(level in LEVELS)) return DEFAULT_EFFECTS;
    return mergeEffects(parsed);
  } catch {
    return DEFAULT_EFFECTS;
  }
}

const EFFECT_EVENT = "rextora-scalp-effects";

export function writeEffectSettings(settings: ArenaEffectSettings): void {
  window.localStorage.setItem(EFFECT_STORAGE_KEY, JSON.stringify(settings));
  window.dispatchEvent(new Event(EFFECT_EVENT));
}

export function subscribeEffectSettings(onChange: () => void): () => void {
  window.addEventListener(EFFECT_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EFFECT_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

export function readEffectSettingsSnapshot(): string {
  return window.localStorage.getItem(EFFECT_STORAGE_KEY) ?? "";
}

export function parseEffectSettings(raw: string): ArenaEffectSettings {
  if (!raw) return DEFAULT_EFFECTS;
  try {
    const parsed = JSON.parse(raw) as Partial<ArenaEffectSettings>;
    const level = parsed?.level;
    if (!level || !(level in LEVELS)) return DEFAULT_EFFECTS;
    return mergeEffects(parsed);
  } catch {
    return DEFAULT_EFFECTS;
  }
}

export function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

let audio: AudioContext | null = null;
const lastHapticByEvent = new Map<string, number>();
let unlocked = false;
const recentCues = new Map<string, number>();

const CUES: Record<ArenaCue, [number, number]> = {
  tap: [520, 36],
  pending: [440, 45],
  opportunity: [740, 70],
  long: [560, 90],
  short: [320, 90],
  close: [470, 80],
  takeProfit: [880, 100],
  stop: [210, 140],
  breakeven: [620, 72],
  breakevenExit: [620, 72],
  trail: [700, 68],
  trailExit: [700, 68],
  risk: [160, 160],
  end: [640, 110],
  error: [140, 180],
};

export function cueAllowed(settings: ArenaEffectSettings, cue: ArenaCue, now = Date.now()): boolean {
  if (!settings.sound || settings.level === "off") return false;
  const previous = recentCues.get(cue) ?? 0;
  if (now - previous < 280) return false;
  recentCues.set(cue, now);
  return true;
}

export function unlockArenaEffects(): void {
  unlocked = true;
  if (!audio && typeof window !== "undefined" && "AudioContext" in window) {
    audio = new AudioContext();
  }
  void audio?.resume();
}

export function hapticSupported(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.vibrate === "function";
}

export const HAPTIC = {
  tap: 12,
  pending: [8, 24, 8],
  opportunity: [16, 40, 16],
  long: [20, 30, 20],
  short: [28, 20, 28],
  close: 24,
  takeProfit: [14, 30, 14],
  stop: [40, 30, 40],
  breakeven: [18, 22, 18],
  trail: [22, 26, 22],
  risk: [50, 40, 50],
  end: [18, 40, 18],
  error: [60],
} as const;

export type HapticEvent = keyof typeof HAPTIC;

export function pulseHaptic(settings: ArenaEffectSettings, pattern: number | number[], event?: HapticEvent): void {
  if (!unlocked || !settings.haptic || settings.level === "off" || !hapticSupported()) return;
  const now = Date.now();
  const key = event ?? "generic";
  const minGap = key === "tap" ? 120 : key === "opportunity" ? 900 : 480;
  const last = lastHapticByEvent.get(key) ?? 0;
  if (now - last < minGap) return;
  lastHapticByEvent.set(key, now);
  try {
    navigator.vibrate(pattern);
    void event;
  } catch {
    // Vibration can fail without a user gesture. The game continues.
  }
}

export function playCue(settings: ArenaEffectSettings, cue: ArenaCue): void {
  const [frequency, durationMs] = CUES[cue];
  if (!cueAllowed(settings, cue)) return;
  playTone(settings, frequency, durationMs);
}

export function playTone(settings: ArenaEffectSettings, frequency: number, durationMs: number): void {
  if (!unlocked || !settings.sound || settings.level === "off" || !audio) return;
  const context = audio;
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  const volume = Math.min(1, Math.max(0, settings.volume));
  oscillator.frequency.value = frequency;
  oscillator.type = "sine";
  gain.gain.setValueAtTime(volume * 0.08, context.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + durationMs / 1000);
  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.start();
  oscillator.stop(context.currentTime + durationMs / 1000);
}

/** 설정 패널에서 포지션 없이 효과만 미리 확인합니다. */
export function previewArenaEffects(settings: ArenaEffectSettings): void {
  if (settings.level === "off") return;
  unlockArenaEffects();
  if (settings.sound) playCue(settings, "opportunity");
  if (settings.haptic) pulseHaptic(settings, [...HAPTIC.opportunity], "opportunity");
  window.dispatchEvent(new CustomEvent("rextora-arena-preview"));
}
