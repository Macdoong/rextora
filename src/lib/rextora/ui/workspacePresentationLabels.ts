import type { OperatorActionItem } from "./operatorActionQueue";

export interface DerivedResearchPresentation {
  displayLabel: string;
  rawIdentifier: string | null;
  isDerived: boolean;
}

const TIMEFRAME_KO: Record<string, string> = {
  "1m": "1분",
  "3m": "3분",
  "5m": "5분",
  "15m": "15분",
  "30m": "30분",
  "1h": "1시간",
  "4h": "4시간",
  "1d": "1일",
};

const STATUS_KO: Record<string, string> = {
  completed: "완료",
  cancelled: "취소",
  failed: "실패",
  paused: "일시정지",
  interrupted: "중단",
  running: "실행 중",
  queued: "대기",
};

function looksLikeInternalIdentifier(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  // Already contains Korean characters and no long machine underscore prefix
  if (/[\uac00-\ud7af]/.test(trimmed) && !/[A-Z0-9]+_[A-Z0-9]+_/.test(trimmed)) {
    return false;
  }
  return (
    /^(VERIFY_|agent_draft|job_|search_|strat_|run_|bt_|CANONICAL)/i.test(trimmed) ||
    /^[a-z0-9]+(?:_[a-z0-9]+){2,}$/i.test(trimmed) ||
    /^[A-Z0-9]+(?:_[A-Z0-9]+){1,}/.test(trimmed)
  );
}

function formatShortSymbol(symbol: string): string {
  const upper = symbol.trim().toUpperCase();
  if (upper.endsWith("USDT") && upper.length > 4) {
    return `${upper.slice(0, -4)}/USDT`;
  }
  if (upper.endsWith("USDC") && upper.length > 4) {
    return `${upper.slice(0, -4)}/USDC`;
  }
  return upper;
}

function formatShortTime(ts?: string | number | null): string | null {
  if (ts == null) return null;
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString("ko-KR", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function deriveCategoryFromRaw(raw: string): string {
  const upper = raw.toUpperCase();
  if (upper.startsWith("VERIFY_PATTERN")) return "패턴 검증 탐색";
  if (upper.startsWith("AGENT_DRAFT")) return "AI 초안 연구";
  if (upper.startsWith("VERIFY_")) return "자동 검증 탐색";
  return "전략 탐색";
}

function parseMetadataFromRaw(raw: string): {
  symbol: string | null;
  timeframe: string | null;
  seqHint: string | null;
} {
  const symMatch = raw.match(/(?:^|_)([A-Z0-9]{2,12}(?:USDT|USDC))(?:_|$)/i);
  const tfMatch = raw.match(/(?:^|_)(1m|3m|5m|15m|30m|1h|4h|1d)(?:_|$)/i);
  const seqMatch = raw.match(/CANONICAL(\d+)/i);
  return {
    symbol: symMatch ? symMatch[1]!.toUpperCase() : null,
    timeframe: tfMatch ? tfMatch[1]!.toLowerCase() : null,
    seqHint: seqMatch ? `#${seqMatch[1]}` : null,
  };
}

/**
 * Formats internal strategy/research identifiers into readable Korean labels
 * using strictly verified metadata. Preserves raw identifier for tooltips/diagnostics
 * and never invents strategy names or merges distinct records.
 */
export function formatResearchPresentationLabel(input: {
  rawName?: string | null;
  id?: string | null;
  symbols?: readonly string[] | null;
  timeframe?: string | null;
  status?: string | null;
  createdAt?: string | number | null;
}): DerivedResearchPresentation {
  const rawName = input.rawName?.trim() || "";
  const id = input.id?.trim() || "";
  const rawIdentifier = rawName || id || null;

  if (rawName && !looksLikeInternalIdentifier(rawName)) {
    return {
      displayLabel: rawName,
      rawIdentifier,
      isDerived: false,
    };
  }

  const parsed = parseMetadataFromRaw(rawName || id);
  const symbol = input.symbols?.[0]?.trim() || parsed.symbol;
  const timeframe = input.timeframe?.trim() || parsed.timeframe;
  const category = deriveCategoryFromRaw(rawName || id);

  const parts: string[] = [];
  if (symbol) parts.push(formatShortSymbol(symbol));
  if (timeframe) parts.push(TIMEFRAME_KO[timeframe] ?? timeframe);
  parts.push(parsed.seqHint ? `${category} ${parsed.seqHint}` : category);

  const timeHint = formatShortTime(input.createdAt);
  const statusLabel = input.status ? STATUS_KO[input.status] ?? null : null;
  if (statusLabel && timeHint) {
    parts.push(`${statusLabel} (${timeHint})`);
  } else if (timeHint) {
    parts.push(timeHint);
  } else if (id && id.length >= 4 && !parsed.seqHint) {
    parts.push(`#${id.slice(-4)}`);
  }

  return {
    displayLabel: parts.join(" · "),
    rawIdentifier,
    isDerived: true,
  };
}

/**
 * Formats an OperatorActionItem title when its embedded subject is a machine identifier
 * like `중단된 탐색: VERIFY_PATTERN_CANONICAL1_BTCUSDT_15m`, preserving distinctness and
 * exposing the raw ID cleanly for diagnostic inspection.
 */
export function formatActionQueuePresentation(
  item: OperatorActionItem,
  jobsById?: ReadonlyMap<
    string,
    {
      id: string;
      searchName?: string | null;
      symbols?: readonly string[] | null;
      timeframe?: string | null;
      status?: string | null;
      createdAt?: string | number | null;
    }
  >,
): { displayTitle: string; rawIdentifier: string | null } {
  const colonIdx = item.title.indexOf(": ");
  if (colonIdx <= 0) {
    return { displayTitle: item.title, rawIdentifier: null };
  }

  const prefix = item.title.slice(0, colonIdx);
  const subject = item.title.slice(colonIdx + 2).trim();
  if (!looksLikeInternalIdentifier(subject)) {
    return { displayTitle: item.title, rawIdentifier: null };
  }

  const jobIdMatch = item.id.match(/^research-(?:paused|interrupted|stopping|completed|failed)-(.+)$/);
  const matchedJob = jobIdMatch ? jobsById?.get(jobIdMatch[1]!) : undefined;
  const derived = formatResearchPresentationLabel({
    rawName: matchedJob?.searchName ?? subject,
    id: matchedJob?.id ?? item.id,
    symbols: matchedJob?.symbols,
    timeframe: matchedJob?.timeframe,
    status: matchedJob?.status,
    createdAt: matchedJob?.createdAt,
  });

  return {
    displayTitle: `${prefix}: ${derived.displayLabel}`,
    rawIdentifier: derived.rawIdentifier ?? subject,
  };
}
