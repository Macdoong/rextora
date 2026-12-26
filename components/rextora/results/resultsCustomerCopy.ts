/** Customer-facing Results copy. Does not change stored identity or API fields. */

import { formatMddAbsPct } from "@/components/rextora/strategySearch/formatters";

export type StorageViewPhase = "idle" | "loading" | "success" | "error";

export function nextStoragePhase(
  _phase: StorageViewPhase,
  event: "start" | "success" | "error",
): StorageViewPhase {
  if (event === "start") return "loading";
  if (event === "success") return "success";
  return "error";
}

const DISCRIMINATOR = /\s·\s[A-Z]\d{2}\b/g;
const TRAILING_DISCRIMINATOR = /(?:\s·\s|\s+)[A-Z]\d{2}\b$/;

/** Strip internal candidate suffix tokens from customer-visible text. */
export function sanitizeCustomerVisibleText(text: string): string {
  return text
    .replace(DISCRIMINATOR, "")
    .replace(TRAILING_DISCRIMINATOR, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Next step from proven Results state. Does not infer a missing stage. */
export function resultsNextAction(input: {
  registered: boolean;
  backtested: boolean;
  paperActive?: boolean;
}): string {
  if (!input.registered) return "후보를 비교하고 전략을 등록하세요.";
  if (!input.backtested) return "등록한 전략을 백테스트하세요.";
  if (input.paperActive) return "모의매매 상태를 확인하세요.";
  return "백테스트가 있습니다. 모의매매는 별도로 준비합니다.";
}

/** Customer drawdown wording. Does not change the stored fraction. */
export function customerDrawdownCopy(text: string): string {
  return text
    .replace(/최대 낙폭\s*-(\d+(?:\.\d+)?%)/g, "최대 낙폭 $1")
    .replace(/낙폭\s*-(\d+(?:\.\d+)?%)/g, "낙폭 $1");
}

/** Labels that are internal or test records, not a customer title. */
export function isInternalStrategyLabel(value: string): boolean {
  const text = value.trim();
  if (!text) return false;
  if (/^(VERIFY_|TEST_|UI_TEST_|tmp_|custom_test)/i.test(text)) return true;
  if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+){2,}$/.test(text) && /_\d{6,}/.test(text)) {
    return true;
  }
  return false;
}

const FAMILY_LABELS: Record<string, string> = {
  volatility_breakout: "변동성 돌파",
  ema_trend: "EMA 추세",
  rsi_mean_reversion: "RSI 되돌림",
  order_block: "오더블록",
  orderblock: "오더블록",
  fair_value_gap: "페어밸류갭",
  fvg: "페어밸류갭",
  trendline: "추세선",
  support_resistance: "지지·저항",
  supply_demand: "수급 구간",
  support: "지지",
  resistance: "저항",
  supply: "공급",
  demand: "수요",
  liquidity: "유동성",
  structure: "구조",
  swing: "스윙",
  atr: "ATR",
  ema: "EMA",
  rsi: "RSI",
  breakout: "브레이크아웃",
  full_safe: "종합 전략",
  safe: "종합 전략",
};

function familyKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

/** Presentation label for a verified family/pattern token. Stored value is not rewritten. */
export function customerSemanticLabel(value: string | null | undefined): string | null {
  const text = value?.trim() ?? "";
  if (!text || isInternalStrategyLabel(text)) return null;
  if (/^(ssj_|custom_)|[a-f0-9]{16,}/i.test(text)) return null;
  if (/safe/i.test(text)) return "종합 전략";
  const known = FAMILY_LABELS[familyKey(text)];
  if (known) return known;
  if (/^[a-z0-9_]+$/i.test(text) && text.includes("_")) {
    return text
      .split("_")
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
  }
  return text;
}

function semanticPart(value: string | null | undefined): string | null {
  return customerSemanticLabel(value);
}

