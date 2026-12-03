import {
  ARENA_ASSUMED_TAKER_FEE,
  ARENA_DEFAULT_LEVERAGE,
  ARENA_DEFAULT_MARGIN,
} from "../scalpArena/constants";
import { entryFill, exitFill, fundingCost, pricePnl, tradeFee } from "../scalpArena/money";
import type { Side } from "../scalpArena/types";

export interface CostScenario {
  id: string;
  feeRate: number;
  extraSlippageBps: number;
  delayMs: number;
  labelKo: string;
  measuredExchangeQuality: false;
}

export function researchNotional(): number {
  return ARENA_DEFAULT_MARGIN * ARENA_DEFAULT_LEVERAGE;
}

export function costScenarios(): CostScenario[] {
  return [
    {
      id: "frozen-assumed-fee",
      feeRate: ARENA_ASSUMED_TAKER_FEE,
      extraSlippageBps: 0,
      delayMs: 0,
      labelKo: "현재 소스의 가정 수수료 0.04%입니다. 거래소가 측정한 체결 품질이 아닙니다.",
      measuredExchangeQuality: false,
    },
    {
      id: "higher-fee",
      feeRate: ARENA_ASSUMED_TAKER_FEE * 2,
      extraSlippageBps: 0,
      delayMs: 0,
      labelKo: "연구용으로 수수료를 두 배로 둔 가정입니다.",
      measuredExchangeQuality: false,
    },
    {
      id: "slower-fill",
      feeRate: ARENA_ASSUMED_TAKER_FEE,
      extraSlippageBps: 0,
      delayMs: 500,
      labelKo: "연구용으로 체결을 0.5초 늦춘 가정입니다.",
      measuredExchangeQuality: false,
    },
    {
      id: "extra-slippage",
      feeRate: ARENA_ASSUMED_TAKER_FEE,
      extraSlippageBps: 2,
      delayMs: 0,
      labelKo: "호가 가격 위에 연구용 미끄러짐 2bp를 더합니다. 같은 스프레드를 한 번 더 빼지 않습니다.",
      measuredExchangeQuality: false,
    },
    {
      id: "combined-adverse",
      feeRate: ARENA_ASSUMED_TAKER_FEE * 2,
      extraSlippageBps: 2,
      delayMs: 500,
      labelKo: "수수료 두 배, 0.5초 지연, 미끄러짐 2bp를 함께 둔 연구 가정입니다. 거래소 체결 품질이 아닙니다.",
      measuredExchangeQuality: false,
    },
  ];
}

function slip(price: number, side: Side, role: "entry" | "exit", bps: number): number {
  if (!(bps > 0) || !(price > 0)) return price;
  const worse = bps / 10_000;
  if (role === "entry") return side === "long" ? price * (1 + worse) : price * (1 - worse);
  return side === "long" ? price * (1 - worse) : price * (1 + worse);
}

export interface MarketableResult {
  kind: "marketable";
  gross: number;
  fees: number;
  funding: number;
  net: number;
  spreadSubtractedAgain: false;
  fillRatio: number | null;
  liquidityKnown: boolean;
  entryPrice: number;
  exitPrice: number;
  assumptionKo: string;
}

export function marketableRoundTrip(input: {
  side: Side;
  entryBid: number;
  entryAsk: number;
  exitBid: number;
  exitAsk: number;
  scenario: CostScenario;
  notional?: number;
  knownBaseQty?: number | null;
  fundingRate?: number | null;
  holdMs?: number;
}): MarketableResult {
  const notional = input.notional ?? researchNotional();
  const entryTouch = entryFill(input.side, input.entryBid, input.entryAsk);
  const exitTouch = exitFill(input.side, input.exitBid, input.exitAsk);
  const entryPrice = slip(entryTouch, input.side, "entry", input.scenario.extraSlippageBps);
  const exitPrice = slip(exitTouch, input.side, "exit", input.scenario.extraSlippageBps);
  const grossFull = pricePnl(input.side, entryPrice, exitPrice, notional);
  const entryFee = tradeFee(notional, input.scenario.feeRate);
  const exitFee = tradeFee(notional, input.scenario.feeRate);
  const funding = fundingCost(input.side, notional, input.fundingRate ?? null, input.holdMs ?? 0);
  let fillRatio: number | null = null;
  let liquidityKnown = false;
  if (input.knownBaseQty != null && input.knownBaseQty >= 0 && entryPrice > 0) {
    liquidityKnown = true;
    const capacity = input.knownBaseQty * entryPrice;
    fillRatio = capacity >= notional ? 1 : capacity / notional;
  }
  const scale = fillRatio == null ? 1 : fillRatio;
  const gross = round(grossFull * scale);
  const fees = round((entryFee + exitFee) * scale);
  const fundingScaled = round(funding * scale);
  return {
    kind: "marketable",
    gross,
    fees,
    funding: fundingScaled,
    net: round(gross - fees - fundingScaled),
    spreadSubtractedAgain: false,
    fillRatio,
    liquidityKnown,
    entryPrice,
    exitPrice,
    assumptionKo: liquidityKnown
      ? "진입과 청산은 당시 매수·매도 호가입니다. 스프레드는 가격 안에 이미 들어 있어 다시 빼지 않습니다."
      : "보이는 호가 가격만 사용했습니다. 그 수량이 주문 금액을 감당하는지는 확인하지 못했습니다.",
  };
}

export interface PassiveResult {
  kind: "passive-limit";
  filled: null;
  net: null;
  assumptionKo: string;
}

export function passiveLimitResearch(): PassiveResult {
  return {
    kind: "passive-limit",
    filled: null,
    net: null,
    assumptionKo: "지정가가 가격에 닿았다는 사실만으로 체결됐다고 보지 않습니다. 이번 단계에서는 미체결로 둡니다.",
  };
}

export function stopIsNotTrigger(input: { side: Side; trigger: number; bid: number; ask: number }): { fill: number; sameAsTrigger: boolean } {
  const fill = exitFill(input.side, input.bid, input.ask);
  return { fill, sameAsTrigger: fill === input.trigger };
}

function round(value: number): number {
  return Math.round(value * 1e8) / 1e8;
}
