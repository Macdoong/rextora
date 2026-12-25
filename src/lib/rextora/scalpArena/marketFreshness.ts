import { ARENA_STALE_MS } from "./constants";
import type { ConnectionState } from "./types";

export type ArenaFreshnessState =
  | "fresh"
  | "delayed"
  | "stale"
  | "disconnected"
  | "stopped"
  | "unconfigured"
  | "unknown";

export interface ArenaMarketFreshnessAssessment {
  state: ArenaFreshnessState;
  ageMs: number | null;
  ageLabelKo: string;
  statusLabelKo: string;
  isFresh: boolean;
  isExecutionReady: boolean;
  /** Mapped visual dot state compatible with existing Arena CSS classes. */
  connectionTone: ConnectionState;
}

/** Format an elapsed duration honestly without substituting browser time for market time. */
export function formatMarketAgeKo(ageMs: number | null): string {
  if (ageMs == null || !Number.isFinite(ageMs) || ageMs < 0) return "수신 시각 미확인";
  if (ageMs < 1_000) return "방금";
  const sec = Math.floor(ageMs / 1_000);
  if (sec < 60) return `${sec}초 전`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}분 전`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours}시간 전`;
  return `${Math.floor(hours / 24)}일 전`;
}

/**
 * Evaluate Arena market-data freshness from actual received timestamp.
 * A connected transport or previous "live" snapshot must NEVER count as fresh
 * once age exceeds ARENA_STALE_MS (4s).
 */
export function assessArenaMarketFreshness(input: {
  updatedAt: number | null | undefined;
  nowMs: number;
  connection?: ConnectionState | null;
  mode?: "virtual" | "live_paper";
  sessionActive?: boolean;
  configured?: boolean;
}): ArenaMarketFreshnessAssessment {
  const { updatedAt, nowMs, connection, mode, sessionActive = true, configured = true } = input;

  if (!configured) {
    return {
      state: "unconfigured",
      ageMs: null,
      ageLabelKo: "미설정",
      statusLabelKo: "시세 피드 미설정",
      isFresh: false,
      isExecutionReady: false,
      connectionTone: "error",
    };
  }

  if (mode === "virtual") {
    const valid = typeof updatedAt === "number" && Number.isFinite(updatedAt) && updatedAt > 0;
    const ageMs = valid ? Math.max(0, nowMs - updatedAt) : null;
    return {
      state: valid ? "fresh" : "unknown",
      ageMs,
      ageLabelKo: formatMarketAgeKo(ageMs),
      statusLabelKo: valid ? "가상 시세" : "가상 시세 대기",
      isFresh: valid,
      isExecutionReady: valid,
      connectionTone: "virtual",
    };
  }

  if (connection === "error") {
    return {
      state: "disconnected",
      ageMs: typeof updatedAt === "number" && Number.isFinite(updatedAt) && updatedAt > 0
        ? Math.max(0, nowMs - updatedAt)
        : null,
      ageLabelKo: formatMarketAgeKo(
        typeof updatedAt === "number" && Number.isFinite(updatedAt) && updatedAt > 0
          ? Math.max(0, nowMs - updatedAt)
          : null,
      ),
      statusLabelKo: "연결 끊김",
      isFresh: false,
      isExecutionReady: false,
      connectionTone: "error",
    };
  }

  if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt) || updatedAt <= 0) {
    return {
      state: sessionActive ? "unknown" : "stopped",
      ageMs: null,
      ageLabelKo: "수신 기록 없음",
      statusLabelKo: sessionActive ? "시세 대기" : "세션 중지 · 시세 미수신",
      isFresh: false,
      isExecutionReady: false,
      connectionTone: "stale",
    };
  }

  const ageMs = Math.max(0, nowMs - updatedAt);
  const ageLabelKo = formatMarketAgeKo(ageMs);
  const delayedThresholdMs = Math.max(2_000, Math.floor(ARENA_STALE_MS * 0.6));

  if (ageMs > ARENA_STALE_MS || connection === "stale") {
    return {
      state: sessionActive ? "stale" : "stopped",
      ageMs,
      ageLabelKo,
      statusLabelKo: sessionActive
        ? `시세 정체 (${ageLabelKo})`
        : `세션 중지 · 마지막 수신 ${ageLabelKo}`,
      isFresh: false,
      isExecutionReady: false,
      connectionTone: "stale",
    };
  }

  if (ageMs >= delayedThresholdMs) {
    return {
      state: "delayed",
      ageMs,
      ageLabelKo,
      statusLabelKo: `갱신 지연 (${ageLabelKo})`,
      isFresh: true,
      isExecutionReady: true,
      connectionTone: "live",
    };
  }

  return {
    state: "fresh",
    ageMs,
    ageLabelKo,
    statusLabelKo: sessionActive ? "실시간 수신" : `공개 시세 (${ageLabelKo})`,
    isFresh: true,
    isExecutionReady: true,
    connectionTone: "live",
  };
}
