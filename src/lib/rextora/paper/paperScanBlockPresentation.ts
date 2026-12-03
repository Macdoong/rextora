export interface ActivePaperScanBlockView {
  code: string;
  message: string;
}

/** Show a runtime block only for the running session that owns the block. */
export function projectActivePaperScanBlock(
  runtime: unknown,
  activeSessionId: string | null | undefined,
): ActivePaperScanBlockView | null {
  if (!activeSessionId || !runtime || typeof runtime !== "object") return null;
  const runtimeRecord = runtime as Record<string, unknown>;
  const block = runtimeRecord.paperScanBlock;
  if (
    runtimeRecord.running !== true ||
    runtimeRecord.state !== "거래 차단" ||
    !block ||
    typeof block !== "object"
  ) return null;

  const blockRecord = block as Record<string, unknown>;
  if (
    blockRecord.sessionId !== activeSessionId ||
    typeof blockRecord.code !== "string" ||
    typeof blockRecord.message !== "string" ||
    !blockRecord.message.trim()
  ) return null;

  return {
    code: blockRecord.code,
    message: blockRecord.message,
  };
}
