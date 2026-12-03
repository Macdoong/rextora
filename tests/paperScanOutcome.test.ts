import { describe, expect, it } from "vitest";
import { projectPaperScanOutcome } from "../src/lib/rextora/execution/paperScanOutcome";
import type { SafePaperScanResult } from "../src/lib/rextora/execution/safePaperLoop";

const strategy = {
  name: "candidate strategy",
  paramsHash: "params-hash",
  sourceStatus: "user_created",
};

describe("Paper scan operator outcome", () => {
  it("projects an identity failure as a block, not a selected zero-result scan", () => {
    const scan: SafePaperScanResult = {
      scanned: 0,
      entries: 0,
      signals: [],
      strategyId: "",
      paramsHash: "",
      strategyHash: "",
      blocked: true,
      blockCode: "PAPER_STRATEGY_RESOLUTION_FAILED",
      blockReason: "paper session strategy identity does not match its saved definition",
    };

    const result = projectPaperScanOutcome({
      scan,
      sessionId: "paper-session-fixture",
      strategy,
      runtimeState: "감시 중",
    });

    const message = "저장된 전략 정의와 Paper 세션에 기록된 전략 정보가 일치하지 않아 이번 스캔의 신규 진입을 차단했습니다.";
    expect(result).toEqual({
      audit: {
        type: "candidate_block",
        message,
        details: {
          code: "PAPER_STRATEGY_RESOLUTION_FAILED",
          sessionId: "paper-session-fixture",
          strategyId: null,
        },
      },
      runtimeState: {
        lastError: message,
        state: "거래 차단",
        paperScanBlock: {
          sessionId: "paper-session-fixture",
          code: "PAPER_STRATEGY_RESOLUTION_FAILED",
          message,
        },
      },
    });
  });

  it("clears only the recoverable scan block after a later successful scan", () => {
    const result = projectPaperScanOutcome({
      scan: {
        scanned: 2,
        entries: 0,
        signals: [],
        strategyId: "strategy-1",
        paramsHash: "params-1",
        strategyHash: "strategy-hash-1",
      },
      sessionId: "paper-session-fixture",
      strategy,
      runtimeState: "거래 차단",
      runtimePaperScanBlock: {
        sessionId: "paper-session-fixture",
        code: "PAPER_STRATEGY_RESOLUTION_FAILED",
        message: "이전 block",
      },
    });

    expect(result.audit).toMatchObject({
      type: "candidate_selected",
      message: "SAFE paper scan: 2 symbols, 0 entries",
    });
    expect(result.runtimeState).toEqual({
      lastError: undefined,
      state: "감시 중",
      paperScanBlock: undefined,
    });
  });

  it("does not append the same persistent block on every scheduler tick", () => {
    const result = projectPaperScanOutcome({
      scan: {
        scanned: 0,
        entries: 0,
        signals: [],
        strategyId: "",
        paramsHash: "",
        strategyHash: "",
        blocked: true,
        blockCode: "PAPER_STRATEGY_RESOLUTION_FAILED",
        blockReason: "strategy identity mismatch",
      },
      sessionId: "paper-session-fixture",
      strategy,
      runtimeState: "거래 차단",
      runtimePaperScanBlock: {
        sessionId: "paper-session-fixture",
        code: "PAPER_STRATEGY_RESOLUTION_FAILED",
        message: "기존의 고객용 안내 문구",
      },
    });

    expect(result.audit).toBeNull();
    expect(result.runtimeState?.paperScanBlock?.code).toBe("PAPER_STRATEGY_RESOLUTION_FAILED");
    expect(result.runtimeState?.paperScanBlock?.sessionId).toBe("paper-session-fixture");
  });

  it("does not rewrite runtime state for a successful scan without a prior scan block", () => {
    const result = projectPaperScanOutcome({
      scan: {
        scanned: 1,
        entries: 1,
        signals: [],
        strategyId: "strategy-1",
        paramsHash: "params-1",
        strategyHash: "strategy-hash-1",
      },
      sessionId: "paper-session-fixture",
      strategy,
      runtimeState: "감시 중",
    });

    expect(result.audit.type).toBe("candidate_selected");
    expect(result.runtimeState).toBeUndefined();
  });
});
