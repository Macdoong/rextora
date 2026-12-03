import { STEP16_MAX_CONFIGS } from "./step16Dataset";
import type { EntryId } from "./step16TradeFeatures";
import { ENTRY_IDS } from "./step16TradeFeatures";

export const EXIT_IDS = [
  "fixed-15",
  "fixed-60",
  "fixed-300",
  "fixed-900",
  "tp-sl-900",
  "breakeven-900",
  "trail-900",
  "protection-300",
  "cost-aware-300",
] as const;
export type ExitId = (typeof EXIT_IDS)[number];

export interface StrategyConfig {
  id: string;
  entry: EntryId;
  exit: ExitId;
  familyKo: string;
  reasonKo: string;
}

export const QUALIFICATION = {
  minClosedTrades: 100,
  minDistinctDates: 10,
  minPositiveBlocks: 2,
  blockCount: 3,
  maxMarkDrawdownUsdt: 200,
  maxHoldMs: 15 * 60 * 1000,
  exceptionalTradeShare: 0.25,
} as const;

const FAMILY: Record<EntryId, { familyKo: string; reasonKo: string }> = {
  "flow-15": { familyKo: "공격적 체결 이어가기", reasonKo: "최근 15초 공격적 체결이 한쪽으로 기울면 그 방향으로 들어갑니다." },
  "flow-60": { familyKo: "공격적 체결 이어가기", reasonKo: "최근 60초 공격적 체결이 한쪽으로 기울면 그 방향으로 들어갑니다." },
  "accel-15": { familyKo: "체결 가속", reasonKo: "직전 15초보다 최근 15초 체결 흐름과 명목 금액이 같은 방향으로 커질 때 들어갑니다." },
  "breakout-60": { familyKo: "거래량 확인 돌파", reasonKo: "직전 60초 고가나 저가를 깨고 공격적 체결 비율과 체결 빈도가 받칠 때 들어갑니다." },
  "momentum-60": { familyKo: "짧은 모멘텀", reasonKo: "60초 가격 방향, 체결 방향, 30초 추세 유지가 같을 때 따라갑니다." },
  "momentum-15": { familyKo: "짧은 모멘텀", reasonKo: "15초 가격 방향과 체결 방향이 같을 때 따라갑니다." },
  "revert-60": { familyKo: "짧은 평균 회귀", reasonKo: "60초 가격이 크게 움직인 뒤 체결 흐름이 반대로 돌아서면 되돌아감을 가정합니다." },
  "revert-price-60": { familyKo: "짧은 평균 회귀", reasonKo: "60초 가격 움직임만 보고 반대 방향으로 들어갑니다." },
  "vwap-revert-300": { familyKo: "VWAP 평균 회귀", reasonKo: "300초 평균 체결가에서 벗어난 가격이 체결 흐름과 함께 돌아오는지 봅니다." },
  "vwap-trend-300": { familyKo: "VWAP 추세 이어가기", reasonKo: "가격이 300초 평균 위에 있고 짧은 추세와 체결이 같을 때 따라갑니다." },
  "divergence-60": { familyKo: "가격과 체결 괴리", reasonKo: "60초 가격과 15초 공격적 체결 방향이 반대일 때 체결 방향을 따릅니다." },
  "vol-break-60": { familyKo: "변동성 돌파", reasonKo: "짧은 변동성이 긴 변동성보다 작아진 뒤 직전 60초 가격을 돌파하면 들어갑니다." },
  "cost-combo": { familyKo: "비용을 의식한 조합", reasonKo: "체결, 짧은 수익, 체결 빈도, 명목 가속이 함께 있고 평균가에서 너무 멀지 않을 때만 들어갑니다." },
  wait: { familyKo: "항상 대기", reasonKo: "아무 거래도 하지 않는 비교 기준입니다." },
};

function exitReason(exit: ExitId): string {
  if (exit === "fixed-15") return "진입 체결 뒤 15초에 다음 체결 가격으로 나갑니다.";
  if (exit === "fixed-60") return "진입 체결 뒤 60초에 다음 체결 가격으로 나갑니다.";
  if (exit === "fixed-300") return "진입 체결 뒤 300초에 다음 체결 가격으로 나갑니다.";
  if (exit === "fixed-900") return "진입 체결 뒤 900초에 다음 체결 가격으로 나갑니다.";
  if (exit === "tp-sl-900") return "프로덕션과 같은 익절·손절 거리를 쓰고 900초를 넘기지 않습니다.";
  if (exit === "breakeven-900") return "익절·손절에 더해, 유리한 움직임 뒤 손절을 진입가로 옮기고 900초를 넘기지 않습니다.";
  if (exit === "trail-900") return "익절·손절에 더해 추적 손절을 쓰고 900초를 넘기지 않습니다.";
  if (exit === "protection-300") return "익절, 손절, 본절, 추적을 함께 쓰고 300초를 넘기지 않습니다.";
  return "왕복 비용을 넘는 유리한 종가가 보이거나 손절 또는 300초에서 나갑니다.";
}