/** Drop repeated customer-visible tokens. Distinct values stay. */
export function dedupeCustomerParts(
  parts: Array<string | null | undefined>,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const label = customerSemanticLabel(part);
    if (!label) continue;
    const key = familyKey(label);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
  }
  return out;
}

const INTERNAL_EVIDENCE =
  /SAFE|TOP\s*10|TOP10|종합 점수|일괄|전략군|그룹별|그룹 최고|유사 전략|paramsHash|지터|클러스터|랭킹|순위 변동/i;

/** Customer evidence lines. Internal ranking and bulk-registration copy is omitted. */
export function customerEvidenceLines(
  items: Array<string | null | undefined>,
  limit: number,
): string[] {
  const out: string[] = [];
  for (const item of items) {
    const text = sanitizeCustomerVisibleText(
      customerDrawdownCopy(item?.trim() ?? ""),
    );
    if (!text || INTERNAL_EVIDENCE.test(text) || out.includes(text)) continue;
    out.push(text);
    if (out.length >= limit) break;
  }
  return out;
}

function isGeneratedCandidateStack(text: string): boolean {
  if (/\b[A-Z]\d{2}\b/.test(text)) return true;
  if (/단일 역할|공격형|자동\d|1\.0/.test(text)) return true;
  return text.split(/\s·\s/).length >= 3;
}

export type CustomerRecommendationKind = "final" | "eligible" | "review" | "hold";

/**
 * One customer taxonomy.
 * "최종 추천" is only the verified final-pick role.
 */
export function customerRecommendationStatus(input: {
  roles?: readonly string[] | null;
  finalRecommendable?: boolean | null;
  recommendable?: boolean | null;
  eligibilityStatus?: string | null;
}): { kind: CustomerRecommendationKind; label: string } {
  if (input.roles?.includes("최종 추천")) {
    return { kind: "final", label: "최종 추천" };
  }
  if (input.finalRecommendable === true) {
    return { kind: "eligible", label: "자격 충족" };
  }
  if (
    input.recommendable === true ||
    input.eligibilityStatus === "기본 검토 가능" ||
    input.eligibilityStatus === "추천 검토 가능" ||
    input.eligibilityStatus === "최종 추천 가능"
  ) {
    return { kind: "review", label: "검토 대상" };
  }
  if (
    input.eligibilityStatus === "추가 검증 필요" ||
    input.eligibilityStatus === "추천 불가"
  ) {
    return { kind: "hold", label: "추가 검증 필요" };
  }
  const fallback = input.eligibilityStatus?.trim() ?? "";
  if (fallback && !fallback.includes("최종 추천") && !/SAFE|TOP/i.test(fallback)) {
    return { kind: "hold", label: fallback };
  }
  return { kind: "hold", label: "상태 없음" };
}

export function paperLifecycleNote(input: {
  sessionStatus?: string | null;
  paperActive?: boolean | null;
}): string | null {
  switch (input.sessionStatus) {
    case "pending_approval":
      return "모의 승인 대기";
    case "ready":
      return "모의 준비됨";
    case "active":
      return "모의 진행 중";
    case "paused":
      return "모의 일시정지";
    case "stopped":
      return "모의 종료";
    case "failed":
      return "모의 오류";
    default:
      break;
  }
  if (input.paperActive === true) return "활성 세션 없음";
  if (input.paperActive === false) return "모의매매 미시작";
  return null;
}

/**
 * Customer title only. Stored names are not rewritten.
 * Uses an existing readable/alias/display field when it is not an internal label.
 * Otherwise joins verified symbol, timeframe, family, pattern, or role.
 */
