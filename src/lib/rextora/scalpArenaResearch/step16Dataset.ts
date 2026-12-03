import { dailyCatalog, fundingMonthUrl } from "./officialCatalog";
import { STEP15_DEVELOPMENT_DATES, STEP15_HOLDOUT_DATES, STEP15_QUARANTINE_DATES, STEP15_VALIDATION_DATES } from "./step15Dataset";

/** Read from the production file. Research does not treat this strategy as validated. */
export const PRODUCTION_JUDGMENT_SHA256 = "3f9e28d5e2bc7b909e7180b536059950725973b0fd19d3d4baa43a126eeb6b5e";
export const STEP16_VALIDATED = false;

export const STEP16_SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"] as const;
export type Step16Symbol = (typeof STEP16_SYMBOLS)[number];

export const STEP16_UNIVERSE = {
  from: "2025-12-01",
  to: "2026-11-30",
  market: "binance-usd-m-perpetual",
  development: { from: "2025-12-01", to: "2026-06-30" },
  validation: { from: "2026-07-01", to: "2026-08-31" },
  holdout: { from: "2026-09-01", to: "2026-11-30" },
} as const;

/**
 * Chosen before any STEP 16 return was inspected.
 * It is the first 30 UTC days of the development window, including the previously scored 2025-12-01.
 */
export const STEP16_SAMPLE = {
  symbol: "BTCUSDT" as const,
  from: "2025-12-01",
  to: "2025-12-30",
  reasonKo: "개발 구간의 첫 30일입니다. 수익을 보기 전에 이 구간으로 고정했습니다.",
};

export const STEP16_BLOCKS = [
  { id: "A", from: "2025-12-01", to: "2025-12-10" },
  { id: "B", from: "2025-12-11", to: "2025-12-20" },
  { id: "C", from: "2025-12-21", to: "2025-12-30" },
] as const;

export const STEP16_MAX_DOWNLOAD_BYTES = 8 * 1024 * 1024 * 1024;
export const STEP16_MAX_NEW_STORAGE_BYTES = 12 * 1024 * 1024 * 1024;
export const STEP16_MIN_FREE_BYTES = 20 * 1024 * 1024 * 1024;
export const STEP16_MAX_CONFIGS = 100;

/** Public schedule checked for USD-M USDT contracts. The account fee was not read. */
export const STEP16_COST = {
  verifiedTakerFeeRate: 0.0005,
  verifiedMakerFeeRate: 0.0002,
  productionAssumedFeeRate: 0.0004,
  baseAdjustmentBpsPerSide: 2,
  entryFreshnessMs: 2_000,
  feeSourceUrl: "https://www.binance.com/en/fee/futureFee",
  feeNoteKo: "USDT 선물 일반 사용자 공개 테이커는 0.0500%입니다. 요청한 4bp는 프로덕션 가정과 USDC 열에 가깝고, BTCUSDT 기본 수수료로 쓰지 않았습니다. 계정 수수료와 프로모션은 조회하지 않았습니다.",
} as const;

export const STEP16_ORDERBOOK_DAYS: Array<{ symbol: Step16Symbol; day: string }> = [
  { symbol: "BTCUSDT", day: "2025-12-01" },
  { symbol: "BTCUSDT", day: "2026-01-01" },
  { symbol: "ETHUSDT", day: "2025-12-01" },
  { symbol: "ETHUSDT", day: "2026-01-01" },
  { symbol: "SOLUSDT", day: "2025-12-01" },
  { symbol: "SOLUSDT", day: "2026-01-01" },
  { symbol: "BNBUSDT", day: "2025-12-01" },
  { symbol: "BNBUSDT", day: "2026-01-01" },
];

/** Dates that already appeared in earlier research assignments, files, or scores. */
export const PREVIOUSLY_TOUCHED_DATES = [
  ...STEP15_DEVELOPMENT_DATES,
  ...STEP15_VALIDATION_DATES,
  ...STEP15_HOLDOUT_DATES,
  ...STEP15_QUARANTINE_DATES,
  "2026-11-29",
] as const;

export type Step16Segment = "development" | "validation" | "holdout" | "outside";
export type Step16Purpose = "candidate" | "crosscheck" | "integrity";

export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function dayStartMs(day: string): number {
  const [year, month, date] = day.split("-").map(Number);
  return Date.UTC(year ?? 0, (month ?? 1) - 1, date ?? 1);
}

