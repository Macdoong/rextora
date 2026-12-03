export interface CandidatePairSelection {
  candidateRankA: number;
  candidateRankB: number;
}

/** Only accept two explicit, distinct candidate references; never infer a pair. */
export function parseExplicitCandidatePair(query: string): CandidatePairSelection | null {
  const ranks: number[] = [];
  const patterns = [
    /후보\s*(?:#|번호)?\s*(\d+)\s*(?:번)?/gi,
    /(\d+)\s*번\s*후보/gi,
    /candidate\s*#?\s*(\d+)/gi,
  ];
  for (const pattern of patterns) {
    for (const match of query.matchAll(pattern)) {
      const rank = Number(match[1]);
      if (Number.isSafeInteger(rank) && rank >= 1 && rank <= 10 && !ranks.includes(rank)) {
        ranks.push(rank);
      }
    }
  }
  return ranks.length === 2
    ? { candidateRankA: ranks[0]!, candidateRankB: ranks[1]! }
    : null;
}
