import type { ArenaView } from "@/src/lib/rextora/scalpArena/sessionEngine";
import type { Time } from "lightweight-charts";

export const ARENA_DISPLAY_TIME_ZONE = "Asia/Seoul";

function validDate(value: number | null | undefined): Date | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

export type ArenaPnlTone = "up" | "down" | "flat" | "wait";

export function arenaPnlTone(value: number | null | undefined): ArenaPnlTone {
  if (value == null || !Number.isFinite(value)) return "wait";
  if (value === 0) return "flat";
  return value > 0 ? "up" : "down";
}

export function arenaClockTime(value: number | null | undefined): string {
  const date = validDate(value);
  if (!date) return "시각 확인 불가";
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: ARENA_DISPLAY_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

export function arenaDateTime(value: number | null | undefined): string {
  const date = validDate(value);
  if (!date) return "시각 확인 불가";
  const formatted = new Intl.DateTimeFormat("ko-KR", {
    timeZone: ARENA_DISPLAY_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(date);
  return `${formatted} KST`;
}

function chartTimeMs(time: Time): number | null {
  if (typeof time === "number") return time * 1000;
  if (typeof time === "string") {
    const parsed = Date.parse(time.length === 10 ? `${time}T00:00:00Z` : time);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const date = new Date(Date.UTC(time.year, time.month - 1, time.day));
  return Number.isFinite(date.getTime()) ? date.getTime() : null;
}

export function arenaChartTickTime(time: Time, seconds = false): string | null {
  const milliseconds = chartTimeMs(time);
  if (milliseconds == null) return null;
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: ARENA_DISPLAY_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" as const } : {}),
    hourCycle: "h23",
  }).format(milliseconds);
}

export function arenaChartDateTime(time: Time): string {
  const milliseconds = chartTimeMs(time);
  return milliseconds == null ? "시각 확인 불가" : arenaDateTime(milliseconds);
}

export function arenaIsoTime(value: number | null | undefined): string | undefined {
  if (value == null || !Number.isFinite(value) || value <= 0) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

export interface ArenaProtectionLevel {
  key: "stop" | "entry" | "mark" | "target";
  label: string;
  value: number;
  leftPct: number;
  tone: "short" | "neutral" | "long";
}

export function arenaProtectionLevels(position: ArenaView["openPositions"][number]): ArenaProtectionLevel[] {
  const candidates: Array<Omit<ArenaProtectionLevel, "leftPct" | "value"> & { value: number | null | undefined }> = [
    { key: "stop", label: "손절", value: position.slPrice, tone: "short" },
    { key: "entry", label: "진입", value: position.entryPrice, tone: "neutral" },
    { key: "mark", label: "현재", value: position.mark, tone: position.side === "long" ? "long" : "short" },
    { key: "target", label: "익절", value: position.tpPrice, tone: "long" },
  ];
  const available = candidates.filter((item): item is Omit<ArenaProtectionLevel, "leftPct"> => (
    typeof item.value === "number" && Number.isFinite(item.value)
  ));
  if (available.length < 2) return [];
  const min = Math.min(...available.map((item) => item.value));
  const max = Math.max(...available.map((item) => item.value));
  const span = max - min;
  if (!(span > 0)) return [];
  return available.map((item) => ({
    ...item,
    leftPct: ((item.value - min) / span) * 100,
  }));
}
