import type { FeeModel } from "./types";

export const BINANCE_USDM_BNB_FEE_DISCOUNT = 0.1;

/**
 * Build a session-scoped simulation snapshot from fully verified read-only
 * account inputs. A null result intentionally means keep the historical
 * default Paper assumption; it never partially applies stale account fields.
 */
export function buildPaperFeeAssumption(input: {
  symbol: string;
  takerRate: number;
  feeBurnEnabled: boolean;
  bnbAvailableBalance?: number;
  bnbUsdtPrice?: number;
  observedAt: number;
}): FeeModel | null {
  if (!Number.isFinite(input.takerRate) || input.takerRate < 0 || input.takerRate >= 0.01
    || !Number.isFinite(input.observedAt) || input.observedAt <= 0) return null;

  let status: NonNullable<FeeModel["bnbDiscount"]>["status"] = "disabled";
  let initialBalance: number | null = null;
  let bnbUsdtPrice: number | null = null;
  if (input.feeBurnEnabled) {
    if (!Number.isFinite(input.bnbAvailableBalance) || input.bnbAvailableBalance! < 0
      || !Number.isFinite(input.bnbUsdtPrice) || input.bnbUsdtPrice! <= 0) return null;
    initialBalance = input.bnbAvailableBalance!;
    bnbUsdtPrice = input.bnbUsdtPrice!;
    status = initialBalance > 0 ? "eligible" : "insufficient-balance";
  }

  const discount = status === "eligible" ? BINANCE_USDM_BNB_FEE_DISCOUNT : 0;
  const description = status === "eligible"
    ? "BNB 할인은 Binance의 USDⓈ-M 안내에 따른 10% 모의값이며 세션의 가상 BNB 예산이 체결 수수료를 감당할 때만 한 번 적용합니다."
    : status === "insufficient-balance"
      ? "BNB 할인 사용 설정은 확인됐지만 Futures 지갑의 가용 BNB가 없어 이번 Paper 세션은 할인 전 요율을 적용합니다."
      : "BNB 수수료 할인이 꺼진 상태로 확인되어 할인 전 요율을 적용합니다.";

  return {
    rate: input.takerRate,
    source: "exchange-current-assumption",
    symbol: input.symbol,
    observedAt: input.observedAt,
    bnbDiscount: {
      status,
      discountRate: discount,
      initialBalance,
      remainingBalance: initialBalance,
      bnbUsdtPrice,
      observedAt: input.observedAt,
    },
    label: `Paper 시뮬레이션 가정 · ${input.symbol} 현재 USDⓈ-M 테이커 기준 요율 · ${description} 실제 Binance 수수료나 BNB 차감은 발생하지 않습니다.`,
  };
}
