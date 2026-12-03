export class BacktestCancellationError extends Error {
  readonly code = "BACKTEST_CANCELLED";

  constructor() {
    super("Backtest cancellation was requested before result finalization");
    this.name = "BacktestCancellationError";
  }
}

export function isBacktestCancellationError(error: unknown): boolean {
  return error instanceof BacktestCancellationError ||
    Boolean(error && typeof error === "object" && "code" in error &&
      (error as { code?: unknown }).code === "BACKTEST_CANCELLED");
}
