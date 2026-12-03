import type { RuntimeState } from "../runtimeState";
import type { SafePaperScanResult } from "./safePaperLoop";

export type PaperScanAuditOutcome = {
  type: "candidate_block" | "candidate_selected";
  message: string;
  details: Record<string, unknown>;
};

function paperScanBlockMessage(code: string): string {
  switch (code) {
    case "PAPER_STRATEGY_RESOLUTION_FAILED":
      return "저장된 전략 정의와 Paper 세션에 기록된 전략 정보가 일치하지 않아 이번 스캔의 신규 진입을 차단했습니다.";
    case "PAPER_SESSION_ACCOUNT_UNAVAILABLE":
      return "Paper 세션 자본을 검증할 수 없어 이번 스캔의 신규 진입을 차단했습니다.";
    case "CONDITION_BUILDER_PAPER_COST_EVIDENCE_INVALID":
      return "연결된 완료 백테스트의 비용 근거를 검증할 수 없어 이번 스캔의 신규 진입을 차단했습니다.";
    case "PAPER_COST_MODEL_UNRESOLVED":
      return "Paper 비용 가정을 확인할 수 없어 이번 스캔의 신규 진입을 차단했습니다.";
    default:
      return "Paper 안전 검증을 통과하지 못해 이번 스캔의 신규 진입을 차단했습니다.";
  }
}

export function projectPaperScanOutcome(input: {
  scan: SafePaperScanResult;
  sessionId: string | null;
  strategy: { name: string; paramsHash: string; sourceStatus: string };
  runtimeState: RuntimeState["state"];
  runtimePaperScanBlock?: RuntimeState["paperScanBlock"];
}): {
  audit: PaperScanAuditOutcome | null;
  runtimeState?: Pick<RuntimeState, "lastError" | "state" | "paperScanBlock">;
} {
  if (input.scan.blocked) {
    const code = input.scan.blockCode ?? "PAPER_SCAN_BLOCKED";
    const message = paperScanBlockMessage(code);
    const block = {
      sessionId: input.sessionId ?? "",
      code,
      message,
    };
    return {
      audit: input.runtimeState === "거래 차단" &&
        input.runtimePaperScanBlock?.sessionId === block.sessionId &&
        input.runtimePaperScanBlock.code === block.code
        ? null
        : {
            type: "candidate_block",
            message,
            details: {
              code,
              sessionId: input.sessionId,
              strategyId: input.scan.strategyId || null,
            },
          },
      runtimeState: { lastError: message, state: "거래 차단", paperScanBlock: block },
    };
  }

  return {
    audit: {
      type: "candidate_selected",
      message: `SAFE paper scan: ${input.scan.scanned} symbols, ${input.scan.entries} entries`,
      details: {
        scanned: input.scan.scanned,
        entries: input.scan.entries,
        strategy: input.strategy.name,
        paramsHash: input.strategy.paramsHash,
        sourceStatus: input.strategy.sourceStatus,
      },
    },
    ...(input.runtimeState === "거래 차단" && input.runtimePaperScanBlock
      ? {
          runtimeState: {
            lastError: undefined,
            state: "감시 중" as const,
            paperScanBlock: undefined,
          },
        }
      : {}),
  };
}
