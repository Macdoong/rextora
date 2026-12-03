import { dailyCatalog, fundingMonthUrl } from "./officialCatalog";
import { tardisBookSnapshotUrl } from "./historicalAdapter";

export const STEP15_SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"] as const;
export type Step15Symbol = (typeof STEP15_SYMBOLS)[number];

/** First UTC day of each month. These are samples, not a continuous market. */
export const STEP15_SAMPLE_DATES = [
  "2025-12-01",
  "2026-01-01",
  "2026-02-01",
  "2026-03-01",
  "2026-04-01",
  "2026-05-01",
  "2026-06-01",
  "2026-07-01",
  "2026-08-01",
  "2026-09-01",
  "2026-10-01",
  "2026-11-01",
] as const;

/**
 * Frozen before any STEP 15 performance result.
 * 2026-10-01 had a Tardis L2 prefix inspected in STEP 13-A, so it is not holdout.
 * 2026-11-01 was fully scored in STEP 14, so it stays engineering data.
 * 2026-07-01 and 2026-08-01 had no body inspection in the prior reports.
 * 2026-09-01 had HTTP size checks only, so it is reserved validation and is not scored.
 */
export const STEP15_DEVELOPMENT_DATES = [
  "2025-12-01",
  "2026-01-01",
  "2026-02-01",
  "2026-03-01",
  "2026-04-01",
  "2026-05-01",
  "2026-06-01",
] as const;

export const STEP15_VALIDATION_DATES = ["2026-09-01"] as const;
export const STEP15_HOLDOUT_DATES = ["2026-07-01", "2026-08-01"] as const;
export const STEP15_QUARANTINE_DATES = ["2026-10-01", "2026-11-01"] as const;

export const STEP15_MAX_DOWNLOAD_BYTES = 8 * 1024 * 1024 * 1024;
export const STEP15_MAX_STORAGE_BYTES = 12 * 1024 * 1024 * 1024;
export const STEP15_MIN_FREE_BYTES = 20 * 1024 * 1024 * 1024;

export type Step15Segment = "development" | "validation" | "holdout" | "quarantine" | "outside";

export function step15Segment(day: string): Step15Segment {
  if ((STEP15_DEVELOPMENT_DATES as readonly string[]).includes(day)) return "development";
  if ((STEP15_VALIDATION_DATES as readonly string[]).includes(day)) return "validation";
  if ((STEP15_HOLDOUT_DATES as readonly string[]).includes(day)) return "holdout";
  if ((STEP15_QUARANTINE_DATES as readonly string[]).includes(day)) return "quarantine";
  return "outside";
}

export function step15CanEvaluate(day: string, purpose: "candidate" | "engineering"): { allowed: boolean; reason: string } {
  const segment = step15Segment(day);
  if (purpose === "candidate" && segment === "development") {
    return { allowed: true, reason: "개발 날짜만 후보 평가에 사용합니다." };
  }
  if (purpose === "engineering" && (segment === "development" || day === "2026-11-01")) {
    return { allowed: true, reason: "회계 대조와 캔들 확인에만 이미 본 공학 표본을 사용합니다." };
  }
  return { allowed: false, reason: `${segment} 구간의 성적 계산은 거부했습니다.` };
}

export function previousUtcDay(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  const stamp = Date.UTC(year ?? 0, (month ?? 1) - 1, date ?? 1) - 86_400_000;
  return new Date(stamp).toISOString().slice(0, 10);
}

export function monthOf(day: string): string {
  return day.slice(0, 7);
}

export interface Step15FilePlan {
  id: string;
  symbol: string;
  day: string;
  url: string;
  checksumUrl: string | null;
  role: "book" | "aggTrades" | "klines" | "warmup" | "funding" | "trades";
}

export function developmentFiles(symbol: string, day: string): Step15FilePlan[] {
  const catalog = dailyCatalog(symbol, day);
  const warmup = dailyCatalog(symbol, previousUtcDay(day));
  const agg = catalog.find((item) => item.id === "aggTrades");
  const kline = catalog.find((item) => item.id === "klines-1m");
  const warm = warmup.find((item) => item.id === "klines-1m");
  if (!agg || !kline || !warm) throw new Error("공식 목록에 필요한 파일이 없습니다.");
  return [
    { id: "book", symbol, day, url: tardisBookSnapshotUrl(symbol, day), checksumUrl: null, role: "book" },
    { id: "aggTrades", symbol, day, url: agg.url, checksumUrl: `${agg.url}.CHECKSUM`, role: "aggTrades" },
    { id: "klines", symbol, day, url: kline.url, checksumUrl: `${kline.url}.CHECKSUM`, role: "klines" },
    { id: "warmup", symbol, day, url: warm.url, checksumUrl: `${warm.url}.CHECKSUM`, role: "warmup" },
  ];
}

export function fundingPlan(symbol: string, month: string): Step15FilePlan {
  const url = fundingMonthUrl(symbol, month);
  return { id: "funding", symbol, day: `${month}-01`, url, checksumUrl: `${url}.CHECKSUM`, role: "funding" };
}

export function tradesCrossCheckPlan(): Step15FilePlan {
  const url = dailyCatalog("BTCUSDT", "2026-11-01").find((item) => item.id === "trades")?.url ?? "";
  return { id: "trades", symbol: "BTCUSDT", day: "2026-11-01", url, checksumUrl: `${url}.CHECKSUM`, role: "trades" };
}
