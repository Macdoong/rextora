/** Persistable symbol-selection metadata for Strategy Search. */

export type SymbolSelectionMode = "recommended" | "manual";

export interface SymbolSelectionEvidence {
  mode: SymbolSelectionMode;
  selectedSymbol: string;
  reasonKo: string;
  liquidityStatus: string;
  volatilityStatus: string;
  dataAvailability: string;
  excludedAlternatives: Array<{ symbol: string; reasonKo: string }>;
}

const DEFAULT_RECOMMENDED = "BTCUSDT";
const DEFAULT_POLICY_REASON_KO =
  "기본 심볼 정책으로 BTCUSDT를 사용하며, 시장 적합성은 평가하지 않았습니다.";
const NOT_EVALUATED = "평가하지 않음";
const SELECTION_DATA_NOT_QUERIED = "선택 단계에서 미조회";

function canonicalSymbol(value: string): string {
  const normalized = value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return normalized.endsWith("USDT") ? normalized : `${normalized}USDT`;
}

/**
 * A persisted selection rationale is usable only when it describes the exact
 * single symbol the job actually evaluated. Legacy mismatches must not be
 * presented as authoritative selection evidence.
 */
export function isSymbolSelectionConsistentWithActualSymbols(
  evidence: SymbolSelectionEvidence | null | undefined,
  actualSymbols: readonly string[],
): evidence is SymbolSelectionEvidence {
  if (
    !evidence || actualSymbols.length !== 1 ||
    canonicalSymbol(evidence.selectedSymbol) !== canonicalSymbol(actualSymbols[0]!)
  ) {
    return false;
  }
  if (evidence.mode !== "recommended") return true;
  return evidence.selectedSymbol === DEFAULT_RECOMMENDED &&
    evidence.reasonKo === DEFAULT_POLICY_REASON_KO &&
    evidence.liquidityStatus === NOT_EVALUATED &&
    evidence.volatilityStatus === NOT_EVALUATED &&
    evidence.dataAvailability === SELECTION_DATA_NOT_QUERIED &&
    evidence.excludedAlternatives.length === 0;
}

/** Known operator-selectable USDT-M symbols (UI allow-list). */
export const SELECTABLE_SYMBOLS = [
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "BNBUSDT",
  "XRPUSDT",
  "ADAUSDT",
  "DOGEUSDT",
  "AVAXUSDT",
  "LINKUSDT",
  "DOTUSDT",
] as const;

/**
 * Build symbol-selection metadata at job-create time.
 * The current default is a fixed BTCUSDT policy, not a dynamic market ranking.
 */
export function buildSymbolSelectionEvidence(input: {
  mode: SymbolSelectionMode;
  selectedSymbol: string;
}): SymbolSelectionEvidence {
  const selected = (input.selectedSymbol || DEFAULT_RECOMMENDED).toUpperCase();
  // Recommendation metadata must never contradict the symbol the Search
  // actually evaluates. An explicit non-default symbol is an override even
  // when an upstream form omitted or stale-copied its mode field.
  if (input.mode === "manual" || selected !== DEFAULT_RECOMMENDED) {
    return {
      mode: "manual",
      selectedSymbol: selected,
      reasonKo: "사용자 요청 심볼",
      liquidityStatus: "사용자 지정",
      volatilityStatus: "사용자 지정",
      dataAvailability: SELECTION_DATA_NOT_QUERIED,
      excludedAlternatives: [],
    };
  }
  return {
    mode: "recommended",
    selectedSymbol: DEFAULT_RECOMMENDED,
    reasonKo: DEFAULT_POLICY_REASON_KO,
    liquidityStatus: NOT_EVALUATED,
    volatilityStatus: NOT_EVALUATED,
    dataAvailability: SELECTION_DATA_NOT_QUERIED,
    excludedAlternatives: [],
  };
}
