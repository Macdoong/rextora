"use client";

import { Clock3, Play, TrendingUp, FileText, HelpCircle, ShieldCheck, ArrowRight } from "lucide-react";
import { analytics } from "./agentAnalytics";

interface AgentSuggestionsProps {
  onSelect: (query: string) => void;
  disabled?: boolean;
  variant?: "pills" | "command-rows";
}

const SUGGESTION_ITEMS = [
  {
    query: "오늘 뭘 해야 해?",
    description: "보류 중인 승인, 검증 대기 후보, 우선순위를 정리합니다",
    Icon: Clock3,
  },
  {
    query: "이어서 하자",
    description: "저장된 미완료 연구 세션의 마지막 맥락을 재개합니다",
    Icon: Play,
  },
  {
    query: "연구 현황 알려줘",
    description: "실행 중·완료된 탐색, 백테스트, Paper 상태를 요약합니다",
    Icon: TrendingUp,
  },
  {
    query: "BTC 탐색 계획 준비해",
    description: "BTCUSDT 심볼·기간·한도 기반 탐색 초안을 생성합니다",
    Icon: FileText,
  },
  {
    query: "왜 기다리는 거야?",
    description: "현재 승인 게이트 또는 데이터 보류 사유를 설명합니다",
    Icon: HelpCircle,
  },
  {
    query: "지금 승인하면 어떤 일이 일어나?",
    description: "실행 범위, 계산 한도, 실전 차단 보장 조건을 안내합니다",
    Icon: ShieldCheck,
  },
] as const;

export function AgentSuggestions({
  onSelect,
  disabled = false,
  variant = "command-rows",
}: AgentSuggestionsProps) {
  if (variant === "pills") {
    return (
      <div className="flex flex-wrap justify-center gap-2" role="list" aria-label="빠른 질문" data-testid="agent-suggestions">
        {SUGGESTION_ITEMS.map((item) => (
          <div key={item.query} role="listitem">
            <button
              type="button"
              onClick={() => {
                analytics.suggestionClicked(item.query);
                onSelect(item.query);
              }}
              disabled={disabled}
              className="min-h-11 rounded-full border border-slate-700/70 bg-slate-800/50 px-3.5 py-2 text-sm text-slate-200 transition hover:border-emerald-500/40 hover:bg-emerald-500/10 hover:text-emerald-100 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {item.query}
            </button>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="rx-command-rows" role="list" aria-label="빠른 질문" data-testid="agent-suggestions">
      {SUGGESTION_ITEMS.map(({ query, description, Icon }) => (
        <div key={query} role="listitem">
          <button
            type="button"
            onClick={() => {
              analytics.suggestionClicked(query);
              onSelect(query);
            }}
            disabled={disabled}
            className="rx-cmd-row"
          >
            <span className="rx-cmd-row-left">
              <span className="rx-cmd-icon" aria-hidden="true">
                <Icon className="size-4" strokeWidth={1.8} />
              </span>
              <span>
                <span className="rx-cmd-title">{query}</span>
                <span className="rx-cmd-desc">{description}</span>
              </span>
            </span>
            <ArrowRight className="rx-cmd-arrow size-4" strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
