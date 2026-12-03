export type DecisionSkipReason = "no-book" | "duplicate" | "writer";

export interface DecisionCoverage {
  schedule: "book-ticker-cadence";
  cadenceMs: number;
  missedTimerCallbacks: 0;
  bookEvents: number;
  notYetDue: number;
  scheduledAttempts: number;
  completed: number;
  skippedNoBook: number;
  skippedDuplicate: number;
  skippedWriter: number;
  staleRecordedAsDecisions: number;
  bySymbol: Record<string, { completed: number; skippedNoBook: number; firstBookAt: number | null; lastBookAt: number | null }>;
  invariantHolds: boolean;
  noteKo: string;
}

/** Counts decisions. The caller still owns the cadence so a failed write can be retried. */
export function createDecisionCoverage(cadenceMs: number): {
  noteBook(symbol: string, receivedAt: number): void;
  noteNotDue(): void;
  noteCompleted(symbol: string): void;
  noteSkip(symbol: string, reason: DecisionSkipReason): void;
  noteStaleRecorded(): void;
  coverage(): DecisionCoverage;
} {
  const bySymbol: DecisionCoverage["bySymbol"] = {};
  let bookEvents = 0;
  let notYetDue = 0;
  let completed = 0;
  let skippedNoBook = 0;
  let skippedDuplicate = 0;
  let skippedWriter = 0;
  let staleRecordedAsDecisions = 0;

  const row = (symbol: string) => {
    bySymbol[symbol] ??= { completed: 0, skippedNoBook: 0, firstBookAt: null, lastBookAt: null };
    return bySymbol[symbol]!;
  };

  return {
    noteBook(symbol, receivedAt) {
      bookEvents += 1;
      const symbolRow = row(symbol);
      if (symbolRow.firstBookAt == null) symbolRow.firstBookAt = receivedAt;
      symbolRow.lastBookAt = receivedAt;
    },
    noteNotDue() {
      notYetDue += 1;
    },
    noteCompleted(symbol) {
      completed += 1;
      row(symbol).completed += 1;
    },
    noteSkip(symbol, reason) {
      if (reason === "no-book") {
        skippedNoBook += 1;
        row(symbol).skippedNoBook += 1;
      } else if (reason === "duplicate") skippedDuplicate += 1;
      else skippedWriter += 1;
    },
    noteStaleRecorded() {
      staleRecordedAsDecisions += 1;
    },
    coverage() {
      const scheduledAttempts = completed + skippedNoBook + skippedDuplicate + skippedWriter;
      return {
        schedule: "book-ticker-cadence",
        cadenceMs,
        missedTimerCallbacks: 0,
        bookEvents,
        notYetDue,
        scheduledAttempts,
        completed,
        skippedNoBook,
        skippedDuplicate,
        skippedWriter,
        staleRecordedAsDecisions,
        bySymbol,
        invariantHolds: scheduledAttempts + notYetDue === bookEvents,
        noteKo: "결정은 1초 타이머가 아니라 호가 이벤트가 간격을 넘은 순간에 기록합니다. 호가가 늦으면 횟수가 초 수보다 적습니다. 오래된 호가는 빼지 않고 거절 이유가 있는 결정으로 남깁니다.",
      };
    },
  };
}

export function collectionStopReason(input: {
  elapsedMs: number;
  durationMs: number;
  storedBytes: number;
  maxStoredBytes: number;
  freeBytes: number | null;
  minFreeBytes: number;
  aborted: boolean;
}): string | null {
  if (input.aborted) return "운영자가 멈췄습니다.";
  if (input.freeBytes != null && input.freeBytes < input.minFreeBytes) return "남은 디스크가 설정한 하한보다 작습니다.";
  if (input.storedBytes >= input.maxStoredBytes) return "저장 용량 한도에 도달했습니다.";
  if (input.elapsedMs >= input.durationMs) return "입력한 시간 한도에 도달했습니다.";
  return null;
}