const COMMON_EXITS: ExitId[] = ["fixed-60", "fixed-300", "tp-sl-900", "breakeven-900", "trail-900", "cost-aware-300"];
const LIMITED_EXITS: ExitId[] = ["fixed-15", "fixed-900", "protection-300"];
const LIMITED_ENTRIES: EntryId[] = ["flow-15", "momentum-60", "revert-60", "breakout-60"];

export function buildStrategyRegistry(): StrategyConfig[] {
  const configs: StrategyConfig[] = [];
  for (const entry of ENTRY_IDS) {
    if (entry === "wait") continue;
    for (const exit of COMMON_EXITS) {
      configs.push({
        id: `${entry}:${exit}`,
        entry,
        exit,
        familyKo: FAMILY[entry].familyKo,
        reasonKo: `${FAMILY[entry].reasonKo} ${exitReason(exit)}`,
      });
    }
  }
  for (const entry of LIMITED_ENTRIES) {
    for (const exit of LIMITED_EXITS) {
      configs.push({
        id: `${entry}:${exit}`,
        entry,
        exit,
        familyKo: FAMILY[entry].familyKo,
        reasonKo: `${FAMILY[entry].reasonKo} ${exitReason(exit)}`,
      });
    }
  }
  configs.push({
    id: "wait:baseline",
    entry: "wait",
    exit: "fixed-60",
    familyKo: FAMILY.wait.familyKo,
    reasonKo: FAMILY.wait.reasonKo,
  });
  if (configs.length > STEP16_MAX_CONFIGS) throw new Error(`전략 설정이 100개를 넘습니다: ${configs.length}`);
  if (new Set(configs.map((config) => config.id)).size !== configs.length) throw new Error("전략 식별자가 겹칩니다.");
  return configs;
}

export interface ClosedTradeView {
  net: number;
  day: string;
  block: "A" | "B" | "C" | null;
}

export interface QualificationInput {
  entry: EntryId;
  accountProfit: number;
  closedNet: number;
  closedTrades: number;
  expectedNetPerClosedTrade: number | null;
  maxMarkDrawdown: number;
  averageHoldMs: number | null;
  maxHoldMs: number | null;
  fundingComplete: boolean;
  accountingOk: boolean;
  datesWithTrades: string[];
  blockClosedNet: Record<"A" | "B" | "C", number>;
  maxWinNet: number | null;
  positiveClosedSum: number;
  higherCostAccountProfit: number | null;
}

export function qualificationReasons(input: QualificationInput): string[] {
  if (input.entry === "wait") return ["대기는 비교 기준이라 수익 후보가 아닙니다."];
  const reasons: string[] = [];
  if (!input.accountingOk) reasons.push("계좌 등식이 맞지 않습니다.");
  if (!input.fundingComplete) reasons.push("펀딩 입력이 없어 성적이 완전하지 않습니다.");
  if (!(input.accountProfit > 0)) reasons.push("개발 표본의 계좌 손익이 양수가 아닙니다.");
  if (!(input.expectedNetPerClosedTrade != null && input.expectedNetPerClosedTrade > 0)) {
    reasons.push("청산된 거래만으로 나눈 기대 순손익이 양수가 아닙니다.");
  }
  if (input.closedTrades < QUALIFICATION.minClosedTrades) reasons.push("청산된 거래가 100건보다 적습니다.");
  if (input.datesWithTrades.length < QUALIFICATION.minDistinctDates) reasons.push("거래가 있는 개발 날짜가 10일보다 적습니다.");
  const positiveBlocks = (["A", "B", "C"] as const).filter((id) => input.blockClosedNet[id] > 0).length;
  if (positiveBlocks < QUALIFICATION.minPositiveBlocks) reasons.push("시간 순서의 10일 블록 중 양수인 블록이 2개보다 적습니다.");
  if (input.maxMarkDrawdown > QUALIFICATION.maxMarkDrawdownUsdt) reasons.push("평가 낙폭이 200 USDT를 넘습니다.");
  if (input.averageHoldMs == null || input.maxHoldMs == null || input.averageHoldMs > QUALIFICATION.maxHoldMs || input.maxHoldMs > QUALIFICATION.maxHoldMs) {
    reasons.push("보유 시간이 15분을 넘거나 계산할 수 없습니다.");
  }
  if (!(input.higherCostAccountProfit != null && input.higherCostAccountProfit > 0)) {
    reasons.push("체결 불확실성 4bp에서도 계좌 손익이 양수가 아닙니다.");
  }
  if (input.accountProfit > 0 && input.maxWinNet != null && input.accountProfit - input.maxWinNet <= 0) {
    reasons.push("가장 큰 이익 거래를 빼면 계좌 손익이 양수가 아닙니다.");
  }
  if (input.positiveClosedSum > 0 && input.maxWinNet != null && input.maxWinNet / input.positiveClosedSum >= QUALIFICATION.exceptionalTradeShare) {
    reasons.push("가장 큰 이익 거래가 청산 이익 합의 25% 이상입니다.");
  }
  return reasons;
}
