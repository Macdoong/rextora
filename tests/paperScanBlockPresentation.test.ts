import { describe, expect, it } from "vitest";
import { projectActivePaperScanBlock } from "../src/lib/rextora/paper/paperScanBlockPresentation";

const runtime = {
  running: true,
  state: "거래 차단",
  paperScanBlock: {
    sessionId: "paper-session-current",
    code: "PAPER_STRATEGY_RESOLUTION_FAILED",
    message: "전략 정의 불일치로 신규 진입을 차단했습니다.",
  },
};

describe("Paper scan-block customer presentation", () => {
  it("shows the safe runtime reason only for its active session", () => {
    expect(projectActivePaperScanBlock(runtime, "paper-session-current")).toEqual({
      code: "PAPER_STRATEGY_RESOLUTION_FAILED",
      message: "전략 정의 불일치로 신규 진입을 차단했습니다.",
    });
  });

  it("hides a block belonging to another or historical session", () => {
    expect(projectActivePaperScanBlock(runtime, "paper-session-other")).toBeNull();
    expect(projectActivePaperScanBlock(runtime, null)).toBeNull();
    expect(projectActivePaperScanBlock({ ...runtime, running: false }, "paper-session-current")).toBeNull();
  });

  it("fails closed for malformed or incomplete runtime data", () => {
    expect(projectActivePaperScanBlock(null, "paper-session-current")).toBeNull();
    expect(projectActivePaperScanBlock({ ...runtime, state: "감시 중" }, "paper-session-current")).toBeNull();
    expect(projectActivePaperScanBlock({
      ...runtime,
      paperScanBlock: { sessionId: "paper-session-current", code: "X", message: " " },
    }, "paper-session-current")).toBeNull();
  });
});