export function addUtcDays(day: string, count: number): string {
  return utcDay(dayStartMs(day) + count * 86_400_000);
}

export function eachUtcDay(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = addUtcDays(day, 1)) days.push(day);
  return days;
}

export const STEP16_SAMPLE_DAYS = eachUtcDay(STEP16_SAMPLE.from, STEP16_SAMPLE.to);
export const STEP16_SAMPLE_START_MS = dayStartMs(STEP16_SAMPLE.from);
export const STEP16_SAMPLE_END_MS = dayStartMs(addUtcDays(STEP16_SAMPLE.to, 1));

export function step16Segment(day: string): Step16Segment {
  if (day < STEP16_UNIVERSE.from || day > STEP16_UNIVERSE.to) return "outside";
  if (day <= STEP16_UNIVERSE.development.to) return "development";
  if (day <= STEP16_UNIVERSE.validation.to) return "validation";
  return "holdout";
}

export function blockIdForDay(day: string): "A" | "B" | "C" | null {
  for (const block of STEP16_BLOCKS) {
    if (day >= block.from && day <= block.to) return block.id;
  }
  return null;
}

export function step16CanEvaluate(day: string, purpose: Step16Purpose): { allowed: boolean; reason: string } {
  const segment = step16Segment(day);
  if (segment === "validation" || segment === "holdout" || segment === "outside") {
    return { allowed: false, reason: `${segment} 구간의 성적 계산은 거부했습니다.` };
  }
  if (purpose === "candidate") {
    if (day >= STEP16_SAMPLE.from && day <= STEP16_SAMPLE.to) {
      return { allowed: true, reason: "고정한 30일 개발 표본입니다." };
    }
    return { allowed: false, reason: "고정한 30일 밖이라 후보 평가에 넣지 않습니다." };
  }
  if (purpose === "crosscheck") {
    const known = STEP16_ORDERBOOK_DAYS.some((item) => item.day === day);
    return known
      ? { allowed: true, reason: "이미 가진 STEP 15 개발 날짜의 체결 대리와 호가를 비교합니다. 독립 검증이 아닙니다." }
      : { allowed: false, reason: "호가 대조 목록에 없는 날짜입니다." };
  }
  if (day >= STEP16_SAMPLE.from && day <= STEP16_SAMPLE.to) {
    return { allowed: true, reason: "고정 표본의 무결성 확인입니다. 검증이나 보류 성적은 계산하지 않습니다." };
  }
  return { allowed: false, reason: "무결성 확인도 고정 표본 밖으로 넓히지 않습니다." };
}

export function untouchedClaim(day: string): { untouched: boolean; reason: string } {
  if ((PREVIOUSLY_TOUCHED_DATES as readonly string[]).includes(day)) {
    return { untouched: false, reason: "이전 단계에서 배정, 파일, 점수, 또는 예약으로 이미 다룬 날짜입니다." };
  }
  if (step16Segment(day) === "validation" || step16Segment(day) === "holdout") {
    return { untouched: false, reason: "검증과 보류 구간은 이번 단계에서 손대지 않은 증거로 주장하지 않습니다." };
  }
  return { untouched: true, reason: "이전 월초 표본에 없던 개발 날짜입니다. 그래도 검증 통과는 아닙니다." };
}

export interface Step16FilePlan {
  symbol: string;
  day: string;
  role: "aggTrades" | "klines" | "funding";
  url: string;
  checksumUrl: string;
}

export function sampleFilePlans(): Step16FilePlan[] {
  const plans: Step16FilePlan[] = [];
  const fundingUrl = fundingMonthUrl(STEP16_SAMPLE.symbol, "2025-12");
  plans.push({
    symbol: STEP16_SAMPLE.symbol,
    day: "2025-12-01",
    role: "funding",
    url: fundingUrl,
    checksumUrl: `${fundingUrl}.CHECKSUM`,
  });
  for (const day of STEP16_SAMPLE_DAYS) {
    const catalog = dailyCatalog(STEP16_SAMPLE.symbol, day);
    for (const id of ["aggTrades", "klines-1m"] as const) {
      const entry = catalog.find((item) => item.id === id);
      if (!entry) continue;
      plans.push({
        symbol: STEP16_SAMPLE.symbol,
        day,
        role: id === "aggTrades" ? "aggTrades" : "klines",
        url: entry.url,
        checksumUrl: `${entry.url}.CHECKSUM`,
      });
    }
  }
  return plans;
}
