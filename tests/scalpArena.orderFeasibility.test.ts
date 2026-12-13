import { describe, expect, it } from "vitest";
import { calculateArenaOrderFeasibility } from "../src/lib/rextora/scalpArena/orderFeasibility";

const base = {
  orderSizeMode: "FIXED_USDT" as const,
  fixedOrderNotional: 50,
  orderSizePercent: 1,
  availableBalance: 75.07324432,
  maxPositionNotional: 500,
  maxPositionBalancePercent: 3,
  requestedLeverage: 2,
  referencePrice: 47_756.9,
  markPrice: 47_754,
  constraints: { minQuantity: 0.001, maxQuantity: 120, quantityStep: 0.001, minNotional: 50 },
};

describe("Arena read-only market-order feasibility", () => {
  it("keeps the prior $50 setting blocked when exchange minimum and 3% cap cannot both be met", () => {
    const result = calculateArenaOrderFeasibility(base);
    expect(result.status).toBe("blocked");
    expect(result.balanceNotionalCeiling).toBeCloseTo(2.2521973296, 10);
    expect(result.quantityAtRequestedNotional).toBe(0.001);
    expect(result.roundedRequestedNotional).toBeCloseTo(47.7569, 4);
    expect(result.minimumQuantity).toBe(0.002);
    expect(result.minimumFeasibleNotional).toBeCloseTo(95.5138, 3);
    expect(result.reasons).toContain("요청 주문 명목 금액이 최대 명목 또는 잔액 비율 한도를 초과합니다.");
    expect(result.reasons).toContain("거래소 최소 시장가 주문 금액이 허용된 애플리케이션 주문 한도를 초과합니다.");
  });

  it("never rounds quantity upward to disguise a too-small requested notional", () => {
    const result = calculateArenaOrderFeasibility({ ...base, availableBalance: 5_000, maxPositionBalancePercent: 10, fixedOrderNotional: 50 });
    expect(result.quantityAtRequestedNotional).toBe(0.001);
    expect(result.status).toBe("blocked");
    expect(result.reasons).toContain("수량 단계 내림 후 시장가 최소 명목 조건을 충족하지 못합니다.");
  });

  it("uses the mark price for the exchange minimum and reports only a gross margin estimate", () => {
    const result = calculateArenaOrderFeasibility({ ...base, fixedOrderNotional: 100, availableBalance: 2_000, maxPositionBalancePercent: 10 });
    expect(result.status).toBe("feasible");
    expect(result.grossInitialMarginEstimate).toBe(50);
  });

  it("does not claim feasibility when account, price, or symbol rules are unavailable", () => {
    const result = calculateArenaOrderFeasibility({ ...base, availableBalance: null, markPrice: null, constraints: null });
    expect(result.status).toBe("unavailable");
    expect(result.requestedNotional).toBeNull();
  });
});
