import { describe, expect, it } from "vitest";
import { arenaSessionEndBlockReason } from "../src/lib/rextora/scalpArena/sessionEndGuard";

describe("STEP 33-A session-end guard", () => {
  it("allows only an active session with no positions or pending orders", () => {
    expect(arenaSessionEndBlockReason({ status: "running", positions: [], pendingPaperOrders: [] })).toBeNull();
  });

  it("keeps an active session open when positions or delayed Paper orders remain", () => {
    expect(arenaSessionEndBlockReason({ status: "running", positions: [{ id: "p1" }] as never[], pendingPaperOrders: [] }))
      .toContain("열린 포지션 1개");
    expect(arenaSessionEndBlockReason({ status: "running", positions: [], pendingPaperOrders: [{ id: "o1" }] as never[] }))
      .toContain("미확정 Paper 주문 1개");
  });

  it("does not report a completed session as newly ended", () => {
    expect(arenaSessionEndBlockReason({ status: "ended", positions: [], pendingPaperOrders: [] })).toContain("진행 중인 세션이 아닙니다");
  });
});
