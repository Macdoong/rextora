"use client";

import { useEffect, useState } from "react";
import {
  MEMORY_KEY,
  WORKSPACE_KEY,
  requestOpenAssistant,
  type PersistedAgentWorkspace,
} from "@/components/rextora/agent/agentPersistence";
import { sanitizePrimaryUserText } from "@/src/lib/rextora/agent/v2/reasoning/userVisibleSanitizer";
import { ResultsIcon } from "@/components/rextora/results/resultsIcons";
import { resultsNextAction } from "@/components/rextora/results/resultsCustomerCopy";
import type { ConversationEntityMemory } from "@/src/lib/rextora/agent/conversationContext";

const JOURNEY = [
  { id: "summary", label: "결과 확인" },
  { id: "explorer", label: "후보 비교" },
  { id: "library", label: "전략 등록" },
  { id: "backtest", label: "백테스트" },
] as const;

function readStoredJudgment(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const hot = sessionStorage.getItem(MEMORY_KEY);
    const memory = hot
      ? (JSON.parse(hot) as ConversationEntityMemory)
      : ((JSON.parse(localStorage.getItem(WORKSPACE_KEY) || "null") as PersistedAgentWorkspace | null)
          ?.entityMemory ?? null);
    const text = memory?.previousRecommendation?.trim();
    return text ? sanitizePrimaryUserText(text) : null;
  } catch {
    return null;
  }
}

export function ResultsDecisionGuide(props: {
  activeTab: "summary" | "explorer" | "library" | "history";
  registered?: boolean;
  backtested?: boolean;
  paperActive?: boolean;
}) {
  const [judgment, setJudgment] = useState<string | null>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setJudgment(readStoredJudgment()), 0);
    return () => window.clearTimeout(timer);
  }, []);
  const aiText = judgment?.trim() || "";
  const registered = props.registered === true;
  const backtested = props.backtested === true;
  const next = resultsNextAction({
    registered,
    backtested,
    paperActive: props.paperActive === true,
  });

  return (
    <section className="v3-res-guide" data-testid="results-decision-guide">
      <div className="v3-res-guide-ai" data-testid="agent-context-strip">
        <div>
          <p>다음 단계</p>
          <strong data-testid="results-next-action">{next}</strong>
        </div>
        <button
          type="button"
          className="v3-res-guide-talk v3-res-touch"
          data-testid="agent-context-strip-open"
          onClick={() => requestOpenAssistant({ resume: Boolean(aiText) })}
        >
          대화
        </button>
      </div>
      <ol className="v3-res-journey" data-testid="results-journey" aria-label="결과에서 백테스트까지의 이동">
        {JOURNEY.map((step, index) => {
          const here =
            (step.id === "summary" && props.activeTab === "summary") ||
            (step.id === "explorer" && props.activeTab === "explorer") ||
            (step.id === "library" && props.activeTab === "library");
          const done =
            (step.id === "library" && props.registered === true) ||
            (step.id === "backtest" && props.backtested === true);
          return (
            <li key={step.id} data-here={here ? "yes" : "no"} data-done={done ? "yes" : "no"}>
              {index > 0 ? <span className="v3-res-journey-line" aria-hidden="true" /> : null}
              <ResultsIcon
                name={index === 0 ? "search" : index === 1 ? "nodes" : index === 2 ? "bookmark" : "chart"}
              />
              {step.label}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
