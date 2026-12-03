import type { AgentResponse } from "./types";

const REPORT_FACT_LABELS = new Set([
  "실험 퍼널",
  "검증 수준",
  "추천 상태",
  "후보 검토",
  "추천 정책",
  "다음 검토",
]);

function reportPresentationKey(response: AgentResponse): string | null {
  const jobId = response.scope?.jobId;
  const requiredFacts = ["실험 퍼널", "검증 수준", "추천 상태"];
  const facts = response.facts.filter((fact) =>
    fact.source === "strategy_search_jobs" &&
    (REPORT_FACT_LABELS.has(fact.labelKo) ||
      fact.labelKo.startsWith("탐색 후보 #") ||
      fact.labelKo.startsWith("탐색 후보 · ")),
  );
  const labels = new Set(facts.map((fact) => fact.labelKo));

  if (!jobId || !requiredFacts.every((label) => labels.has(label))) return null;

  // Include the complete customer report because its disclosure can contain
  // materially different evidence even when the compact facts are unchanged.
  return JSON.stringify({ jobId, facts, researchReport: response.researchReport ?? null });
}

/** Hide earlier exact copies of a saved report while retaining the latest turn. */
export function duplicateResearchReportTurnIds(
  turns: Array<{ id: string; response: AgentResponse | null }>,
): Set<string> {
  const hiddenTurnIds = new Set<string>();
  const latestByKey = new Map<string, string>();

  for (const turn of turns) {
    const response = turn.response;
    if (!response) continue;
    const key = reportPresentationKey(response);
    if (!key) continue;
    const previousTurnId = latestByKey.get(key);
    if (previousTurnId) hiddenTurnIds.add(previousTurnId);
    latestByKey.set(key, turn.id);
  }

  return hiddenTurnIds;
}