export function customerCandidateName(input: {
  readableName?: string | null;
  displayAlias?: string | null;
  displayName?: string | null;
  name?: string | null;
  strategyFamily?: string | null;
  pattern?: string | null;
  symbol?: string | null;
  timeframe?: string | null;
  role?: string | null;
  fallback?: string;
}): string {
  const symbol = input.symbol?.trim() ?? "";
  const timeframe = input.timeframe?.trim() ?? "";
  const pattern = customerSemanticLabel(input.pattern);
  const family = customerSemanticLabel(input.strategyFamily);
  const core = dedupeCustomerParts([family, pattern]);
  const market = dedupeCustomerParts([symbol, timeframe]);
  const distinctPattern = Boolean(pattern) && core.length > 1;
  const semantic = distinctPattern
    ? core
    : dedupeCustomerParts([...core, ...market]);
  const preferred = [
    input.displayName,
    input.readableName,
    input.displayAlias,
    input.name,
  ];
  for (const raw of preferred) {
    const cleaned = (raw ?? "").replace(DISCRIMINATOR, "").trim();
    if (!cleaned || isInternalStrategyLabel(cleaned)) continue;
    if (/safe/i.test(cleaned)) continue;
    if (isGeneratedCandidateStack(cleaned)) continue;
    if (
      symbol &&
      looksLikeCompressedMarketLabel(cleaned, symbol, timeframe)
    ) {
      continue;
    }
    return cleaned;
  }
  if (semantic.length > 0) return semantic.join(" · ");
  return input.fallback ?? "전략";
}

/** First customer-facing phrase. Does not rewrite the stored name. */
export function customerCardTitle(input: {
  readableName?: string | null;
  displayAlias?: string | null;
  displayName?: string | null;
  name?: string | null;
  strategyFamily?: string | null;
  pattern?: string | null;
  symbol?: string | null;
  timeframe?: string | null;
  role?: string | null;
  fallback?: string;
}): string {
  return customerCandidateName(input);
}

function looksLikeCompressedMarketLabel(
  raw: string,
  symbol: string,
  timeframe: string,
): boolean {
  let rest = raw;
  if (symbol) rest = rest.split(symbol).join("");
  const tokens = [
    timeframe,
    timeframe.replace(/m$/i, "분봉"),
    timeframe.replace(/m$/i, "분"),
    timeframe.replace(/h$/i, "시간"),
    "테스트",
    "탐색",
    "봉",
  ].filter((token) => token.length > 0);
  for (const token of tokens) rest = rest.split(token).join("");
  rest = rest.replace(/[·\s_\-]/g, "");
  return rest.length === 0;
}

/**
 * One presentation for search titles. Stored searchName is not modified.
 * A compressed market label uses symbol, timeframe, and family when those fields exist.
 */
export function customerSearchTitle(input: {
  searchName?: string | null;
  symbol?: string | null;
  timeframe?: string | null;
  family?: string | null;
  fallback?: string;
}): string {
  const symbol = input.symbol?.trim() ?? "";
  const timeframe = input.timeframe?.trim() ?? "";
  const family = customerSemanticLabel(input.family) ?? "";
  const raw = input.searchName?.trim() ?? "";
  const fromFields = dedupeCustomerParts([family, symbol, timeframe]).join(" · ");
  const fallback = input.fallback ?? "이름 없는 탐색";
  if (!raw || isInternalStrategyLabel(raw)) return fromFields || fallback;
  if (
    symbol &&
    raw.includes(symbol) &&
    looksLikeCompressedMarketLabel(raw, symbol, timeframe)
  ) {
    return fromFields || fallback;
  }
  return customerCandidateName({
    name: raw,
    symbol,
    timeframe,
    strategyFamily: family,
    fallback,
  });
}

/** Customer maximum-drawdown magnitude. The raw fraction is not modified. */
export function customerMddLabel(value: number | null | undefined): string {
  return formatMddAbsPct(value) ?? "없음";
}

export function historyDeleteBlockedMessage(classification: string | undefined): string | null {
  if (classification === "archive_only") {
    return "연결된 전략이 있어 삭제할 수 없습니다.";
  }
  if (classification === "protected") {
    return "실행 중인 탐색은 삭제할 수 없습니다.";
  }
  return null;
}
