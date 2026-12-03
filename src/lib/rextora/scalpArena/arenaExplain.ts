import type { ArenaSession } from "./types";

export interface ArenaExplanation {
  paidCall: boolean;
  provider: "local" | "openai";
  model: string | null;
  estimatedCostUsd: number | null;
  text: string;
}

export interface PaidExplainer {
  (prompt: string): Promise<{ text: string; model: string | null; estimatedCostUsd: number | null }>;
}

function localText(session: ArenaSession, kind: string): string {
  const quote = session.quotes[session.selectedSymbol];
  const lines = [
    "이 설명은 서버에 있는 계산을 한글로 옮긴 것입니다.",
    "유료 모델을 호출하지 않았고, 확률 숫자는 만들지 않습니다.",
    `요청: ${kind}`,
    quote
      ? `${quote.symbol} ${quote.preferenceLabel}. ${quote.statusLabel}.`
      : "선택한 종목의 시세가 없습니다.",
    quote?.reasonsMet.length ? `충족: ${quote.reasonsMet.join(" ")}` : "충족한 조건이 없습니다.",
    quote?.reasonsMissing.length ? `부족: ${quote.reasonsMissing.join(" ")}` : "부족한 조건 목록이 비어 있습니다.",
    "실험용 조건이며 과거 검증을 통과한 전략이 아닙니다.",
  ];
  return lines.join(" ");
}

/**
 * Real OpenAI completion is injected by the caller.
 * The arena route does not inject it unless a separate paid flag is set,
 * and tests leave that flag unset.
 */
export async function explainArena(
  session: ArenaSession,
  kind: string,
  complete?: PaidExplainer,
): Promise<ArenaExplanation> {
  if (!complete) {
    return {
      paidCall: false,
      provider: "local",
      model: null,
      estimatedCostUsd: null,
      text: localText(session, kind),
    };
  }
  const result = await complete(localText(session, kind));
  return {
    paidCall: true,
    provider: "openai",
    model: result.model,
    estimatedCostUsd: result.estimatedCostUsd,
    text: result.text,
  };
}
